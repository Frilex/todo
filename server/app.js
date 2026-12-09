import express from 'express';
import multer from 'multer';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { openDatabase } from './db.js';
import { createAuth } from './auth.js';

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const TIME_RE = /^([01]\d|2[0-3]):[0-5]\d$/;
const COLOR_RE = /^#[0-9a-fA-F]{6}$/;
const INLINE_TYPES = new Set(['image/png', 'image/jpeg', 'image/gif', 'image/webp', 'application/pdf']);

class HttpError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}
const bad = (msg) => new HttpError(400, msg);
const notFound = () => new HttpError(404, 'Nicht gefunden.');

function str(v, field, { max = 500, required = false } = {}) {
  if (v === undefined || v === null) {
    if (required) throw bad(`${field} fehlt.`);
    return v;
  }
  if (typeof v !== 'string') throw bad(`${field} ist ungültig.`);
  const t = v.trim();
  if (required && !t) throw bad(`${field} darf nicht leer sein.`);
  if (t.length > max) throw bad(`${field} ist zu lang.`);
  return t;
}
const optDate = (v) => {
  if (v === null || v === '') return null;
  if (typeof v !== 'string' || !DATE_RE.test(v) || Number.isNaN(Date.parse(v))) throw bad('Datum ist ungültig.');
  return v;
};
const optTime = (v) => {
  if (v === null || v === '') return null;
  if (typeof v !== 'string' || !TIME_RE.test(v)) throw bad('Uhrzeit ist ungültig.');
  return v;
};
const minutes = (v) => {
  const n = Number(v);
  if (!Number.isInteger(n) || n < 0 || n > 100000) throw bad('Arbeitszeit ist ungültig.');
  return n;
};
const id = (v) => {
  const n = Number(v);
  if (!Number.isInteger(n) || n <= 0) throw notFound();
  return n;
};

