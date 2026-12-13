import type { KeyboardEvent } from 'react';

export type WorkspaceTab = { id: string; name: string };

export function workspaceTabId(id: string) {
  return `workspace-tab-${id}`;
}

export function WorkspaceTabs({ tabs, active, onSelect }: {
  tabs: readonly WorkspaceTab[]; active: string; onSelect: (id: string) => void;
}) {
  function navigate(event: KeyboardEvent, index: number) {
    const direction = { ArrowRight: 1, ArrowLeft: -1 }[event.key];
    if (!direction && event.key !== 'Home' && event.key !== 'End') return;
    event.preventDefault();
    const relativeIndex = (index + (direction ?? 0) + tabs.length) % tabs.length;
    const next = tabs[event.key === 'Home' ? 0 : event.key === 'End' ? tabs.length - 1 : relativeIndex];
    onSelect(next.id);
    document.getElementById(workspaceTabId(next.id))?.focus();
  }

  return (
    <div className="board-tabs" role="tablist" aria-label="Canvas tabs">
      {tabs.map((tab, index) => (
        <button type="button" role="tab" key={tab.id} id={workspaceTabId(tab.id)}
          aria-selected={active === tab.id} aria-controls="workspace-canvas" tabIndex={active === tab.id ? 0 : -1}
          onClick={() => onSelect(tab.id)} onKeyDown={(event) => navigate(event, index)}>{tab.name}</button>
      ))}
    </div>
  );
}
