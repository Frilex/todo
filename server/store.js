import fs from 'node:fs';
import path from 'node:path';

// All reading and writing of todos, subtasks, attachments and customers.
// Used by the REST API (the app) and by the MCP endpoint (Claude).

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const TIME_RE = /^([01]\d|2[0-3]):[0-5]\d$/;
const COLOR_RE = /^#[0-9a-fA-F]{6}$/;

export class HttpError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}
export const bad = (msg) => new HttpError(400, msg);
export const notFound = (what = 'Nicht gefunden.') => new HttpError(404, what);

export function str(v, field, { max = 500, required = false } = {}) {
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
export const optDate = (v) => {
  if (v === null || v === '' || v === undefined) return null;
  if (typeof v !== 'string' || !DATE_RE.test(v) || Number.isNaN(Date.parse(v))) throw bad('Datum ist ungültig.');
  return v;
};
export const optTime = (v) => {
  if (v === null || v === '' || v === undefined) return null;
  if (typeof v !== 'string' || !TIME_RE.test(v)) throw bad('Uhrzeit ist ungültig.');
  return v;
};
const minutes = (v) => {
  const n = Number(v);
  if (!Number.isInteger(n) || n < 0 || n > 100000) throw bad('Arbeitszeit ist ungültig.');
  return n;
};
export const toId = (v) => {
  const n = Number(v);
  if (!Number.isInteger(n) || n <= 0) throw notFound();
  return n;
};

// hooks: { changed(id), deleted(row) } – called after a todo changed or was deleted
// (used for the Google Calendar copy). Set them any time after creating the store.
export function createStore(db, filesDir, hooks = {}) {
  const changed = (id) => hooks.changed?.(Number(id));
  const summarySql = `
    SELECT t.id, t.title, t.date, t.time, t.position, t.customer_id, t.work_minutes, t.done, t.done_at, t.gcal,
      (t.gcal_error IS NOT NULL) AS gcal_failed,
      (SELECT COUNT(*) FROM subtasks s WHERE s.todo_id = t.id) AS subtask_count,
      (SELECT COUNT(*) FROM subtasks s WHERE s.todo_id = t.id AND s.done = 1) AS subtask_done,
      (SELECT COUNT(*) FROM attachments a WHERE a.todo_id = t.id) AS attachment_count,
      (length(t.notes) > 0 AND t.notes NOT IN ('<p></p>')) AS has_notes
    FROM todos t`;
  const q = {
    board: db.prepare(`${summarySql}
      WHERE (t.date BETWEEN @from AND @to) OR t.date IS NULL OR (t.date < @today AND t.done = 0)
      ORDER BY t.position, t.id`),
    summary: db.prepare(`${summarySql} WHERE t.id = ?`),
    todo: db.prepare('SELECT * FROM todos WHERE id = ?'),
    subtasks: db.prepare('SELECT id, todo_id, title, done, position FROM subtasks WHERE todo_id = ? ORDER BY position, id'),
    subtask: db.prepare('SELECT * FROM subtasks WHERE id = ?'),
    openSubtasks: db.prepare('SELECT COUNT(*) AS n FROM subtasks WHERE todo_id = ? AND done = 0'),
    attachments: db.prepare('SELECT id, todo_id, filename, mime, size, created_at FROM attachments WHERE todo_id = ? ORDER BY id'),
    attachment: db.prepare('SELECT * FROM attachments WHERE id = ?'),
    storedNames: db.prepare('SELECT stored_name FROM attachments WHERE todo_id = ?'),
    maxPos: db.prepare('SELECT COALESCE(MAX(position), -1) AS p FROM todos WHERE date IS ?'),
    maxSubPos: db.prepare('SELECT COALESCE(MAX(position), -1) AS p FROM subtasks WHERE todo_id = ?'),
    customer: db.prepare('SELECT * FROM customers WHERE id = ?'),
    customers: db.prepare(`
      SELECT c.*,
        (SELECT COUNT(*) FROM todos t WHERE t.customer_id = c.id AND t.done = 0) AS open_count,
        (SELECT COUNT(*) FROM todos t WHERE t.customer_id = c.id AND t.done = 1) AS done_count,
        (SELECT COALESCE(SUM(work_minutes), 0) FROM todos t WHERE t.customer_id = c.id) AS total_minutes
      FROM customers c ORDER BY c.archived, c.name COLLATE NOCASE`),
    customerTodos: db.prepare(`${summarySql} WHERE t.customer_id = ?
      ORDER BY t.done, t.date IS NULL, t.date DESC, t.time, t.position`),
    setDone: db.prepare("UPDATE todos SET done = ?, done_at = ?, updated_at = datetime('now') WHERE id = ?"),
  };

  const reopen = (todoId) => q.setDone.run(0, null, todoId);

  const checkCustomer = (cid) => {
    if (cid === null || cid === '' || cid === undefined) return null;
    const n = Number(cid);
    if (!Number.isInteger(n) || !q.customer.get(n)) throw bad('Kunde/Projekt existiert nicht.');
    return n;
  };

  const store = {
    // ---------- todos ----------
    board({ from, to, today }) {
      from = optDate(from);
      to = optDate(to);
      if (!from || !to) throw bad('Zeitraum fehlt.');
      return q.board.all({ from, to, today: optDate(today) || from });
    },

    // Flexible search for Claude: by period, customer, status and text.
    listTodos({ from, to, customer_id, status = 'open', search, undated = false, limit = 200 } = {}) {
      const where = [];
      const p = {};
      if (undated) where.push('t.date IS NULL');
      else {
        if (from) (where.push('t.date >= @from'), (p.from = optDate(from)));
        if (to) (where.push('t.date <= @to'), (p.to = optDate(to)));
      }
      if (customer_id !== undefined && customer_id !== null) (where.push('t.customer_id = @cid'), (p.cid = Number(customer_id)));
      if (status === 'open') where.push('t.done = 0');
      if (status === 'done') where.push('t.done = 1');
      if (search) {
        where.push("(t.title LIKE @s ESCAPE '\\' OR t.notes LIKE @s ESCAPE '\\')");
        p.s = `%${String(search).replace(/[\\%_]/g, (c) => '\\' + c)}%`;
      }
      p.limit = Math.min(Math.max(Number(limit) || 200, 1), 500);
      const sql = `${summarySql} ${where.length ? 'WHERE ' + where.join(' AND ') : ''}
        ORDER BY t.date IS NULL, t.date, t.time IS NULL, t.time, t.position, t.id LIMIT @limit`;
      return db.prepare(sql).all(p);
    },

    summary: (id) => q.summary.get(id),

    getTodo(id) {
      const t = q.todo.get(toId(id));
      if (!t) throw notFound('ToDo nicht gefunden.');
      return { ...t, subtasks: q.subtasks.all(t.id), attachments: q.attachments.all(t.id) };
    },

    createTodo(b = {}) {
      const title = str(b.title, 'Titel', { required: true });
      const date = optDate(b.date);
      const time = optTime(b.time);
      const customer = checkCustomer(b.customer_id);
      const notes = str(b.notes, 'Notizen', { max: 2_000_000 }) ?? '';
      const work = b.work_minutes ? minutes(b.work_minutes) : 0;
      const subtasks = Array.isArray(b.subtasks) ? b.subtasks.map((s) => str(s, 'Unteraufgabe', { required: true })) : [];
      const gcal = b.gcal ? 1 : 0;
      const id = db.transaction(() => {
        const r = db
          .prepare('INSERT INTO todos (title, date, time, customer_id, position, work_minutes, notes, gcal) VALUES (?, ?, ?, ?, ?, ?, ?, ?)')
          .run(title, date, date ? time : null, customer, q.maxPos.get(date).p + 1, work, notes, gcal);
        const ins = db.prepare('INSERT INTO subtasks (todo_id, title, position) VALUES (?, ?, ?)');
        subtasks.forEach((s, i) => ins.run(r.lastInsertRowid, s, i));
        return r.lastInsertRowid;
      })();
      if (gcal) changed(id);
      return q.summary.get(id);
    },

    updateTodo(id, b = {}) {
      const todoId = toId(id);
      const t = q.todo.get(todoId);
      if (!t) throw notFound('ToDo nicht gefunden.');
      const set = {};
      if ('title' in b) set.title = str(b.title, 'Titel', { required: true });
      if ('notes' in b) set.notes = str(b.notes, 'Notizen', { max: 2_000_000 }) ?? '';
      if ('date' in b) set.date = optDate(b.date);
      if ('time' in b) set.time = optTime(b.time);
      if ('customer_id' in b) set.customer_id = checkCustomer(b.customer_id);
      if ('work_minutes' in b) set.work_minutes = minutes(b.work_minutes);
      if ('gcal' in b) set.gcal = b.gcal ? 1 : 0;
      const finalDate = 'date' in set ? set.date : t.date;
      if (finalDate === null && ('date' in b || 'time' in b)) set.time = null; // ohne Datum keine Uhrzeit
      if ('date' in set && set.date !== t.date) set.position = q.maxPos.get(set.date).p + 1;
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
        changed(todoId);
      }
      return store.getTodo(todoId);
    },

    deleteTodo(id) {
      const todoId = toId(id);
      const files = q.storedNames.all(todoId).map((r) => r.stored_name);
      const row = q.todo.get(todoId);
      if (!db.prepare('DELETE FROM todos WHERE id = ?').run(todoId).changes) throw notFound('ToDo nicht gefunden.');
      hooks.deleted?.(row);
      for (const f of files) fs.rmSync(path.join(filesDir, f), { force: true });
    },

    // Sets the date and order of a whole column in one go (after drag & drop).
    reorderColumn(dateParam, ids) {
      const date = dateParam === 'backlog' ? null : optDate(dateParam);
      if (!Array.isArray(ids) || ids.length > 2000) throw bad('Reihenfolge ist ungültig.');
      const upd = db.prepare(`UPDATE todos SET
          time = CASE WHEN @date IS NULL THEN NULL ELSE time END,
          updated_at = CASE WHEN date IS @date THEN updated_at ELSE datetime('now') END,
          date = @date, position = @pos
        WHERE id = @id`);
      const moved = [];
      db.transaction(() =>
        ids.forEach((tid, pos) => {
          if (upd.run({ id: toId(tid), date, pos }).changes) moved.push(tid);
        })
      )();
      moved.forEach(changed);
    },

    // ---------- subtasks ----------
    addSubtasks(todoId, titles) {
      const tid = toId(todoId);
      if (!q.todo.get(tid)) throw notFound('ToDo nicht gefunden.');
      const list = titles.map((t) => str(t, 'Unteraufgabe', { required: true }));
      db.transaction(() => {
        let pos = q.maxSubPos.get(tid).p + 1;
        const ins = db.prepare('INSERT INTO subtasks (todo_id, title, position) VALUES (?, ?, ?)');
        list.forEach((t) => ins.run(tid, t, pos++));
        if (list.length) reopen(tid); // eine neue offene Unteraufgabe öffnet das Haupt-ToDo wieder
      })();
      changed(tid);
      return store.getTodo(tid);
    },

    updateSubtask(id, b = {}) {
      const s = q.subtask.get(toId(id));
      if (!s) throw notFound('Unteraufgabe nicht gefunden.');
      const title = 'title' in b ? str(b.title, 'Unteraufgabe', { required: true }) : s.title;
      const done = 'done' in b ? (b.done ? 1 : 0) : s.done;
      db.transaction(() => {
        db.prepare('UPDATE subtasks SET title = ?, done = ? WHERE id = ?').run(title, done, s.id);
        if (!done) reopen(s.todo_id);
      })();
      changed(s.todo_id);
      return store.getTodo(s.todo_id);
    },

    reorderSubtasks(todoId, ids) {
      const tid = toId(todoId);
      if (!Array.isArray(ids)) throw bad('Reihenfolge ist ungültig.');
      const upd = db.prepare('UPDATE subtasks SET position = ? WHERE id = ? AND todo_id = ?');
      db.transaction(() => ids.forEach((sid, pos) => upd.run(pos, toId(sid), tid)))();
      changed(tid);
      return store.getTodo(tid);
    },

    deleteSubtask(id) {
      const s = q.subtask.get(toId(id));
      if (!s) throw notFound('Unteraufgabe nicht gefunden.');
      db.prepare('DELETE FROM subtasks WHERE id = ?').run(s.id);
      changed(s.todo_id);
      return store.getTodo(s.todo_id);
    },

    // ---------- attachments ----------
    addAttachments(todoId, files) {
      const tid = toId(todoId);
      if (!q.todo.get(tid)) {
        files.forEach((f) => fs.rmSync(f.path, { force: true }));
        throw notFound('ToDo nicht gefunden.');
      }
      const ins = db.prepare('INSERT INTO attachments (todo_id, filename, stored_name, mime, size) VALUES (?, ?, ?, ?, ?)');
      db.transaction(() => {
        for (const f of files) ins.run(tid, f.name, f.stored_name, f.mime, f.size);
      })();
      return store.getTodo(tid);
    },

    getAttachment(id) {
      const a = q.attachment.get(toId(id));
      if (!a) throw notFound();
      return a;
    },

    deleteAttachment(id) {
      const a = store.getAttachment(id);
      db.prepare('DELETE FROM attachments WHERE id = ?').run(a.id);
      fs.rmSync(path.join(filesDir, a.stored_name), { force: true });
      return store.getTodo(a.todo_id);
    },

    // ---------- customers / projects ----------
    listCustomers: () => q.customers.all(),

    getCustomer(id) {
      const c = q.customer.get(toId(id));
      if (!c) throw notFound('Kunde/Projekt nicht gefunden.');
      return { ...c, todos: q.customerTodos.all(c.id) };
    },

    createCustomer(b = {}) {
      const f = customerFields(b, false);
      const keys = Object.keys(f);
      const r = db.prepare(`INSERT INTO customers (${keys.join(', ')}) VALUES (${keys.map((k) => '@' + k).join(', ')})`).run(f);
      return q.customer.get(r.lastInsertRowid);
    },

    updateCustomer(id, b = {}) {
      const cid = toId(id);
      if (!q.customer.get(cid)) throw notFound('Kunde/Projekt nicht gefunden.');
      const f = customerFields(b, true);
      const keys = Object.keys(f);
      if (keys.length) {
        db.prepare(
          `UPDATE customers SET ${keys.map((k) => `${k} = @${k}`).join(', ')}, updated_at = datetime('now') WHERE id = @id`
        ).run({ ...f, id: cid });
      }
      return q.customer.get(cid);
    },

    deleteCustomer(id) {
      if (!db.prepare('DELETE FROM customers WHERE id = ?').run(toId(id)).changes) throw notFound('Kunde/Projekt nicht gefunden.');
    },
  };
  return store;
}

function customerFields(b, partial) {
  const out = {};
  if (!partial || 'name' in b) out.name = str(b.name, 'Name', { required: true, max: 200 });
  if ('color' in b && b.color !== undefined) {
    if (typeof b.color !== 'string' || !COLOR_RE.test(b.color)) throw bad('Farbe ist ungültig.');
    out.color = b.color;
  }
  if ('contact' in b && b.contact !== undefined) out.contact = str(b.contact, 'Kontakt', { max: 2000 }) ?? '';
  if ('notes' in b && b.notes !== undefined) out.notes = str(b.notes, 'Notizen', { max: 20000 }) ?? '';
  if ('archived' in b && b.archived !== undefined) out.archived = b.archived ? 1 : 0;
  return out;
}
