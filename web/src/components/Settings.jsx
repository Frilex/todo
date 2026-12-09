import { useEffect, useState } from 'react';
import { del, get } from '../api.js';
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
