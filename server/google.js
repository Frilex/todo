import crypto from 'node:crypto';
import express from 'express';
import { htmlToMarkdown } from './notes.js';
import { publicBaseUrl } from './oauth.js';

// One-way copy of todos to Google Calendar: a todo with gcal = 1 and a date gets an event.
// The app is the source of truth; every change to the todo is written to the event
// (changes made to the event in Google are overwritten). Unticking the box, removing the
// date or deleting the todo removes the event.

const AUTH_URL = 'https://accounts.google.com/o/oauth2/v2/auth';
const TOKEN_URL = 'https://oauth2.googleapis.com/token';
const REVOKE_URL = 'https://oauth2.googleapis.com/revoke';
const API = 'https://www.googleapis.com/calendar/v3';
const SCOPES = [
  'https://www.googleapis.com/auth/calendar.events',
  'https://www.googleapis.com/auth/calendar.calendarlist.readonly',
];
const STATE_TTL = 10 * 60 * 1000;
const RESYNC_MS = 15 * 60 * 1000;

const sha256 = (s) => crypto.createHash('sha256').update(s).digest('hex');
const pad = (n) => String(n).padStart(2, '0');

class GoogleError extends Error {
  constructor(status, message, code) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

// Adds minutes to a local wall-clock date + time ("2026-12-10", "23:30") without time zones.
export function addMinutes(date, time, minutes) {
  const [y, mo, d] = date.split('-').map(Number);
  const [h, mi] = time.split(':').map(Number);
  const t = new Date(Date.UTC(y, mo - 1, d, h, mi + minutes));
  return {
    date: `${t.getUTCFullYear()}-${pad(t.getUTCMonth() + 1)}-${pad(t.getUTCDate())}`,
    time: `${pad(t.getUTCHours())}:${pad(t.getUTCMinutes())}`,
  };
}

export function buildEvent(todo, subtasks, { timeZone, eventMinutes = 60, appUrl = null }) {
  const lines = [];
  const notes = htmlToMarkdown(todo.notes || '').trim();
  if (notes) lines.push(notes);
  if (subtasks.length) {
    lines.push(subtasks.map((s) => `${s.done ? '☑' : '☐'} ${s.title}`).join('\n'));
  }
  if (appUrl) lines.push(`In der ToDo-App öffnen: ${appUrl}/#/?todo=${todo.id}`);

  let start, end;
  if (todo.time) {
    const e = addMinutes(todo.date, todo.time, eventMinutes);
    start = { dateTime: `${todo.date}T${todo.time}:00`, timeZone };
    end = { dateTime: `${e.date}T${e.time}:00`, timeZone };
  } else {
    start = { date: todo.date };
    end = { date: addMinutes(todo.date, '00:00', 24 * 60).date };
  }
  return {
    summary: `${todo.done ? '✓ ' : ''}${todo.title}`,
    description: lines.join('\n\n'),
    start,
    end,
    extendedProperties: { private: { todoAppId: String(todo.id) } },
  };
}

export function createGoogle(db, { clientId, clientSecret, publicUrl = null, timeZone = 'Europe/Berlin', fetchImpl = fetch } = {}) {
  const configured = !!(clientId && clientSecret);
  const states = new Map(); // state -> { expires, redirectUri }

  const q = {
    account: db.prepare('SELECT * FROM google_account WHERE id = 1'),
    todo: db.prepare('SELECT * FROM todos WHERE id = ?'),
    subtasks: db.prepare('SELECT title, done FROM subtasks WHERE todo_id = ? ORDER BY position, id'),
    synced: db.prepare(
      'UPDATE todos SET gcal_event_id = ?, gcal_calendar_id = ?, gcal_hash = ?, gcal_error = NULL WHERE id = ?'
    ),
    failed: db.prepare('UPDATE todos SET gcal_error = ? WHERE id = ?'),
    clearError: db.prepare('UPDATE todos SET gcal_error = NULL WHERE id = ? AND gcal_error IS NOT NULL'),
    toSync: db.prepare('SELECT id FROM todos WHERE gcal = 1 OR gcal_event_id IS NOT NULL'),
    trashAdd: db.prepare('INSERT OR IGNORE INTO gcal_trash (event_id, calendar_id) VALUES (?, ?)'),
    trashAll: db.prepare('SELECT * FROM gcal_trash'),
    trashDel: db.prepare('DELETE FROM gcal_trash WHERE event_id = ? AND calendar_id = ?'),
    accountError: db.prepare('UPDATE google_account SET last_error = ? WHERE id = 1'),
  };

  // ---------- Google HTTP ----------
  async function tokenRequest(params) {
    const res = await fetchImpl(TOKEN_URL, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ client_id: clientId, client_secret: clientSecret, ...params }).toString(),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new GoogleError(res.status, data.error_description || data.error || `Google: Fehler ${res.status}`, data.error);
    return data;
  }

