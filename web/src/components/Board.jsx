import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  DndContext,
  DragOverlay,
  KeyboardSensor,
  MouseSensor,
  TouchSensor,
  closestCorners,
  pointerWithin,
  useDroppable,
  useSensor,
  useSensors,
} from '@dnd-kit/core';
import { SortableContext, arrayMove, sortableKeyboardCoordinates, useSortable, verticalListSortingStrategy } from '@dnd-kit/sortable';
import { CSS } from '@dnd-kit/utilities';
import { get, patch, post, put } from '../api.js';
import { openTodo } from '../router.js';
import { useToast } from './Toast.jsx';
import TodoCard from './TodoCard.jsx';
import { addDays, dayLabel, formatMinutes, parseISODate, relativeDay, sortColumn, todayISO } from '../util.js';

const DAYS = 14;
const OVERDUE = 'overdue';
const BACKLOG = 'backlog';

const stored = (key, fallback) => {
  try {
    const v = localStorage.getItem(key);
    return v === null ? fallback : JSON.parse(v);
  } catch {
    return fallback;
  }
};

// Collision detection: prefer the column/card under the pointer, fall back to the closest one.
function collision(args) {
  const hits = pointerWithin(args);
  return hits.length ? hits : closestCorners(args);
}

export default function Board({ customers, changed }) {
  const toast = useToast();
  const [today, setToday] = useState(todayISO);
  const [anchor, setAnchor] = useState(todayISO);
  const [byId, setById] = useState({});
  const [loaded, setLoaded] = useState(false);
  const [dragColumns, setColumns] = useState(null); // columnId -> [todoId], only while dragging
  const [activeId, setActiveId] = useState(null);
  const [filter, setFilter] = useState(() => stored('board.filter', 'all'));
  const [showDone, setShowDone] = useState(() => stored('board.showDone', true));
  const dragOrigin = useRef(null);
  const scroller = useRef(null);
  const loadSeq = useRef(0);

  const days = useMemo(() => Array.from({ length: DAYS }, (_, i) => addDays(anchor, i)), [anchor]);
  const customerById = useMemo(() => Object.fromEntries(customers.map((c) => [c.id, c])), [customers]);

  useEffect(() => localStorage.setItem('board.filter', JSON.stringify(filter)), [filter]);
  useEffect(() => localStorage.setItem('board.showDone', JSON.stringify(showDone)), [showDone]);

  const visible = useCallback(
    (t) => {
      if (!showDone && t.done) return false;
      if (filter === 'none') return t.customer_id === null;
      if (filter !== 'all') return t.customer_id === Number(filter);
      return true;
    },
    [filter, showDone]
  );

  const columnOf = useCallback(
    (t) => {
      if (!t.date) return BACKLOG;
      if (t.date < anchor && t.date < today && !t.done) return OVERDUE;
      return t.date;
    },
    [anchor, today]
  );

  const buildColumns = useCallback(
    (map) => {
      const cols = { [OVERDUE]: [], [BACKLOG]: [] };
      days.forEach((d) => (cols[d] = []));
      const groups = {};
      Object.values(map).forEach((t) => {
        if (!visible(t)) return;
        const c = columnOf(t);
        if (!(c in cols)) return;
        (groups[c] ||= []).push(t);
      });
      Object.entries(groups).forEach(([c, list]) => {
        cols[c] = (c === OVERDUE ? [...list].sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : 0)) : sortColumn(list)).map(
          (t) => t.id
        );
      });
      return cols;
    },
    [days, visible, columnOf]
  );

  const load = useCallback(async () => {
    const seq = ++loadSeq.current;
    const t = todayISO();
    setToday(t);
    try {
      const list = await get(`/api/board?from=${days[0]}&to=${days[days.length - 1]}&today=${t}`);
      if (seq !== loadSeq.current) return;
      setById(Object.fromEntries(list.map((x) => [x.id, x])));
      setLoaded(true);
    } catch (e) {
      toast(e.message);
    }
  }, [days, toast]);

  useEffect(() => {
    load();
  }, [load, changed]);

  // Sync when coming back to the tab or app (e.g. after editing on the phone).
  useEffect(() => {
    const on = () => document.visibilityState === 'visible' && !activeId && load();
    document.addEventListener('visibilitychange', on);
    return () => document.removeEventListener('visibilitychange', on);
  }, [load, activeId]);

  // Columns are derived from the data and the visible days. While a card is being dragged,
  // a temporary copy (dragColumns) holds the in-between state.
  const baseColumns = useMemo(() => buildColumns(byId), [byId, buildColumns]);
  const columns = activeId && dragColumns ? dragColumns : baseColumns;

  // Bring the first day (today by default) into view when the range changes.
  useEffect(() => {
    if (!window.matchMedia('(max-width: 700px)').matches) return; // on a PC the backlog stays in view
    const el = scroller.current?.querySelector(`[data-col="${anchor}"]`);
    if (el) scroller.current.scrollTo({ left: el.offsetLeft - scroller.current.offsetLeft - 8, behavior: 'auto' });
  }, [anchor, loaded]);

  const sensors = useSensors(
    useSensor(MouseSensor, { activationConstraint: { distance: 6 } }),
    useSensor(TouchSensor, { activationConstraint: { delay: 220, tolerance: 8 } }),
    useSensor(KeyboardSensor, { coordinateGetter: sortableKeyboardCoordinates })
  );

  const findColumn = (cid, cols = columns) => {
    if (cid in cols) return cid;
    return Object.keys(cols).find((k) => cols[k].includes(cid));
  };

  const onDragStart = ({ active }) => {
    setActiveId(active.id);
    dragOrigin.current = { column: findColumn(active.id, baseColumns), columns: baseColumns };
    setColumns(baseColumns);
    if (navigator.vibrate) navigator.vibrate(15);
  };

  const onDragOver = ({ active, over }) => {
    if (!over) return;
    setColumns((cols) => {
      const from = findColumn(active.id, cols);
      const to = findColumn(over.id, cols);
      if (!from || !to || from === to || to === OVERDUE) return cols;
      const target = cols[to];
      const overIndex = target.indexOf(over.id);
      const index = overIndex >= 0 ? overIndex : target.length;
      return {
        ...cols,
        [from]: cols[from].filter((x) => x !== active.id),
        [to]: [...target.slice(0, index), active.id, ...target.slice(index)],
      };
    });
  };

  const onDragCancel = () => {
    setActiveId(null);
    setColumns(dragOrigin.current?.columns ?? columns);
  };

  const onDragEnd = async ({ active, over }) => {
    const origin = dragOrigin.current;
    let cols = columns;
    const col = findColumn(active.id, cols);
    if (over && col && col === findColumn(over.id, cols) && active.id !== over.id && cols[col].includes(over.id)) {
      cols = { ...cols, [col]: arrayMove(cols[col], cols[col].indexOf(active.id), cols[col].indexOf(over.id)) };
    }
    const unchanged = col === origin.column && cols[col].join() === origin.columns[col].join();
    if (!over || !col || col === OVERDUE || unchanged) {
      setActiveId(null);
      setColumns(origin.columns);
      return;
    }
    const date = col === BACKLOG ? null : col;
    const ids = cols[col];
    // Optimistic update: new date and positions, then let the column re-sort.
    setById((m) => {
      const next = { ...m };
      ids.forEach((tid, pos) => {
        next[tid] = { ...next[tid], position: pos };
      });
      next[active.id] = { ...next[active.id], date, time: date ? next[active.id].time : null };
      return next;
    });
    setActiveId(null);
    try {
      await put(`/api/columns/${col}/order`, { ids });
    } catch (e) {
      toast(e.message);
      load();
    }
  };

  const toggleDone = async (t) => {
    if (!t.done && t.subtask_done < t.subtask_count) {
      toast('Erst alle Unteraufgaben abhaken.');
      openTodo(t.id);
      return;
    }
    setById((m) => ({ ...m, [t.id]: { ...t, done: t.done ? 0 : 1 } }));
    try {
      await patch(`/api/todos/${t.id}`, { done: !t.done });
    } catch (e) {
      toast(e.message);
      load();
    }
  };

  const addTodo = async (column, text) => {
    let title = text.trim();
    let time = null;
    const m = title.match(/^([01]?\d|2[0-3])[:.]([0-5]\d)\s+(.+)$/);
    if (m && column !== BACKLOG) {
      time = `${m[1].padStart(2, '0')}:${m[2]}`;
      title = m[3];
    }
    const customer_id = filter !== 'all' && filter !== 'none' ? Number(filter) : null;
    try {
      const t = await post('/api/todos', { title, date: column === BACKLOG ? null : column, time, customer_id });
      setById((map) => ({ ...map, [t.id]: t }));
    } catch (e) {
      toast(e.message);
    }
  };

  if (!loaded) return <div className="board-loading">Lade …</div>;

  // Keep the overdue column in place while dragging its last card out, so the layout doesn't jump.
  const showOverdue = columns[OVERDUE].length > 0 || (activeId && dragOrigin.current?.columns[OVERDUE].length > 0);
  const columnIds = [...(showOverdue ? [OVERDUE] : []), BACKLOG, ...days];
  const active = activeId ? byId[activeId] : null;

  return (
    <div className="board-wrap">
      <div className="board-toolbar">
        <div className="range-nav">
          <button className="btn icon" onClick={() => setAnchor(addDays(anchor, -7))} aria-label="Eine Woche zurück">
            ‹
          </button>
          <button className="btn small" onClick={() => setAnchor(todayISO())} disabled={anchor === today}>
            Heute
          </button>
          <button className="btn icon" onClick={() => setAnchor(addDays(anchor, 7))} aria-label="Eine Woche vor">
            ›
          </button>
          <input
            type="date"
            className="date-jump"
            value={anchor}
            onChange={(e) => e.target.value && setAnchor(e.target.value)}
            aria-label="Zu Datum springen"
          />
        </div>
        <div className="board-filters">
          <select value={filter} onChange={(e) => setFilter(e.target.value)} aria-label="Nach Kunde filtern">
            <option value="all">Alle Kunden/Projekte</option>
            <option value="none">Ohne Zuordnung</option>
            {customers
              .filter((c) => !c.archived || String(c.id) === filter)
              .map((c) => (
                <option key={c.id} value={c.id}>
                  {c.name}
                </option>
              ))}
          </select>
          <label className="toggle">
            <input type="checkbox" checked={showDone} onChange={(e) => setShowDone(e.target.checked)} />
            Erledigte
          </label>
        </div>
      </div>

      <DndContext
        sensors={sensors}
        collisionDetection={collision}
        onDragStart={onDragStart}
        onDragOver={onDragOver}
        onDragEnd={onDragEnd}
        onDragCancel={onDragCancel}
      >
        <div className="board" ref={scroller}>
          {columnIds.map((cid) => (
            <Column
              key={cid}
              id={cid}
              today={today}
              items={(columns[cid] || []).map((x) => byId[x]).filter(Boolean)}
              customerById={customerById}
              onToggle={toggleDone}
              onAdd={addTodo}
            />
          ))}
        </div>
        <DragOverlay dropAnimation={null}>
          {active ? <TodoCard todo={active} customer={customerById[active.customer_id]} overlay showDate={!!active.date} /> : null}
        </DragOverlay>
      </DndContext>
    </div>
  );
}

