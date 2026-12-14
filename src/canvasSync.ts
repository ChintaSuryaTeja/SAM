import { CaptureUpdateAction, sceneCoordsToViewportCoords } from '@excalidraw/excalidraw';
import type { ExcalidrawElement } from '@excalidraw/excalidraw/element/types';
import type { AppState, ExcalidrawImperativeAPI } from '@excalidraw/excalidraw/types';
import {
  canvasStorageKeys, copyCanvasElements, isSharedElement, readCanvasStorage, readLegacyElements,
  type CanvasChange as Change, type CanvasDraft as Draft,
} from './canvasDrafts';
import type { Member } from './WorkspaceSession';
import { getCard } from './scene';

type Element = ExcalidrawElement;
type Point = { x: number; y: number };
type Record = { revision: number; element: Element; creator: Member; editor: Member };
export type Scene = { revision: number; records: Record[] };
type Preview = { cursor: Point | null; elements: Element[] };
type LiveMessage =
  | { type: 'ready'; id: string; members: { [id: string]: Member } }
  | { type: 'join'; id: string; member: Member }
  | { type: 'leave'; id: string }
  | { type: 'preview'; id: string; preview: Preview }
  | { type: 'scene'; scene: Scene };
export type RemoteCursor = Point & { id: string; member: Member; nearRight: boolean };
export type CanvasStatus = {
  connected: boolean;
  status: string;
  warning: string;
  conflict: boolean;
  removed: boolean;
  parked: boolean;
  recoveryAvailable: boolean;
  hasLegacy: boolean;
  importAvailable: boolean;
  showingShared: boolean;
  members: Member[];
  listSelected: boolean;
  selected?: Record;
};

function marker(element: Element) {
  return [element.version, element.versionNonce, element.index, element.isDeleted].join('/');
}

function token() {
  try {
    const key = 'sam:canvas:browser-tab';
    const id = sessionStorage.getItem(key) ?? crypto.randomUUID();
    sessionStorage.setItem(key, id);
    return id;
  } catch {
    return crypto.randomUUID();
  }
}

function earlierDraft(prefix: string, activeKey: string) {
  let latest: { key: string; draft: Draft } | undefined;
  for (const key of canvasStorageKeys(prefix)) {
    if (key === activeKey || key === activeKey + ':parked') continue;
    const draft = readCanvasStorage<Draft>(key);
    if (draft && Array.isArray(draft.changes) && draft.changes.length
      && (!latest || (draft.savedAt ?? 0) > (latest.draft.savedAt ?? 0))) {
      latest = { key, draft };
    }
  }
  return latest;
}

function sort(elements: Iterable<Element>) {
  return [...elements].sort((a, b) => {
    const left = a.index ?? '';
    const right = b.index ?? '';
    return left < right ? -1 : left > right ? 1 : a.id.localeCompare(b.id);
  });
}

export class CanvasSync {
  private readonly records = new Map<string, Record>();
  private readonly pending = new Map<string, Change>();
  private readonly observed = new Map<string, string>();
  private readonly displayedRevisions = new Map<string, number>();
  private readonly members = new Map<string, Member>();
  private readonly previews = new Map<string, Preview>();
  private readonly key: string;
  private readonly legacy: Element[];
  private api?: ExcalidrawImperativeAPI;
  private socket?: WebSocket;
  private revision: number;
  private peerId?: string;
  private closed = false;
  private drawing = false;
  private applying = false;
  private saving = false;
  private emptyOnly = false;
  private conflict = false;
  private removed = false;
  private showingShared = false;
  private connected = false;
  private parked: Draft | null;
  private recovery?: { key: string; draft: Draft };
  private cursor: Point | null = null;
  private selectedId?: string;
  private message = '';
  private storageFailed = false;
  private saveTimer?: number;
  private draftTimer?: number;
  private reconnectTimer?: number;
  private frame?: number;
  private previewTimer?: number;
  private retries = 0;
  private lastStatus = '';
  private lastPreview = '';
  private viewport = '';
  private lastCursorView = '';
  private renderNeeded = false;
  private cursors: RemoteCursor[] = [];
  private cursorListeners = new Set<() => void>();

