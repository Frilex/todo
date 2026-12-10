import { useCallback, useEffect, useRef, useState } from 'react';
import { api, del, get, patch, post } from '../api.js';
import { useToast } from './Toast.jsx';
import RichEditor from './RichEditor.jsx';
import DurationInput from './DurationInput.jsx';
import { formatSize, todayISO } from '../util.js';

export default function TodoDetail({ id, customers, onClose, onChange }) {
  const toast = useToast();
  const [todo, setTodo] = useState(null);
  const [title, setTitle] = useState('');
  const [saving, setSaving] = useState(false);
  const [google, setGoogle] = useState(null);
  const dirty = useRef(false);
  const notesTimer = useRef(null);
  const pendingNotes = useRef(null);

  useEffect(() => {
    get(`/api/todos/${id}`)
      .then((t) => {
        setTodo(t);
        setTitle(t.title);
      })
      .catch((e) => {
        toast(e.status === 404 ? 'Dieses ToDo gibt es nicht mehr.' : e.message);
        onClose();
      });
  }, [id]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    get('/api/google').then(setGoogle).catch(() => {});
  }, []);

  const apply = useCallback((t) => {
    dirty.current = true;
    setTodo(t);
  }, []);

  const save = useCallback(
    async (fields) => {
      setSaving(true);
      try {
        const t = await patch(`/api/todos/${id}`, fields);
        apply(t);
        return t;
      } catch (e) {
        toast(e.message);
      } finally {
        setSaving(false);
      }
    },
    [id, apply, toast]
  );

  const flushNotes = useCallback(() => {
    clearTimeout(notesTimer.current);
    if (pendingNotes.current === null) return Promise.resolve();
    const notes = pendingNotes.current;
    pendingNotes.current = null;
    dirty.current = true;
    return api('PATCH', `/api/todos/${id}`, { notes }).catch((e) => toast(e.message));
  }, [id, toast]);

  const close = useCallback(async () => {
    await flushNotes();
    if (dirty.current) {
      dirty.current = false;
      onChange({ id });
    }
    onClose();
  }, [flushNotes, onChange, onClose, id]);

  // Save unsent notes if the dialog disappears some other way (e.g. browser back button).
  useEffect(
    () => () => {
      if (pendingNotes.current !== null) {
        fetch(`/api/todos/${id}`, {
          method: 'PATCH',
          keepalive: true,
          headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'todo-app' },
          body: JSON.stringify({ notes: pendingNotes.current }),
        });
      }
      if (dirty.current || pendingNotes.current !== null) onChange({ id });
    },
    [] // eslint-disable-line react-hooks/exhaustive-deps
  );

  useEffect(() => {
    const onKey = (e) => {
      if (e.key === 'Escape' && !e.defaultPrevented) close();
    };
    window.addEventListener('keydown', onKey);
    document.body.classList.add('modal-open');
    return () => {
      window.removeEventListener('keydown', onKey);
      document.body.classList.remove('modal-open');
    };
  }, [close]);

  if (!todo) {
    return (
      <div className="modal-backdrop">
        <div className="modal loading">Lade …</div>
      </div>
    );
  }

  const openSubs = todo.subtasks.filter((s) => !s.done).length;
  const customerOptions = customers.filter((c) => !c.archived || c.id === todo.customer_id);

  const saveTitle = () => {
    const t = title.trim();
    if (!t) setTitle(todo.title);
    else if (t !== todo.title) save({ title: t });
  };

  const toggleDone = () => {
    if (!todo.done && openSubs > 0) {
      toast(`Noch ${openSubs} offene Unteraufgabe${openSubs > 1 ? 'n' : ''}.`);
      return;
    }
    save({ done: !todo.done });
  };

  const changeCustomer = async (value) => {
    if (value === '__new') {
      const name = window.prompt('Name des neuen Kunden/Projekts:');
      if (!name?.trim()) return;
      try {
        const c = await post('/api/customers', { name: name.trim() });
        await save({ customer_id: c.id });
        onChange({ id }); // reloads the customer list
      } catch (e) {
        toast(e.message);
      }
      return;
    }
    save({ customer_id: value ? Number(value) : null });
  };

  const remove = async () => {
    if (!window.confirm(`„${todo.title}“ wirklich löschen? Anhänge werden ebenfalls gelöscht.`)) return;
    try {
      pendingNotes.current = null;
      await del(`/api/todos/${id}`);
      dirty.current = false;
      onChange({ id, deleted: true });
      onClose();
    } catch (e) {
      toast(e.message);
    }
  };

  return (
    <div className="modal-backdrop" onMouseDown={(e) => e.target === e.currentTarget && close()}>
      <div className="modal" role="dialog" aria-modal="true" aria-label={todo.title}>
        <div className="modal-head">
          <button
            type="button"
            className={`check big${todo.done ? ' on' : ''}${openSubs ? ' blocked' : ''}`}
            onClick={toggleDone}
            aria-label={todo.done ? 'Als offen markieren' : 'Als erledigt markieren'}
            title={openSubs ? 'Erst alle Unteraufgaben abhaken' : undefined}
          >
            <svg viewBox="0 0 16 16" aria-hidden="true">
              <path d="M3.5 8.5l3 3 6-7" />
            </svg>
          </button>
          <textarea
            className={`title-input${todo.done ? ' done' : ''}`}
            value={title}
            rows={1}
            onChange={(e) => setTitle(e.target.value.replace(/\n/g, ''))}
            onBlur={saveTitle}
            onKeyDown={(e) => {
              if (e.key === 'Enter') {
                e.preventDefault();
                e.target.blur();
              }
            }}
            aria-label="Titel"
          />
          <span className={`save-state${saving ? ' on' : ''}`}>Speichert …</span>
          <button className="btn icon close" onClick={close} aria-label="Schließen">
            ✕
          </button>
        </div>

        <div className="modal-body">
          <div className="fields">
            <label className="field">
              <span>Datum</span>
              <div className="inline">
                <input
                  type="date"
                  value={todo.date || ''}
                  onChange={(e) => save({ date: e.target.value || null })}
                />
                {todo.date ? (
                  <button className="btn ghost small" onClick={() => save({ date: null })} title="Ohne Datum">
                    ✕
                  </button>
                ) : (
                  <button className="btn ghost small" onClick={() => save({ date: todayISO() })}>
                    Heute
                  </button>
                )}
              </div>
            </label>
            <label className="field">
              <span>Uhrzeit</span>
              <div className="inline">
                <input
                  type="time"
                  value={todo.time || ''}
                  disabled={!todo.date}
                  title={!todo.date ? 'Erst ein Datum wählen' : undefined}
                  onChange={(e) => save({ time: e.target.value || null })}
                />
                {todo.time && (
                  <button className="btn ghost small" onClick={() => save({ time: null })} title="Ganzer Tag">
                    ✕
                  </button>
                )}
              </div>
            </label>
            <label className="field wide-mobile">
              <span>Kunde / Projekt</span>
              <select value={todo.customer_id ?? ''} onChange={(e) => changeCustomer(e.target.value)}>
                <option value="">– keine Zuordnung –</option>
                {customerOptions.map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.name}
                    {c.archived ? ' (archiviert)' : ''}
                  </option>
                ))}
                <option value="__new">+ Neu anlegen …</option>
              </select>
            </label>
            <div className="field wide-mobile">
              <span>Arbeitszeit</span>
              <DurationInput value={todo.work_minutes} onChange={(m) => save({ work_minutes: m })} />
            </div>
            {google?.configured && <GoogleField todo={todo} google={google} save={save} onUpdate={apply} />}
          </div>

          <Subtasks todo={todo} onUpdate={apply} toast={toast} />

          <section className="section">
            <h3>Notizen</h3>
            <RichEditor
              value={todo.notes}
              onChange={(html) => {
                pendingNotes.current = html;
                clearTimeout(notesTimer.current);
                notesTimer.current = setTimeout(flushNotes, 800);
              }}
            />
          </section>

          <Attachments todo={todo} onUpdate={apply} toast={toast} />
        </div>

        <div className="modal-foot">
          <button className="btn danger ghost" onClick={remove}>
            Löschen
          </button>
          <span className="muted small">
            Erstellt {new Date(todo.created_at.replace(' ', 'T') + 'Z').toLocaleDateString('de-DE')}
            {todo.done_at && ` · erledigt ${new Date(todo.done_at).toLocaleDateString('de-DE')}`}
          </span>
          <button className="btn primary" onClick={close}>
            Fertig
          </button>
        </div>
      </div>
    </div>
  );
}

