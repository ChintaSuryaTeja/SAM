import {
  CaptureUpdateAction,
  convertToExcalidrawElements,
  getCommonBounds,
  newElementWith,
  viewportCoordsToSceneCoords,
} from '@excalidraw/excalidraw';
import type { ExcalidrawElement, ExcalidrawEmbeddableElement } from '@excalidraw/excalidraw/element/types';
import type { ExcalidrawImperativeAPI, ExcalidrawInitialDataState } from '@excalidraw/excalidraw/types';
import { isCanvasList, type CanvasList } from './canvasLists';

export const tabs = ['Research notes', 'Ideas', 'Features', 'Architecture'] as const;
export type Tab = (typeof tabs)[number];

type Task = { id: string; label: string; checked: boolean };
export type Checklist = { kind: 'checklist'; rows: Task[] };
export type RichText = { kind: 'text'; heading: string; emphasis: string; bullet: string };
export type Quote = { kind: 'quote'; text: string; source: { documentId: string; page: number; title?: string } };
export type Card = Checklist | RichText | Quote | CanvasList;
export type CardUpdate = Card | ((current: Card) => Card);

export const reference = {
  id: 'workshop-field-notes',
  title: 'Workshop field notes',
  url: '/api/prototype/field-notes.pdf',
} as const;

export const cardLink = 'https://sam.invalid/canvas-card';
export const quoteDragType = 'application/x-sam-pdf-quote';
export const maxQuoteLength = 8000;

export function checklist(...labels: string[]): Checklist {
  return {
    kind: 'checklist',
    rows: labels.map((label) => ({ id: crypto.randomUUID(), label, checked: false })),
  };
}

export function quote(text: string, page: number, file: { id: string; title: string } = reference): Quote {
  return { kind: 'quote', text, source: { documentId: file.id, title: file.title, page } };
}

export function isQuote(value: unknown): value is Quote {
  const card = value as Quote | null | undefined;
  const source = card?.source;
  return card?.kind === 'quote' && typeof card.text === 'string' && !!card.text.trim()
    && Array.from(card.text).length <= maxQuoteLength
    && typeof source?.documentId === 'string'
    && (source.documentId === reference.id || (source.documentId.length === 32 && /^[0-9a-f]{32}$/.test(source.documentId)))
    && (source.title === undefined ? source.documentId === reference.id
      : typeof source.title === 'string' && !!source.title.trim() && Array.from(source.title).length <= 256)
    && Number.isSafeInteger(source.page) && source.page > 0;
}

export function getCard(element: ExcalidrawElement): Card | null {
  if (element.type !== 'embeddable' || element.link !== cardLink) return null;
  const card = element.customData?.sam as Card | undefined;
  if (card?.kind === 'text' && typeof card.heading === 'string' && typeof card.emphasis === 'string'
    && typeof card.bullet === 'string') return card;
  if (isQuote(card)) return card;
  if (isCanvasList(card)) return card;
  if (card?.kind === 'checklist' && Array.isArray(card.rows) && card.rows.every((row) =>
    row && typeof row.id === 'string' && typeof row.label === 'string' && typeof row.checked === 'boolean')) return card;
  return null;
}

function cardElement(card: Card, x: number, y: number, maxWidth = Infinity): ExcalidrawEmbeddableElement {
  const width = card.kind === 'list' ? Math.min(maxWidth, card.template === 'leads' ? 864 : 660)
    : card.kind === 'text' ? 270 : Math.min(maxWidth, 298);
  const height = card.kind === 'list' ? 244 : card.kind === 'quote' ? 168 : 158;
  const [shape] = convertToExcalidrawElements([{
    type: 'rectangle', x: x - width / 2, y: y - height / 2, width, height,
    strokeColor: 'transparent', backgroundColor: 'transparent', roughness: 0,
  }]);
  return { ...shape, type: 'embeddable', link: cardLink, customData: { sam: card } };
}

export function initialScene(tab: Tab): ExcalidrawInitialDataState {
  const elements = tab === 'Research notes' ? [
    cardElement(quote('Small teams work faster when they can see the source behind a decision.', 2), 149, 84),
    cardElement(checklist('Review the field notes', 'Check the original wording'), 149, 271),
    cardElement({
      kind: 'text', heading: 'What we learned', emphasis: 'Keep the source close',
      bullet: 'Bring one excerpt into planning',
    }, 459, 79),
  ] : [];

  return { ...emptyScene(), elements };
}

export function emptyScene(): ExcalidrawInitialDataState {
  return { elements: [], scrollToContent: true, appState: { viewBackgroundColor: '#f5f7f1', gridSize: 20, gridModeEnabled: true } };
}

export function sceneKey(tab: Tab, memberId: string): string {
  return `sam:prototype:scene:v2:${memberId}:${tab}`;
}

