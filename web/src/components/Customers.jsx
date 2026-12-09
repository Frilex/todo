import { useEffect, useState } from 'react';
import { del, get, patch, post } from '../api.js';
import { navigate, openTodo } from '../router.js';
import { useToast } from './Toast.jsx';
import { CUSTOMER_COLORS, formatDate, formatMinutes } from '../util.js';

export default function Customers({ customers, reload, selectedId, changed }) {
  const [showArchived, setShowArchived] = useState(false);
  const list = customers.filter((c) => showArchived || !c.archived);
  const archivedCount = customers.filter((c) => c.archived).length;

  return (
    <div className={`customers${selectedId ? ' has-selection' : ''}`}>
      <aside className="customer-list">
        <div className="customer-list-head">
          <h1>Kunden &amp; Projekte</h1>
          <button className="btn primary small" onClick={() => navigate('#/kunden/neu')}>
            + Neu
          </button>
        </div>
        {!customers.length && (
          <p className="muted empty-hint">
            Noch keine Kunden oder Projekte. Lege den ersten an, um ToDos zuordnen zu können.
          </p>
        )}
        <ul>
          {list.map((c) => (
            <li key={c.id}>
              <a href={`#/kunden/${c.id}`} className={String(c.id) === selectedId ? 'active' : ''}>
                <span className="dot" style={{ background: c.color }} />
                <span className="customer-name">
                  {c.name}
                  {!!c.archived && <span className="muted small"> (archiviert)</span>}
                </span>
                <span className="customer-stats muted small">
                  {c.open_count > 0 && `${c.open_count} offen`}
                  {c.open_count > 0 && c.total_minutes > 0 && ' · '}
                  {c.total_minutes > 0 && formatMinutes(c.total_minutes)}
                </span>
              </a>
            </li>
          ))}
        </ul>
        {archivedCount > 0 && (
          <label className="toggle archived-toggle">
            <input type="checkbox" checked={showArchived} onChange={(e) => setShowArchived(e.target.checked)} />
            Archivierte anzeigen ({archivedCount})
          </label>
        )}
      </aside>
      <section className="customer-detail">
        {selectedId ? (
          <CustomerEditor key={selectedId} id={selectedId} reload={reload} changed={changed} />
        ) : (
          <div className="placeholder muted">Kunde oder Projekt auswählen oder neu anlegen.</div>
        )}
      </section>
    </div>
  );
}

function CustomerEditor({ id, reload, changed }) {
  const toast = useToast();
  const isNew = id === 'neu';
  const [form, setForm] = useState(isNew ? { name: '', color: CUSTOMER_COLORS[0], contact: '', notes: '', archived: 0 } : null);
  const [todos, setTodos] = useState([]);
  const [saved, setSaved] = useState(null);

  useEffect(() => {
    if (isNew) return;
    get(`/api/customers/${id}`)
      .then((c) => {
        const { todos: t, ...rest } = c;
        setForm((f) => f ?? rest);
        setSaved(rest);
        setTodos(t);
      })
      .catch((e) => {
        toast(e.message);
        navigate('#/kunden');
      });
  }, [id, isNew, changed, toast]);

  if (!form) return <div className="placeholder muted">Lade …</div>;

  const set = (k) => (e) => setForm({ ...form, [k]: e.target.value });
  const dirty = isNew || !saved || ['name', 'color', 'contact', 'notes'].some((k) => form[k] !== saved[k]);

  const submit = async (e) => {
    e.preventDefault();
    const body = { name: form.name, color: form.color, contact: form.contact, notes: form.notes };
    try {
      if (isNew) {
        const c = await post('/api/customers', body);
        reload();
        navigate(`#/kunden/${c.id}`);
      } else {
        const c = await patch(`/api/customers/${id}`, body);
        setSaved(c);
        setForm(c);
        reload();
        toast('Gespeichert', 'ok');
      }
    } catch (err) {
      toast(err.message);
    }
  };

  const toggleArchive = async () => {
    try {
      const c = await patch(`/api/customers/${id}`, { archived: !form.archived });
      setForm({ ...form, archived: c.archived });
      setSaved((s) => ({ ...s, archived: c.archived }));
      reload();
    } catch (err) {
      toast(err.message);
    }
  };

  const remove = async () => {
    const msg = todos.length
      ? `„${form.name}“ löschen? ${todos.length} ToDo(s) bleiben erhalten, verlieren aber die Zuordnung. Tipp: Archivieren blendet den Eintrag nur aus.`
      : `„${form.name}“ löschen?`;
    if (!window.confirm(msg)) return;
    try {
      await del(`/api/customers/${id}`);
      reload();
      navigate('#/kunden');
    } catch (err) {
      toast(err.message);
    }
  };

  const open = todos.filter((t) => !t.done);
  const done = todos.filter((t) => t.done);
  const minutes = (list) => list.reduce((s, t) => s + t.work_minutes, 0);

  return (
    <div className="customer-editor">
      <a className="back-link" href="#/kunden">
        ‹ Alle Kunden &amp; Projekte
      </a>
      <form onSubmit={submit} className="customer-form">
        <label className="field">
          <span>Name</span>
          <input value={form.name} onChange={set('name')} required maxLength={200} autoFocus={isNew} placeholder="z. B. Müller GmbH oder Website-Relaunch" />
        </label>
        <div className="field">
          <span>Farbe</span>
          <div className="swatches">
            {CUSTOMER_COLORS.map((c) => (
              <button
                type="button"
                key={c}
                className={`swatch${form.color === c ? ' on' : ''}`}
                style={{ background: c }}
                onClick={() => setForm({ ...form, color: c })}
                aria-label={`Farbe ${c}`}
              />
            ))}
            <input type="color" value={form.color} onChange={set('color')} aria-label="Eigene Farbe" />
          </div>
        </div>
        <label className="field">
          <span>Kontakt</span>
          <textarea rows={3} value={form.contact} onChange={set('contact')} placeholder="Ansprechpartner, Telefon, E-Mail …" />
        </label>
        <label className="field">
          <span>Notizen</span>
          <textarea rows={4} value={form.notes} onChange={set('notes')} />
        </label>
        <div className="form-actions">
          <button className="btn primary" disabled={!dirty || !form.name.trim()}>
            {isNew ? 'Anlegen' : 'Speichern'}
          </button>
          {!isNew && (
            <>
              <button type="button" className="btn ghost" onClick={toggleArchive}>
                {form.archived ? 'Wiederherstellen' : 'Archivieren'}
              </button>
              <button type="button" className="btn ghost danger" onClick={remove}>
                Löschen
              </button>
            </>
          )}
        </div>
      </form>

      {!isNew && (
        <div className="customer-todos">
          <h3>
            ToDos{' '}
            <span className="muted small">
              {open.length} offen · {done.length} erledigt
              {minutes(todos) > 0 && ` · gesamt ${formatMinutes(minutes(todos))}`}
            </span>
          </h3>
          {!todos.length && <p className="muted">Noch keine ToDos zugeordnet.</p>}
          <ul className="todo-list">
            {todos.map((t) => (
              <li key={t.id} className={t.done ? 'done' : ''}>
                <button type="button" onClick={() => openTodo(t.id)}>
                  <span className="todo-list-title">{t.title}</span>
                  <span className="muted small">
                    {formatDate(t.date)}
                    {t.time && `, ${t.time}`}
                    {t.work_minutes > 0 && ` · ${formatMinutes(t.work_minutes)}`}
                  </span>
                </button>
              </li>
            ))}
          </ul>
        </div>
      )}
    </div>
  );
}
