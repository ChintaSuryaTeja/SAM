import { viewportCoordsToSceneCoords } from '@excalidraw/excalidraw';
import type { ExcalidrawImperativeAPI } from '@excalidraw/excalidraw/types';
import { useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore, type CSSProperties, type MutableRefObject } from 'react';
import { Canvas } from './Canvas';
import { projectDraftPrefix } from './canvasDrafts';
import { listTemplates, newList } from './canvasLists';
import { CanvasSync, type CanvasStatus, type Scene } from './canvasSync';
import { useProjectImages } from './projectImages';
import { addCard, addSticky, emptyScene, isQuote, quoteDragType, type Quote } from './scene';
import type { Member } from './WorkspaceSession';
import { workspaceTabId, type WorkspaceTab } from './WorkspaceTabs';

const colors = [
  { label: 'Yellow', value: '#ffe58b' },
  { label: 'Green', value: '#bfe2bc' },
  { label: 'Pink', value: '#fbc8d2' },
  { label: 'Blue', value: '#bcdcf8' },
];

type Props = {
  projectId: string;
  tab: WorkspaceTab;
  member: Member;
  members: Member[];
  csrfToken: string;
  quoteInserter: MutableRefObject<((card: Quote) => void) | null>;
  onOpenSource: (source: Quote['source']) => void;
};

export function ProjectCanvas(props: Props) {
  const { projectId, tab } = props;
  const path = '/api/projects/' + projectId + '/tabs/' + tab.id + '/canvas';
  const [result, setResult] = useState<Scene | 'error' | 'removed'>();
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    const controller = new AbortController();
    void (async () => {
      try {
        const response = await fetch(path, { signal: controller.signal });
        if (response.status === 401) location.replace('/sign-in');
        if (response.status === 404) {
          if (!controller.signal.aborted) setResult('removed');
          return;
        }
        if (!response.ok) throw new Error('Canvas unavailable');
        const scene = await response.json() as Scene;
        if (!controller.signal.aborted) setResult(scene);
      } catch {
        if (!controller.signal.aborted) setResult('error');
      }
    })();
    return () => controller.abort();
  }, [path, attempt]);

  if (!result || typeof result === 'string') {
    return <div className="canvas-loading" id="workspace-canvas" role="tabpanel" aria-labelledby={workspaceTabId(tab.id)}>
      {result === 'error' ? <>
        <p role="alert">Could not open this canvas.</p>
        <button className="secondary-button" onClick={() => {
          setResult(undefined);
          setAttempt(attempt + 1);
        }}>Try again</button>
      </> : result === 'removed' ? <>
        <p role="alert">This tab was removed. Reload the project to recover any browser draft.</p>
        <button className="secondary-button" onClick={() => location.reload()}>Reload project</button>
      </> : <p role="status">Opening canvas…</p>}
    </div>;
  }
  return <LiveProjectCanvas {...props} scene={result} path={path} />;
}