  constructor(
    private readonly path: string,
    private readonly csrf: string,
    private readonly member: Member,
    storageKey: string,
    private tabName: string,
    scene: Scene,
    private readonly report: (status: CanvasStatus) => void,
  ) {
    const prefix = storageKey + ':draft:';
    this.key = prefix + token();
    this.recovery = earlierDraft(prefix, this.key);
    this.legacy = readLegacyElements(storageKey);
    this.parked = readCanvasStorage<Draft>(this.key + ':parked');
    this.revision = scene.revision;
    for (const record of scene.records) this.records.set(record.element.id, record);
    const draft = readCanvasStorage<Draft>(this.key);
    if (Array.isArray(draft?.changes)) {
      for (const change of draft.changes) this.pending.set(change.element.id, change);
      this.emptyOnly = !!draft.emptyOnly;
    }
    this.observe(this.elements());
  }

  initialElements() {
    return structuredClone(this.elements());
  }

  readCursors = () => this.cursors;

  subscribeCursors = (listener: () => void) => {
    this.cursorListeners.add(listener);
    return () => { this.cursorListeners.delete(listener); };
  };

  attach = (api: ExcalidrawImperativeAPI) => {
    this.api = api;
  };

  setTabName(name: string) {
    this.tabName = name;
  }

  start() {
    this.closed = false;
    window.addEventListener('pagehide', this.persist);
    window.addEventListener('online', this.reconnect);
    this.connect();
    this.scheduleSave();
    this.notify();
  }

  stop() {
    this.persist();
    // A tab switch leaves the durable browser draft available until this save is acknowledged.
    if (!this.drawing) void this.save();
    this.closed = true;
    window.removeEventListener('pagehide', this.persist);
    window.removeEventListener('online', this.reconnect);
    this.socket?.close();
    window.clearTimeout(this.saveTimer);
    window.clearTimeout(this.draftTimer);
    window.clearTimeout(this.reconnectTimer);
    window.clearTimeout(this.previewTimer);
    if (this.frame !== undefined) window.cancelAnimationFrame(this.frame);
  }

  private connect() {
    if (this.closed || this.removed || this.socket?.readyState === WebSocket.OPEN
      || this.socket?.readyState === WebSocket.CONNECTING) return;
    const url = new URL(this.path + '/live', location.origin);
    url.protocol = location.protocol === 'https:' ? 'wss:' : 'ws:';
    const socket = new WebSocket(url);
    this.socket = socket;
    socket.onmessage = (event) => {
      if (!this.closed && this.socket === socket) this.hear(JSON.parse(event.data) as LiveMessage);
    };
    socket.onclose = (event) => {
      if (this.closed || this.socket !== socket) return;
      this.connected = false;
      this.peerId = undefined;
      this.members.clear();
      this.previews.clear();
      this.lastPreview = '';
      this.scheduleFrame();
      this.notify();
      if (event.code === 1008) void this.refresh();
      if (!this.removed) {
        this.reconnectTimer = window.setTimeout(() => this.connect(), Math.min(5000, 300 * 2 ** this.retries++));
      }
    };
  }

  private reconnect = () => {
    window.clearTimeout(this.reconnectTimer);
    this.connect();
    void this.refresh();
    this.scheduleSave();
  };

  private hear(message: LiveMessage) {
    switch (message.type) {
      case 'ready':
        this.connected = true;
        this.retries = 0;
        this.peerId = message.id;
        this.members.clear();
        for (const [id, member] of Object.entries(message.members)) this.members.set(id, member);
        void this.refresh();
        this.scheduleSave();
        this.schedulePreview();
        break;
      case 'join':
        this.members.set(message.id, message.member);
        // Send the current cursor to the new peer even if the mouse hasn't moved.
        this.lastPreview = '';
        this.schedulePreview();
        break;
      case 'leave':
        this.members.delete(message.id);
        this.previews.delete(message.id);
        this.scheduleFrame();
        break;
      case 'preview':
        if (this.members.has(message.id)) {
          const previous = this.previews.get(message.id)?.elements ?? [];
          const incoming = message.preview.elements;
          this.previews.set(message.id, message.preview);
          this.scheduleFrame(previous.length !== incoming.length || incoming.some((element, index) =>
            element.id !== previous[index]?.id || marker(element) !== marker(previous[index])));
        }
        return;
      case 'scene':
        this.receiveRecords(message.scene);
        break;
    }
    this.notify();
  }

  private async refresh() {
    if (this.closed || this.removed) return;
    try {
      const response = await fetch(this.path);
      if (response.status === 401) location.replace('/sign-in');
      if (response.status === 404) this.markRemoved();
      if (!response.ok || this.closed) return;
      const scene = await response.json() as Scene;
      if (scene.revision < this.revision || this.closed) return;
      this.records.clear();
      for (const record of scene.records) this.records.set(record.element.id, record);
      this.revision = scene.revision;
      this.scheduleFrame();
      this.notify();
    } catch {
      // A reconnect will fetch the latest snapshot.
    }
  }