export function createApp({ dataDir, username, password, maxUploadMb = 50, staticDir = null }) {
  const db = openDatabase(dataDir);
  const filesDir = path.join(dataDir, 'attachments');
  fs.mkdirSync(filesDir, { recursive: true });
  const auth = createAuth(db, { username, password });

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
  app.use('/api', auth.guard);

  // ---------- queries ----------
  const todoSummarySql = `
    SELECT t.id, t.title, t.date, t.time, t.position, t.customer_id, t.work_minutes, t.done, t.done_at,
      (SELECT COUNT(*) FROM subtasks s WHERE s.todo_id = t.id) AS subtask_count,
      (SELECT COUNT(*) FROM subtasks s WHERE s.todo_id = t.id AND s.done = 1) AS subtask_done,
      (SELECT COUNT(*) FROM attachments a WHERE a.todo_id = t.id) AS attachment_count,
      (length(t.notes) > 0 AND t.notes NOT IN ('<p></p>')) AS has_notes
    FROM todos t`;
  const q = {
    board: db.prepare(`${todoSummarySql}
      WHERE (t.date BETWEEN @from AND @to) OR t.date IS NULL OR (t.date < @today AND t.done = 0)
      ORDER BY t.position, t.id`),
    summary: db.prepare(`${todoSummarySql} WHERE t.id = ?`),
    todo: db.prepare('SELECT * FROM todos WHERE id = ?'),
    subtasks: db.prepare('SELECT id, todo_id, title, done, position FROM subtasks WHERE todo_id = ? ORDER BY position, id'),
    subtask: db.prepare('SELECT * FROM subtasks WHERE id = ?'),
    openSubtasks: db.prepare('SELECT COUNT(*) AS n FROM subtasks WHERE todo_id = ? AND done = 0'),
    attachments: db.prepare(
      'SELECT id, todo_id, filename, mime, size, created_at FROM attachments WHERE todo_id = ? ORDER BY id'
    ),
    attachment: db.prepare('SELECT * FROM attachments WHERE id = ?'),
    maxPos: db.prepare('SELECT COALESCE(MAX(position), -1) AS p FROM todos WHERE date IS ?'),
    maxSubPos: db.prepare('SELECT COALESCE(MAX(position), -1) AS p FROM subtasks WHERE todo_id = ?'),
    customer: db.prepare('SELECT * FROM customers WHERE id = ?'),
    customers: db.prepare(`
      SELECT c.*,
        (SELECT COUNT(*) FROM todos t WHERE t.customer_id = c.id AND t.done = 0) AS open_count,
        (SELECT COUNT(*) FROM todos t WHERE t.customer_id = c.id AND t.done = 1) AS done_count,
        (SELECT COALESCE(SUM(work_minutes), 0) FROM todos t WHERE t.customer_id = c.id) AS total_minutes
      FROM customers c ORDER BY c.archived, c.name COLLATE NOCASE`),
    customerTodos: db.prepare(`${todoSummarySql} WHERE t.customer_id = ?
      ORDER BY t.done, t.date IS NULL, t.date DESC, t.time, t.position`),
    setDone: db.prepare("UPDATE todos SET done = ?, done_at = ?, updated_at = datetime('now') WHERE id = ?"),
  };

  const fullTodo = (todoId) => {
    const t = q.todo.get(todoId);
    if (!t) throw notFound();
    return { ...t, subtasks: q.subtasks.all(todoId), attachments: q.attachments.all(todoId) };
  };
  const checkCustomer = (cid) => {
    if (cid === null || cid === '' || cid === undefined) return null;
    const n = Number(cid);
    if (!q.customer.get(n)) throw bad('Kunde/Projekt existiert nicht.');
    return n;
  };
  const reopen = (todoId) => q.setDone.run(0, null, todoId);

  // ---------- todos ----------
  app.get('/api/board', (req, res) => {
    const from = optDate(req.query.from);
    const to = optDate(req.query.to);
    const today = optDate(req.query.today) || from;
    if (!from || !to) throw bad('Zeitraum fehlt.');
    res.json(q.board.all({ from, to, today }));
  });

  app.post('/api/todos', (req, res) => {
    const b = req.body || {};
    const title = str(b.title, 'Titel', { required: true });
    const date = b.date === undefined ? null : optDate(b.date);
    const time = b.time === undefined ? null : optTime(b.time);
    const customer = checkCustomer(b.customer_id);
    const pos = q.maxPos.get(date).p + 1;
    const r = db
      .prepare('INSERT INTO todos (title, date, time, customer_id, position, work_minutes) VALUES (?, ?, ?, ?, ?, ?)')
      .run(title, date, date ? time : null, customer, pos, b.work_minutes ? minutes(b.work_minutes) : 0);
    res.status(201).json(q.summary.get(r.lastInsertRowid));
  });

  app.get('/api/todos/:id', (req, res) => res.json(fullTodo(id(req.params.id))));

  app.patch('/api/todos/:id', (req, res) => {
    const todoId = id(req.params.id);
    const t = q.todo.get(todoId);
    if (!t) throw notFound();
    const b = req.body || {};
    const set = {};
    if ('title' in b) set.title = str(b.title, 'Titel', { required: true });
    if ('notes' in b) set.notes = str(b.notes, 'Notizen', { max: 2_000_000 }) ?? '';
    if ('date' in b) set.date = optDate(b.date);
    if ('time' in b) set.time = optTime(b.time);
    if ('customer_id' in b) set.customer_id = checkCustomer(b.customer_id);
    if ('work_minutes' in b) set.work_minutes = minutes(b.work_minutes);
    if ((set.date === null || (set.date === undefined && t.date === null)) && ('date' in b || 'time' in b)) {
      set.time = null; // Ohne Datum gibt es keine Uhrzeit
    }
    if ('date' in b && set.date !== t.date) set.position = q.maxPos.get(set.date).p + 1;
    if ('done' in b) {
      const done = !!b.done;
      if (done && !t.done && q.openSubtasks.get(todoId).n > 0) {
        throw new HttpError(409, 'Erst alle Unteraufgaben abhaken.');
      }
      set.done = done ? 1 : 0;
      set.done_at = done ? (t.done ? t.done_at : new Date().toISOString()) : null;
    }
    const keys = Object.keys(set);
    if (keys.length) {
      db.prepare(
        `UPDATE todos SET ${keys.map((k) => `${k} = @${k}`).join(', ')}, updated_at = datetime('now') WHERE id = @id`
      ).run({ ...set, id: todoId });
    }
    res.json(fullTodo(todoId));
  });

  app.delete('/api/todos/:id', (req, res) => {
    const todoId = id(req.params.id);
    const files = q.attachments.all(todoId).map((a) => q.attachment.get(a.id).stored_name);
    if (!db.prepare('DELETE FROM todos WHERE id = ?').run(todoId).changes) throw notFound();
    for (const f of files) fs.rmSync(path.join(filesDir, f), { force: true });
    res.status(204).end();
  });

  // Sets the date and order of a whole column in one go (after drag & drop).
  app.put('/api/columns/:date/order', (req, res) => {
    const date = req.params.date === 'backlog' ? null : optDate(req.params.date);
    const ids = req.body?.ids;
    if (!Array.isArray(ids) || ids.length > 2000) throw bad('Reihenfolge ist ungültig.');
    const upd = db.prepare(`UPDATE todos SET
        time = CASE WHEN @date IS NULL THEN NULL ELSE time END,
        updated_at = CASE WHEN date IS @date THEN updated_at ELSE datetime('now') END,
        date = @date, position = @pos
      WHERE id = @id`);
    db.transaction(() => ids.forEach((tid, pos) => upd.run({ id: id(tid), date, pos })))();
    res.json({ ok: true });
  });

  // ---------- subtasks ----------
  app.post('/api/todos/:id/subtasks', (req, res) => {
    const todoId = id(req.params.id);
    if (!q.todo.get(todoId)) throw notFound();
    const title = str(req.body?.title, 'Unteraufgabe', { required: true });
    db.transaction(() => {
      db.prepare('INSERT INTO subtasks (todo_id, title, position) VALUES (?, ?, ?)').run(
        todoId,
        title,
        q.maxSubPos.get(todoId).p + 1
      );
      reopen(todoId); // eine neue offene Unteraufgabe öffnet das Haupt-ToDo wieder
    })();
    res.status(201).json(fullTodo(todoId));
  });

  app.patch('/api/subtasks/:id', (req, res) => {
    const s = q.subtask.get(id(req.params.id));
    if (!s) throw notFound();
    const b = req.body || {};
    const title = 'title' in b ? str(b.title, 'Unteraufgabe', { required: true }) : s.title;
    const done = 'done' in b ? (b.done ? 1 : 0) : s.done;
    db.transaction(() => {
      db.prepare('UPDATE subtasks SET title = ?, done = ? WHERE id = ?').run(title, done, s.id);
      if (!done) reopen(s.todo_id);
    })();
    res.json(fullTodo(s.todo_id));
  });

  app.put('/api/todos/:id/subtasks/order', (req, res) => {
    const todoId = id(req.params.id);
    const ids = req.body?.ids;
    if (!Array.isArray(ids)) throw bad('Reihenfolge ist ungültig.');
    const upd = db.prepare('UPDATE subtasks SET position = ? WHERE id = ? AND todo_id = ?');
    db.transaction(() => ids.forEach((sid, pos) => upd.run(pos, id(sid), todoId)))();
    res.json(fullTodo(todoId));
  });

  app.delete('/api/subtasks/:id', (req, res) => {
    const s = q.subtask.get(id(req.params.id));
    if (!s) throw notFound();
    db.prepare('DELETE FROM subtasks WHERE id = ?').run(s.id);
    res.json(fullTodo(s.todo_id));
  });

  // ---------- attachments ----------
  const upload = multer({
    storage: multer.diskStorage({
      destination: filesDir,
      filename: (req, file, cb) => cb(null, crypto.randomUUID()),
    }),
    limits: { fileSize: maxUploadMb * 1024 * 1024, files: 20 },
  });

  app.post('/api/todos/:id/attachments', upload.array('files'), (req, res) => {
    const todoId = id(req.params.id);
    const files = req.files || [];
    if (!q.todo.get(todoId)) {
      files.forEach((f) => fs.rmSync(f.path, { force: true }));
      throw notFound();
    }
    const ins = db.prepare(
      'INSERT INTO attachments (todo_id, filename, stored_name, mime, size) VALUES (?, ?, ?, ?, ?)'
    );
    db.transaction(() => {
      for (const f of files) {
        // multer liefert Dateinamen als latin1; zurück nach UTF-8 für Umlaute
        const name = Buffer.from(f.originalname, 'latin1').toString('utf8').slice(0, 255) || 'datei';
        ins.run(todoId, name, f.filename, f.mimetype || 'application/octet-stream', f.size);
      }
    })();
    res.status(201).json(fullTodo(todoId));
  });

  app.get('/api/attachments/:id', (req, res) => {
    const a = q.attachment.get(id(req.params.id));
    if (!a) throw notFound();
    const inline = req.query.inline === '1' && INLINE_TYPES.has(a.mime);
    res.setHeader('Content-Type', INLINE_TYPES.has(a.mime) ? a.mime : 'application/octet-stream');
    res.setHeader(
      'Content-Disposition',
      `${inline ? 'inline' : 'attachment'}; filename*=UTF-8''${encodeURIComponent(a.filename)}`
    );
    res.setHeader('Content-Security-Policy', "default-src 'none'; img-src 'self'; style-src 'unsafe-inline'; sandbox");
    res.setHeader('Cache-Control', 'private, max-age=31536000, immutable');
    res.sendFile(path.join(filesDir, a.stored_name), (err) => {
      if (err && !res.headersSent) res.status(404).json({ error: 'Datei fehlt.' });
    });
  });

  app.delete('/api/attachments/:id', (req, res) => {
    const a = q.attachment.get(id(req.params.id));
    if (!a) throw notFound();
    db.prepare('DELETE FROM attachments WHERE id = ?').run(a.id);
    fs.rmSync(path.join(filesDir, a.stored_name), { force: true });
    res.json(fullTodo(a.todo_id));
  });

  // ---------- customers / projects ----------
  const customerFields = (b, partial) => {
    const out = {};
    if (!partial || 'name' in b) out.name = str(b.name, 'Name', { required: true, max: 200 });
    if ('color' in b) {
      if (typeof b.color !== 'string' || !COLOR_RE.test(b.color)) throw bad('Farbe ist ungültig.');
      out.color = b.color;
    }
    if ('contact' in b) out.contact = str(b.contact, 'Kontakt', { max: 2000 }) ?? '';
    if ('notes' in b) out.notes = str(b.notes, 'Notizen', { max: 20000 }) ?? '';
    if ('archived' in b) out.archived = b.archived ? 1 : 0;
    return out;
  };

  app.get('/api/customers', (req, res) => res.json(q.customers.all()));

  app.post('/api/customers', (req, res) => {
    const f = customerFields(req.body || {}, false);
    const keys = Object.keys(f);
    const r = db
      .prepare(`INSERT INTO customers (${keys.join(', ')}) VALUES (${keys.map((k) => '@' + k).join(', ')})`)
      .run(f);
    res.status(201).json(q.customer.get(r.lastInsertRowid));
  });

  app.get('/api/customers/:id', (req, res) => {
    const c = q.customer.get(id(req.params.id));
    if (!c) throw notFound();
    res.json({ ...c, todos: q.customerTodos.all(c.id) });
  });

  app.patch('/api/customers/:id', (req, res) => {
    const cid = id(req.params.id);
    if (!q.customer.get(cid)) throw notFound();
    const f = customerFields(req.body || {}, true);
    const keys = Object.keys(f);
    if (keys.length) {
      db.prepare(
        `UPDATE customers SET ${keys.map((k) => `${k} = @${k}`).join(', ')}, updated_at = datetime('now') WHERE id = @id`
      ).run({ ...f, id: cid });
    }
    res.json(q.customer.get(cid));
  });

  app.delete('/api/customers/:id', (req, res) => {
    if (!db.prepare('DELETE FROM customers WHERE id = ?').run(id(req.params.id)).changes) throw notFound();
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
  return app;
}
