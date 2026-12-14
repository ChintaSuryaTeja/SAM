import { CaptureUpdateAction, convertToExcalidrawElements, viewportCoordsToSceneCoords } from '@excalidraw/excalidraw';
import type { ExcalidrawElement, FileId } from '@excalidraw/excalidraw/element/types';
import type { BinaryFileData, DataURL, ExcalidrawImperativeAPI, ExcalidrawProps } from '@excalidraw/excalidraw/types';
import { useEffect, useRef, useState } from 'react';

type ImageAsset = { id: FileId; width: number; height: number };
type Point = { x: number; y: number };
const maxImageBytes = 20 * 1024 * 1024;

export function isProjectImageId(id: unknown): id is FileId {
  return typeof id === 'string' && /^image-[0-9a-f]{64}$/.test(id);
}

function readImage(blob: Blob): Promise<DataURL> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result as DataURL);
    reader.onerror = () => reject(new Error('Could not read the image.'));
    reader.readAsDataURL(blob);
  });
}

export function useProjectImages(api: ExcalidrawImperativeAPI | undefined, csrf: string, readOnly: boolean) {
  const [controller] = useState(() => new AbortController());
  const [failures] = useState(() => new Set<FileId>());
  const [loading] = useState(() => new Map<FileId, Promise<BinaryFileData>>());
  const [missing, setMissing] = useState(false);
  const [feedback, setFeedback] = useState('');
  const [uploading, setUploading] = useState(false);
  const editable = useRef(false);
  editable.current = !!api && !readOnly;
  const busy = useRef(false);
  const { signal } = controller;
  useEffect(() => () => controller.abort(), [controller]);

  function load(id: FileId): Promise<BinaryFileData> {
    const cached = api?.getFiles()[id];
    if (cached) return Promise.resolve(cached);
    const pending = loading.get(id);
    if (pending) return pending;
    const request = (async () => {
      const response = await fetch('/api/files/' + id, { signal });
      if (!response.ok || response.headers.get('content-type') !== 'image/webp') {
        throw new Error('Could not load the image.');
      }
      const dataURL = await readImage(await response.blob());
      signal.throwIfAborted();
      const file: BinaryFileData = { id, dataURL, mimeType: 'image/webp', created: Date.now() };
      failures.delete(id);
      api?.addFiles([file]);
      return file;
    })().finally(() => loading.delete(id));
    loading.set(id, request);
    return request;
  }

  function hydrate(elements: readonly ExcalidrawElement[], retry = false) {
    const visible = new Set(elements.flatMap((element) =>
      element.type === 'image' && !element.isDeleted && isProjectImageId(element.fileId) ? [element.fileId] : []));
    for (const id of failures) {
      if (retry || !visible.has(id)) failures.delete(id);
    }
    setMissing(failures.size > 0);
    if (!api) return;
    for (const id of visible) {
      if (failures.has(id) || loading.has(id) || api.getFiles()[id]) continue;
      void load(id).catch(() => {
        if (signal.aborted || !api.getSceneElements().some((element) =>
          element.type === 'image' && element.fileId === id)) return;
        failures.add(id);
        setMissing(true);
      });
    }
  }

  async function upload(blob: Blob): Promise<ImageAsset> {
    if (blob.size > maxImageBytes) throw new Error('Choose an image of 20 MiB or smaller.');
    const response = await fetch('/api/canvas-images', {
      method: 'POST', headers: { 'X-SAM-CSRF': csrf }, body: blob, signal,
    });
    if (!response.ok) {
      if (response.status === 413) throw new Error('Choose an image of 20 MiB or smaller and at most 40 megapixels.');
      const body = await response.json().catch(() => null) as { detail?: string } | null;
      throw new Error(body?.detail || 'Could not upload the image. Try again.');
    }
    return await response.json() as ImageAsset;
  }

  async function insert(files: readonly File[], point?: Point) {
    if (!api || !editable.current || busy.current || !files.length) return;
    const state = api.getAppState();
    const center = point ?? viewportCoordsToSceneCoords({
      clientX: state.offsetLeft + state.width / 2,
      clientY: state.offsetTop + state.height / 2,
    }, state);
    busy.current = true;
    setUploading(true);
    setFeedback('');
    const errors: string[] = [];
    const inserted: ExcalidrawElement[] = [];
    try {
      for (const file of files) {
        if (signal.aborted || !editable.current) break;
        try {
          const asset = await upload(file);
          await load(asset.id);
          if (!editable.current) break;
          const scale = Math.min(1, 340 / asset.width, 260 / asset.height);
          const width = asset.width * scale;
          const height = asset.height * scale;
          const offset = 24 * inserted.length;
          const [element] = convertToExcalidrawElements([{
            type: 'image', fileId: asset.id, status: 'saved', width, height,
            x: center.x - width / 2 + offset, y: center.y - height / 2 + offset,
          }]);
          inserted.push(element);
        } catch (error) {
          if (!signal.aborted) errors.push(error instanceof Error ? error.message : 'Could not add the image.');
        }
      }
      if (signal.aborted || !editable.current) return;
      if (inserted.length) {
        api.updateScene({
          elements: [...api.getSceneElementsIncludingDeleted(), ...inserted],
          appState: { selectedElementIds: Object.fromEntries(inserted.map(({ id }) => [id, true])) },
          captureUpdate: CaptureUpdateAction.IMMEDIATELY,
        });
        api.setActiveTool({ type: 'selection' });
      }
      if (errors.length) setFeedback(errors.length === 1 ? errors[0] : `${errors.length} images failed. ${errors[0]}`);
    } finally {
      busy.current = false;
      if (!signal.aborted) setUploading(false);
    }
  }

  const paste: NonNullable<ExcalidrawProps['onPaste']> = async (data) => {
    if (!editable.current) return false;
    if (!data.elements?.some((element) => element.type === 'image')) return true;
    const files: NonNullable<typeof data.files> = {};
    const imported = new Map<FileId, FileId>();
    const elements: ExcalidrawElement[] = [];
    setFeedback('');
    try {
      for (const element of data.elements) {
        if (element.type !== 'image' || element.isDeleted) {
          elements.push(element);
          continue;
        }
        const originalId = element.fileId;
        let id = originalId && (imported.get(originalId) ?? originalId);
        if (!isProjectImageId(id)) {
          const source = originalId && data.files?.[originalId]?.dataURL;
          if (!source || !source.startsWith('data:image/')) throw new Error('The copied image is unavailable.');
          const asset = await upload(await (await fetch(source, { signal })).blob());
          id = asset.id;
          if (originalId) imported.set(originalId, id);
        }
        files[id] = await load(id);
        elements.push({ ...element, fileId: id, status: 'saved', crop: id === originalId ? element.crop : null });
      }
      if (signal.aborted || !editable.current) return false;
      data.elements = elements;
      data.files = files;
      return true;
    } catch (error) {
      if (!signal.aborted) setFeedback(error instanceof Error ? error.message : 'Could not paste the image.');
      return false;
    }
  };

  return { hydrate, insert, paste, uploading, feedback, missing, retry: () => api && hydrate(api.getSceneElements(), true) };
}