  private markRemoved() {
    if (this.closed || this.removed) return;
    this.removed = true;
    this.connected = false;
    this.conflict = !!this.pending.size;
    this.showingShared = false;
    this.message = this.pending.size ? 'This tab was removed. You can still copy your draft.' : 'This tab was removed. Open another tab.';
    this.socket?.close();
    this.scheduleFrame();
    this.persist();
  }

  private receiveRecords(scene: Scene) {
    if (scene.revision > this.revision + 1) {
      void this.refresh();
      return;
    }
    for (const record of scene.records) {
      if (record.revision >= (this.records.get(record.element.id)?.revision ?? 0)) {
        this.records.set(record.element.id, record);
      }
    }
    this.revision = Math.max(this.revision, scene.revision);
    this.scheduleFrame();
  }

  private elements() {
    const elements = new Map<string, Element>();
    for (const [id, record] of this.records) elements.set(id, record.element);
    for (const preview of this.previews.values()) {
      for (const element of preview.elements) {
        const previous = elements.get(element.id);
        if (!previous || previous.version < element.version) elements.set(element.id, element);
      }
    }
    if (!this.showingShared) {
      for (const { element } of this.pending.values()) elements.set(element.id, element);
    }
    const state = this.api?.getAppState();
    if (state && this.drawing) {
      const active = new Set([
        state.newElement?.id, state.resizingElement?.id, state.multiElement?.id,
        ...Object.keys(state.selectedElementIds),
      ]);
      for (const element of this.api?.getSceneElementsIncludingDeleted() ?? []) {
        if (active.has(element.id)) elements.set(element.id, element);
      }
    }
    return sort(elements.values());
  }

  private scheduleFrame(reconcile = true) {
    this.renderNeeded ||= reconcile;
    if (this.closed || this.frame !== undefined) return;
    this.frame = window.requestAnimationFrame(() => {
      this.frame = undefined;
      if (!this.api) return;
      if (this.renderNeeded && !this.api.getAppState().editingTextElement) {
        this.renderNeeded = false;
        const elements = this.elements();
        const sameScene = elements.length === this.observed.size && elements.every((element) =>
          this.observed.get(element.id) === marker(element));
        if (!sameScene) {
          const current = new Map(this.api.getSceneElementsIncludingDeleted().map((element) => [element.id, element]));
          const next = elements.map((element) => {
            const rendered = current.get(element.id);
            return rendered && marker(rendered) === marker(element) ? rendered : structuredClone(element);
          });
          this.applying = true;
          try {
            this.api.updateScene({ elements: next, captureUpdate: CaptureUpdateAction.NEVER });
            this.observe(this.api.getSceneElementsIncludingDeleted());
          } finally {
            this.applying = false;
          }
        } else {
          this.adoptDisplayedRevisions(elements);
        }
      }
      this.renderCursors();
    });
  }

  private renderCursors() {
    if (!this.api) return;
    const state = this.api.getAppState();
    const cursors: RemoteCursor[] = [];
    for (const [id, preview] of this.previews) {
      const member = this.members.get(id);
      if (!preview.cursor || !member) continue;
      const { x, y } = sceneCoordsToViewportCoords({
        sceneX: preview.cursor.x, sceneY: preview.cursor.y,
      }, state);
      const left = x - state.offsetLeft;
      const top = y - state.offsetTop;
      if (left < 0 || left >= state.width || top < 0 || top >= state.height) continue;
      cursors.push({ id, member, x: left, y: top, nearRight: left > state.width - 120 });
    }
    const view = JSON.stringify(cursors);
    if (view === this.lastCursorView) return;
    this.lastCursorView = view;
    this.cursors = cursors;
    for (const listener of this.cursorListeners) listener();
  }

  private observe(elements: readonly Element[]) {
    this.observed.clear();
    for (const element of elements) this.observed.set(element.id, marker(element));
    this.adoptDisplayedRevisions(elements);
  }

  private adoptDisplayedRevisions(elements: readonly Element[]) {
    for (const element of elements) {
      const authoritative = this.records.get(element.id);
      if (authoritative && marker(element) === marker(authoritative.element)) {
        this.displayedRevisions.set(element.id, authoritative.revision);
      }
    }
  }

