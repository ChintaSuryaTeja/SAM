import { useRef, useState } from 'react';
import type { ExcalidrawImperativeAPI } from '@excalidraw/excalidraw/types';
import { AccountControls, type SessionProps } from './AccountControls';
import { Canvas } from './Canvas';
import { ReferencePane } from './ReferencePane';
import { Wordmark } from './SignIn';
import { addCard, checklist, initialScene, reference, sceneKey, tabs, type Card, type Quote, type Tab } from './scene';
import { WorkspaceTabs, workspaceTabId } from './WorkspaceTabs';

const prototypeTabs = tabs.map((name, index) => ({ id: String(index), name }));

export function App({ member, csrfToken }: SessionProps) {
  const [tab, setTab] = useState<Tab>('Research notes');
  const [page, setPage] = useState(1);
  const [saveError, setSaveError] = useState(false);
  const [ready, setReady] = useState(false);
  const api = useRef<ExcalidrawImperativeAPI | null>(null);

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

  const active = String(tabs.indexOf(tab));

  return (
    <main className="app">
      <header className="app-header">
        <div className="project-title">
          <a className="workspace-home" href="/" aria-label="Projects"><Wordmark /></a>
          <div className="title-divider" aria-hidden="true" />
          <h1>Canvas prototype</h1>
        </div>
        <AccountControls member={member} csrfToken={csrfToken}>
          <div className="storage-status">
            <span className="status-dot" />
            Local workspace
          </div>
        </AccountControls>
      </header>
      {saveError && <p className="workspace-error" role="alert">Local save unavailable.</p>}
      <div className="workspace">
        <ReferencePane page={page} onPageChange={setPage} onQuote={insert} />
        <section className="board" aria-label="Project canvas">
          <div className="board-header">
            <WorkspaceTabs tabs={prototypeTabs} active={active} onSelect={(id) => selectTab(tabs[Number(id)])} />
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
          <div className="canvas" id="workspace-canvas" role="tabpanel" aria-labelledby={workspaceTabId(active)}>
            <Canvas key={tab} name={tab} storageKey={sceneKey(tab, member.id)} emptyScene={() => initialScene(tab)}
              onOpenSource={openSource} onSaveError={() => setSaveError(true)}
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
