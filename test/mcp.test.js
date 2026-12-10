import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createApp } from '../server/app.js';
import { htmlToMarkdown, markdownToHtml } from '../server/notes.js';

let server, base, token, refresh, clientId;
const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'todo-mcp-'));
const PUBLIC = 'https://todo.example.de:4443';
const REDIRECT = 'https://claude.ai/api/mcp/auth_callback';
const verifier = crypto.randomBytes(40).toString('base64url');
const challenge = crypto.createHash('sha256').update(verifier).digest('base64url');

before(async () => {
  const app = createApp({ dataDir, username: 'alex', password: 'geheim-1234', publicUrl: PUBLIC });
  await new Promise((r) => (server = app.listen(0, r)));
  base = `http://127.0.0.1:${server.address().port}`;
});
after(() => {
  server.close();
  fs.rmSync(dataDir, { recursive: true, force: true });
});

async function rpc(method, params, id = 1, auth = token) {
  const res = await fetch(base + '/mcp', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Accept: 'application/json, text/event-stream',
      ...(auth ? { Authorization: `Bearer ${auth}` } : {}),
    },
    body: JSON.stringify({ jsonrpc: '2.0', id, method, params }),
  });
  return { status: res.status, headers: res.headers, body: await res.json() };
}
const call = async (name, args) => {
  const r = await rpc('tools/call', { name, arguments: args });
  const c = r.body.result;
  return { isError: !!c.isError, data: c.isError ? c.content[0].text : JSON.parse(c.content[0].text) };
};

test('unauthenticated MCP request gets 401 with resource metadata pointer', async () => {
  const r = await rpc('tools/list', {}, 1, null);
  assert.equal(r.status, 401);
  assert.match(r.headers.get('www-authenticate'), /resource_metadata="https:\/\/todo\.example\.de:4443\/\.well-known\/oauth-protected-resource\/mcp"/);
  const meta = await (await fetch(base + '/.well-known/oauth-protected-resource/mcp')).json();
  assert.equal(meta.resource, `${PUBLIC}/mcp`);
  assert.deepEqual(meta.authorization_servers, [PUBLIC]);
  const as = await (await fetch(base + '/.well-known/oauth-authorization-server')).json();
  assert.equal(as.issuer, PUBLIC);
  assert.deepEqual(as.code_challenge_methods_supported, ['S256']);
});

test('registration only accepts Claude redirect URIs', async () => {
  const badReg = await fetch(base + '/oauth/register', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ redirect_uris: ['https://evil.example/cb'] }),
  });
  assert.equal(badReg.status, 400);
  const reg = await fetch(base + '/oauth/register', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ redirect_uris: [REDIRECT], client_name: 'Claude', token_endpoint_auth_method: 'none' }),
  });
  assert.equal(reg.status, 201);
  clientId = (await reg.json()).client_id;
});

test('authorization code flow with PKCE, login on the consent page', async () => {
  const qs = new URLSearchParams({
    response_type: 'code',
    client_id: clientId,
    redirect_uri: REDIRECT,
    code_challenge: challenge,
    code_challenge_method: 'S256',
    state: 'xyz',
    resource: `${PUBLIC}/mcp`,
  });
  const page = await (await fetch(`${base}/oauth/authorize?${qs}`)).text();
  const rid = page.match(/name="rid" value="([^"]+)"/)[1];
  assert.match(page, /claude\.ai/);

  const post = (body) =>
    fetch(base + '/oauth/authorize', {
      method: 'POST',
      redirect: 'manual',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams(body),
    });
  const wrong = await post({ rid, action: 'allow', username: 'alex', password: 'falsch' });
  assert.equal(wrong.status, 401);
  const ok = await post({ rid, action: 'allow', username: 'alex', password: 'geheim-1234' });
  assert.equal(ok.status, 302);
  const loc = new URL(ok.headers.get('location'));
  assert.equal(loc.origin + loc.pathname, REDIRECT);
  assert.equal(loc.searchParams.get('state'), 'xyz');
  assert.equal(loc.searchParams.get('iss'), PUBLIC);
  const code = loc.searchParams.get('code');

  const tokenReq = (body) =>
    fetch(base + '/oauth/token', {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams(body),
    });
  const badPkce = await tokenReq({ grant_type: 'authorization_code', code, client_id: clientId, redirect_uri: REDIRECT, code_verifier: 'x'.repeat(43) });
  assert.equal(badPkce.status, 400);
  // the code was used up by the failed attempt; run the flow again would be needed, so check that:
  const again = await tokenReq({ grant_type: 'authorization_code', code, client_id: clientId, redirect_uri: REDIRECT, code_verifier: verifier });
  assert.equal((await again.json()).error, 'invalid_grant');

  // fresh code
  const page2 = await (await fetch(`${base}/oauth/authorize?${qs}`)).text();
  const rid2 = page2.match(/name="rid" value="([^"]+)"/)[1];
  const ok2 = await post({ rid: rid2, action: 'allow', username: 'alex', password: 'geheim-1234' });
  const code2 = new URL(ok2.headers.get('location')).searchParams.get('code');
  const tok = await (await tokenReq({ grant_type: 'authorization_code', code: code2, client_id: clientId, redirect_uri: REDIRECT, code_verifier: verifier })).json();
  assert.equal(tok.token_type, 'Bearer');
  token = tok.access_token;
  refresh = tok.refresh_token;

  const rotated = await (await tokenReq({ grant_type: 'refresh_token', refresh_token: refresh, client_id: clientId })).json();
  assert.ok(rotated.access_token && rotated.refresh_token !== refresh);
  const reused = await tokenReq({ grant_type: 'refresh_token', refresh_token: refresh, client_id: clientId });
  assert.equal((await reused.json()).error, 'invalid_grant');
  token = rotated.access_token;
});

