import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createApp } from '../server/app.js';

let server, base, cookie = '';
const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'todo-test-'));

async function call(method, url, body, { raw = false, headers = {} } = {}) {
  const init = { method, headers: { 'X-Requested-With': 'todo-app', cookie, ...headers } };
  if (body instanceof FormData) init.body = body;
  else if (body !== undefined) {
    init.body = JSON.stringify(body);
    init.headers['Content-Type'] = 'application/json';
  }
  const res = await fetch(base + url, init);
  const set = res.headers.get('set-cookie');
  if (set) cookie = set.split(';')[0];
  if (raw) return res;
  const text = await res.text();
  return { status: res.status, body: text ? JSON.parse(text) : null };
}

before(async () => {
  const app = createApp({ dataDir, username: 'alex', password: 'geheim-1234' });
  await new Promise((r) => (server = app.listen(0, r)));
  base = `http://127.0.0.1:${server.address().port}`;
});
after(() => {
  server.close();
  fs.rmSync(dataDir, { recursive: true, force: true });
});

test('login is required and checks credentials', async () => {
  assert.equal((await call('GET', '/api/customers')).status, 401);
  assert.equal((await call('POST', '/api/login', { username: 'alex', password: 'falsch' })).status, 401);
  const ok = await call('POST', '/api/login', { username: 'alex', password: 'geheim-1234' });
  assert.equal(ok.status, 200);
  assert.equal((await call('GET', '/api/session')).body.authenticated, true);
});

test('write requests without the app header are refused', async () => {
  const res = await fetch(base + '/api/customers', {
    method: 'POST',
    headers: { cookie, 'Content-Type': 'application/json' },
    body: JSON.stringify({ name: 'X' }),
  });
  assert.equal(res.status, 403);
});

test('todo lifecycle with subtasks, customer and board', async () => {
  const c = await call('POST', '/api/customers', { name: 'Müller GmbH', color: '#ff0000' });
  assert.equal(c.status, 201);
  const t = await call('POST', '/api/todos', { title: 'Angebot schreiben', date: '2026-12-10', time: '09:30' });
  assert.equal(t.status, 201);
  const tid = t.body.id;

  let r = await call('PATCH', `/api/todos/${tid}`, { customer_id: c.body.id, work_minutes: 90, notes: '<p>Hallo</p>' });
  assert.equal(r.body.customer_id, c.body.id);
  assert.equal(r.body.work_minutes, 90);

  r = await call('POST', `/api/todos/${tid}/subtasks`, { title: 'Preise klären' });
  const sid = r.body.subtasks[0].id;
  assert.equal((await call('PATCH', `/api/todos/${tid}`, { done: true })).status, 409);
  await call('PATCH', `/api/subtasks/${sid}`, { done: true });
  r = await call('PATCH', `/api/todos/${tid}`, { done: true });
  assert.equal(r.body.done, 1);
  // unticking a subtask reopens the main todo
  r = await call('PATCH', `/api/subtasks/${sid}`, { done: false });
  assert.equal(r.body.done, 0);

  const board = await call('GET', '/api/board?from=2026-12-09&to=2026-12-15&today=2026-12-09');
  assert.equal(board.body.length, 1);
  assert.equal(board.body[0].subtask_count, 1);

  const cust = await call('GET', `/api/customers/${c.body.id}`);
  assert.equal(cust.body.todos.length, 1);
  const list = await call('GET', '/api/customers');
  assert.equal(list.body[0].total_minutes, 90);
});

test('column order moves todos between days', async () => {
  const a = (await call('POST', '/api/todos', { title: 'A', date: '2026-12-11' })).body;
  const b = (await call('POST', '/api/todos', { title: 'B', date: '2026-12-12', time: '10:00' })).body;
  await call('PUT', '/api/columns/2026-12-11/order', { ids: [b.id, a.id] });
  const moved = (await call('GET', `/api/todos/${b.id}`)).body;
  assert.equal(moved.date, '2026-12-11');
  assert.equal(moved.time, '10:00');
  assert.equal(moved.position, 0);
  await call('PUT', '/api/columns/backlog/order', { ids: [b.id] });
  const backlog = (await call('GET', `/api/todos/${b.id}`)).body;
  assert.equal(backlog.date, null);
  assert.equal(backlog.time, null);
});

test('attachments upload, download and delete', async () => {
  const t = (await call('POST', '/api/todos', { title: 'Mit Datei' })).body;
  const fd = new FormData();
  fd.append('files', new Blob(['hallo welt'], { type: 'text/plain' }), 'notiz äöü.txt');
  const up = await call('POST', `/api/todos/${t.id}/attachments`, fd);
  assert.equal(up.status, 201);
  const att = up.body.attachments[0];
  assert.equal(att.filename, 'notiz äöü.txt');
  const dl = await call('GET', `/api/attachments/${att.id}`, undefined, { raw: true });
  assert.equal(await dl.text(), 'hallo welt');
  assert.match(dl.headers.get('content-disposition'), /^attachment/);
  const del = await call('DELETE', `/api/attachments/${att.id}`);
  assert.equal(del.body.attachments.length, 0);
  assert.equal(fs.readdirSync(path.join(dataDir, 'attachments')).length, 0);
});

test('logout ends the session', async () => {
  await call('POST', '/api/logout');
  assert.equal((await call('GET', '/api/customers')).status, 401);
});