  async function accessToken() {
    const a = q.account.get();
    if (!a) throw new GoogleError(0, 'Google Kalender ist nicht verbunden.', 'not_connected');
    if (a.access_token && a.access_expires_at > Date.now() + 60_000) return a.access_token;
    try {
      const t = await tokenRequest({ grant_type: 'refresh_token', refresh_token: a.refresh_token });
      db.prepare('UPDATE google_account SET access_token = ?, access_expires_at = ?, last_error = NULL WHERE id = 1').run(
        t.access_token,
        Date.now() + (t.expires_in || 3600) * 1000
      );
      return t.access_token;
    } catch (e) {
      if (e.code === 'invalid_grant') {
        q.accountError.run('Die Verbindung zu Google ist abgelaufen oder wurde widerrufen. Bitte neu verbinden.');
      }
      throw e;
    }
  }

  async function gapi(method, path, body, retried = false) {
    const token = await accessToken();
    const res = await fetchImpl(API + path, {
      method,
      headers: { Authorization: `Bearer ${token}`, ...(body ? { 'Content-Type': 'application/json' } : {}) },
      body: body ? JSON.stringify(body) : undefined,
    });
    const text = await res.text();
    let data = null;
    try {
      data = text ? JSON.parse(text) : null;
    } catch {
      /* not JSON */
    }
    if (res.status === 401 && !retried) {
      // access token no longer accepted: fetch a new one and try once more
      db.prepare('UPDATE google_account SET access_token = NULL WHERE id = 1').run();
      return gapi(method, path, body, true);
    }
    if (!res.ok) throw new GoogleError(res.status, data?.error?.message || `Google: Fehler ${res.status}`);
    return data;
  }

  const enc = encodeURIComponent;

  async function deleteEvent(calendarId, eventId) {
    try {
      await gapi('DELETE', `/calendars/${enc(calendarId)}/events/${enc(eventId)}`);
    } catch (e) {
      if (e.status === 404 || e.status === 410) return; // already gone
      throw e;
    }
  }

  // ---------- sync ----------
  async function syncTodo(id) {
    const a = q.account.get();
    if (!a || a.last_error) return;
    const t = q.todo.get(id);
    if (!t) return;
    const cal = a.calendar_id;

    if (!t.gcal || !t.date) {
      if (t.gcal_event_id) {
        try {
          await deleteEvent(t.gcal_calendar_id || cal, t.gcal_event_id);
          q.synced.run(null, null, null, id);
        } catch (e) {
          q.failed.run(e.message, id);
        }
      } else q.clearError.run(id);
      return;
    }

    const event = buildEvent(t, q.subtasks.all(id), { timeZone, eventMinutes: a.event_minutes, appUrl: a.app_url });
    const hash = sha256(JSON.stringify([cal, event]));
    if (t.gcal_event_id && t.gcal_calendar_id === cal && t.gcal_hash === hash && !t.gcal_error) return;

    try {
      let eventId = t.gcal_event_id;
      if (eventId && t.gcal_calendar_id && t.gcal_calendar_id !== cal) {
        await deleteEvent(t.gcal_calendar_id, eventId); // calendar changed in the settings: move
        eventId = null;
      }
      let saved = null;
      if (eventId) {
        try {
          saved = await gapi('PUT', `/calendars/${enc(cal)}/events/${enc(eventId)}`, event);
        } catch (e) {
          if (e.status !== 404 && e.status !== 410) throw e; // deleted in Google: create anew
        }
      }
      if (!saved) saved = await gapi('POST', `/calendars/${enc(cal)}/events`, event);
      if (!q.todo.get(id)) {
        await deleteEvent(cal, saved.id); // todo was deleted while we were creating the event
        return;
      }
      q.synced.run(saved.id, cal, hash, id);
    } catch (e) {
      if (q.todo.get(id)) q.failed.run(e.message, id);
    }
  }

