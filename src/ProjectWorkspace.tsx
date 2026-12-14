import { useCallback, useEffect, useMemo, useRef, useState, type CSSProperties } from 'react';
import { AccountControls, type SessionProps } from './AccountControls';
import { projectDraftPrefix } from './canvasDrafts';
import { ProjectCanvas } from './ProjectCanvas';
import { ProjectDialog, ProjectRequestError, errorText, projectRequest, type ProjectDetail } from './Projects';
import { ReferencePane, type ReferenceFile } from './ReferencePane';
import { RemovedCanvasDrafts } from './RemovedCanvasDrafts';
import { reference, type Quote } from './scene';
import { Wordmark } from './SignIn';
import { WorkspaceTabs, workspaceTabId, type WorkspaceTab } from './WorkspaceTabs';
import type { Member } from './WorkspaceSession';
import './workspace.css';

type TabChange =
  | { action: 'add'; name: string }
  | { action: 'rename'; tab_id: string; name: string }
  | { action: 'move'; tab_id: string; direction: 'left' | 'right' }
  | { action: 'delete'; tab_id: string };

type TabDialogState = { mode: 'add' } | { mode: 'manage'; tabId: string };

function TabDialog({ dialog, tabs, onChange, onDismiss }: {
  dialog: TabDialogState; tabs: WorkspaceTab[]; onChange: (change: TabChange) => Promise<void>; onDismiss: () => void;
}) {
  const [deleting, setDeleting] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const index = dialog.mode === 'manage' ? tabs.findIndex((tab) => tab.id === dialog.tabId) : -1;
  const tab = tabs[index];
  const adding = dialog.mode === 'add';
  const title = adding ? 'Add tab' : deleting ? 'Delete tab?' : 'Manage tab';

  async function submit(change: TabChange) {
    if (busy) return;
    setBusy(true);
    setError('');
    try {
      await onChange(change);
      onDismiss();
    } catch (failure) {
      setError(errorText(failure, 'Could not save the tab change. Try again.'));
      setBusy(false);
    }
  }

  return (
    <ProjectDialog title={title} busy={busy} onDismiss={onDismiss}>
      {deleting && tab ? <>
        <p className="archive-description"><strong>{tab.name}</strong> and its canvas will be removed from the project.</p>
        {error && <p className="project-error" role="alert">{error}</p>}
        <div className="project-dialog-actions">
          <button type="button" className="secondary-button" disabled={busy} autoFocus onClick={() => {
            setDeleting(false);
            setError('');
          }}>Cancel</button>
          <button type="button" className="project-primary delete-tab-button" disabled={busy || tabs.length === 1}
            onClick={() => void submit({ action: 'delete', tab_id: tab.id })}>{busy ? 'Deleting…' : 'Delete tab'}</button>
        </div>
      </> : (adding || tab) ? <>
        <form className="project-form" onSubmit={(event) => {
          event.preventDefault();
          const name = String(new FormData(event.currentTarget).get('name')).trim();
          if (!name) return setError('Enter a tab name.');
          void submit(tab ? { action: 'rename', name, tab_id: tab.id } : { action: 'add', name });
        }}>
          <fieldset disabled={busy}>
            <label htmlFor="workspace-tab-name">Tab name</label>
            <input data-dialog-focus id="workspace-tab-name" name="name" defaultValue={tab?.name} maxLength={80} required />
          </fieldset>
          {error && <p className="project-error" role="alert">{error}</p>}
          <div className="tab-name-action">
            <button type="submit" className="project-primary" disabled={busy}>{adding ? 'Add tab' : 'Save name'}</button>
          </div>
        </form>
        {tab && <div className="tab-management-actions">
          <button type="button" className="secondary-button" disabled={busy || index === 0}
            onClick={() => void submit({ action: 'move', tab_id: tab.id, direction: 'left' })}>Move left</button>
          <button type="button" className="secondary-button" disabled={busy || index === tabs.length - 1}
            onClick={() => void submit({ action: 'move', tab_id: tab.id, direction: 'right' })}>Move right</button>
          <button type="button" className="secondary-button tab-delete-action" disabled={busy || tabs.length === 1}
            onClick={() => { setError(''); setDeleting(true); }}>Delete…</button>
        </div>}
      </> : <p className="project-error" role="alert">{error || 'This tab has been removed.'}</p>}
    </ProjectDialog>
  );
}

