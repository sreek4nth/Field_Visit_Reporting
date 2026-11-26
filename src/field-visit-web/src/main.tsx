import { StrictMode, useCallback, useEffect, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { ActivatePage } from './ActivatePage';
import { api, ApiError, resetRequestToken, type Session } from './api';
import { ExecutiveHome } from './ExecutiveHome';
import { firebaseEnvironment } from './firebase';
import { OwnerReports } from './OwnerReports';
import { OwnerSetup } from './OwnerSetup';
import { SignInPage } from './SignInPage';
import './styles.css';

type Connection = 'checking' | 'connected' | 'unavailable';

const connectionMessages: Record<Connection, string> = {
  checking: 'Checking connection…',
  connected: 'Connected to the server',
  unavailable: 'The server is unavailable. Check your connection and try again.',
};

export type Navigate = (path: string, replace?: boolean) => void;

function usePath(): [string, Navigate] {
  const [path, setPath] = useState(() => window.location.pathname);

  useEffect(() => {
    const onPop = () => setPath(window.location.pathname);
    window.addEventListener('popstate', onPop);
    return () => window.removeEventListener('popstate', onPop);
  }, []);

  const navigate = useCallback<Navigate>((to, replace = false) => {
    if (to !== window.location.pathname) {
      if (replace) window.history.replaceState(null, '', to);
      else window.history.pushState(null, '', to);
    }
    setPath(to);
  }, []);

  return [path, navigate];
}

function homeFor(session: Session) {
  return session.role === 'owner' ? '/reports' : '/visit';
}

function App() {
  const [path, navigate] = usePath();
  const [connection, setConnection] = useState<Connection>('checking');
  // undefined = not known yet, null = signed out
  const [session, setSession] = useState<Session | null | undefined>(undefined);
  const [notice, setNotice] = useState('');
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    let cancelled = false;
    setConnection('checking');
    (async () => {
      try {
        const status = await api.status();
        if (status?.service !== 'field-visit' || status?.status !== 'ready') throw new Error('Unexpected status response');
        const current = await api.getSession();
        if (cancelled) return;
        setConnection('connected');
        setSession(current);
      } catch {
        if (!cancelled) setConnection('unavailable');
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [attempt]);

  // Route guard: send people to the screen that matches their session.
  useEffect(() => {
    if (session === undefined || path === '/activate') return;
    if (session === null && path !== '/sign-in') navigate('/sign-in', true);
    if (session && (path === '/' || path === '/sign-in')) navigate(homeFor(session), true);
    if (session?.role === 'executive' && path === '/visit') navigate('/visit', true);
    if (session?.role === 'owner' && path !== '/reports' && path !== '/setup') navigate('/reports', true);
  }, [session, path, navigate]);

  const onSignedIn = (next: Session) => {
    resetRequestToken();
    setNotice('');
    setSession(next);
    navigate(homeFor(next), true);
  };

  /** Called when the server says the session is no longer valid (expired or deactivated). */
  const onSessionEnded = useCallback(() => {
    resetRequestToken();
    setSession(null);
    setNotice('Your session has ended. Sign in again.');
    navigate('/sign-in', true);
  }, [navigate]);

  const signOut = async () => {
    try {
      await api.signOut();
    } catch (error) {
      if (!(error instanceof ApiError) || error.isNetwork) {
        setNotice('Could not reach the server to sign out. Try again.');
        return;
      }
    }
    resetRequestToken();
    setSession(null);
    setNotice('You have signed out.');
    navigate('/sign-in', true);
  };

  let content = null;
  if (path === '/activate') {
    content = <ActivatePage navigate={navigate} />;
  } else if (connection === 'connected' && session === null) {
    content = <SignInPage notice={notice} onSignedIn={onSignedIn} />;
  } else if (connection === 'connected' && session?.role === 'owner') {
        content = (
      <>
        <nav className="tabs" aria-label="Owner">
          <a href="/reports" aria-current={path === '/setup' ? undefined : 'page'}
            onClick={(e) => { e.preventDefault(); navigate('/reports'); }}>Reports</a>
          <a href="/setup" aria-current={path === '/setup' ? 'page' : undefined}
            onClick={(e) => { e.preventDefault(); navigate('/setup'); }}>Setup</a>
        </nav>
        {path === '/setup' ? <OwnerSetup onSessionEnded={onSessionEnded} /> : <OwnerReports onSessionEnded={onSessionEnded} />}
      </>
    );
  } else if (connection === 'connected' && session?.role === 'executive') {
    content = <ExecutiveHome onSessionEnded={onSessionEnded} />;
  }

  return (
    <>
      <header className="topbar">
        <div className="topbar-inner">
          <span className="brand">
            <img src="/icons/app-192.png" className="brand-icon" width="32" height="32" alt="" />
            Field Visit Reporting
          </span>
          {session && path !== '/activate' && (
            <span className="account">
              <span className="account-name">
                {session.displayName} · {session.role === 'owner' ? 'Owner' : 'Executive'}
              </span>
              <button type="button" className="link-button" onClick={signOut}>Sign out</button>
            </span>
          )}
        </div>
      </header>
      <main className="shell">
        {content}
        <section className="connection" aria-labelledby="connection-title">
          <h2 id="connection-title">Server connection</h2>
          <p role="status" data-state={connection}>{connectionMessages[connection]}</p>
                   {connection === 'unavailable' && (
            <button type="button" onClick={() => setAttempt((n) => n + 1)}>Try again</button>
          )}
          <p className="release" title={`Built ${__APP_BUILT_AT__}`}>
            Version {__APP_REVISION__} · {firebaseEnvironment.emulator ? 'emulator' : firebaseEnvironment.projectId}
          </p>
        </section>
      </main>
    </>
  );
}

const root = document.getElementById('root');
if (!root) throw new Error('Missing app root');
createRoot(root).render(<StrictMode><App /></StrictMode>);