import { Excalidraw, serializeAsJSON } from '@excalidraw/excalidraw';
import type { ExcalidrawImperativeAPI, ExcalidrawInitialDataState, ExcalidrawProps } from '@excalidraw/excalidraw/types';
import { useRef, useState } from 'react';
import '@excalidraw/excalidraw/index.css';
import { CanvasCard } from './CanvasCard';
import { cardLink, getCard, updateCard, type Quote } from './scene';

type Props = {
  name: string;
  storageKey: string;
  emptyScene: () => ExcalidrawInitialDataState;
  onReady?: (api: ExcalidrawImperativeAPI) => void;
  onOpenSource?: (source: Quote['source']) => void;
  onSaveError: () => void;
};

function readScene(storageKey: string, emptyScene: Props['emptyScene']): ExcalidrawInitialDataState {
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

export function Canvas({ name, storageKey, emptyScene, onReady, onOpenSource, onSaveError }: Props) {
  const [scene] = useState(() => readScene(storageKey, emptyScene));
  const api = useRef<ExcalidrawImperativeAPI | null>(null);
  const lastSaved = useRef('');
  const framed = useRef(false);

  const save: NonNullable<ExcalidrawProps['onChange']> = (elements, state, files) => {
    if (state.isLoading) return;
    if (!framed.current && state.width > 0 && elements.length > 0) {
      framed.current = true;
      if (state.width < 640) {
        api.current?.scrollToContent(elements, { fitToViewport: true, viewportZoomFactor: 0.82, maxZoom: 1 });
      }
    }
    const json = serializeAsJSON(elements, { viewBackgroundColor: state.viewBackgroundColor }, files, 'local');
    if (json === lastSaved.current) return;

    try {
      localStorage.setItem(storageKey, json);
      lastSaved.current = json;
    } catch {
      onSaveError();
    }
  };

  return (
    <Excalidraw
      name={name}
      gridModeEnabled
      initialData={scene}
      excalidrawAPI={(instance) => {
        api.current = instance;
        onReady?.(instance);
      }}
      onChange={save}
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
          <CanvasCard card={card} onOpenSource={onOpenSource} onChange={(updated) => {
            if (api.current) updateCard(api.current, element.id, updated);
          }} />
        ) : null;
      }}
      UIOptions={{ canvasActions: { export: false, saveAsImage: false, loadScene: false } }}
    />
  );
}
