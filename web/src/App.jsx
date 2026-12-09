import { Suspense, lazy, useCallback, useEffect, useState } from 'react';
import { get, post, setUnauthorizedHandler } from './api.js';
import Login from './components/Login.jsx';
import Board from './components/Board.jsx';
import Customers from './components/Customers.jsx';
import Settings from './components/Settings.jsx';
import { ToastProvider, useToast } from './components/Toast.jsx';
import ErrorBoundary from './components/ErrorBoundary.jsx';
import { closeTodo, useRoute } from './router.js';

const TodoDetail = lazy(() => import('./components/TodoDetail.jsx'));

function Shell({ username, onLogout }) {
  const route = useRoute();
  const toast = useToast();
  const [customers, setCustomers] = useState([]);
  const [changed, setChanged] = useState(null); // last todo changed in the detail view

  const loadCustomers = useCallback(() => {
    get('/api/customers').then(setCustomers).catch((e) => toast(e.message));
  }, [toast]);
  useEffect(loadCustomers, [loadCustomers]);

  return (
    <div className="app">
      <header className="topbar">
        <a className="brand" href="#/">
          <img src="/icons/icon.svg" alt="" width="26" height="26" />
          <span>ToDo</span>
        </a>
        <nav className="tabs">
          <a href="#/" className={route.view === 'board' ? 'active' : ''}>Board</a>
          <a href="#/kunden" className={route.view === 'customers' ? 'active' : ''}>Kunden &amp; Projekte</a>
        </nav>
        <a href="#/einstellungen" className={`settings-link${route.view === 'settings' ? ' active' : ''}`} title="Claude-Zugriff" aria-label="Claude-Zugriff">
          ⚙
        </a>
        <button className="btn ghost small logout" onClick={onLogout} title={`Abmelden (${username})`}>
          Abmelden
        </button>
      </header>
      <main className="main">
        <ErrorBoundary key={route.view}>
          {route.view === 'board' && <Board customers={customers} changed={changed} />}
          {route.view === 'settings' && <Settings />}
          {route.view === 'customers' && (
            <Customers customers={customers} reload={loadCustomers} selectedId={route.customerId} changed={changed} />
          )}
        </ErrorBoundary>
      </main>
      {route.todo && (
        <Suspense fallback={null}>
        <TodoDetail
          key={route.todo}
          id={route.todo}
          customers={customers}
          onClose={closeTodo}
          onChange={(t) => {
            setChanged({ ...t, _stamp: Date.now() });
            loadCustomers();
          }}
        />
        </Suspense>
      )}
    </div>
  );
}

export default function App() {
  const [session, setSession] = useState(null);

  useEffect(() => {
    setUnauthorizedHandler(() => setSession({ authenticated: false }));
    get('/api/session')
      .then(setSession)
      .catch(() => setSession({ authenticated: false }));
  }, []);

  if (!session) return <div className="splash" />;
  return (
    <ToastProvider>
      {session.authenticated ? (
        <Shell
          username={session.username}
          onLogout={() => post('/api/logout').finally(() => setSession({ authenticated: false }))}
        />
      ) : (
        <Login onLogin={setSession} />
      )}
    </ToastProvider>
  );
}
