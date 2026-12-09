import crypto from 'node:crypto';

const COOKIE = 'todo_session';
const SESSION_DAYS = 30;
const MAX_FAILS = 8;
const LOCK_MS = 15 * 60 * 1000;

const sha256 = (s) => crypto.createHash('sha256').update(s).digest('hex');

function safeEqual(a, b) {
  // Compare hashes so the lengths always match and timing reveals nothing.
  return crypto.timingSafeEqual(Buffer.from(sha256(String(a))), Buffer.from(sha256(String(b))));
}

function readCookie(req, name) {
  const header = req.headers.cookie || '';
  for (const part of header.split(';')) {
    const i = part.indexOf('=');
    if (i > 0 && part.slice(0, i).trim() === name) return decodeURIComponent(part.slice(i + 1).trim());
  }
  return null;
}

export function createAuth(db, { username, password }) {
  const failures = new Map(); // ip -> { count, until }
  const insert = db.prepare('INSERT INTO sessions (token_hash, expires_at) VALUES (?, ?)');
  const find = db.prepare('SELECT expires_at FROM sessions WHERE token_hash = ?');
  const remove = db.prepare('DELETE FROM sessions WHERE token_hash = ?');
  const purge = db.prepare('DELETE FROM sessions WHERE expires_at < ?');

  function isAuthenticated(req) {
    const token = readCookie(req, COOKIE);
    if (!token) return false;
    const row = find.get(sha256(token));
    return !!row && row.expires_at > Date.now();
  }

  function setCookie(req, res, token, maxAgeSec) {
    const parts = [`${COOKIE}=${token}`, 'Path=/', 'HttpOnly', 'SameSite=Lax', `Max-Age=${maxAgeSec}`];
    if (req.secure) parts.push('Secure');
    res.setHeader('Set-Cookie', parts.join('; '));
  }

  // Checks username/password with a lockout after repeated failures per IP.
  // Returns null when correct, otherwise { status, error }.
  function verify(req, u = '', p = '') {
    const ip = req.ip || 'unknown';
    const f = failures.get(ip);
    if (f && f.until > Date.now()) {
      return { status: 429, error: 'Zu viele Fehlversuche. Bitte in 15 Minuten erneut versuchen.' };
    }
    const ok = safeEqual(u, username) & safeEqual(p, password);
    if (!ok) {
      const expired = f && f.until && f.until <= Date.now();
      const next = { count: (f && !expired ? f.count : 0) + 1, until: 0 };
      if (next.count >= MAX_FAILS) next.until = Date.now() + LOCK_MS;
      failures.set(ip, next);
      return { status: 401, error: 'Benutzername oder Passwort falsch.' };
    }
    failures.delete(ip);
    return null;
  }

  function login(req, res) {
    const { username: u = '', password: p = '' } = req.body || {};
    const err = verify(req, String(u), String(p));
    if (err) return res.status(err.status).json({ error: err.error });
    purge.run(Date.now());
    const token = crypto.randomBytes(32).toString('base64url');
    insert.run(sha256(token), Date.now() + SESSION_DAYS * 864e5);
    setCookie(req, res, token, SESSION_DAYS * 86400);
    res.json({ authenticated: true, username });
  }

  function logout(req, res) {
    const token = readCookie(req, COOKIE);
    if (token) remove.run(sha256(token));
    setCookie(req, res, '', 0);
    res.json({ authenticated: false });
  }

  // Guards every /api route except login/session. Write requests must carry a custom
  // header: a browser only sends it from our own origin, which blocks CSRF.
  function guard(req, res, next) {
    if (!isAuthenticated(req)) return res.status(401).json({ error: 'Nicht angemeldet.' });
    if (!['GET', 'HEAD'].includes(req.method) && req.get('X-Requested-With') !== 'todo-app') {
      return res.status(403).json({ error: 'Ungültige Anfrage.' });
    }
    next();
  }

  return { isAuthenticated, verify, login, logout, guard, username };
}