function GoogleField({ todo, google, save, onUpdate }) {
  const toggle = async (on) => {
    const t = await save({ gcal: on });
    // The calendar is written in the background: fetch the result a moment later.
    if (t) setTimeout(() => get(`/api/todos/${todo.id}`).then(onUpdate).catch(() => {}), 2500);
  };
  let hint = null;
  if (!google.connected) {
    hint = (
      <>
        Erst unter <a href="#/einstellungen">⚙ Einstellungen</a> mit Google verbinden.
      </>
    );
  } else if (todo.gcal && todo.gcal_error) hint = <span className="error-text">Fehler: {todo.gcal_error}</span>;
  else if (todo.gcal && !todo.date) hint = 'Wird eingetragen, sobald ein Datum gesetzt ist.';
  else if (todo.gcal && todo.gcal_event_id) hint = `Im Kalender „${google.calendar_name || google.calendar_id}“${todo.time ? '' : ' (ganztägig)'}`;
  else if (todo.gcal) hint = 'Wird eingetragen …';
  return (
    <div className="field gcal-field">
      <span>Google Kalender</span>
      <label className="toggle">
        <input
          type="checkbox"
          checked={!!todo.gcal}
          disabled={!google.connected && !todo.gcal}
          onChange={(e) => toggle(e.target.checked)}
        />
        Als Termin eintragen
      </label>
      {hint && <div className="muted small">{hint}</div>}
    </div>
  );
}