test('MCP tools work end to end', async () => {
  const init = await rpc('initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'test', version: '1' } });
  assert.equal(init.status, 200);
  const tools = (await rpc('tools/list', {})).body.result.tools.map((t) => t.name);
  for (const n of ['list_todos', 'get_todo', 'create_todo', 'update_todo', 'add_subtasks', 'list_customers']) assert.ok(tools.includes(n), n);

  const c = (await call('create_customer', { name: 'Müller GmbH' })).data;
  const t = (
    await call('create_todo', {
      title: 'Angebot schreiben',
      date: '2026-12-10',
      time: '09:30',
      customer_id: c.id,
      work_minutes: 45,
      notes: '## Punkte\n- **Preise** prüfen\n- [ ] PDF',
      subtasks: ['Entwurf', 'Versand'],
    })
  ).data;
  assert.equal(t.customer, 'Müller GmbH');
  assert.equal(t.subtasks.length, 2);
  assert.match(t.notes, /\*\*Preise\*\*/);

  const blocked = await call('update_todo', { id: t.id, done: true });
  assert.ok(blocked.isError);
  for (const s of t.subtasks) await call('update_subtask', { id: s.id, done: true });
  const done = (await call('update_todo', { id: t.id, done: true, add_work_minutes: 15, append_notes: 'Erledigt.' })).data;
  assert.equal(done.done, true);
  assert.equal(done.work_minutes, 60);
  assert.match(done.notes, /Erledigt\./);

  const list = (await call('list_todos', { from: '2026-12-01', to: '2026-12-31', status: 'all' })).data;
  assert.equal(list.count, 1);
  const moved = (await call('update_todo', { id: t.id, date: null })).data;
  assert.equal(moved.date, null);
  assert.equal(moved.time, null);
});

test('CIMD client: metadata document fetched from claude.ai', async () => {
  const CIMD = 'https://claude.ai/oauth/mcp-oauth-client-metadata';
  const realFetch = globalThis.fetch;
  globalThis.fetch = async (url, init) => {
    if (String(url) === CIMD) {
      return new Response(JSON.stringify({ client_id: CIMD, client_name: 'Claude', redirect_uris: [REDIRECT], token_endpoint_auth_method: 'none' }), {
        headers: { 'Content-Type': 'application/json' },
      });
    }
    return realFetch(url, init);
  };
  try {
    const as = await (await fetch(base + '/.well-known/oauth-authorization-server')).json();
    assert.equal(as.client_id_metadata_document_supported, true);
    const qs = new URLSearchParams({
      response_type: 'code', client_id: CIMD, redirect_uri: REDIRECT, code_challenge: challenge, code_challenge_method: 'S256', state: 's',
    });
    const page = await (await fetch(`${base}/oauth/authorize?${qs}`)).text();
    const rid = page.match(/name="rid" value="([^"]+)"/)[1];
    const ok = await fetch(base + '/oauth/authorize', {
      method: 'POST', redirect: 'manual',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ rid, action: 'allow', username: 'alex', password: 'geheim-1234' }),
    });
    const code = new URL(ok.headers.get('location')).searchParams.get('code');
    const tok = await (
      await fetch(base + '/oauth/token', {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({ grant_type: 'authorization_code', code, client_id: CIMD, redirect_uri: REDIRECT, code_verifier: verifier }),
      })
    ).json();
    assert.ok(tok.access_token);
    // foreign hosts are never fetched
    const evil = await fetch(`${base}/oauth/authorize?${new URLSearchParams({ ...Object.fromEntries(qs), client_id: 'https://evil.example/meta' })}`);
    assert.equal(evil.status, 400);
  } finally {
    globalThis.fetch = realFetch;
  }
});

test('notes conversion keeps structure', () => {
  const html = markdownToHtml('# Titel\nText mit [Link](https://x.de) & <tag>\n1. eins\n2. zwei');
  assert.match(html, /<h2>Titel<\/h2>/);
  assert.match(html, /&lt;tag&gt;/);
  assert.match(html, /<ol>/);
  assert.match(htmlToMarkdown(html), /1\. eins\n2\. zwei/);
});

test('notes conversion keeps fenced code blocks and inline code', () => {
  const md = [
    'Start mit `docker compose up -d` und **fett**.',
    '',
    '### Beispiel docker-compose.yml',
    '',
    '```yaml',
    'services:',
    '  app:',
    '    environment:',
    '      - DB_PASS=<geheim> & *nicht* fett',
    '',
    '    volumes:',
    '      - ./data:/config',
    '```',
    '',
    '- Punkt `a*b*c`',
  ].join('\n');
  const html = markdownToHtml(md);
  assert.match(html, /<h3>Beispiel docker-compose\.yml<\/h3><pre><code class="language-yaml">services:\n  app:\n/);
  assert.match(html, /- DB_PASS=&lt;geheim&gt; &amp; \*nicht\* fett\n\n    volumes:/);
  assert.match(html, /<code>docker compose up -d<\/code>/);
  assert.equal(htmlToMarkdown(html), md);
  // HTML as the Tiptap editor stores it
  assert.equal(
    htmlToMarkdown('<p>a</p><pre><code class="language-js">if (x &lt; 1) {\n  y();\n}</code></pre><p>b <code>z</code></p>'),
    'a\n\n```js\nif (x < 1) {\n  y();\n}\n```\n\nb `z`',
  );
});
