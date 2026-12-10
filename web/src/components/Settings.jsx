import { useEffect, useState } from 'react';
import { del, get, patch, post } from '../api.js';
import { useToast } from './Toast.jsx';

export default function Settings() {
  const toast = useToast();
  const [connections, setConnections] = useState(null);
  const url = `${window.location.origin}/mcp`;

  useEffect(() => {
    get('/api/connections').then(setConnections).catch((e) => toast(e.message));
  }, [toast]);

  const copy = async () => {
    try {
      await navigator.clipboard.writeText(url);
      toast('Adresse kopiert', 'ok');
    } catch {
      toast('Kopieren nicht möglich, bitte von Hand markieren.');
    }
  };

  const revoke = async (c) => {
    if (!window.confirm(`Verbindung „${c.client_name || 'Claude'}“ trennen? Claude muss sich danach neu anmelden.`)) return;
    try {
      setConnections(await del(`/api/connections/${encodeURIComponent(c.client_id)}`));
    } catch (e) {
      toast(e.message);
    }
  };

  const fmt = (s) => (s ? new Date(s.replace(' ', 'T') + 'Z').toLocaleString('de-DE', { dateStyle: 'medium', timeStyle: 'short' }) : '–');

  return (
    <div className="settings">
      <GoogleCalendar />

      <section className="settings-card">
        <h1>Claude-Zugriff</h1>
        <p>
          Füge die App in Claude als eigenen Connector hinzu, dann kann Claude deine ToDos, Unteraufgaben und Kunden/Projekte
          lesen und bearbeiten.
        </p>
        <ol className="steps">
          <li>
            In Claude (claude.ai oder Desktop-App): <b>Customize → Connectors → + Add → Add custom connector</b> (auf Deutsch
            entsprechend „Anpassen → Connectors“).
          </li>
          <li>
            Diese Adresse eintragen und auf <b>Continue</b> klicken:
            <div className="copy-row">
              <code>{url}</code>
              <button className="btn small" onClick={copy}>
                Kopieren
              </button>
            </div>
          </li>
          <li>
            Name prüfen (z. B. „ToDo“), Anmeldung „OAuth“ bestätigen, <b>Add</b> und dann <b>Connect</b> klicken. Es öffnet sich
            diese App: anmelden und „Erlauben“ wählen.
          </li>
        </ol>
      </section>

      <section className="settings-card">
        <h2>Verbundene Zugänge</h2>
        {connections === null && <p className="muted">Lade …</p>}
        {connections?.length === 0 && <p className="muted">Noch keine Verbindung.</p>}
        {connections?.length > 0 && (
          <ul className="connections">
            {connections.map((c) => (
              <li key={c.client_id}>
                <div>
                  <b>{c.client_name || 'Claude'}</b>
                  <div className="muted small">
                    verbunden {fmt(c.created_at)} · zuletzt aktiv {fmt(c.last_used_at)}
                  </div>
                </div>
                <button className="btn small ghost danger" onClick={() => revoke(c)}>
                  Trennen
                </button>
              </li>
            ))}
          </ul>
        )}
      </section>
    </div>
  );
}

