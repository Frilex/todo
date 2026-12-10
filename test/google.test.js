import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createApp } from '../server/app.js';
import { addMinutes, buildEvent } from '../server/google.js';

// A fake Google: token endpoint, calendar list and events, all in memory.
const events = new Map(); // `${calendar}/${id}` -> event
let nextId = 1;
const calls = [];
let refreshFails = false;

function json(status, body) {
  return new Response(body === null ? null : JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
}

async function fakeFetch(url, init = {}) {
  const u = new URL(url);
  const method = init.method || 'GET';
  calls.push(`${method} ${u.pathname}`);
  if (u.href.startsWith('https://oauth2.googleapis.com/token')) {
    const p = new URLSearchParams(init.body);
    if (p.get('grant_type') === 'authorization_code') {
      if (p.get('code') !== 'good-code') return json(400, { error: 'invalid_grant' });
      return json(200, { access_token: 'acc-1', refresh_token: 'ref-1', expires_in: 3600 });
    }
    if (refreshFails) return json(400, { error: 'invalid_grant', error_description: 'Token has been expired or revoked.' });
    return json(200, { access_token: 'acc-2', expires_in: 3600 });
  }
  if (u.href.startsWith('https://oauth2.googleapis.com/revoke')) return json(200, {});
  assert.match(init.headers?.Authorization || '', /^Bearer acc-/);
  const m = u.pathname.match(/^\/calendar\/v3\/(.*)$/);
  const p = m[1];
  if (p === 'users/me/calendarList/primary') return json(200, { id: 'alex@example.com', summary: 'alex@example.com', primary: true });
  if (p === 'users/me/calendarList') {
    return json(200, { items: [{ id: 'alex@example.com', summary: 'alex@example.com', primary: true }, { id: 'arbeit@group', summary: 'Arbeit' }] });
  }
  let r = p.match(/^calendars\/([^/]+)\/events$/);
  if (r && method === 'POST') {
    const id = `ev${nextId++}`;
    const ev = { ...JSON.parse(init.body), id };
    events.set(`${decodeURIComponent(r[1])}/${id}`, ev);
    return json(200, ev);
  }
  r = p.match(/^calendars\/([^/]+)\/events\/([^/]+)$/);
  if (r) {
    const key = `${decodeURIComponent(r[1])}/${decodeURIComponent(r[2])}`;
    if (!events.has(key)) return json(404, { error: { message: 'Not Found' } });
    if (method === 'PUT') {
      const ev = { ...JSON.parse(init.body), id: decodeURIComponent(r[2]) };
      events.set(key, ev);
      return json(200, ev);
    }
    if (method === 'DELETE') {
      events.delete(key);
      return new Response(null, { status: 204 });
    }
  }
  return json(404, { error: { message: `unexpected ${method} ${p}` } });
}

let server, base, app, cookie = '';
const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'todo-gcal-'));

async function call(method, url, body, { redirect = 'follow' } = {}) {
  const init = { method, redirect, headers: { 'X-Requested-With': 'todo-app', cookie } };
  if (body !== undefined) {
    init.body = JSON.stringify(body);
    init.headers['Content-Type'] = 'application/json';
  }
  const res = await fetch(base + url, init);
  const set = res.headers.get('set-cookie');
  if (set) cookie = set.split(';')[0];
  if (redirect === 'manual') return res;
  const text = await res.text();
  return { status: res.status, body: text ? JSON.parse(text) : null };
}
const idle = () => app.locals.google.idle();
const onlyEvent = () => {
  assert.equal(events.size, 1);
  return [...events.values()][0];
};

before(async () => {
  app = createApp({
    dataDir,
    username: 'alex',
    password: 'geheim-1234',
    publicUrl: 'https://todo.example.de',
    google: { clientId: 'cid', clientSecret: 'secret', fetchImpl: fakeFetch },
  });
  await new Promise((r) => (server = app.listen(0, r)));
  base = `http://127.0.0.1:${server.address().port}`;
  await call('POST', '/api/login', { username: 'alex', password: 'geheim-1234' });
});
after(() => {
  server.close();
  fs.rmSync(dataDir, { recursive: true, force: true });
});