  // All Google calls run one after the other, so two quick changes never create two events.
  let chain = Promise.resolve();
  const pending = new Set();
  const enqueue = (fn) => (chain = chain.then(fn).catch((e) => console.error('Google Kalender:', e.message)));

  function changed(id) {
    if (!configured || !q.account.get() || pending.has(id)) return chain;
    pending.add(id);
    return enqueue(() => {
      pending.delete(id);
      return syncTodo(id);
    });
  }

  function deleted(row) {
    if (!row?.gcal_event_id) return chain;
    const cal = row.gcal_calendar_id;
    q.trashAdd.run(row.gcal_event_id, cal);
    return emptyTrash();
  }

  function emptyTrash() {
    if (!configured || !q.account.get()) return chain;
    return enqueue(async () => {
      for (const r of q.trashAll.all()) {
        try {
          await deleteEvent(r.calendar_id, r.event_id);
          q.trashDel.run(r.event_id, r.calendar_id);
        } catch (e) {
          if (e.code === 'invalid_grant' || e.code === 'not_connected') return;
        }
      }
    });
  }

  function syncAll() {
    if (!configured || !q.account.get()) return chain;
    emptyTrash();
    for (const { id } of q.toSync.all()) changed(id);
    return chain;
  }

  let timer = null;
  function start() {
    if (!configured || timer) return;
    setTimeout(syncAll, 5_000).unref();
    timer = setInterval(syncAll, RESYNC_MS);
    timer.unref();
  }

  // ---------- settings / connect ----------
  function status(req) {
    const a = q.account.get();
    return {
      configured,
      redirect_uri: `${publicBaseUrl(req, publicUrl)}/api/google/callback`,
      connected: !!a,
      email: a?.email ?? null,
      calendar_id: a?.calendar_id ?? null,
      calendar_name: a?.calendar_name ?? null,
      event_minutes: a?.event_minutes ?? 60,
      error: a?.last_error ?? null,
      failed_todos: a ? db.prepare('SELECT COUNT(*) AS n FROM todos WHERE gcal_error IS NOT NULL').get().n : 0,
    };
  }

  const router = express.Router();
  const need = (req, res, next) => {
    if (!configured) return res.status(400).json({ error: 'GOOGLE_CLIENT_ID und GOOGLE_CLIENT_SECRET sind nicht gesetzt.' });
    next();
  };
  const settingsUrl = (result, msg) =>
    `/#/einstellungen?google=${result}${msg ? `&msg=${encodeURIComponent(String(msg).slice(0, 200))}` : ''}`;

  router.get('/', (req, res) => res.json(status(req)));

  router.get('/connect', need, (req, res) => {
    const now = Date.now();
    for (const [k, v] of states) if (v.expires < now) states.delete(k);
    const state = crypto.randomBytes(24).toString('base64url');
    const redirectUri = `${publicBaseUrl(req, publicUrl)}/api/google/callback`;
    states.set(state, { expires: now + STATE_TTL, redirectUri, appUrl: publicBaseUrl(req, publicUrl) });
    const url = new URL(AUTH_URL);
    url.search = new URLSearchParams({
      client_id: clientId,
      redirect_uri: redirectUri,
      response_type: 'code',
      scope: SCOPES.join(' '),
      access_type: 'offline',
      prompt: 'consent', // always hand out a refresh token
      include_granted_scopes: 'true',
      state,
    }).toString();
    res.redirect(url.toString());
  });

