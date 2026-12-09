export const pad = (n) => String(n).padStart(2, '0');

export function toISODate(d) {
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}
export function parseISODate(s) {
  const [y, m, d] = s.split('-').map(Number);
  return new Date(y, m - 1, d);
}
export function addDays(iso, n) {
  const d = parseISODate(iso);
  d.setDate(d.getDate() + n);
  return toISODate(d);
}
export const todayISO = () => toISODate(new Date());

const WEEKDAYS = ['So', 'Mo', 'Di', 'Mi', 'Do', 'Fr', 'Sa'];
const WEEKDAYS_LONG = ['Sonntag', 'Montag', 'Dienstag', 'Mittwoch', 'Donnerstag', 'Freitag', 'Samstag'];

export function dayLabel(iso) {
  const d = parseISODate(iso);
  return { weekday: WEEKDAYS_LONG[d.getDay()], short: WEEKDAYS[d.getDay()], date: `${pad(d.getDate())}.${pad(d.getMonth() + 1)}.` };
}
export function formatDate(iso) {
  if (!iso) return 'Ohne Datum';
  const d = parseISODate(iso);
  return `${WEEKDAYS[d.getDay()]}, ${pad(d.getDate())}.${pad(d.getMonth() + 1)}.${d.getFullYear()}`;
}
export function relativeDay(iso) {
  const t = todayISO();
  if (iso === t) return 'Heute';
  if (iso === addDays(t, 1)) return 'Morgen';
  if (iso === addDays(t, -1)) return 'Gestern';
  return null;
}

export function formatMinutes(min) {
  if (!min) return '';
  const h = Math.floor(min / 60);
  const m = min % 60;
  if (!h) return `${m} Min.`;
  if (!m) return `${h} Std.`;
  return `${h}:${pad(m)} Std.`;
}

export function formatSize(bytes) {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(0)} KB`;
  return `${(bytes / 1024 / 1024).toFixed(1).replace('.', ',')} MB`;
}

// Turns a full todo (detail view) into the shape the board uses.
export function toSummary(t) {
  return {
    id: t.id,
    title: t.title,
    date: t.date,
    time: t.time,
    position: t.position,
    customer_id: t.customer_id,
    work_minutes: t.work_minutes,
    done: t.done,
    done_at: t.done_at,
    subtask_count: t.subtasks.length,
    subtask_done: t.subtasks.filter((s) => s.done).length,
    attachment_count: t.attachments.length,
    has_notes: t.notes && t.notes !== '<p></p>' ? 1 : 0,
  };
}

// Order inside a day: open before done; open ones with a time first (by time), then by position.
export function sortColumn(items) {
  return [...items].sort((a, b) => {
    if (a.done !== b.done) return a.done - b.done;
    const at = a.time || '99:99';
    const bt = b.time || '99:99';
    if (at !== bt) return at < bt ? -1 : 1;
    return a.position - b.position || a.id - b.id;
  });
}

export const CUSTOMER_COLORS = [
  '#3b5bdb', '#1c7ed6', '#0ca678', '#37b24d', '#f59f00', '#f76707', '#e03131', '#d6336c', '#ae3ec9', '#7048e8', '#495057', '#868e96',
];
