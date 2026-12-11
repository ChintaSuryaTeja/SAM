import { lazy, Suspense, useEffect, useState } from 'react';
import { Dashboard, ProjectPage } from './Projects';

const App = lazy(() => import('./App').then(({ App }) => ({ default: App })));

export type Member = { id: string; display_name: string; avatar_color: string };
type Session = { member: Member; csrf_token: string };

export function WorkspaceSession() {
  const [session, setSession] = useState<Session>();
  const [unavailable, setUnavailable] = useState(false);
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    const controller = new AbortController();
    let request = 0;
    const accountChannel = new BroadcastChannel('sam:session');

    async function check() {
      const currentRequest = ++request;
      try {
        const response = await fetch('/api/auth/session', { signal: controller.signal });
        if (controller.signal.aborted || currentRequest !== request) return;
        if (response.status === 401) {
          setSession(undefined);
          window.location.replace('/sign-in');
        } else if (response.ok) {
          const current: Session = await response.json();
          if (!controller.signal.aborted && currentRequest === request) {
            setSession(current);
            setUnavailable(false);
          }
        } else throw new Error('Session unavailable');
      } catch {
        if (!controller.signal.aborted && currentRequest === request) setUnavailable(true);
      }
    }

    function restore(event: PageTransitionEvent) {
      if (event.persisted) window.location.reload();
    }

    void check();
    const interval = window.setInterval(check, 60_000);
    accountChannel.addEventListener('message', check);
    window.addEventListener('focus', check);
    window.addEventListener('pageshow', restore);
    return () => {
      controller.abort();
      window.clearInterval(interval);
      accountChannel.close();
      window.removeEventListener('focus', check);
      window.removeEventListener('pageshow', restore);
    };
  }, [attempt]);

  if (!session && unavailable) {
    return <main className="session-status"><p role="alert">Could not open the workspace.</p>
      <button className="secondary-button" onClick={() => setAttempt(attempt + 1)}>Try again</button></main>;
  }
  const path = window.location.pathname.replace(/\/+$/, '') || '/';
  const loading = <main className="session-status" role="status">Opening {path === '/prototype' ? 'workspace' : 'projects'}…</main>;
  if (!session) return loading;
  const props = { member: session.member, csrfToken: session.csrf_token };

  if (path === '/' || path === '/index.html') return <Dashboard key={session.member.id} {...props} />;
  if (path.startsWith('/projects/')) {
    return <ProjectPage key={session.member.id} id={path.split('/')[2]} {...props} />;
  }

  return (
    <Suspense fallback={loading}>
      <App key={session.member.id} {...props} />
    </Suspense>
  );
}