function Subtasks({ todo, onUpdate, toast }) {
  const [text, setText] = useState('');
  const run = (p) => p.then(onUpdate).catch((e) => toast(e.message));
  const done = todo.subtasks.filter((s) => s.done).length;
  const total = todo.subtasks.length;

  const add = (e) => {
    e.preventDefault();
    const t = text.trim();
    if (!t) return;
    setText('');
    run(post(`/api/todos/${todo.id}/subtasks`, { title: t }));
  };

  return (
    <section className="section">
      <h3>
        Unteraufgaben
        {total > 0 && (
          <span className="muted small">
            {' '}
            {done} von {total} erledigt
          </span>
        )}
      </h3>
      {total > 0 && (
        <div className="progress" aria-hidden="true">
          <div style={{ width: `${(done / total) * 100}%` }} />
        </div>
      )}
      <ul className="subtasks">
        {todo.subtasks.map((s) => (
          <li key={s.id} className={s.done ? 'done' : ''}>
            <button
              type="button"
              className={`check small${s.done ? ' on' : ''}`}
              onClick={() => run(patch(`/api/subtasks/${s.id}`, { done: !s.done }))}
              aria-label={s.done ? 'Als offen markieren' : 'Abhaken'}
            >
              <svg viewBox="0 0 16 16" aria-hidden="true">
                <path d="M3.5 8.5l3 3 6-7" />
              </svg>
            </button>
            <input
              defaultValue={s.title}
              aria-label="Unteraufgabe"
              onBlur={(e) => {
                const v = e.target.value.trim();
                if (!v) e.target.value = s.title;
                else if (v !== s.title) run(patch(`/api/subtasks/${s.id}`, { title: v }));
              }}
              onKeyDown={(e) => e.key === 'Enter' && e.target.blur()}
            />
            <button
              type="button"
              className="btn icon ghost small"
              onClick={() => run(del(`/api/subtasks/${s.id}`))}
              aria-label="Unteraufgabe löschen"
            >
              ✕
            </button>
          </li>
        ))}
      </ul>
      <form className="add-sub" onSubmit={add}>
        <input value={text} onChange={(e) => setText(e.target.value)} placeholder="+ Unteraufgabe hinzufügen" />
        {text.trim() && <button className="btn small">Hinzufügen</button>}
      </form>
    </section>
  );
}

function Attachments({ todo, onUpdate, toast }) {
  const [busy, setBusy] = useState(false);
  const [drag, setDrag] = useState(false);
  const input = useRef(null);

  const upload = async (files) => {
    if (!files?.length) return;
    const fd = new FormData();
    [...files].forEach((f) => fd.append('files', f, f.name));
    setBusy(true);
    try {
      onUpdate(await post(`/api/todos/${todo.id}/attachments`, fd));
    } catch (e) {
      toast(e.message);
    } finally {
      setBusy(false);
      if (input.current) input.current.value = '';
    }
  };

  const remove = async (a) => {
    if (!window.confirm(`Anhang „${a.filename}“ löschen?`)) return;
    try {
      onUpdate(await del(`/api/attachments/${a.id}`));
    } catch (e) {
      toast(e.message);
    }
  };

  return (
    <section
      className={`section attachments${drag ? ' drag' : ''}`}
      onDragOver={(e) => {
        if (e.dataTransfer.types.includes('Files')) {
          e.preventDefault();
          setDrag(true);
        }
      }}
      onDragLeave={() => setDrag(false)}
      onDrop={(e) => {
        e.preventDefault();
        setDrag(false);
        upload(e.dataTransfer.files);
      }}
    >
      <h3>Anhänge</h3>
      {todo.attachments.length > 0 && (
        <ul className="files">
          {todo.attachments.map((a) => {
            const isImage = a.mime.startsWith('image/') && a.mime !== 'image/svg+xml';
            const url = `/api/attachments/${a.id}`;
            return (
              <li key={a.id}>
                <a
                  href={isImage || a.mime === 'application/pdf' ? `${url}?inline=1` : url}
                  target="_blank"
                  rel="noreferrer"
                  className="file-link"
                >
                  {isImage ? <img src={`${url}?inline=1`} alt="" loading="lazy" /> : <span className="file-icon">📄</span>}
                  <span className="file-name">{a.filename}</span>
                  <span className="muted small">{formatSize(a.size)}</span>
                </a>
                <button className="btn icon ghost small" onClick={() => remove(a)} aria-label="Anhang löschen">
                  ✕
                </button>
              </li>
            );
          })}
        </ul>
      )}
      <div className="dropzone" onClick={() => input.current?.click()} role="button" tabIndex={0}>
        {busy ? 'Lade hoch …' : 'Dateien hierher ziehen oder tippen zum Auswählen'}
      </div>
      <input ref={input} type="file" multiple hidden onChange={(e) => upload(e.target.files)} />
    </section>
  );
}