export function addCard(api: ExcalidrawImperativeAPI, card: Card, point?: { x: number; y: number }): void {
  const state = api.getAppState();
  const narrowList = card.kind === 'list' && state.width < 640;
  const toolSpace = narrowList ? 36 : 0;
  const position = point ?? viewportCoordsToSceneCoords({
    clientX: state.offsetLeft + (state.width - toolSpace) / 2,
    clientY: state.offsetTop + state.height / 2,
  }, state);
  const availableWidth = Math.max(260, (state.width - toolSpace - 24) / state.zoom.value);
  const element = cardElement(card, position.x, position.y, availableWidth);
  api.updateScene({
    elements: [...api.getSceneElementsIncludingDeleted(), element],
    appState: { selectedElementIds: { [element.id]: true } },
    captureUpdate: CaptureUpdateAction.IMMEDIATELY,
  });
  api.setActiveTool({ type: 'selection' });
  if (card.kind === 'list' && (element.width * state.zoom.value > state.width - 32
    || element.height * state.zoom.value > state.height - 32)) {
    api.scrollToContent([element], { fitToViewport: true, viewportZoomFactor: 0.9, maxZoom: 1 });
  }
}

export function addSticky(api: ExcalidrawImperativeAPI, color: string): void {
  const state = api.getAppState();
  const width = 180;
  const height = 128;
  const gap = 16 / state.zoom.value;
  const center = viewportCoordsToSceneCoords({
    clientX: state.offsetLeft + state.width / 2,
    clientY: state.offsetTop + state.height / 2,
  }, state);
  const preferred = { x: center.x - width / 2, y: center.y - height / 2 };
  const start = viewportCoordsToSceneCoords({
    clientX: state.offsetLeft + (state.width >= 700 ? 224 : 12),
    clientY: state.offsetTop + 82,
  }, state);
  const end = viewportCoordsToSceneCoords({
    clientX: state.offsetLeft + state.width - (state.width <= 480 ? 44 : 16),
    clientY: state.offsetTop + state.height - 54,
  }, state);
  const right = end.x - width;
  const bottom = end.y - height;
  const occupied = api.getSceneElements()
    .filter((element) => element.type !== 'frame' && element.type !== 'magicframe')
    .map((element) => getCommonBounds([element]));
  const overlapsColumn = (x: number, left: number, edge: number) => x + width + gap > left && x - gap < edge;
  const distance = ({ x, y }: { x: number; y: number }) => (x - preferred.x) ** 2 + (y - preferred.y) ** 2;
  const steps = [0, 0.25, 0.5, 0.75, 1];
  const candidates = right >= start.x && bottom >= start.y ? [
    preferred,
    ...steps.flatMap((column) => steps.map((row) => ({
      x: start.x + column * (right - start.x),
      y: start.y + row * (bottom - start.y),
    }))),
  ] : [];
  const visible = candidates.sort((a, b) => distance(a) - distance(b)).find(({ x, y }) =>
    x >= start.x && x <= right && y >= start.y && y <= bottom
    && !occupied.some(([left, top, edge, base]) =>
      overlapsColumn(x, left, edge) && y + height + gap > top && y - gap < base));

  // A crowded or zoomed-in viewport can leave the nearest open spot off-screen.
  let below = preferred.y;
  if (!visible) {
    for (const [left, top, edge, base] of occupied.sort((a, b) => a[1] - b[1])) {
      if (overlapsColumn(preferred.x, left, edge) && below + height + gap > top && below - gap < base) {
        below = base + gap;
      }
    }
  }
  const { x, y } = visible ?? { x: preferred.x, y: below };
  const elements = convertToExcalidrawElements([{
    type: 'rectangle', x, y, width, height,
    backgroundColor: color, fillStyle: 'solid', strokeColor: '#343b32', roughness: 0,
    label: { text: 'Note', fontSize: 20 },
  }]);
  api.updateScene({
    elements: [...api.getSceneElementsIncludingDeleted(), ...elements],
    appState: { selectedElementIds: { [elements[0].id]: true } },
    captureUpdate: CaptureUpdateAction.IMMEDIATELY,
  });
  api.setActiveTool({ type: 'selection' });
  if (!visible) {
    api.scrollToContent([elements[0]], { fitToViewport: true, viewportZoomFactor: 0.7, maxZoom: state.zoom.value });
  }
}

export function updateCard(api: ExcalidrawImperativeAPI, id: string, update: CardUpdate): void {
  api.updateScene({
    elements: api.getSceneElementsIncludingDeleted().map((element) => {
      if (element.id !== id || element.isDeleted) return element;
      const current = getCard(element);
      if (!current) return element;
      const card = typeof update === 'function' ? update(current) : update;
      return card === current ? element : newElementWith(element, { customData: { ...element.customData, sam: card } });
    }),
    captureUpdate: CaptureUpdateAction.IMMEDIATELY,
  });
}
