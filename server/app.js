import express from 'express';
import multer from 'multer';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { openDatabase } from './db.js';
import { createAuth } from './auth.js';
import { createStore } from './store.js';
import { createOAuth } from './oauth.js';
import { mcpHandler } from './mcp.js';
import { createGoogle } from './google.js';

const INLINE_TYPES = new Set(['image/png', 'image/jpeg', 'image/gif', 'image/webp', 'application/pdf']);

export function createApp({
  dataDir,
  username,
  password,
  maxUploadMb = 50,
  staticDir = null,
  publicUrl = null,
  timeZone = 'Europe/Berlin',
  google: googleOptions = {},
}) {
  const db = openDatabase(dataDir);
  const filesDir = path.join(dataDir, 'attachments');
  fs.mkdirSync(filesDir, { recursive: true });
  const auth = createAuth(db, { username, password });
  const hooks = {};
  const store = createStore(db, filesDir, hooks);
  const google = createGoogle(db, { publicUrl, timeZone, ...googleOptions });
  hooks.changed = google.changed;
  hooks.deleted = google.deleted;

  const app = express();
  app.disable('x-powered-by');
  // Behind Nginx Proxy Manager: trust proxies on private networks for req.ip / req.secure.
  app.set('trust proxy', 'loopback, linklocal, uniquelocal');
  app.use((req, res, next) => {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Referrer-Policy', 'same-origin');
    res.setHeader('X-Frame-Options', 'DENY');
    res.setHeader(
      'Content-Security-Policy',
      "default-src 'self'; img-src 'self' data: blob:; style-src 'self' 'unsafe-inline'; script-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'"
    );
    next();
  });
  app.use(express.json({ limit: '5mb' }));

  // ---------- auth ----------
  app.get('/api/session', (req, res) =>
    res.json({ authenticated: auth.isAuthenticated(req), username: auth.isAuthenticated(req) ? username : null })
  );
  app.post('/api/login', auth.login);
  app.post('/api/logout', auth.logout);

  // ---------- Claude connector: OAuth + MCP ----------
  const oauth = createOAuth(db, auth, { publicUrl });
  app.use(oauth.router);
  app.all('/mcp', oauth.requireToken, mcpHandler(store, { timeZone }));

  app.use('/api', auth.guard);

  app.get('/api/connections', (req, res) => res.json(oauth.connections()));
  app.delete('/api/connections/:id', (req, res) => {
    oauth.revoke(req.params.id);
    res.json(oauth.connections());
  });

  // ---------- Google Calendar ----------
  app.use('/api/google', google.router);

  // ---------- todos ----------
  app.get('/api/board', (req, res) => res.json(store.board(req.query)));
  app.post('/api/todos', (req, res) => {
    const { subtasks, notes, ...b } = req.body || {}; // the app sends neither on create
    res.status(201).json(store.createTodo(b));
  });
  app.get('/api/todos/:id', (req, res) => res.json(store.getTodo(req.params.id)));
  app.patch('/api/todos/:id', (req, res) => res.json(store.updateTodo(req.params.id, req.body || {})));
  app.delete('/api/todos/:id', (req, res) => {
    store.deleteTodo(req.params.id);
    res.status(204).end();
  });
  app.put('/api/columns/:date/order', (req, res) => {
    store.reorderColumn(req.params.date, req.body?.ids);
    res.json({ ok: true });
  });

  // ---------- subtasks ----------
  app.post('/api/todos/:id/subtasks', (req, res) =>
    res.status(201).json(store.addSubtasks(req.params.id, [req.body?.title]))
  );
  app.patch('/api/subtasks/:id', (req, res) => res.json(store.updateSubtask(req.params.id, req.body || {})));
  app.put('/api/todos/:id/subtasks/order', (req, res) => res.json(store.reorderSubtasks(req.params.id, req.body?.ids)));
  app.delete('/api/subtasks/:id', (req, res) => res.json(store.deleteSubtask(req.params.id)));

  // ---------- attachments ----------
  const upload = multer({
    storage: multer.diskStorage({
      destination: filesDir,
      filename: (req, file, cb) => cb(null, crypto.randomUUID()),
    }),
    limits: { fileSize: maxUploadMb * 1024 * 1024, files: 20 },
  });

  app.post('/api/todos/:id/attachments', upload.array('files'), (req, res) => {
    const files = (req.files || []).map((f) => ({
      path: f.path,
      stored_name: f.filename,
      // multer liefert Dateinamen als latin1; zurück nach UTF-8 für Umlaute
      name: Buffer.from(f.originalname, 'latin1').toString('utf8').slice(0, 255) || 'datei',
      mime: f.mimetype || 'application/octet-stream',
      size: f.size,
    }));
    res.status(201).json(store.addAttachments(req.params.id, files));
  });

  app.get('/api/attachments/:id', (req, res) => {
    const a = store.getAttachment(req.params.id);
    const inline = req.query.inline === '1' && INLINE_TYPES.has(a.mime);
    res.setHeader('Content-Type', INLINE_TYPES.has(a.mime) ? a.mime : 'application/octet-stream');
    res.setHeader('Content-Disposition', `${inline ? 'inline' : 'attachment'}; filename*=UTF-8''${encodeURIComponent(a.filename)}`);
    res.setHeader('Content-Security-Policy', "default-src 'none'; img-src 'self'; style-src 'unsafe-inline'; sandbox");
    res.setHeader('Cache-Control', 'private, max-age=31536000, immutable');
    res.sendFile(path.join(filesDir, a.stored_name), (err) => {
      if (err && !res.headersSent) res.status(404).json({ error: 'Datei fehlt.' });
    });
  });

  app.delete('/api/attachments/:id', (req, res) => res.json(store.deleteAttachment(req.params.id)));

  // ---------- customers / projects ----------
  app.get('/api/customers', (req, res) => res.json(store.listCustomers()));
  app.post('/api/customers', (req, res) => res.status(201).json(store.createCustomer(req.body || {})));
  app.get('/api/customers/:id', (req, res) => res.json(store.getCustomer(req.params.id)));
  app.patch('/api/customers/:id', (req, res) => res.json(store.updateCustomer(req.params.id, req.body || {})));
  app.delete('/api/customers/:id', (req, res) => {
    store.deleteCustomer(req.params.id);
    res.status(204).end();
  });

  app.use('/api', (req, res) => res.status(404).json({ error: 'Nicht gefunden.' }));

  // ---------- frontend ----------
  if (staticDir && fs.existsSync(staticDir)) {
    app.use(
      express.static(staticDir, {
        index: false,
        setHeaders: (res, file) => {
          if (file.includes(`${path.sep}assets${path.sep}`)) res.setHeader('Cache-Control', 'public, max-age=31536000, immutable');
          else res.setHeader('Cache-Control', 'no-cache');
        },
      })
    );
    app.get('/{*path}', (req, res) => {
      res.setHeader('Cache-Control', 'no-cache');
      res.sendFile(path.join(staticDir, 'index.html'));
    });
  }

  app.use((err, req, res, next) => {
    if (err instanceof multer.MulterError) {
      const msg = err.code === 'LIMIT_FILE_SIZE' ? `Datei ist größer als ${maxUploadMb} MB.` : 'Upload fehlgeschlagen.';
      return res.status(400).json({ error: msg });
    }
    if (err.type === 'entity.parse.failed') return res.status(400).json({ error: 'Ungültige Daten.' });
    const status = err.status || 500;
    if (status >= 500) console.error(err);
    res.status(status).json({ error: status >= 500 ? 'Interner Fehler.' : err.message });
  });

  app.locals.db = db;
  app.locals.google = google;
  return app;
}
