import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import { z } from 'zod';
import { htmlToMarkdown, markdownToHtml } from './notes.js';

// MCP endpoint (Streamable HTTP, stateless) so Claude can read and edit todos.

const date = z.string().regex(/^\d{4}-\d{2}-\d{2}$/).describe('Datum im Format YYYY-MM-DD');
const time = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/).describe('Uhrzeit im Format HH:MM (24 h)');
const id = z.number().int().positive();

const todayIn = (tz) => new Intl.DateTimeFormat('en-CA', { timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date());

const clean = (o) => Object.fromEntries(Object.entries(o).filter(([, v]) => v !== undefined));

function formatMinutes(min) {
  if (!min) return null;
  const h = Math.floor(min / 60);
  const m = min % 60;
  return h ? `${h}:${String(m).padStart(2, '0')} Std.` : `${m} Min.`;
}

function buildServer(store, { timeZone }) {
  const server = new McpServer(
    { name: 'todo-app', title: 'ToDo', version: '1.1.0' },
    {
      instructions:
        'Persönliche ToDo-App von Alex mit Tages-Board (jede Spalte ist ein Tag). ToDos haben optional Datum und Uhrzeit, ' +
        'Unteraufgaben (das ToDo ist erst abschließbar, wenn alle erledigt sind), einen Kunden/ein Projekt, Arbeitszeit in Minuten ' +
        'und Notizen (Markdown). Daten sind in deutscher Sprache. Vor dem Anlegen eines ToDos für einen Kunden die Kunden-ID mit ' +
        'list_customers ermitteln. Daten immer als YYYY-MM-DD angeben; das heutige Datum steht in jedem list_todos-Ergebnis.',
    }
  );

  const customerName = () => {
    const map = Object.fromEntries(store.listCustomers().map((c) => [c.id, c.name]));
    return (cid) => (cid ? map[cid] ?? null : null);
  };
  const shapeSummary = (t, nameOf) => ({
    id: t.id,
    title: t.title,
    date: t.date,
    time: t.time,
    done: !!t.done,
    customer_id: t.customer_id,
    customer: nameOf(t.customer_id),
    work_minutes: t.work_minutes,
    work_time: formatMinutes(t.work_minutes),
    subtasks: t.subtask_count ? `${t.subtask_done}/${t.subtask_count} erledigt` : null,
    attachments: t.attachment_count || 0,
  });
  const shapeFull = (t) => {
    const nameOf = customerName();
    return {
      id: t.id,
      title: t.title,
      date: t.date,
      time: t.time,
      done: !!t.done,
      done_at: t.done_at,
      customer_id: t.customer_id,
      customer: nameOf(t.customer_id),
      work_minutes: t.work_minutes,
      work_time: formatMinutes(t.work_minutes),
      notes: htmlToMarkdown(t.notes),
      subtasks: t.subtasks.map((s) => ({ id: s.id, title: s.title, done: !!s.done })),
      attachments: t.attachments.map((a) => ({ id: a.id, filename: a.filename, size: a.size })),
      google_calendar: !!t.gcal,
      ...(t.gcal_error ? { google_calendar_error: t.gcal_error } : {}),
      created_at: t.created_at,
      updated_at: t.updated_at,
    };
  };
  const result = (data) => ({ content: [{ type: 'text', text: JSON.stringify(data, null, 2) }] });
  const run = (fn) => async (args) => {
    try {
      return result(await fn(args));
    } catch (e) {
      return { isError: true, content: [{ type: 'text', text: e.status ? e.message : `Fehler: ${e.message}` }] };
    }
  };

  // ---------- read ----------
  server.registerTool(
    'list_todos',
    {
      title: 'ToDos auflisten',
      description:
        'Listet ToDos. Ohne Angaben: offene ToDos von heute bis in 7 Tagen plus alle überfälligen. ' +
        'Filter: Zeitraum (from/to), Kunde/Projekt, Status, Suchtext in Titel und Notizen, oder nur ToDos ohne Datum (undated).',
      inputSchema: {
        from: date.optional().describe('Erster Tag (YYYY-MM-DD)'),
        to: date.optional().describe('Letzter Tag (YYYY-MM-DD)'),
        customer_id: id.optional().describe('Nur ToDos dieses Kunden/Projekts'),
        status: z.enum(['open', 'done', 'all']).optional().describe('Standard: open'),
        search: z.string().max(200).optional().describe('Suchtext'),
        undated: z.boolean().optional().describe('Nur ToDos ohne Datum („Ohne Datum“-Spalte)'),
      },
      annotations: { readOnlyHint: true, openWorldHint: false },
    },
    run((a) => {
      const today = todayIn(timeZone);
      const nameOf = customerName();
      const defaults = !a.from && !a.to && !a.search && !a.undated && a.customer_id === undefined;
      let todos;
      if (defaults) {
        const end = new Date(`${today}T12:00:00Z`);
        end.setUTCDate(end.getUTCDate() + 7);
        const status = a.status ?? 'open';
        const overdue = status === 'done' ? [] : store.listTodos({ to: today, status: 'open' }).filter((t) => t.date < today);
        todos = [...overdue, ...store.listTodos({ from: today, to: end.toISOString().slice(0, 10), status })];
      } else {
        todos = store.listTodos({ ...a, status: a.status ?? 'open' });
      }
      return { today, count: todos.length, todos: todos.map((t) => shapeSummary(t, nameOf)) };
    })
  );

  server.registerTool(
    'get_todo',
    {
      title: 'ToDo anzeigen',
      description: 'Zeigt ein ToDo mit Notizen (Markdown), Unteraufgaben und Anhängen.',
      inputSchema: { id: id.describe('ToDo-ID') },
      annotations: { readOnlyHint: true, openWorldHint: false },
    },
    run(({ id: tid }) => shapeFull(store.getTodo(tid)))
  );

  server.registerTool(
    'list_customers',
    {
      title: 'Kunden/Projekte auflisten',
      description: 'Listet Kunden und Projekte mit ID, Anzahl offener ToDos und gesamter Arbeitszeit.',
      inputSchema: { include_archived: z.boolean().optional().describe('Auch archivierte anzeigen') },
      annotations: { readOnlyHint: true, openWorldHint: false },
    },
    run(({ include_archived }) =>
      store
        .listCustomers()
        .filter((c) => include_archived || !c.archived)
        .map((c) => ({
          id: c.id,
          name: c.name,
          archived: !!c.archived,
          contact: c.contact || null,
          notes: c.notes || null,
          open_todos: c.open_count,
          done_todos: c.done_count,
          total_work_time: formatMinutes(c.total_minutes),
        }))
    )
  );

  // ---------- write ----------
  server.registerTool(
    'create_todo',
    {
      title: 'ToDo anlegen',
      description:
        'Legt ein ToDo an. Ohne Datum landet es in „Ohne Datum“. Uhrzeit nur zusammen mit Datum. ' +
        'Notizen als Markdown (Überschriften, Listen, - [ ] Checklisten, **fett**, Links). Unteraufgaben als Liste von Titeln.',
      inputSchema: {
        title: z.string().min(1).max(500),
        date: date.optional(),
        time: time.optional(),
        customer_id: id.optional().describe('ID aus list_customers'),
        work_minutes: z.number().int().min(0).max(100000).optional().describe('Geplante/benötigte Arbeitszeit in Minuten'),
        notes: z.string().max(100000).optional().describe('Notizen in Markdown'),
        subtasks: z.array(z.string().min(1).max(500)).max(100).optional(),
        google_calendar: z.boolean().optional().describe('Als Termin in Google Kalender eintragen (nur mit Datum wirksam; false entfernt den Termin)'),
      },
      annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: false },
    },
    run((a) => {
      const { google_calendar, ...rest } = a;
      const t = store.createTodo(
        clean({ ...rest, gcal: google_calendar, notes: a.notes !== undefined ? markdownToHtml(a.notes) : undefined })
      );
      return shapeFull(store.getTodo(t.id));
    })
  );

  server.registerTool(
    'update_todo',
    {
      title: 'ToDo ändern',
      description:
        'Ändert ein ToDo. Nur übergebene Felder werden geändert. date/time/customer_id auf null setzen entfernt den Wert. ' +
        'notes ersetzt die Notizen komplett, append_notes hängt Text an. done=true schließt ab (nur wenn alle Unteraufgaben erledigt sind).',
      inputSchema: {
        id: id.describe('ToDo-ID'),
        title: z.string().min(1).max(500).optional(),
        date: date.nullable().optional(),
        time: time.nullable().optional(),
        customer_id: id.nullable().optional(),
        work_minutes: z.number().int().min(0).max(100000).optional(),
        add_work_minutes: z.number().int().min(-100000).max(100000).optional().describe('Minuten zur Arbeitszeit addieren'),
        notes: z.string().max(100000).optional().describe('Neue Notizen in Markdown (ersetzt die alten)'),
        append_notes: z.string().max(100000).optional().describe('Markdown, das an die Notizen angehängt wird'),
        done: z.boolean().optional(),
        google_calendar: z.boolean().optional().describe('Als Termin in Google Kalender eintragen (nur mit Datum wirksam; false entfernt den Termin)'),
      },
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
    },
    run((a) => {
      const { id: tid, add_work_minutes, append_notes, notes, google_calendar, ...rest } = a;
      const patch = clean({ ...rest, gcal: google_calendar });
      const current = store.getTodo(tid);
      if (notes !== undefined) patch.notes = markdownToHtml(notes);
      if (append_notes) patch.notes = (patch.notes ?? current.notes ?? '') + markdownToHtml(append_notes);
      if (add_work_minutes) patch.work_minutes = Math.max(0, (patch.work_minutes ?? current.work_minutes) + add_work_minutes);
      return shapeFull(store.updateTodo(tid, patch));
    })
  );

  server.registerTool(
    'delete_todo',
    {
      title: 'ToDo löschen',
      description: 'Löscht ein ToDo endgültig, samt Unteraufgaben und Anhängen.',
      inputSchema: { id: id.describe('ToDo-ID') },
      annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: false },
    },
    run(({ id: tid }) => {
      const t = store.getTodo(tid);
      store.deleteTodo(tid);
      return { deleted: true, id: tid, title: t.title };
    })
  );

  server.registerTool(
    'add_subtasks',
    {
      title: 'Unteraufgaben hinzufügen',
      description: 'Fügt einem ToDo Unteraufgaben hinzu. Ein erledigtes ToDo wird dadurch wieder offen.',
      inputSchema: { todo_id: id, titles: z.array(z.string().min(1).max(500)).min(1).max(100) },
      annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: false },
    },
    run(({ todo_id, titles }) => shapeFull(store.addSubtasks(todo_id, titles)))
  );

  server.registerTool(
    'update_subtask',
    {
      title: 'Unteraufgabe ändern',
      description: 'Hakt eine Unteraufgabe ab (done) oder benennt sie um. IDs stehen in get_todo.',
      inputSchema: { id: id.describe('Unteraufgaben-ID'), title: z.string().min(1).max(500).optional(), done: z.boolean().optional() },
      annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: false },
    },
    run(({ id: sid, ...rest }) => shapeFull(store.updateSubtask(sid, clean(rest))))
  );

  server.registerTool(
    'delete_subtask',
    {
      title: 'Unteraufgabe löschen',
      description: 'Löscht eine Unteraufgabe.',
      inputSchema: { id: id.describe('Unteraufgaben-ID') },
      annotations: { readOnlyHint: false, destructiveHint: true, openWorldHint: false },
    },
    run(({ id: sid }) => shapeFull(store.deleteSubtask(sid)))
  );

  server.registerTool(
    'create_customer',
    {
      title: 'Kunde/Projekt anlegen',
      description: 'Legt einen Kunden oder ein Projekt an.',
      inputSchema: {
        name: z.string().min(1).max(200),
        color: z.string().regex(/^#[0-9a-fA-F]{6}$/).optional().describe('Farbe als #RRGGBB'),
        contact: z.string().max(2000).optional(),
        notes: z.string().max(20000).optional(),
      },
      annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: false },
    },
    run((a) => store.createCustomer(clean(a)))
  );

  server.registerTool(
    'update_customer',
    {
      title: 'Kunde/Projekt ändern',
      description: 'Ändert einen Kunden/ein Projekt. archived=true blendet ihn aus.',
      inputSchema: {
        id: id,
        name: z.string().min(1).max(200).optional(),
        color: z.string().regex(/^#[0-9a-fA-F]{6}$/).optional(),
        contact: z.string().max(2000).optional(),
        notes: z.string().max(20000).optional(),
        archived: z.boolean().optional(),
      },
      annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: false },
    },
    run(({ id: cid, ...rest }) => store.updateCustomer(cid, clean(rest)))
  );

  return server;
}

export function mcpHandler(store, options) {
  return async (req, res) => {
    if (req.method !== 'POST') {
      res.setHeader('Allow', 'POST');
      return res.status(405).json({ jsonrpc: '2.0', error: { code: -32000, message: 'Method not allowed.' }, id: null });
    }
    const server = buildServer(store, options);
    const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined, enableJsonResponse: true });
    res.on('close', () => {
      transport.close();
      server.close();
    });
    try {
      await server.connect(transport);
      await transport.handleRequest(req, res, req.body);
    } catch (e) {
      console.error('MCP-Fehler', e);
      if (!res.headersSent) res.status(500).json({ jsonrpc: '2.0', error: { code: -32603, message: 'Interner Fehler.' }, id: null });
    }
  };
}
