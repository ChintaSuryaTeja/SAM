import { Excalidraw, serializeAsJSON } from '@excalidraw/excalidraw';
import type { ExcalidrawImperativeAPI, ExcalidrawInitialDataState, ExcalidrawProps } from '@excalidraw/excalidraw/types';
import { useRef, useState } from 'react';
import '@excalidraw/excalidraw/index.css';
import { CanvasCard } from './CanvasCard';
import { cardLink, getCard, updateCard, type Quote } from './scene';

type Props = {
  name: string;
  storageKey?: string;
  emptyScene: () => ExcalidrawInitialDataState;
  onReady?: (api: ExcalidrawImperativeAPI) => void;
  onOpenSource?: (source: Quote['source']) => void;
  onSaveError?: () => void;
  onSceneChange?: ExcalidrawProps['onChange'];
  onPointerUpdate?: ExcalidrawProps['onPointerUpdate'];
  onPointerDown?: ExcalidrawProps['onPointerDown'];
  onPointerUp?: ExcalidrawProps['onPointerUp'];
  viewOnly?: boolean;
};

function readScene(storageKey: string | undefined, emptyScene: Props['emptyScene']): ExcalidrawInitialDataState {
  if (!storageKey) return emptyScene();
  try {
    const json = localStorage.getItem(storageKey);
    if (json) {
      const scene = JSON.parse(json) as ExcalidrawInitialDataState;
      if (scene && Array.isArray(scene.elements)) return { ...scene, scrollToContent: true };
    }
  } catch {
    // Fall back to the initial scene if the saved data is unavailable.
  }
  return emptyScene();
}

export function Canvas({ name, storageKey, emptyScene, onReady, onOpenSource, onSaveError, onSceneChange,
  onPointerUpdate, onPointerDown, onPointerUp, viewOnly }: Props) {
  const [scene] = useState(() => readScene(storageKey, emptyScene));
  const api = useRef<ExcalidrawImperativeAPI | null>(null);
  const lastSaved = useRef('');
  const framed = useRef(false);

  const save: NonNullable<ExcalidrawProps['onChange']> = (elements, state, files) => {
    if (state.isLoading) return;
    if (!framed.current && state.width > 0) {
      framed.current = true;
      if (state.width < 640 && elements.length > 0) {
        api.current?.scrollToContent(elements, { fitToViewport: true, viewportZoomFactor: 0.82, maxZoom: 1 });
      }
    }
    if (onSceneChange) onSceneChange(elements, state, files);
    if (!storageKey) return;
    const json = serializeAsJSON(elements, { viewBackgroundColor: state.viewBackgroundColor }, files, 'local');
    if (json === lastSaved.current) return;

    try {
      localStorage.setItem(storageKey, json);
      lastSaved.current = json;
    } catch {
      onSaveError?.();
    }
  };

  return (
    <Excalidraw
      name={name}
      viewModeEnabled={viewOnly}
      gridModeEnabled
      initialData={scene}
      excalidrawAPI={(instance) => {
        api.current = instance;
        onReady?.(instance);
      }}
      onChange={save}
      onPointerUpdate={onPointerUpdate}
      onPointerDown={onPointerDown}
      onPointerUp={onPointerUp}
      onPaste={onSceneChange ? (data) => !data.elements?.some((element) => element.type === 'image')
        && !data.mixedContent?.some(({ type }) => type === 'imageUrl') : undefined}
      validateEmbeddable={(link) => link === cardLink}
      onLinkOpen={(element, event) => {
        if (element.link !== cardLink) return;
        event.preventDefault();
        const card = getCard(element);
        if (card?.kind === 'quote') onOpenSource?.(card.source);
      }}
      renderEmbeddable={(element) => {
        const card = getCard(element);
        return card ? (
          <CanvasCard card={card} onOpenSource={onOpenSource} readOnly={viewOnly} onChange={(updated) => {
            if (!viewOnly && api.current) updateCard(api.current, element.id, updated);
          }} />
        ) : null;
      }}
      UIOptions={{
        canvasActions: { export: false, saveAsImage: false, loadScene: false, changeViewBackgroundColor: !onSceneChange },
        tools: { image: !onSceneChange },
      }}
    />
  );
}
