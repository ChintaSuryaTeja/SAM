import type { ExcalidrawElement } from '@excalidraw/excalidraw/element/types';
import { cardLink } from './scene';
import { isProjectImageId } from './projectImages';

export type CanvasChange = { base: number; element: ExcalidrawElement };
export type CanvasDraft = { changes: CanvasChange[]; emptyOnly?: boolean; savedAt?: number; tabName?: string };

const sharedTypes = new Set(['rectangle', 'diamond', 'ellipse', 'text', 'line', 'arrow', 'freedraw', 'embeddable', 'frame']);

export function isSharedElement(element: ExcalidrawElement) {
  if (element.type === 'image') return element.status === 'saved' && isProjectImageId(element.fileId);
  return sharedTypes.has(element.type) && (element.type !== 'embeddable' || element.link === cardLink);
}

export function projectDraftPrefix(memberId: string, projectId: string) {
  return 'sam:project:scene:v1:' + memberId + ':' + projectId + ':';
}

export function readCanvasStorage<T>(key: string) {
  try {
    return JSON.parse(localStorage.getItem(key) ?? 'null') as T | null;
  } catch {
    return null;
  }
}

export function canvasStorageKeys(prefix: string) {
  const keys: string[] = [];
  try {
    for (let index = 0; index < localStorage.length; index++) {
      const key = localStorage.key(index);
      if (key?.startsWith(prefix)) keys.push(key);
    }
  } catch {
    return [];
  }
  return keys;
}

export function readLegacyElements(key: string) {
  const elements = readCanvasStorage<{ elements?: ExcalidrawElement[] }>(key)?.elements;
  return Array.isArray(elements) ? elements.filter((element) => element && isSharedElement(element) && !element.isDeleted) : [];
}

export async function copyCanvasElements(elements: readonly ExcalidrawElement[]) {
  const copyable = elements.filter((element) => element && isSharedElement(element) && !element.isDeleted);
  if (!copyable.length) return false;
  await navigator.clipboard.writeText(JSON.stringify({ type: 'excalidraw/clipboard', elements: copyable, files: {} }));
  return true;
}
