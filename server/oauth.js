import crypto from 'node:crypto';
import express from 'express';

// A small OAuth 2.1 authorization server for exactly one user, so that Claude can be added
// as a custom connector. Supports what Claude's connector client uses:
// protected resource metadata (RFC 9728), authorization server metadata (RFC 8414),
// dynamic client registration (RFC 7591), authorization code + PKCE S256, rotating refresh tokens.

const SCOPE = 'todos';
const CODE_TTL = 5 * 60 * 1000;
const ACCESS_TTL = 60 * 60 * 1000;
const REFRESH_TTL = 90 * 864e5;
const PENDING_TTL = 15 * 60 * 1000;
const MAX_CLIENTS = 50;
// Client ID Metadata Documents (CIMD) are only fetched from Anthropic's own hosts.
const CIMD_HOSTS = new Set(['claude.ai', 'claude.com']);
const CIMD_MAX_AGE = 24 * 60 * 60 * 1000;

// Redirect targets Claude uses: the hosted apps, and loopback for Claude Code (any port).
const HOSTED_REDIRECTS = new Set(['https://claude.ai/api/mcp/auth_callback', 'https://claude.com/api/mcp/auth_callback']);

const sha256 = (s) => crypto.createHash('sha256').update(s).digest('hex');
const b64url = (buf) => buf.toString('base64url');
const random = () => b64url(crypto.randomBytes(32));

function parseLoopback(uri) {
  try {
    const u = new URL(uri);
    if (u.protocol !== 'http:' || !['localhost', '127.0.0.1', '[::1]'].includes(u.hostname)) return null;
    return u;
  } catch {
    return null;
  }
}
const allowedRedirect = (uri) => HOSTED_REDIRECTS.has(uri) || !!parseLoopback(uri);

// Loopback redirects match without the port (RFC 8252 section 7.3).
function redirectMatches(registered, requested) {
  if (registered.includes(requested)) return true;
  const r = parseLoopback(requested);
  if (!r) return false;
  return registered.some((x) => {
    const l = parseLoopback(x);
    return l && l.hostname === r.hostname && l.pathname === r.pathname;
  });
}

const esc = (s) =>
  String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);

export function publicBaseUrl(req, configured) {
  if (configured) return configured.replace(/\/+$/, '');
  const proto = req.protocol;
  let host = req.get('x-forwarded-host') || req.get('host') || 'localhost';
  host = host.split(',')[0].trim();
  const port = req.get('x-forwarded-port');
  if (port && !/:\d+$/.test(host) && !((proto === 'https' && port === '443') || (proto === 'http' && port === '80'))) {
    host += `:${port}`;
  }
  return `${proto}://${host}`;
}