function GoogleCalendar() {
  const toast = useToast();
  const [g, setG] = useState(null);
  const [calendars, setCalendars] = useState(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    get('/api/google').then(setG).catch((e) => toast(e.message));
    // Result of the Google sign-in, passed back in the address.
    const params = new URLSearchParams(window.location.hash.split('?')[1] || '');
    const result = params.get('google');
    if (result === 'ok') toast('Google Kalender verbunden', 'ok');
    if (result === 'error') toast(`Google: ${params.get('msg') || 'Verbinden fehlgeschlagen.'}`);
    if (result) window.history.replaceState(null, '', '#/einstellungen');
  }, [toast]);

  useEffect(() => {
    if (g?.connected && !g.error && calendars === null) {
      get('/api/google/calendars')
        .then(setCalendars)
        .catch(() => setCalendars([]));
    }
  }, [g, calendars]);

  const run = async (p) => {
    setBusy(true);
    try {
      setG(await p);
    } catch (e) {
      toast(e.message);
    } finally {
      setBusy(false);
    }
  };

  const disconnect = () => {
    if (!window.confirm('Google Kalender trennen? Bereits eingetragene Termine bleiben im Kalender.')) return;
    setCalendars(null);
    run(del('/api/google'));
  };

  if (!g) return null;

  return (
    <section className="settings-card">
      <h1>Google Kalender</h1>
      <p>
        Bei einem ToDo „Als Termin eintragen“ anhaken, dann erscheint es als Termin in deinem Google Kalender. Änderungen an
        Titel, Datum, Uhrzeit, Notizen und Unteraufgaben werden übernommen; Haken entfernen oder ToDo löschen entfernt den
        Termin. ToDos ohne Uhrzeit werden ganztägige Termine.
      </p>
      {!g.configured && (
        <>
          <p className="muted">
            Noch nicht eingerichtet: Im Stack die Umgebungsvariablen <code>GOOGLE_CLIENT_ID</code> und{' '}
            <code>GOOGLE_CLIENT_SECRET</code> setzen (Anleitung im README). Als autorisierte Weiterleitungs-URI bei Google
            diese Adresse eintragen:
          </p>
          <div className="copy-row">
            <code>{g.redirect_uri}</code>
          </div>
        </>
      )}
      {g.configured && !g.connected && (
        <a className="btn primary" href="/api/google/connect">
          Mit Google verbinden
        </a>
      )}
      {g.connected && (
        <>
          {g.error && (
            <p className="error-text">
              {g.error}{' '}
              <a className="btn small" href="/api/google/connect">
                Neu verbinden
              </a>
            </p>
          )}
          <p>
            Verbunden{g.email ? <> als <b>{g.email}</b></> : null}.
            {g.failed_todos > 0 && <span className="error-text"> {g.failed_todos} ToDo(s) konnten nicht übertragen werden.</span>}
          </p>
          <div className="google-row">
            <span>Kalender:</span>
            <select
              value={g.calendar_id}
              disabled={busy || !calendars?.length}
              onChange={(e) => {
                const c = calendars.find((x) => x.id === e.target.value);
                run(patch('/api/google', { calendar_id: e.target.value, calendar_name: c?.name }));
              }}
            >
              {!calendars?.some((c) => c.id === g.calendar_id) && <option value={g.calendar_id}>{g.calendar_name || g.calendar_id}</option>}
              {calendars?.map((c) => (
                <option key={c.id} value={c.id}>
                  {c.name}
                  {c.primary ? ' (Hauptkalender)' : ''}
                </option>
              ))}
            </select>
          </div>
          <div className="google-row">
            <span>Dauer von Terminen mit Uhrzeit:</span>
            <select
              value={g.event_minutes}
              disabled={busy}
              onChange={(e) => run(patch('/api/google', { event_minutes: Number(e.target.value) }))}
            >
              {[15, 30, 45, 60, 90, 120, 180, 240].map((m) => (
                <option key={m} value={m}>
                  {m < 60 ? `${m} Min.` : `${m / 60} Std.`.replace('.5 Std.', ',5 Std.')}
                </option>
              ))}
              {![15, 30, 45, 60, 90, 120, 180, 240].includes(g.event_minutes) && (
                <option value={g.event_minutes}>{g.event_minutes} Min.</option>
              )}
            </select>
          </div>
          <div className="google-row">
            <button className="btn small" disabled={busy} onClick={() => run(post('/api/google/sync'))}>
              Jetzt abgleichen
            </button>
            <button className="btn small ghost danger" disabled={busy} onClick={disconnect}>
              Trennen
            </button>
          </div>
        </>
      )}
    </section>
  );
}
