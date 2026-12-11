import { useRef, useState, type KeyboardEvent } from 'react';
import type { ExcalidrawImperativeAPI } from '@excalidraw/excalidraw/types';
import { Canvas } from './Canvas';
import { ReferencePane } from './ReferencePane';
import { Wordmark } from './SignIn';
import type { Member } from './WorkspaceSession';
import { addCard, checklist, reference, tabs, type Card, type Quote, type Tab } from './scene';

export function App({ member, csrfToken }: { member: Member; csrfToken: string }) {
  const [tab, setTab] = useState<Tab>('Research notes');
  const [page, setPage] = useState(1);
  const [saveError, setSaveError] = useState(false);
  const [ready, setReady] = useState(false);
  const [signingOut, setSigningOut] = useState(false);
  const [signOutError, setSignOutError] = useState(false);
  const api = useRef<ExcalidrawImperativeAPI | null>(null);

  async function signOut() {
    setSigningOut(true);
    setSignOutError(false);
    try {
      const response = await fetch('/api/auth/logout', {
        method: 'POST', headers: { 'X-SAM-CSRF': csrfToken },
      });
      if (!response.ok && response.status !== 401) throw new Error('Sign-out unavailable');
      const channel = new BroadcastChannel('sam:session');
      channel.postMessage('sign-out');
      channel.close();
      window.location.replace('/sign-in');
    } catch {
      setSignOutError(true);
      setSigningOut(false);
    }
  }

  function insert(card: Card) {
    if (api.current) addCard(api.current, card);
  }

  function openSource(source: Quote['source']) {
    if (source.documentId === reference.id) setPage(source.page);
  }

  function selectTab(next: Tab) {
    if (next === tab) return;
    api.current = null;
    setReady(false);
    setTab(next);
  }

  function navigateTabs(event: KeyboardEvent<HTMLButtonElement>) {
    const direction = { ArrowRight: 1, ArrowLeft: -1 }[event.key];
    if (!direction && event.key !== 'Home' && event.key !== 'End') return;
    event.preventDefault();

    const relativeIndex = (tabs.indexOf(tab) + (direction ?? 0) + tabs.length) % tabs.length;
    const index = event.key === 'Home' ? 0 : event.key === 'End' ? tabs.length - 1 : relativeIndex;
    selectTab(tabs[index]);
    document.getElementById(`workspace-tab-${index}`)?.focus();
  }

  return (
    <main className="app">
      <header className="app-header">
        <div className="project-title">
          <Wordmark />
          <div className="title-divider" aria-hidden="true" />
          <h1>Canvas prototype</h1>
        </div>
        <div className="account-controls">
          <div className="storage-status">
            <span className="status-dot" />
            Local workspace
          </div>
          <span className="member-profile" title={member.display_name}>
            <span className="member-avatar" style={{ backgroundColor: member.avatar_color }} aria-hidden="true" />
            <span>{member.display_name}</span>
          </span>
          <button className="sign-out" type="button" disabled={signingOut} onClick={signOut}>Sign out</button>
        </div>
      </header>
      {saveError && <p className="workspace-error" role="alert">Local save unavailable.</p>}
      {signOutError && <p className="workspace-error" role="alert">Could not sign out. Try again.</p>}
      <div className="workspace">
        <ReferencePane page={page} onPageChange={setPage} onQuote={insert} />
        <section className="board" aria-label="Project canvas">
          <div className="board-header">
            <div className="board-tabs" role="tablist" aria-label="Canvas tabs">
              {tabs.map((item, index) => (
                <button type="button" role="tab" key={item} id={`workspace-tab-${index}`}
                  aria-selected={tab === item} aria-controls="workspace-canvas" tabIndex={tab === item ? 0 : -1}
                  onClick={() => selectTab(item)} onKeyDown={navigateTabs}>{item}</button>
              ))}
            </div>
            <div className="insert-actions" aria-label="Canvas elements">
              <button type="button" className="secondary-button" disabled={!ready}
                onClick={() => insert(checklist('New item', 'Another item'))}>
                <span aria-hidden="true">+</span> Checklist
              </button>
              <button type="button" className="secondary-button" disabled={!ready}
                onClick={() => insert({ kind: 'text', heading: 'Heading', emphasis: 'Bold text', bullet: 'List item' })}>
                <span aria-hidden="true">+</span> Text block
              </button>
              <button type="button" className="secondary-button" disabled={!ready}
                onClick={() => api.current?.scrollToContent(undefined, { fitToViewport: true, viewportZoomFactor: 0.82, maxZoom: 1 })}>
                Fit view
              </button>
            </div>
          </div>
          <div className="canvas" id="workspace-canvas" role="tabpanel" aria-labelledby={`workspace-tab-${tabs.indexOf(tab)}`}>
            <Canvas key={tab} tab={tab} memberId={member.id} onOpenSource={openSource} onSaveError={() => setSaveError(true)}
              onReady={(instance) => {
                api.current = instance;
                setReady(true);
              }} />
          </div>
        </section>
      </div>
    </main>
  );
}