  changed = (elements: readonly Element[], state: AppState) => {
    if (this.closed || this.applying) return;
    const viewport = [state.scrollX, state.scrollY, state.zoom.value, state.width, state.height].join('/');
    if (viewport !== this.viewport) {
      this.viewport = viewport;
      this.scheduleFrame(false);
    }
    const selected = Object.keys(state.selectedElementIds);
    const id = selected.length === 1 ? selected[0] : undefined;
    if (id !== this.selectedId) {
      this.selectedId = id;
      this.notify();
    }
    let dirty = false;
    for (const element of elements) {
      const stamp = marker(element);
      if (this.observed.get(element.id) === stamp) continue;
      this.observed.set(element.id, stamp);
      if (!isSharedElement(element) || this.showingShared || this.removed) continue;
      const previous = this.pending.get(element.id);
      const record = this.records.get(element.id);
      if (!previous && record && marker(record.element) === stamp) continue;
      if (!previous && !record && element.isDeleted) continue;
      this.pending.set(element.id, { element, base: previous?.base ?? this.displayedRevisions.get(element.id) ?? 0 });
      dirty = true;
    }
    if (dirty) {
      this.scheduleDraft();
      this.schedulePreview();
      this.scheduleSave();
      this.notify();
    }
    if (this.renderNeeded && !state.editingTextElement) this.scheduleFrame();
  };

  pointer = (cursor: Point | null) => {
    this.cursor = cursor ? { x: cursor.x, y: cursor.y } : null;
    this.schedulePreview();
  };

  gesture = (active: boolean) => {
    this.drawing = active;
    if (!active) {
      this.scheduleFrame();
      this.scheduleSave();
    }
  };

  private schedulePreview() {
    if (!this.connected || this.closed || this.members.size < 2 || this.previewTimer !== undefined) return;
    this.previewTimer = window.setTimeout(() => {
      this.previewTimer = undefined;
      if (this.socket?.readyState !== WebSocket.OPEN || this.socket.bufferedAmount > 64_000) return;
      const elements = this.conflict || this.showingShared ? [] : [...this.pending.values()].slice(-100).map(({ element }) => element);
      const preview: Preview = { cursor: this.cursor, elements };
      let encoded = JSON.stringify(preview);
      if (encoded.length > 60_000) encoded = JSON.stringify({ ...preview, elements: elements.filter((element) =>
        JSON.stringify(element).length < 15_000).slice(-4) });
      if (encoded === this.lastPreview) return;
      this.lastPreview = encoded;
      this.socket.send(encoded);
    }, 50);
  }

  private scheduleDraft() {
    if (this.draftTimer !== undefined) return;
    this.draftTimer = window.setTimeout(() => {
      this.draftTimer = undefined;
      this.persist();
    }, 120);
  }

  private persist = () => {
    try {
      if (this.pending.size) {
        const draft: Draft = { changes: [...this.pending.values()], emptyOnly: this.emptyOnly, savedAt: Date.now(), tabName: this.tabName };
        localStorage.setItem(this.key, JSON.stringify(draft));
      } else localStorage.removeItem(this.key);
      this.storageFailed = false;
    } catch {
      this.storageFailed = true;
    }
    this.notify();
  };

  private scheduleSave(delay = 230) {
    window.clearTimeout(this.saveTimer);
    if (this.closed || this.removed || this.drawing || this.saving || this.conflict || !this.pending.size) return;
    this.saveTimer = window.setTimeout(() => void this.save(), delay);
  }

