import { Excalidraw, serializeAsJSON } from '@excalidraw/excalidraw';
import type { ExcalidrawImperativeAPI, ExcalidrawInitialDataState, ExcalidrawProps } from '@excalidraw/excalidraw/types';
import { useRef, useState } from 'react';
import '@excalidraw/excalidraw/index.css';
import { CanvasCard } from './CanvasCard';
import { cardLink, getCard, initialScene, sceneKey, updateCard, type Quote, type Tab } from './scene';

type Props = {
  tab: Tab;
  memberId: string;
  onReady: (api: ExcalidrawImperativeAPI) => void;
  onOpenSource: (source: Quote['source']) => void;
  onSaveError: () => void;
};

function readScene(tab: Tab, memberId: string): ExcalidrawInitialDataState {
  try {
    const json = localStorage.getItem(sceneKey(tab, memberId));
    if (json) {
      const scene = JSON.parse(json) as ExcalidrawInitialDataState;
      if (scene && Array.isArray(scene.elements)) return { ...scene, scrollToContent: true };
    }
  } catch {
    // Fall back to the sample scene if the saved data is unavailable.
  }
  return initialScene(tab);
}

export function Canvas({ tab, memberId, onReady, onOpenSource, onSaveError }: Props) {
  const [scene] = useState(() => readScene(tab, memberId));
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
      localStorage.setItem(sceneKey(tab, memberId), json);
      lastSaved.current = json;
    } catch {
      onSaveError();
    }
  };

  return (
    <Excalidraw
      name={tab}
      gridModeEnabled
      initialData={scene}
      excalidrawAPI={(instance) => {
        api.current = instance;
        onReady(instance);
      }}
      onChange={save}
      validateEmbeddable={(link) => link === cardLink}
      onLinkOpen={(element, event) => {
        if (element.link !== cardLink) return;
        event.preventDefault();
        const card = getCard(element);
        if (card?.kind === 'quote') onOpenSource(card.source);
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
