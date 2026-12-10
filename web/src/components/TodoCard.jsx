import { formatDate, formatMinutes } from '../util.js';

export default function TodoCard({ todo: t, customer, onToggle, onOpen, overlay, showDate }) {
  const blocked = !t.done && t.subtask_done < t.subtask_count;
  return (
    <article
      className={`card${t.done ? ' done' : ''}${overlay ? ' overlay' : ''}`}
      style={customer ? { '--cust': customer.color } : undefined}
      onClick={onOpen}
    >
      <div className="card-row">
        <button
          type="button"
          className={`check${t.done ? ' on' : ''}${blocked ? ' blocked' : ''}`}
          aria-label={t.done ? 'Als offen markieren' : 'Als erledigt markieren'}
          title={blocked ? 'Erst alle Unteraufgaben abhaken' : undefined}
          onClick={(e) => {
            e.stopPropagation();
            onToggle?.(t);
          }}
          onKeyDown={(e) => e.stopPropagation()}
        >
          <svg viewBox="0 0 16 16" aria-hidden="true">
            <path d="M3.5 8.5l3 3 6-7" />
          </svg>
        </button>
        <div className="card-main">
          {(t.time || showDate) && (
            <div className="card-when">
              {showDate && <span>{formatDate(t.date)}</span>}
              {t.time && <span className="time">{t.time}</span>}
            </div>
          )}
          <div className="card-title">{t.title}</div>
          {(customer || !!t.gcal || t.subtask_count > 0 || t.attachment_count > 0 || t.has_notes || t.work_minutes > 0) && (
            <div className="card-meta">
              {customer && <span className="cust-tag">{customer.name}</span>}
              {t.subtask_count > 0 && (
                <span className={t.subtask_done === t.subtask_count ? 'ok' : ''} title="Unteraufgaben">
                  ☑ {t.subtask_done}/{t.subtask_count}
                </span>
              )}
              {t.attachment_count > 0 && <span title="Anhänge">📎 {t.attachment_count}</span>}
              {!!t.has_notes && <span title="Notizen">≡</span>}
              {t.work_minutes > 0 && <span title="Arbeitszeit">⏱ {formatMinutes(t.work_minutes)}</span>}
              {!!t.gcal && (
                <span className={t.gcal_failed ? 'gcal-failed' : ''} title={t.gcal_failed ? 'Google Kalender: Fehler' : 'Im Google Kalender'}>
                  📅
                </span>
              )}
            </div>
          )}
        </div>
      </div>
    </article>
  );
}