  private async save() {
    if (this.removed || this.saving || this.conflict || !this.pending.size) return;
    this.saving = true;
    const changes = [...this.pending.values()];
    const sentById = new Map(changes.map((change) => [change.element.id, change]));
    const sentMarkers = new Map(changes.map((change) => [change.element.id, marker(change.element)]));
    let retryDelay = 230;
    this.notify();
    try {
      const response = await fetch(this.path, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json', 'X-SAM-CSRF': this.csrf },
        body: JSON.stringify({ changes, empty_only: this.emptyOnly }),
      });
      if (response.status === 401) location.replace('/sign-in');
      if (response.status === 404) {
        this.markRemoved();
        return;
      }
      if (response.status === 409 || response.status === 413 || response.status === 422) {
        this.conflict = true;
        this.message = response.status === 409 ? 'A teammate changed this canvas. Your draft is kept in this browser.'
          : 'Some changes could not be shared. You can still copy your draft.';
        if (!this.closed) this.persist();
        void this.refresh();
        return;
      }
      if (!response.ok) throw new Error('Canvas save failed');
      const scene = await response.json() as Scene;
      this.emptyOnly = false;
      for (const record of scene.records) {
        const id = record.element.id;
        const current = this.pending.get(id);
        const sent = sentById.get(id);
        if (current === sent) this.pending.delete(id);
        else if (current && sent && current.base === sent.base) this.pending.set(id, { ...current, base: record.revision });
      }
      this.receiveRecords(scene);
      if (!this.removed) this.message = '';
      // A remount can advance the same browser draft while this request completes.
      const disk = readCanvasStorage<Draft>(this.key);
      if (!this.closed || disk?.changes.every((change) => sentMarkers.get(change.element.id) === marker(change.element))) this.persist();
    } catch {
      if (!this.removed) this.message = 'Waiting to reconnect. Your draft is kept in this browser.';
      retryDelay = 2000;
    } finally {
      this.saving = false;
      this.scheduleSave(retryDelay);
      this.schedulePreview();
      this.notify();
    }
  }

  importLegacy = () => {
    if (this.removed || this.revision || this.pending.size || !this.legacy.length) return;
    this.emptyOnly = true;
    for (const element of this.legacy) this.pending.set(element.id, { element, base: 0 });
    this.persist();
    this.scheduleFrame();
    this.scheduleSave();
  };

  recoverEarlier = () => {
    if (this.removed || !this.recovery || this.pending.size) return;
    const { key, draft } = this.recovery;
    this.recovery = undefined;
    if (key.endsWith(':parked')) {
      this.parked = draft;
      this.notify();
      return;
    }
    for (const change of draft.changes) this.pending.set(change.element.id, change);
    this.emptyOnly = !!draft.emptyOnly;
    this.persist();
    this.scheduleFrame();
    this.scheduleSave();
  };

  copyDraft = (legacy = false) => {
    const elements = legacy ? this.legacy : (this.conflict ? [...this.pending.values()] : this.parked?.changes ?? [])
      .map(({ element }) => element);
    return copyCanvasElements(elements);
  };

  toggleDraft = () => {
    this.showingShared = !this.showingShared;
    this.scheduleFrame();
    this.notify();
  };

  keepDraftAndContinue = () => {
    const changes = [...(this.parked?.changes ?? []), ...this.pending.values()];
    try {
      const parked: Draft = {
        changes: [...new Map(changes.map((change) => [change.element.id, change])).values()],
        savedAt: Date.now(), tabName: this.tabName,
      };
      localStorage.setItem(this.key + ':parked', JSON.stringify(parked));
      this.parked = parked;
    } catch {
      this.storageFailed = true;
      this.notify();
      return;
    }
    this.pending.clear();
    this.emptyOnly = false;
    this.conflict = false;
    this.showingShared = false;
    this.message = '';
    this.persist();
    this.scheduleFrame();
    this.schedulePreview();
    this.notify();
  };

  private notify() {
    if (this.closed) return;
    const teammates = new Map<string, Member>();
    for (const [id, member] of this.members) {
      if (id !== this.peerId && member.id !== this.member.id) teammates.set(member.id, member);
    }
    const storageWarning = this.removed ? this.message + ' Browser storage is unavailable. Copy your draft before closing this tab.'
      : 'Browser storage is unavailable. Keep this tab open until your changes are saved.';
    const selectedId = this.selectedId ?? '';
    const record = this.records.get(selectedId);
    const element = this.pending.get(selectedId)?.element ?? record?.element;
    const status: CanvasStatus = {
      connected: this.connected,
      status: this.removed ? 'Tab removed' : this.conflict ? 'Draft needs review' : this.saving ? 'Saving…'
        : this.pending.size ? 'Draft pending' : this.connected ? 'Saved' : 'Reconnecting…',
      warning: this.storageFailed ? storageWarning : this.message,
      conflict: this.conflict,
      removed: this.removed,
      parked: !!this.parked,
      recoveryAvailable: !this.removed && !!this.recovery && !this.pending.size,
      hasLegacy: this.legacy.length > 0,
      importAvailable: !this.removed && this.revision === 0 && this.pending.size === 0 && this.legacy.length > 0,
      showingShared: this.showingShared,
      members: [...teammates.values()],
      listSelected: !!element && getCard(element)?.kind === 'list',
      selected: record,
    };
    const key = JSON.stringify({ ...status, selected: status.selected?.revision + '/' + this.selectedId });
    if (key !== this.lastStatus) {
      this.lastStatus = key;
      this.report(status);
    }
  }
}