export function createOAuth(db, auth, { publicUrl } = {}) {
  const pending = new Map(); // request id -> validated authorize params
  const base = (req) => publicBaseUrl(req, publicUrl);
  const q = {
    client: db.prepare('SELECT * FROM oauth_clients WHERE client_id = ?'),
    insertClient: db.prepare('INSERT INTO oauth_clients (client_id, client_name, redirect_uris) VALUES (?, ?, ?)'),
    countClients: db.prepare('SELECT COUNT(*) AS n FROM oauth_clients'),
    dropOldClient: db.prepare(`DELETE FROM oauth_clients WHERE client_id = (
      SELECT client_id FROM oauth_clients c
      WHERE NOT EXISTS (SELECT 1 FROM oauth_tokens t WHERE t.client_id = c.client_id)
      ORDER BY created_at LIMIT 1)`),
    touchClient: db.prepare("UPDATE oauth_clients SET last_used_at = datetime('now') WHERE client_id = ?"),
    insertCode: db.prepare(
      'INSERT INTO oauth_codes (code_hash, client_id, redirect_uri, code_challenge, scope, expires_at) VALUES (?, ?, ?, ?, ?, ?)'
    ),
    takeCode: db.prepare('DELETE FROM oauth_codes WHERE code_hash = ? RETURNING *'),
    insertToken: db.prepare('INSERT INTO oauth_tokens (token_hash, kind, client_id, scope, expires_at) VALUES (?, ?, ?, ?, ?)'),
    token: db.prepare('SELECT * FROM oauth_tokens WHERE token_hash = ? AND kind = ?'),
    takeRefresh: db.prepare("DELETE FROM oauth_tokens WHERE token_hash = ? AND kind = 'refresh' RETURNING *"),
    purge: db.prepare('DELETE FROM oauth_tokens WHERE expires_at < ?'),
    purgeCodes: db.prepare('DELETE FROM oauth_codes WHERE expires_at < ?'),
    connected: db.prepare(`
      SELECT c.client_id, c.client_name, c.created_at, c.last_used_at,
        MAX(t.expires_at) AS expires_at
      FROM oauth_clients c JOIN oauth_tokens t ON t.client_id = c.client_id AND t.kind = 'refresh'
      GROUP BY c.client_id ORDER BY c.last_used_at DESC, c.created_at DESC`),
    deleteClient: db.prepare('DELETE FROM oauth_clients WHERE client_id = ?'),
    upsertClient: db.prepare(`INSERT INTO oauth_clients (client_id, client_name, redirect_uris, created_at)
      VALUES (@id, @name, @uris, datetime('now'))
      ON CONFLICT(client_id) DO UPDATE SET client_name = @name, redirect_uris = @uris, created_at = datetime('now')`),
    deleteAllClients: db.prepare('DELETE FROM oauth_clients'),
  };

  const isCimdId = (id) => {
    try {
      const u = new URL(id);
      return u.protocol === 'https:' && CIMD_HOSTS.has(u.hostname) && u.pathname !== '/';
    } catch {
      return false;
    }
  };

  // Looks up a client: registered via DCR, or (CIMD) the client_id is the URL of its metadata document.
  async function resolveClient(clientId) {
    if (typeof clientId !== 'string' || !clientId) return null;
    const row = q.client.get(clientId);
    if (!isCimdId(clientId)) return row || null;
    if (row && Date.now() - Date.parse(row.created_at.replace(' ', 'T') + 'Z') < CIMD_MAX_AGE) return row;
    try {
      const res = await fetch(clientId, { headers: { Accept: 'application/json' }, redirect: 'error', signal: AbortSignal.timeout(5000) });
      const text = res.ok ? await res.text() : '';
      if (!text || text.length > 65536) throw new Error(`HTTP ${res.status}`);
      const doc = JSON.parse(text);
      const uris = Array.isArray(doc.redirect_uris) ? doc.redirect_uris.filter((u) => typeof u === 'string' && allowedRedirect(u)) : [];
      if (doc.client_id !== clientId || !uris.length) throw new Error('ungültiges Client-Dokument');
      const name = typeof doc.client_name === 'string' ? doc.client_name.slice(0, 100) : 'Claude';
      q.upsertClient.run({ id: clientId, name, uris: JSON.stringify(uris) });
      return q.client.get(clientId);
    } catch (e) {
      console.warn('CIMD-Abruf fehlgeschlagen', clientId, e.message);
      return row || null; // keep working with the last known document
    }
  }

  function issueTokens(clientId, scope) {
    const now = Date.now();
    q.purge.run(now);
    const access = random();
    const refresh = random();
    q.insertToken.run(sha256(access), 'access', clientId, scope, now + ACCESS_TTL);
    q.insertToken.run(sha256(refresh), 'refresh', clientId, scope, now + REFRESH_TTL);
    q.touchClient.run(clientId);
    return { access_token: access, token_type: 'Bearer', expires_in: ACCESS_TTL / 1000, refresh_token: refresh, scope };
  }

  const router = express.Router();

  // ---------- discovery ----------
  const resourceMetadata = (req, res) => {
    const b = base(req);
    res.json({
      resource: `${b}/mcp`,
      authorization_servers: [b],
      scopes_supported: [SCOPE],
      bearer_methods_supported: ['header'],
      resource_name: 'ToDo',
    });
  };
  router.get('/.well-known/oauth-protected-resource', resourceMetadata);
  router.get('/.well-known/oauth-protected-resource/mcp', resourceMetadata);

  const serverMetadata = (req, res) => {
    const b = base(req);
    res.json({
      issuer: b,
      authorization_endpoint: `${b}/oauth/authorize`,
      token_endpoint: `${b}/oauth/token`,
      registration_endpoint: `${b}/oauth/register`,
      scopes_supported: [SCOPE, 'offline_access'],
      response_types_supported: ['code'],
      grant_types_supported: ['authorization_code', 'refresh_token'],
      token_endpoint_auth_methods_supported: ['none'],
      code_challenge_methods_supported: ['S256'],
      client_id_metadata_document_supported: true,
    });
  };
  router.get('/.well-known/oauth-authorization-server', serverMetadata);
  router.get('/.well-known/openid-configuration', serverMetadata);

  // ---------- dynamic client registration ----------
  router.post('/oauth/register', express.json({ limit: '32kb' }), (req, res) => {
    const b = req.body || {};
    const uris = Array.isArray(b.redirect_uris) ? b.redirect_uris.filter((u) => typeof u === 'string') : [];
    if (!uris.length || uris.length > 10) {
      return res.status(400).json({ error: 'invalid_redirect_uri', error_description: 'redirect_uris fehlt.' });
    }
    const bad = uris.find((u) => !allowedRedirect(u));
    if (bad) {
      return res.status(400).json({
        error: 'invalid_redirect_uri',
        error_description: `Nur Claude darf sich verbinden; nicht erlaubt: ${bad}`,
      });
    }
    if (b.token_endpoint_auth_method && b.token_endpoint_auth_method !== 'none') {
      return res.status(400).json({ error: 'invalid_client_metadata', error_description: 'Nur öffentliche Clients (none).' });
    }
    while (q.countClients.get().n >= MAX_CLIENTS && q.dropOldClient.run().changes) {
      /* make room */
    }
    const clientId = random();
    const name = typeof b.client_name === 'string' ? b.client_name.slice(0, 100) : 'Claude';
    q.insertClient.run(clientId, name, JSON.stringify(uris));
    res.status(201).json({
      client_id: clientId,
      client_id_issued_at: Math.floor(Date.now() / 1000),
      client_name: name,
      redirect_uris: uris,
      grant_types: ['authorization_code', 'refresh_token'],
      response_types: ['code'],
      token_endpoint_auth_method: 'none',
    });
  });

  // ---------- authorization ----------
  function page(res, { title, body, formAction = "'self'" }) {
    res.setHeader(
      'Content-Security-Policy',
      `default-src 'none'; style-src 'unsafe-inline'; img-src 'self'; form-action 'self' ${formAction}; frame-ancestors 'none'; base-uri 'none'`
    );
    res.setHeader('Cache-Control', 'no-store');
    res.type('html').send(`<!doctype html><html lang="de"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1"><title>${esc(title)}</title>
<style>
body{margin:0;font:15px/1.5 system-ui,-apple-system,Segoe UI,Roboto,sans-serif;background:#f3f4f8;color:#1d2130;display:grid;place-items:center;min-height:100vh;padding:16px;box-sizing:border-box}
.card{background:#fff;border-radius:16px;box-shadow:0 12px 40px rgb(20 25 45/.18);padding:28px;max-width:380px;width:100%}
h1{font-size:20px;margin:8px 0 6px}p{margin:8px 0}.muted{color:#6b7286;font-size:13px}
label{display:block;font-size:13px;color:#6b7286;margin-top:12px}input{display:block;width:100%;box-sizing:border-box;margin-top:4px;padding:9px 11px;border:1px solid #d9dde7;border-radius:8px;font:inherit}
.row{display:flex;gap:8px;margin-top:18px}button{flex:1;padding:10px;border-radius:8px;border:1px solid #d9dde7;background:#fff;font:inherit;font-weight:600;cursor:pointer}
button.primary{background:#3b5bdb;border-color:#3b5bdb;color:#fff}.error{color:#d63939}.host{font-weight:600}
@media (prefers-color-scheme:dark){body{background:#14161d;color:#e7e9f0}.card{background:#222631}input,button{background:#2a2f3c;color:inherit;border-color:#343a49}}
</style></head><body><div class="card"><img src="/icons/icon.svg" width="44" height="44" alt="">${body}</div></body></html>`);
  }

  function authorizeError(res, message) {
    res.status(400);
    page(res, { title: 'Fehler', body: `<h1>Verbindung nicht möglich</h1><p class="error">${esc(message)}</p>` });
  }

  function renderConsent(req, res, rid, p, error) {
    const loggedIn = auth.isAuthenticated(req);
    const host = new URL(p.redirect_uri).host;
    const loopback = !!parseLoopback(p.redirect_uri);
    page(res, {
      title: 'Zugriff erlauben',
      formAction: new URL(p.redirect_uri).origin,
      body: `<h1>Claude Zugriff erlauben?</h1>
<p><b>${esc(p.client_name || 'Claude')}</b> möchte deine ToDos, Unteraufgaben und Kunden/Projekte lesen und bearbeiten.</p>
<p class="muted">Nach der Freigabe geht es weiter zu <span class="host">${esc(host)}</span>.${
        loopback ? ' Das ist ein Programm auf deinem eigenen Rechner (z. B. Claude Code). Erlaube das nur, wenn du die Verbindung gerade selbst gestartet hast.' : ''
      }</p>
${error ? `<p class="error">${esc(error)}</p>` : ''}
<form method="post" action="/oauth/authorize">
<input type="hidden" name="rid" value="${esc(rid)}">
${
  loggedIn
    ? ''
    : `<label>Benutzername<input name="username" autocomplete="username" required autofocus></label>
<label>Passwort<input name="password" type="password" autocomplete="current-password" required></label>`
}
<div class="row"><button name="action" value="deny" formnovalidate>Ablehnen</button><button class="primary" name="action" value="allow">Erlauben</button></div>
</form>`,
    });
  }

  router.get('/oauth/authorize', async (req, res) => {
    const p = req.query;
    const client = await resolveClient(p.client_id);
    if (!client) return authorizeError(res, 'Unbekannter Client. Bitte die Verbindung in Claude neu hinzufügen.');
    const registered = JSON.parse(client.redirect_uris);
    const redirectUri = typeof p.redirect_uri === 'string' ? p.redirect_uri : registered.length === 1 ? registered[0] : '';
    if (!redirectUri || !redirectMatches(registered, redirectUri)) {
      return authorizeError(res, 'Die Rücksprung-Adresse passt nicht zum registrierten Client.');
    }
    // From here on, errors go back to the client as OAuth errors.
    const back = (params) => {
      const u = new URL(redirectUri);
      Object.entries({ ...params, state: p.state, iss: base(req) }).forEach(([k, v]) => v !== undefined && u.searchParams.set(k, v));
      res.redirect(302, u.toString());
    };
    if (p.response_type !== 'code') return back({ error: 'unsupported_response_type' });
    if (typeof p.code_challenge !== 'string' || p.code_challenge_method !== 'S256' || !/^[A-Za-z0-9_-]{43,128}$/.test(p.code_challenge)) {
      return back({ error: 'invalid_request', error_description: 'PKCE (S256) ist Pflicht.' });
    }
    if (p.resource && p.resource !== `${base(req)}/mcp` && p.resource !== base(req)) {
      return back({ error: 'invalid_target', error_description: 'Unbekannte Ressource.' });
    }
    const now = Date.now();
    for (const [k, v] of pending) if (v.expires < now) pending.delete(k);
    const rid = random();
    pending.set(rid, {
      client_id: client.client_id,
      client_name: client.client_name,
      redirect_uri: redirectUri,
      code_challenge: p.code_challenge,
      state: typeof p.state === 'string' ? p.state : undefined,
      expires: now + PENDING_TTL,
    });
    renderConsent(req, res, rid, pending.get(rid));
  });

  router.post('/oauth/authorize', express.urlencoded({ extended: false, limit: '8kb' }), (req, res) => {
    const { rid, action, username, password } = req.body || {};
    const p = typeof rid === 'string' && pending.get(rid);
    if (!p || p.expires < Date.now()) {
      return authorizeError(res, 'Die Anfrage ist abgelaufen. Bitte in Claude erneut auf „Verbinden“ klicken.');
    }
    const back = (params) => {
      pending.delete(rid);
      const u = new URL(p.redirect_uri);
      Object.entries({ ...params, state: p.state, iss: base(req) }).forEach(([k, v]) => v !== undefined && u.searchParams.set(k, v));
      res.redirect(302, u.toString());
    };
    if (action !== 'allow') return back({ error: 'access_denied' });
    if (!auth.isAuthenticated(req)) {
      const err = auth.verify(req, String(username || ''), String(password || ''));
      if (err) {
        res.status(err.status);
        return renderConsent(req, res, rid, p, err.error);
      }
    }
    const code = random();
    q.purgeCodes.run(Date.now());
    q.insertCode.run(sha256(code), p.client_id, p.redirect_uri, p.code_challenge, SCOPE, Date.now() + CODE_TTL);
    back({ code });
  });

  // ---------- token ----------
  router.post('/oauth/token', express.urlencoded({ extended: false, limit: '16kb' }), express.json({ limit: '16kb' }), async (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    const b = req.body || {};
    const fail = (error, description, status = 400) => res.status(status).json({ error, error_description: description });
    const client = await resolveClient(b.client_id);
    if (!client) return fail('invalid_client', 'Unbekannter Client.', 401);

    if (b.grant_type === 'authorization_code') {
      const row = typeof b.code === 'string' && q.takeCode.get(sha256(b.code));
      if (!row || row.expires_at < Date.now() || row.client_id !== client.client_id) {
        return fail('invalid_grant', 'Code ungültig oder abgelaufen.');
      }
      if (b.redirect_uri && b.redirect_uri !== row.redirect_uri) return fail('invalid_grant', 'redirect_uri passt nicht.');
      const verifier = typeof b.code_verifier === 'string' ? b.code_verifier : '';
      if (!/^[A-Za-z0-9._~-]{43,128}$/.test(verifier) || b64url(crypto.createHash('sha256').update(verifier).digest()) !== row.code_challenge) {
        return fail('invalid_grant', 'PKCE-Prüfung fehlgeschlagen.');
      }
      return res.json(issueTokens(client.client_id, row.scope));
    }

    if (b.grant_type === 'refresh_token') {
      // Rotation: the old refresh token is used up, a new one comes back.
      const row = typeof b.refresh_token === 'string' && q.takeRefresh.get(sha256(b.refresh_token));
      if (!row || row.expires_at < Date.now() || row.client_id !== client.client_id) {
        return fail('invalid_grant', 'Refresh-Token ungültig oder abgelaufen.');
      }
      return res.json(issueTokens(client.client_id, row.scope));
    }

    return fail('unsupported_grant_type', 'Nur authorization_code und refresh_token.');
  });

  // Middleware for the MCP endpoint: valid access token or 401 with discovery pointer.
  function requireToken(req, res, next) {
    const header = req.get('authorization') || '';
    const m = header.match(/^Bearer\s+(\S+)$/i);
    const row = m && q.token.get(sha256(m[1]), 'access');
    if (row && row.expires_at > Date.now()) {
      req.oauthClient = row.client_id;
      return next();
    }
    const meta = `${base(req)}/.well-known/oauth-protected-resource/mcp`;
    res.setHeader(
      'WWW-Authenticate',
      `Bearer resource_metadata="${meta}", scope="${SCOPE}"${m ? ', error="invalid_token"' : ''}`
    );
    res.status(401).json({ error: m ? 'invalid_token' : 'unauthorized' });
  }

  return {
    router,
    requireToken,
    connections: () => q.connected.all(),
    revoke: (clientId) => q.deleteClient.run(clientId).changes,
    revokeAll: () => q.deleteAllClients.run().changes,
  };
}
