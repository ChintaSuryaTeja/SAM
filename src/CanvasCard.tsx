import type { KeyboardEvent, PointerEvent } from 'react';
import { CanvasListCard } from './CanvasListCard';
import { listTemplates } from './canvasLists';
import { reference, type Card, type CardUpdate, type Checklist, type Quote } from './scene';
import type { Member } from './WorkspaceSession';

type Props = {
  card: Card;
  readOnly?: boolean;
  members?: readonly Member[];
  onChange: (update: CardUpdate) => void;
  onOpenSource?: (source: Quote['source']) => void;
};

function keepInputOnCard(event: KeyboardEvent | PointerEvent): void {
  if (event.target instanceof HTMLElement && event.target.closest('button, input, select')) {
    event.stopPropagation();
  }
}

export function CanvasCard({ card, readOnly, members = [], onChange, onOpenSource }: Props) {
  const bindings = { onPointerDown: keepInputOnCard, onKeyDown: keepInputOnCard };

  if (card.kind === 'list') {
    return <article className="canvas-card list-card" aria-label={listTemplates[card.template]} {...bindings}>
      <CanvasListCard card={card} readOnly={readOnly} members={members}
        onChange={(update) => onChange((current) => current.kind === 'list' ? update(current) : current)} />
    </article>;
  }

  if (card.kind === 'quote') {
    return (
      <article className="canvas-card quote-card" aria-label="PDF quote" {...bindings}>
        <div className="card-label">Source quote</div>
        <blockquote>{card.text}</blockquote>
        {onOpenSource && <button className="source-link" type="button" onClick={() => onOpenSource(card.source)}>
          <span className="source-title">{card.source.title ?? reference.title}</span>
          <span className="source-page">· p. {card.source.page} <span aria-hidden="true">↗</span></span>
        </button>}
      </article>
    );
  }

  if (card.kind === 'checklist') {
    const updateRow = (id: string, changes: Partial<Checklist['rows'][number]>) => {
      onChange({ ...card, rows: card.rows.map((row) => row.id === id ? { ...row, ...changes } : row) });
    };

    return (
      <article className="canvas-card checklist-card" aria-label="Checklist" {...bindings}>
        <div className="card-label">Checklist</div>
        <ul>
          {card.rows.map((row, index) => (
            <li key={row.id}>
              <input type="checkbox" aria-label={`Complete item ${index + 1}`} checked={row.checked} disabled={readOnly}
                onChange={(event) => updateRow(row.id, { checked: event.target.checked })} />
              <input className="card-input" aria-label={`Checklist item ${index + 1}`} value={row.label} readOnly={readOnly}
                onChange={(event) => updateRow(row.id, { label: event.target.value })} />
            </li>
          ))}
        </ul>
        <div className="card-caption">{card.rows.filter((row) => row.checked).length} / {card.rows.length} complete</div>
      </article>
    );
  }

  return (
    <article className="canvas-card text-card" aria-label="Rich text" {...bindings}>
      <div className="card-label">Text block</div>
      <h3><input className="card-input" aria-label="Heading" value={card.heading} readOnly={readOnly}
        onChange={(event) => onChange({ ...card, heading: event.target.value })} /></h3>
      <p><strong><input className="card-input" aria-label="Bold text" value={card.emphasis} readOnly={readOnly}
        onChange={(event) => onChange({ ...card, emphasis: event.target.value })} /></strong></p>
      <ul><li><input className="card-input" aria-label="Bullet text" value={card.bullet} readOnly={readOnly}
        onChange={(event) => onChange({ ...card, bullet: event.target.value })} /></li></ul>
    </article>
  );
}