  router.get('/callback', need, async (req, res) => {
    const s = states.get(String(req.query.state || ''));
    states.delete(String(req.query.state || ''));
    if (!s || s.expires < Date.now()) return res.redirect(settingsUrl('error', 'Anmeldung abgelaufen, bitte noch einmal versuchen.'));
    if (req.query.error) return res.redirect(settingsUrl('error', req.query.error === 'access_denied' ? 'Abgebrochen.' : req.query.error));
    const granted = String(req.query.scope || '');
    if (granted && !granted.includes('calendar.events')) {
      return res.redirect(settingsUrl('error', 'Bitte bei Google den Zugriff auf Kalendertermine erlauben.'));
    }
    try {
      const t = await tokenRequest({ grant_type: 'authorization_code', code: String(req.query.code || ''), redirect_uri: s.redirectUri });
      if (!t.refresh_token) throw new Error('Google hat kein Refresh-Token geliefert.');
      const old = q.account.get();
      db.prepare(
        `INSERT INTO google_account (id, refresh_token, access_token, access_expires_at, app_url, calendar_id, calendar_name, event_minutes)
         VALUES (1, @refresh, @access, @exp, @app, @cal, @calName, @minutes)
         ON CONFLICT(id) DO UPDATE SET refresh_token = @refresh, access_token = @access, access_expires_at = @exp,
           app_url = @app, last_error = NULL, connected_at = datetime('now')`
      ).run({
        refresh: t.refresh_token,
        access: t.access_token,
        exp: Date.now() + (t.expires_in || 3600) * 1000,
        app: s.appUrl,
        cal: old?.calendar_id || 'primary',
        calName: old?.calendar_name || null,
        minutes: old?.event_minutes || 60,
      });
      try {
        const primary = await gapi('GET', '/users/me/calendarList/primary');
        db.prepare('UPDATE google_account SET email = ?, calendar_name = COALESCE(calendar_name, ?) WHERE id = 1').run(
          primary.id,
          primary.summary || primary.id
        );
      } catch {
        /* the email is only for display */
      }
      syncAll();
      res.redirect(settingsUrl('ok'));
    } catch (e) {
      res.redirect(settingsUrl('error', e.message));
    }
  });

  router.get('/calendars', need, async (req, res, next) => {
    try {
      const data = await gapi('GET', '/users/me/calendarList?minAccessRole=writer');
      res.json(
        (data.items || []).map((c) => ({ id: c.id, name: c.summaryOverride || c.summary || c.id, primary: !!c.primary }))
      );
    } catch (e) {
      next(Object.assign(new Error(e.message), { status: 502 }));
    }
  });

  router.patch('/', need, (req, res) => {
    const a = q.account.get();
    if (!a) return res.status(400).json({ error: 'Google Kalender ist nicht verbunden.' });
    const b = req.body || {};
    if ('calendar_id' in b) {
      if (typeof b.calendar_id !== 'string' || !b.calendar_id || b.calendar_id.length > 300) {
        return res.status(400).json({ error: 'Kalender ist ungültig.' });
      }
      const name = typeof b.calendar_name === 'string' ? b.calendar_name.slice(0, 300) : b.calendar_id;
      db.prepare('UPDATE google_account SET calendar_id = ?, calendar_name = ? WHERE id = 1').run(b.calendar_id, name);
    }
    if ('event_minutes' in b) {
      const n = Number(b.event_minutes);
      if (!Number.isInteger(n) || n < 5 || n > 24 * 60) return res.status(400).json({ error: 'Dauer ist ungültig.' });
      db.prepare('UPDATE google_account SET event_minutes = ? WHERE id = 1').run(n);
    }
    syncAll();
    res.json(status(req));
  });

  router.post('/sync', need, async (req, res) => {
    await syncAll();
    res.json(status(req));
  });

  router.delete('/', async (req, res) => {
    const a = q.account.get();
    if (a) {
      db.prepare('DELETE FROM google_account WHERE id = 1').run();
      // Events already in the calendar stay there. Revoke the token at Google, best effort.
      fetchImpl(`${REVOKE_URL}?token=${encodeURIComponent(a.refresh_token)}`, { method: 'POST' }).catch(() => {});
    }
    res.json(status(req));
  });

  return { configured, router, changed, deleted, syncAll, start, idle: () => chain };
}
