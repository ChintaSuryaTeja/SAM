import type { ExcalidrawElement } from '@excalidraw/excalidraw/element/types';
import { useEffect, useState } from 'react';
import { canvasStorageKeys, copyCanvasElements, readCanvasStorage, readLegacyElements, type CanvasDraft } from './canvasDrafts';
import type { WorkspaceTab } from './WorkspaceTabs';

type RemovedDraft = { key: string; name: string; savedAt?: number; elements: ExcalidrawElement[] };
const dateFormat = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'short' });

function findRemovedDrafts(prefix: string, tabs: WorkspaceTab[]) {
  const activeIds = new Set(tabs.map(({ id }) => id));
  const drafts: RemovedDraft[] = [];
  for (const key of canvasStorageKeys(prefix)) {
    const [tabId, kind] = key.slice(prefix.length).split(':');
    if (!tabId || activeIds.has(tabId)) continue;
    if (!kind) {
      const elements = readLegacyElements(key);
      if (elements.length) drafts.push({ key, name: 'Earlier canvas draft', elements });
    } else if (kind === 'draft') {
      const draft = readCanvasStorage<CanvasDraft>(key);
      if (!Array.isArray(draft?.changes) || !draft.changes.length) continue;
      drafts.push({
        key,
        name: draft.tabName || 'Canvas draft',
        savedAt: Number.isFinite(draft.savedAt) ? draft.savedAt : undefined,
        elements: draft.changes.flatMap((change) => change?.element ? [change.element] : []),
      });
    }
  }
  return drafts.sort((left, right) => (right.savedAt ?? 0) - (left.savedAt ?? 0));
}

export function RemovedCanvasDrafts({ prefix, tabs }: { prefix: string; tabs: WorkspaceTab[] }) {
  const [drafts, setDrafts] = useState<RemovedDraft[]>([]);
  const [feedback, setFeedback] = useState('');

  useEffect(() => {
    setDrafts(findRemovedDrafts(prefix, tabs));
    function update(event: StorageEvent) {
      if (!event.key || event.key.startsWith(prefix)) setDrafts(findRemovedDrafts(prefix, tabs));
    }
    window.addEventListener('storage', update);
    return () => window.removeEventListener('storage', update);
  }, [prefix, tabs]);

  if (!drafts.length) return null;

  async function copy(draft: RemovedDraft) {
    try {
      setFeedback(await copyCanvasElements(draft.elements) ? 'Draft copied. Paste it into the canvas where you want to keep it.'
        : 'This draft has no elements to copy.');
    } catch {
      setFeedback('Clipboard access is unavailable. Your draft is kept in this browser.');
    }
  }

  return <details className="canvas-recovery removed-canvas-drafts">
    <summary>{drafts.length === 1 ? 'Draft from a removed canvas tab' : 'Drafts from removed canvas tabs'}</summary>
    <ul>
      {drafts.map((draft) => <li key={draft.key}>
        <div>
          <strong>{draft.name}</strong>
          {!!draft.savedAt && <span>{dateFormat.format(draft.savedAt)}</span>}
        </div>
        <button type="button" className="secondary-button" onClick={() => void copy(draft)}>Copy draft</button>
      </li>)}
    </ul>
    {feedback && <p role="status">{feedback}</p>}
  </details>;
}