function Column({ id, today, items, customerById, onToggle, onAdd }) {
  const { setNodeRef, isOver } = useDroppable({ id, disabled: id === OVERDUE });
  const [adding, setAdding] = useState(false);
  const [text, setText] = useState('');

  let title, sub, cls = 'column';
  if (id === OVERDUE) {
    title = 'Überfällig';
    sub = 'Auf einen Tag ziehen';
    cls += ' overdue';
  } else if (id === BACKLOG) {
    title = 'Ohne Datum';
    sub = 'Noch nicht eingeplant';
    cls += ' backlog';
  } else {
    const l = dayLabel(id);
    const rel = relativeDay(id);
    title = (
      <>
        {l.weekday} <span className="col-date">{l.date}</span>
      </>
    );
    sub = rel;
    if (id === today) cls += ' today';
    if (id < today) cls += ' past';
    const wd = parseISODate(id).getDay();
    if (wd === 0 || wd === 6) cls += ' weekend';
  }
  if (isOver) cls += ' over';

  const open = items.filter((t) => !t.done).length;
  const minutes = items.reduce((s, t) => s + (t.work_minutes || 0), 0);

  const submit = (e) => {
    e.preventDefault();
    if (text.trim()) onAdd(id, text);
    setText('');
  };

  return (
    <section className={cls} data-col={id}>
      <header className="column-head">
        <div>
          <h2>{title}</h2>
          {sub && <div className="column-sub">{sub}</div>}
        </div>
        <div className="column-meta">
          {open > 0 && <span className="pill">{open}</span>}
          {minutes > 0 && <span className="column-time">{formatMinutes(minutes)}</span>}
        </div>
      </header>
      <SortableContext id={id} items={items.map((t) => t.id)} strategy={verticalListSortingStrategy}>
        <div className="column-body" ref={setNodeRef}>
          {items.map((t) => (
            <SortableCard
              key={t.id}
              todo={t}
              customer={customerById[t.customer_id]}
              onToggle={onToggle}
              showDate={id === OVERDUE}
            />
          ))}
          {!items.length && id !== OVERDUE && <div className="column-empty">Nichts geplant</div>}
        </div>
      </SortableContext>
      {id !== OVERDUE &&
        (adding ? (
          <form className="quick-add" onSubmit={submit}>
            <input
              autoFocus
              value={text}
              placeholder={id === BACKLOG ? 'Titel …' : 'Titel, optional mit Uhrzeit: 14:30 Termin'}
              onChange={(e) => setText(e.target.value)}
              onBlur={() => !text.trim() && setAdding(false)}
              onKeyDown={(e) => e.key === 'Escape' && (setText(''), setAdding(false))}
            />
            <button className="btn primary small" disabled={!text.trim()}>
              Hinzufügen
            </button>
          </form>
        ) : (
          <button className="add-btn" onClick={() => setAdding(true)}>
            + ToDo hinzufügen
          </button>
        ))}
    </section>
  );
}

function SortableCard({ todo, customer, onToggle, showDate }) {
  const { attributes, listeners, setNodeRef, transform, transition, isDragging } = useSortable({ id: todo.id });
  const style = { transform: CSS.Translate.toString(transform), transition };
  return (
    <div ref={setNodeRef} style={style} className={isDragging ? 'dragging-source' : ''} {...attributes} {...listeners}>
      <TodoCard todo={todo} customer={customer} onToggle={onToggle} showDate={showDate} onOpen={() => openTodo(todo.id)} />
    </div>
  );
}
