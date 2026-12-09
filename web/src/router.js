import { useEffect, useState } from 'react';

function parseHash() {
  const h = window.location.hash.replace(/^#\/?/, '');
  const [path, query = ''] = h.split('?');
  const parts = path.split('/').filter(Boolean);
  const params = new URLSearchParams(query);
  const todo = params.get('todo') ? Number(params.get('todo')) : null;
  if (parts[0] === 'einstellungen') return { view: 'settings', todo };
  if (parts[0] === 'kunden') return { view: 'customers', customerId: parts[1] || null, todo };
  return { view: 'board', todo };
}

export function useRoute() {
  const [route, setRoute] = useState(parseHash);
  useEffect(() => {
    const on = () => {
      const r = parseHash();
      if (!r.todo) openedInApp = false;
      setRoute(r);
    };
    window.addEventListener('hashchange', on);
    return () => window.removeEventListener('hashchange', on);
  }, []);
  return route;
}

export function navigate(hash) {
  window.location.hash = hash;
}

// Opens a todo on top of the current view: the browser's back button closes it again.
let openedInApp = false;
export function openTodo(id) {
  const [path] = window.location.hash.split('?');
  openedInApp = true;
  navigate(`${path || '#/'}?todo=${id}`);
}

export function closeTodo() {
  if (openedInApp) {
    openedInApp = false;
    window.history.back();
  } else navigate(window.location.hash.split('?')[0] || '#/');
}