export default function ProjectWorkspace({ initialProject, member, csrfToken }: SessionProps & { initialProject: ProjectDetail }) {
  const [project, setProject] = useState(initialProject);
  const [active, setActive] = useState<string | undefined>(initialProject.tabs[0]?.id);
  const [dialog, setDialog] = useState<TabDialogState>();
  const [page, setPage] = useState(1);
  const [quotedPdf, setQuotedPdf] = useState<{ file: ReferenceFile; page: number }>();
  const setQuotedPage = useCallback((next: number) => {
    setQuotedPdf((current) => current && { ...current, page: next });
  }, []);
  const [pdfOpen, setPdfOpen] = useState(true);
  const [preferredWidth, setPreferredWidth] = useState(30);
  const [workspaceWidth, setWorkspaceWidth] = useState(0);
  const [members, setMembers] = useState<Member[]>([member]);
  const workspace = useRef<HTMLDivElement>(null);
  const insertQuote = useRef<((card: Quote) => void) | null>(null);
  const pdfFile = useMemo(() => ({ id: project.pdf_file_id, title: project.pdf_title, url: project.pdf_url }),
    [project.pdf_file_id, project.pdf_title, project.pdf_url]);
  const displayedPdf = quotedPdf?.file ?? pdfFile;
  const currentTab = project.tabs.find((tab) => tab.id === active);
  const minWidth = workspaceWidth > 740 ? Math.ceil(270 / workspaceWidth * 100) : 20;
  const maxWidth = workspaceWidth > 740 ? Math.min(65, Math.floor((workspaceWidth - 369) / workspaceWidth * 100)) : 65;
  const width = Math.max(minWidth, Math.min(maxWidth, preferredWidth));

  useEffect(() => {
    const controller = new AbortController();
    async function loadMembers() {
      try {
        const response = await fetch('/api/members', { signal: controller.signal });
        if (response.ok) setMembers(await response.json() as Member[]);
      } catch {
        // The current founder can still work during a connection loss.
      }
    }
    void loadMembers();
    window.addEventListener('online', loadMembers);
    return () => {
      controller.abort();
      window.removeEventListener('online', loadMembers);
    };
  }, []);

  useEffect(() => {
    if (!workspace.current) return;
    const observer = new ResizeObserver(([entry]) => setWorkspaceWidth(entry.contentRect.width));
    observer.observe(workspace.current);
    return () => observer.disconnect();
  }, []);

  useEffect(() => {
    if (!active) return;
    const button = document.getElementById(workspaceTabId(active));
    const strip = button?.parentElement;
    if (!button || !strip) return;
    const bounds = strip.getBoundingClientRect();
    const selection = button.getBoundingClientRect();
    if (selection.right > bounds.right) strip.scrollLeft += selection.right - bounds.right;
    if (selection.left < bounds.left) strip.scrollLeft += selection.left - bounds.left;
  }, [active, project.tabs]);

  function showTabs(updated: ProjectDetail, selectNew = false) {
    setProject(updated);
    if (selectNew) setActive(updated.tabs.at(-1)?.id);
    else if (!updated.tabs.some((tab) => tab.id === active)) {
      const previousIndex = project.tabs.findIndex((tab) => tab.id === active);
      const nextIndex = Math.max(0, Math.min(previousIndex, updated.tabs.length - 1));
      setActive(updated.tabs[nextIndex]?.id);
    }
  }

  async function editTabs(change: TabChange) {
    const path = `/${project.id}`;
    try {
      const response = await projectRequest(`${path}/tabs`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json', 'X-SAM-CSRF': csrfToken },
        body: JSON.stringify({ ...change, revision: project.tabs_revision }),
      });
      showTabs(await response.json(), change.action === 'add');
    } catch (failure) {
      if (failure instanceof ProjectRequestError && failure.status === 409) {
        const latest = await projectRequest(path);
        showTabs(await latest.json());
      }
      throw failure;
    }
  }

  function resize(next: number) {
    setPreferredWidth(Math.max(minWidth, Math.min(maxWidth, next)));
  }

  function openQuoteSource(source: Quote['source']) {
    setPdfOpen(true);
    if (source.documentId === pdfFile.id) {
      setQuotedPdf(undefined);
      setPage(source.page);
      return;
    }
    setQuotedPdf({
      file: source.documentId === reference.id ? reference : {
        id: source.documentId,
        title: source.title ?? 'Quote source',
        url: `/api/files/${source.documentId}`,
      },
      page: source.page,
    });
  }

  function addQuote(card: Quote) {
    if (!insertQuote.current) return false;
    insertQuote.current(card);
    return true;
  }

  return (
    <main className="app project-workspace">
      <header className="app-header">
        <div className="project-title">
          <a className="workspace-home" href="/" aria-label="All projects" title="All projects">
            <span className="workspace-back-arrow" aria-hidden="true">←</span>
            <Wordmark />
          </a>
          <div className="title-divider" aria-hidden="true" />
          <h1 title={project.name}>{project.name}</h1>
        </div>
        <AccountControls member={member} csrfToken={csrfToken} />
      </header>
      <div className="workspace-context">
        <div className="workspace-brief">
          <p>{project.problem_statement}</p>
          {project.archived_at && <span className="project-notice">Archived project</span>}
        </div>
        <div className="workspace-context-actions">
          <button type="button" className="secondary-button" aria-controls="project-reference" aria-expanded={pdfOpen}
            onClick={() => setPdfOpen(!pdfOpen)}>{pdfOpen ? 'Hide PDF' : 'Show PDF'}</button>
        </div>
      </div>
      <div className={`workspace project-split${pdfOpen ? '' : ' pdf-hidden'}`} ref={workspace}
        style={{ '--reference-width': `${width}%` } as CSSProperties}>
        <ReferencePane key={displayedPdf.id} file={displayedPdf} page={quotedPdf?.page ?? page}
          onPageChange={quotedPdf ? setQuotedPage : setPage} hidden={!pdfOpen} onQuote={addQuote}
          onReturnToProject={quotedPdf ? () => setQuotedPdf(undefined) : undefined} />
        {pdfOpen && <div className="workspace-divider" role="separator" tabIndex={0} aria-label="Resize PDF pane"
          aria-orientation="vertical" aria-controls="project-reference" aria-valuemin={minWidth} aria-valuemax={maxWidth}
          aria-valuenow={width} aria-valuetext={`${width}% PDF pane width`}
          onKeyDown={(event) => {
            const next = { ArrowLeft: width - 2, ArrowRight: width + 2, Home: minWidth, End: maxWidth }[event.key];
            if (next === undefined) return;
            event.preventDefault();
            resize(next);
          }} onPointerDown={(event) => {
            if (event.button === 0) event.currentTarget.setPointerCapture(event.pointerId);
          }} onPointerMove={(event) => {
            const bounds = workspace.current?.getBoundingClientRect();
            if (bounds && event.currentTarget.hasPointerCapture(event.pointerId)) {
              resize(Math.round((event.clientX - bounds.left) / bounds.width * 100));
            }
          }} />}
        <section className="board" aria-label="Project canvas">
          <div className="board-header">
            <WorkspaceTabs tabs={project.tabs} active={currentTab?.id ?? ''} onSelect={setActive} />
            <div className="workspace-tab-actions">
              <button type="button" className="secondary-button" onClick={() => setDialog({ mode: 'add' })}>
                <span aria-hidden="true">+</span> Add tab
              </button>
              {currentTab && <button type="button" className="secondary-button"
                onClick={() => setDialog({ mode: 'manage', tabId: currentTab.id })}>Manage tab</button>}
            </div>
          </div>
          <RemovedCanvasDrafts prefix={projectDraftPrefix(member.id, project.id)} tabs={project.tabs} />
          {currentTab && <ProjectCanvas key={currentTab.id} projectId={project.id} tab={currentTab}
            member={member} members={members} csrfToken={csrfToken} quoteInserter={insertQuote}
            onOpenSource={openQuoteSource} />}
        </section>
      </div>
      {dialog && <TabDialog dialog={dialog} tabs={project.tabs} onChange={editTabs} onDismiss={() => setDialog(undefined)} />}
    </main>
  );
}