test('event times: timed, across midnight, all-day', () => {
  assert.deepEqual(addMinutes('2026-12-31', '23:30', 60), { date: '2027-01-01', time: '00:30' });
  const timed = buildEvent({ id: 3, title: 'Termin', date: '2026-12-10', time: '09:30', notes: '<p>Hallo <b>Welt</b></p>', done: 0 }, [
    { title: 'Angebot', done: 1 },
    { title: 'Rechnung', done: 0 },
  ], { timeZone: 'Europe/Berlin', eventMinutes: 90, appUrl: 'https://todo.example.de' });
  assert.deepEqual(timed.start, { dateTime: '2026-12-10T09:30:00', timeZone: 'Europe/Berlin' });
  assert.deepEqual(timed.end, { dateTime: '2026-12-10T11:00:00', timeZone: 'Europe/Berlin' });
  assert.match(timed.description, /Hallo \*\*Welt\*\*/);
  assert.match(timed.description, /☑ Angebot\n☐ Rechnung/);
  assert.match(timed.description, /https:\/\/todo\.example\.de\/#\/\?todo=3/);
  const allDay = buildEvent({ id: 4, title: 'X', date: '2026-02-28', time: null, notes: '', done: 1 }, [], { timeZone: 'Europe/Berlin' });
  assert.deepEqual(allDay.start, { date: '2026-02-28' });
  assert.deepEqual(allDay.end, { date: '2026-03-01' });
  assert.equal(allDay.summary, '✓ X');
});

test('status before connecting shows the redirect address', async () => {
  const s = (await call('GET', '/api/google')).body;
  assert.equal(s.configured, true);
  assert.equal(s.connected, false);
  assert.equal(s.redirect_uri, 'https://todo.example.de/api/google/callback');
});

test('todos marked before connecting are copied once connected', async () => {
  const t = (await call('POST', '/api/todos', { title: 'Früh markiert', date: '2026-12-20', gcal: true })).body;
  await idle();
  assert.equal(events.size, 0);
  assert.equal(t.gcal, 1);

  const res = await call('GET', '/api/google/connect', undefined, { redirect: 'manual' });
  assert.equal(res.status, 302);
  const auth = new URL(res.headers.get('location'));
  assert.equal(auth.origin + auth.pathname, 'https://accounts.google.com/o/oauth2/v2/auth');
  assert.equal(auth.searchParams.get('redirect_uri'), 'https://todo.example.de/api/google/callback');
  assert.equal(auth.searchParams.get('access_type'), 'offline');
  const state = auth.searchParams.get('state');

  const bad = await call('GET', `/api/google/callback?state=falsch&code=good-code`, undefined, { redirect: 'manual' });
  assert.match(bad.headers.get('location'), /google=error/);

  const cb = await call('GET', `/api/google/callback?state=${state}&code=good-code&scope=x/auth/calendar.events`, undefined, {
    redirect: 'manual',
  });
  assert.equal(cb.headers.get('location'), '/#/einstellungen?google=ok');
  await idle();
  const s = (await call('GET', '/api/google')).body;
  assert.equal(s.connected, true);
  assert.equal(s.email, 'alex@example.com');
  const ev = onlyEvent();
  assert.equal(ev.summary, 'Früh markiert');
  assert.deepEqual(ev.start, { date: '2026-12-20' });
  await call('DELETE', `/api/todos/${t.id}`);
  await idle();
  assert.equal(events.size, 0);
});

test('create, update, move, untick and delete keep the event in step', async () => {
  const t = (await call('POST', '/api/todos', { title: 'Kundentermin', date: '2026-12-11', time: '14:00' })).body;
  await call('PATCH', `/api/todos/${t.id}`, { gcal: true });
  await idle();
  let ev = onlyEvent();
  assert.equal(ev.start.dateTime, '2026-12-11T14:00:00');
  assert.equal(ev.end.dateTime, '2026-12-11T15:00:00');
  const firstId = ev.id;
  const detail = (await call('GET', `/api/todos/${t.id}`)).body;
  assert.equal(detail.gcal_event_id, firstId);
  assert.equal(detail.gcal_error, null);

  // nothing changed: no new request to Google
  const before = calls.length;
  await call('PATCH', `/api/todos/${t.id}`, { title: 'Kundentermin' });
  await idle();
  assert.equal(calls.length, before);

  await call('PATCH', `/api/todos/${t.id}`, { title: 'Kundentermin Müller', time: null });
  await call('POST', `/api/todos/${t.id}/subtasks`, { title: 'Unterlagen' });
  await idle();
  ev = onlyEvent();
  assert.equal(ev.id, firstId);
  assert.equal(ev.summary, 'Kundentermin Müller');
  assert.deepEqual(ev.start, { date: '2026-12-11' });
  assert.match(ev.description, /☐ Unterlagen/);

  // drag & drop to another day
  await call('PUT', '/api/columns/2026-12-12/order', { ids: [t.id] });
  await idle();
  assert.deepEqual(onlyEvent().start, { date: '2026-12-12' });

  // event deleted by hand in Google: recreated on the next change
  events.clear();
  await call('PATCH', `/api/todos/${t.id}`, { time: '08:00' });
  await idle();
  assert.notEqual(onlyEvent().id, firstId);

  // no date: event removed, flag kept
  await call('PATCH', `/api/todos/${t.id}`, { date: null });
  await idle();
  assert.equal(events.size, 0);
  assert.equal((await call('GET', `/api/todos/${t.id}`)).body.gcal, 1);
  await call('PATCH', `/api/todos/${t.id}`, { date: '2026-12-13' });
  await idle();
  assert.equal(events.size, 1);

  // untick: removed
  await call('PATCH', `/api/todos/${t.id}`, { gcal: false });
  await idle();
  assert.equal(events.size, 0);

  // delete: removed
  await call('PATCH', `/api/todos/${t.id}`, { gcal: true });
  await idle();
  assert.equal(events.size, 1);
  await call('DELETE', `/api/todos/${t.id}`);
  await idle();
  assert.equal(events.size, 0);
});

test('choosing another calendar moves the events', async () => {
  const t = (await call('POST', '/api/todos', { title: 'Umziehen', date: '2026-12-14', gcal: true })).body;
  await idle();
  assert.ok([...events.keys()][0].startsWith('primary/'));
  const cals = (await call('GET', '/api/google/calendars')).body;
  assert.equal(cals.length, 2);
  await call('PATCH', '/api/google', { calendar_id: 'arbeit@group', calendar_name: 'Arbeit', event_minutes: 30 });
  await idle();
  assert.equal(events.size, 1);
  assert.ok([...events.keys()][0].startsWith('arbeit@group/'));
  await call('DELETE', `/api/todos/${t.id}`);
  await idle();
  assert.equal(events.size, 0);
});

test('an expired Google login is reported and stops syncing', async () => {
  // force a token refresh
  app.locals.db.prepare('UPDATE google_account SET access_expires_at = 0').run();
  refreshFails = true;
  const t = (await call('POST', '/api/todos', { title: 'Abgelaufen', date: '2026-12-15', gcal: true })).body;
  await idle();
  assert.equal(events.size, 0);
  const s = (await call('GET', '/api/google')).body;
  assert.match(s.error, /neu verbinden/);
  assert.match((await call('GET', `/api/todos/${t.id}`)).body.gcal_error, /expired or revoked/);
  refreshFails = false;
});

test('disconnecting keeps the todos and revokes the token', async () => {
  const s = (await call('DELETE', '/api/google')).body;
  assert.equal(s.connected, false);
  assert.ok(calls.some((c) => c === 'POST /revoke'));
});
