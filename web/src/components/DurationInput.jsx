import { useEffect, useRef, useState } from 'react';

// Hours + minutes, stored as total minutes.
export default function DurationInput({ value, onChange }) {
  const [h, setH] = useState('');
  const [m, setM] = useState('');
  const editing = useRef(false);

  // Take the saved value, unless the user is still typing in one of the two fields.
  useEffect(() => {
    if (editing.current) return;
    setH(value ? String(Math.floor(value / 60)) : '');
    setM(value ? String(value % 60) : '');
  }, [value]);

  const commit = (hh = h, mm = m) => {
    const total = (parseInt(hh, 10) || 0) * 60 + (parseInt(mm, 10) || 0);
    if (total < 0 || total > 100000) return;
    if (total !== (value || 0)) onChange(total);
    else {
      setH(value ? String(Math.floor(value / 60)) : '');
      setM(value ? String(value % 60) : '');
    }
  };

  const add = (min) => onChange(Math.max(0, (value || 0) + min));

  return (
    <div className="duration">
      <label>
        <input
          type="number"
          inputMode="numeric"
          min="0"
          placeholder="0"
          value={h}
          onChange={(e) => setH(e.target.value)}
          onFocus={() => (editing.current = true)}
          onBlur={() => {
            editing.current = false;
            commit();
          }}
          onKeyDown={(e) => e.key === 'Enter' && e.target.blur()}
          aria-label="Stunden"
        />
        <span>Std.</span>
      </label>
      <label>
        <input
          type="number"
          inputMode="numeric"
          min="0"
          step="5"
          placeholder="0"
          value={m}
          onChange={(e) => setM(e.target.value)}
          onFocus={() => (editing.current = true)}
          onBlur={() => {
            editing.current = false;
            commit();
          }}
          onKeyDown={(e) => e.key === 'Enter' && e.target.blur()}
          aria-label="Minuten"
        />
        <span>Min.</span>
      </label>
      <div className="duration-quick">
        <button type="button" className="btn small ghost" onClick={() => add(15)}>
          +15 Min.
        </button>
        <button type="button" className="btn small ghost" onClick={() => add(60)}>
          +1 Std.
        </button>
      </div>
    </div>
  );
}
