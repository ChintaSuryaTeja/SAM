import {
  CaptureUpdateAction,
  convertToExcalidrawElements,
  newElementWith,
  viewportCoordsToSceneCoords,
} from '@excalidraw/excalidraw';
import type { ExcalidrawElement, ExcalidrawEmbeddableElement } from '@excalidraw/excalidraw/element/types';
import type { ExcalidrawImperativeAPI, ExcalidrawInitialDataState } from '@excalidraw/excalidraw/types';

export const tabs = ['Research notes', 'Ideas', 'Features', 'Architecture'] as const;
export type Tab = (typeof tabs)[number];

type Task = { id: string; label: string; checked: boolean };
export type Checklist = { kind: 'checklist'; rows: Task[] };
export type RichText = { kind: 'text'; heading: string; emphasis: string; bullet: string };
export type Quote = { kind: 'quote'; text: string; source: { documentId: 'workshop-field-notes'; page: number } };
export type Card = Checklist | RichText | Quote;

export const reference = {
  id: 'workshop-field-notes',
  title: 'Workshop field notes',
  url: '/api/prototype/field-notes.pdf',
} as const;

export const cardLink = 'https://sam.invalid/canvas-card';

export function checklist(...labels: string[]): Checklist {
  return {
    kind: 'checklist',
    rows: labels.map((label) => ({ id: crypto.randomUUID(), label, checked: false })),
  };
}

export function quote(text: string, page: number): Quote {
  return { kind: 'quote', text, source: { documentId: reference.id, page } };
}

export function getCard(element: ExcalidrawElement): Card | null {
  if (element.type !== 'embeddable' || element.link !== cardLink) return null;
  const card = element.customData?.sam as Card | undefined;
  if (card?.kind === 'text' && typeof card.heading === 'string' && typeof card.emphasis === 'string'
    && typeof card.bullet === 'string') return card;
  if (card?.kind === 'quote' && typeof card.text === 'string' && card.source?.documentId === reference.id
    && Number.isInteger(card.source.page)) return card;
  if (card?.kind === 'checklist' && Array.isArray(card.rows) && card.rows.every((row) =>
    row && typeof row.id === 'string' && typeof row.label === 'string' && typeof row.checked === 'boolean')) return card;
  return null;
}

function cardElement(card: Card, x: number, y: number): ExcalidrawEmbeddableElement {
  const [shape] = convertToExcalidrawElements([{
    type: 'rectangle', x, y, width: card.kind === 'text' ? 270 : 298,
    height: card.kind === 'quote' ? 168 : 158,
    strokeColor: 'transparent', backgroundColor: 'transparent', roughness: 0,
  }]);
  return { ...shape, type: 'embeddable', link: cardLink, customData: { sam: card } };
}

export function initialScene(tab: Tab): ExcalidrawInitialDataState {
  const elements = tab === 'Research notes' ? [
    cardElement(quote('Small teams work faster when they can see the source behind a decision.', 2), 0, 0),
    cardElement(checklist('Review the field notes', 'Check the original wording'), 0, 192),
    cardElement({
      kind: 'text', heading: 'What we learned', emphasis: 'Keep the source close',
      bullet: 'Bring one excerpt into planning',
    }, 324, 0),
  ] : [];

  return { ...emptyScene(), elements };
}

export function emptyScene(): ExcalidrawInitialDataState {
  return { elements: [], scrollToContent: true, appState: { viewBackgroundColor: '#f5f7f1', gridSize: 20, gridModeEnabled: true } };
}

export function sceneKey(tab: Tab, memberId: string): string {
  return `sam:prototype:scene:v2:${memberId}:${tab}`;
}

export function addCard(api: ExcalidrawImperativeAPI, card: Card): void {
  const state = api.getAppState();
  const position = viewportCoordsToSceneCoords({
    clientX: state.offsetLeft + state.width / 2,
    clientY: state.offsetTop + state.height / 2,
  }, state);
  const element = cardElement(card, position.x - 140, position.y - 75);
  api.updateScene({
    elements: [...api.getSceneElementsIncludingDeleted(), element],
    appState: { selectedElementIds: { [element.id]: true } },
    captureUpdate: CaptureUpdateAction.IMMEDIATELY,
  });
  api.setActiveTool({ type: 'selection' });
}

export function addSticky(api: ExcalidrawImperativeAPI, color: string): void {
  const state = api.getAppState();
  const { x, y } = viewportCoordsToSceneCoords({
    clientX: state.offsetLeft + state.width / 2,
    clientY: state.offsetTop + state.height / 2,
  }, state);
  const elements = convertToExcalidrawElements([{
    type: 'rectangle', x: x - 90, y: y - 64, width: 180, height: 128,
    backgroundColor: color, fillStyle: 'solid', strokeColor: '#343b32', roughness: 0,
    label: { text: 'Note', fontSize: 20 },
  }]);
  api.updateScene({
    elements: [...api.getSceneElementsIncludingDeleted(), ...elements],
    appState: { selectedElementIds: { [elements[0].id]: true } },
    captureUpdate: CaptureUpdateAction.IMMEDIATELY,
  });
  api.setActiveTool({ type: 'selection' });
}

export function updateCard(api: ExcalidrawImperativeAPI, id: string, card: Card): void {
  api.updateScene({
    elements: api.getSceneElementsIncludingDeleted().map((element) => element.id === id
      ? newElementWith(element, { customData: { ...element.customData, sam: card } })
      : element),
    captureUpdate: CaptureUpdateAction.IMMEDIATELY,
  });
}
