import Database from 'better-sqlite3';
import fs from 'node:fs';
import path from 'node:path';

export function openDatabase(dataDir) {
  fs.mkdirSync(dataDir, { recursive: true });
  const db = new Database(path.join(dataDir, 'todo.db'));
  db.pragma('journal_mode = WAL');
  db.pragma('foreign_keys = ON');
  db.pragma('busy_timeout = 5000');
  migrate(db);
  return db;
}

// Each entry runs once, in order. Never edit an entry that has shipped: append a new one.
const migrations = [
  `
  CREATE TABLE customers (
    id INTEGER PRIMARY KEY,
    name TEXT NOT NULL,
    color TEXT NOT NULL DEFAULT '#4f7cff',
    contact TEXT NOT NULL DEFAULT '',
    notes TEXT NOT NULL DEFAULT '',
    archived INTEGER NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL DEFAULT (datetime('now')),
    updated_at TEXT NOT NULL DEFAULT (datetime('now'))
  );
  CREATE TABLE todos (
    id INTEGER PRIMARY KEY,
    title TEXT NOT NULL,
    date TEXT,                -- YYYY-MM-DD, NULL = noch nicht eingeplant
    time TEXT,                -- HH:MM, NULL = ganzer Tag
    position REAL NOT NULL DEFAULT 0,
    notes TEXT NOT NULL DEFAULT '',
    customer_id INTEGER REFERENCES customers(id) ON DELETE SET NULL,
    work_minutes INTEGER NOT NULL DEFAULT 0,
    done INTEGER NOT NULL DEFAULT 0,
    done_at TEXT,
    created_at TEXT NOT NULL DEFAULT (datetime('now')),
    updated_at TEXT NOT NULL DEFAULT (datetime('now'))
  );
  CREATE INDEX todos_date ON todos(date);
  CREATE INDEX todos_customer ON todos(customer_id);
  CREATE TABLE subtasks (
    id INTEGER PRIMARY KEY,
    todo_id INTEGER NOT NULL REFERENCES todos(id) ON DELETE CASCADE,
    title TEXT NOT NULL,
    done INTEGER NOT NULL DEFAULT 0,
    position REAL NOT NULL DEFAULT 0
  );
  CREATE INDEX subtasks_todo ON subtasks(todo_id);
  CREATE TABLE attachments (
    id INTEGER PRIMARY KEY,
    todo_id INTEGER NOT NULL REFERENCES todos(id) ON DELETE CASCADE,
    filename TEXT NOT NULL,
    stored_name TEXT NOT NULL UNIQUE,
    mime TEXT NOT NULL,
    size INTEGER NOT NULL,
    created_at TEXT NOT NULL DEFAULT (datetime('now'))
  );
  CREATE INDEX attachments_todo ON attachments(todo_id);
  CREATE TABLE sessions (
    token_hash TEXT PRIMARY KEY,
    expires_at INTEGER NOT NULL
  );
  `,
  `
  CREATE TABLE oauth_clients (
    client_id TEXT PRIMARY KEY,
    client_name TEXT NOT NULL DEFAULT '',
    redirect_uris TEXT NOT NULL,  -- JSON-Array
    created_at TEXT NOT NULL DEFAULT (datetime('now')),
    last_used_at TEXT
  );
  CREATE TABLE oauth_codes (
    code_hash TEXT PRIMARY KEY,
    client_id TEXT NOT NULL REFERENCES oauth_clients(client_id) ON DELETE CASCADE,
    redirect_uri TEXT NOT NULL,
    code_challenge TEXT NOT NULL,
    scope TEXT NOT NULL,
    expires_at INTEGER NOT NULL
  );
  CREATE TABLE oauth_tokens (
    token_hash TEXT PRIMARY KEY,
    kind TEXT NOT NULL,           -- 'access' oder 'refresh'
    client_id TEXT NOT NULL REFERENCES oauth_clients(client_id) ON DELETE CASCADE,
    scope TEXT NOT NULL,
    expires_at INTEGER NOT NULL
  );
  CREATE INDEX oauth_tokens_client ON oauth_tokens(client_id);
  `,
  `
  -- Google Kalender: gcal = 1 heißt "als Termin in Google Kalender eintragen"
  ALTER TABLE todos ADD COLUMN gcal INTEGER NOT NULL DEFAULT 0;
  ALTER TABLE todos ADD COLUMN gcal_event_id TEXT;
  ALTER TABLE todos ADD COLUMN gcal_calendar_id TEXT;
  ALTER TABLE todos ADD COLUMN gcal_hash TEXT;      -- Stand des zuletzt geschriebenen Termins
  ALTER TABLE todos ADD COLUMN gcal_error TEXT;
  CREATE TABLE google_account (
    id INTEGER PRIMARY KEY CHECK (id = 1),
    email TEXT,
    refresh_token TEXT NOT NULL,
    access_token TEXT,
    access_expires_at INTEGER,
    app_url TEXT,
    calendar_id TEXT NOT NULL DEFAULT 'primary',
    calendar_name TEXT,
    event_minutes INTEGER NOT NULL DEFAULT 60,
    last_error TEXT,
    connected_at TEXT NOT NULL DEFAULT (datetime('now'))
  );
  -- Termine gelöschter ToDos, die in Google noch gelöscht werden müssen
  CREATE TABLE gcal_trash (
    event_id TEXT NOT NULL,
    calendar_id TEXT NOT NULL,
    PRIMARY KEY (event_id, calendar_id)
  );
  `,
];

function migrate(db) {
  const current = db.pragma('user_version', { simple: true });
  for (let v = current; v < migrations.length; v++) {
    db.transaction(() => {
      db.exec(migrations[v]);
      db.pragma(`user_version = ${v + 1}`);
    })();
  }
}