function LiveProjectCanvas({ projectId, tab, member, members, csrfToken, scene, path, quoteInserter, onOpenSource }:
  Props & { scene: Scene; path: string }) {
  const [status, setStatus] = useState<CanvasStatus>();
  const [api, setApi] = useState<ExcalidrawImperativeAPI>();
  const [color, setColor] = useState(colors[0].value);
  const [feedback, setFeedback] = useState('');
  const picker = useRef<HTMLInputElement>(null);
  const board = useRef<HTMLDivElement>(null);
  const [sync] = useState(() => new CanvasSync(
    path, csrfToken, member, projectDraftPrefix(member.id, projectId) + tab.id, tab.name, scene, setStatus,
  ));

  useEffect(() => sync.setTabName(tab.name), [sync, tab.name]);

  useEffect(() => {
    sync.start();
    return () => sync.stop();
  }, [sync]);

  async function copy(legacy = false) {
    try {
      setFeedback(await sync.copyDraft(legacy) ? 'Copied. Paste into the canvas where you want to keep these elements.'
        : 'This draft contains only deletions.');
    } catch {
      setFeedback('Clipboard access is unavailable. Your draft is kept in this browser.');
    }
  }

  const selected = status?.selected;
  const readOnly = !!(status?.showingShared || status?.removed);
  useLayoutEffect(() => {
    if (!api || readOnly) return;
    quoteInserter.current = (card) => addCard(api, card);
    return () => { quoteInserter.current = null; };
  }, [api, quoteInserter, readOnly]);
  const images = useProjectImages(api, csrfToken, readOnly);
  const insertImages = useRef(images.insert);
  insertImages.current = images.insert;
  useEffect(() => {
    function pasteImages(event: ClipboardEvent) {
      const target = event.target;
      const files = event.clipboardData?.files;
      if (!files?.length || !(target instanceof HTMLElement)) return;
      if (target.closest('input, textarea, select, [contenteditable="true"], [role="dialog"]')) return;
      if (!board.current?.contains(target) && target !== document.body) return;
      if (document.querySelector('[role="dialog"][aria-modal="true"]')) return;
      event.preventDefault();
      event.stopImmediatePropagation();
      void insertImages.current([...files]);
    }
    document.addEventListener('paste', pasteImages, true);
    return () => document.removeEventListener('paste', pasteImages, true);
  }, []);
  return <>
    <div className="canvas-controls" aria-label="Shared canvas controls">
      <div className="canvas-insert">
        <div className="sticky-controls">
          <button className="secondary-button" disabled={!api || readOnly}
            onClick={() => { if (api) addSticky(api, color); }}>+ Sticky note</button>
          <select aria-label="Sticky note color" value={color} disabled={readOnly} onChange={(event) => setColor(event.target.value)}
            style={{ '--note-color': color } as CSSProperties}>
            {colors.map(({ label, value }) => <option key={value} value={value}>{label}</option>)}
          </select>
        </div>
        <button className="secondary-button" disabled={!api || readOnly}
          onClick={() => { if (api) addCard(api, { kind: 'text', heading: 'Heading', emphasis: 'Bold text', bullet: 'List item' }); }}>
          + Text block
        </button>
        <button type="button" className="secondary-button" disabled={!api || readOnly || images.uploading}
          onClick={() => picker.current?.click()}>{images.uploading ? 'Adding image…' : '+ Image'}</button>
        <input ref={picker} type="file" aria-label="Canvas image files" accept="image/jpeg,image/png,image/webp" multiple hidden
          onChange={(event) => {
            const files = [...(event.target.files ?? [])];
            event.target.value = '';
            void images.insert(files);
          }} />
        <select className="secondary-button" aria-label="Add list" disabled={!api || readOnly} value=""
          onChange={(event) => {
            const template = event.target.value;
            if (api && (template === 'checklist' || template === 'leads')) addCard(api, newList(template));
          }}>
          <option value="" disabled>+ List</option>
          <option value="checklist">{listTemplates.checklist}</option>
          <option value="leads">{listTemplates.leads}</option>
        </select>
        <button className="secondary-button" disabled={!api}
          onClick={() => api?.scrollToContent(undefined, { fitToViewport: true, viewportZoomFactor: 0.82, maxZoom: 1 })}>
          Fit view
        </button>
      </div>
      <div className="canvas-connection">
        {!!status?.members.length && <ul className="canvas-members" aria-label="Founders in this canvas">
          {status.members.map((peer) => <li key={peer.id} title={peer.display_name} aria-label={peer.display_name}
            style={{ '--peer-color': peer.avatar_color } as CSSProperties}>
            {peer.display_name.trim().split(/\s+/).slice(0, 2).map((name) => name[0]).join('')}
          </li>)}
        </ul>}
        <span className="canvas-save-status" role="status">
          <span className={status?.connected ? 'live-dot connected' : 'live-dot'} aria-hidden="true" />
          {status?.status ?? 'Connecting…'}
        </span>
      </div>
    </div>
    {(status?.warning || status?.hasLegacy || status?.parked || status?.recoveryAvailable || feedback) && <div className="canvas-recovery">
      {status?.warning && <p role="alert">{status.warning}</p>}
      {status?.conflict && <div className="canvas-recovery-actions">
        <button className="secondary-button" onClick={() => void copy()}>Copy draft elements</button>
        {!status.removed && <>
          <button className="secondary-button" onClick={sync.toggleDraft}>{status.showingShared ? 'Show my draft' : 'Preview shared canvas'}</button>
          <button className="secondary-button" onClick={sync.keepDraftAndContinue}>Keep draft and continue</button>
        </>}
      </div>}
      {!status?.conflict && status?.parked && <button className="secondary-button" onClick={() => void copy()}>Copy saved draft</button>}
      {status?.recoveryAvailable && <button className="secondary-button" onClick={sync.recoverEarlier}>Recover earlier draft</button>}
      {!!status?.hasLegacy && <div className="canvas-recovery-actions">
        <span>Earlier browser draft</span>
        {status.importAvailable && <button className="secondary-button" onClick={sync.importLegacy}>Import into this canvas</button>}
        <button className="secondary-button" onClick={() => void copy(true)}>Copy earlier draft</button>
      </div>}
      {feedback && <p role="status">{feedback}</p>}
    </div>}
    {(images.feedback || images.missing) && <div className="canvas-recovery">
      {images.feedback && <p role="alert">{images.feedback}</p>}
      {images.missing && <div className="canvas-recovery-actions">
        <p role="status">Some images could not load.</p>
        <button type="button" className="secondary-button" onClick={images.retry}>Retry images</button>
      </div>}
    </div>}
    <div className="canvas shared-canvas" ref={board} id="workspace-canvas" role="tabpanel" aria-labelledby={workspaceTabId(tab.id)}
      data-list-selected={status?.listSelected || undefined}
      onPointerLeave={() => sync.pointer(null)} onPointerCancel={() => sync.gesture(false)}
      onDragOverCapture={(event) => {
        if (event.dataTransfer.types.includes(quoteDragType)) {
          event.preventDefault();
          event.stopPropagation();
          event.dataTransfer.dropEffect = readOnly || !api ? 'none' : 'copy';
          return;
        }
        if (!event.dataTransfer.types.includes('Files')) return;
        event.preventDefault();
        event.dataTransfer.dropEffect = readOnly || images.uploading ? 'none' : 'copy';
      }}
      onDropCapture={(event) => {
        if (event.dataTransfer.types.includes(quoteDragType)) {
          event.preventDefault();
          event.stopPropagation();
          if (!api || readOnly) return;
          let card: unknown;
          try {
            card = JSON.parse(event.dataTransfer.getData(quoteDragType));
          } catch {
            return;
          }
          if (!isQuote(card)) return;
          const point = viewportCoordsToSceneCoords({ clientX: event.clientX, clientY: event.clientY }, api.getAppState());
          addCard(api, card, point);
          return;
        }
        if (!event.dataTransfer.files.length) return;
        event.preventDefault();
        event.stopPropagation();
        if (!api) return;
        const point = viewportCoordsToSceneCoords({ clientX: event.clientX, clientY: event.clientY }, api.getAppState());
        void images.insert([...event.dataTransfer.files], point);
      }}>
      <Canvas name={tab.name} emptyScene={() => ({ ...emptyScene(), elements: sync.initialElements() })}
        onOpenSource={onOpenSource}
        onReady={(instance) => { sync.attach(instance); setApi(instance); }}
        onSceneChange={(elements, state) => { sync.changed(elements, state); images.hydrate(elements); }}
        onPaste={images.paste} members={members} onPointerUpdate={({ pointer }) => sync.pointer(pointer)}
        onPointerDown={() => sync.gesture(true)} onPointerUp={() => sync.gesture(false)}
        viewOnly={readOnly} />
      <RemoteCursors sync={sync} />
      {selected && <div className="canvas-attribution">
        <span>Created by {selected.creator.display_name}</span>
        <span>Edited by {selected.editor.display_name}</span>
      </div>}
    </div>
  </>;
}

function RemoteCursors({ sync }: { sync: CanvasSync }) {
  const cursors = useSyncExternalStore(sync.subscribeCursors, sync.readCursors);
  return <div className="remote-cursors">
    {cursors.map(({ id, member, x, y, nearRight }) => <div className={'remote-cursor' + (nearRight ? ' near-right' : '')} key={id}
      style={{ transform: 'translate(' + x + 'px,' + y + 'px)', '--peer-color': member.avatar_color } as CSSProperties}>
      <span className="remote-cursor-tip" aria-hidden="true" />
      <span className="remote-cursor-name">{member.display_name}</span>
    </div>)}
  </div>;
}
