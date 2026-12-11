import { useEffect, useRef, useState, type FormEvent, type ReactNode } from 'react';
import { AccountControls, type SessionProps } from './AccountControls';
import { Wordmark } from './SignIn';
import './projects.css';

type Project = {
  id: string;
  name: string;
  problem_statement: string;
  pdf_title: string;
  updated_at: string;
  last_editor: { display_name: string; avatar_color: string };
};

type ProjectDetail = Project & {
  pdf_url: string;
  archived_at: string | null;
  tabs: { id: string; name: string }[];
};

const MAX_PDF_BYTES = 50 * 1024 * 1024;
const dateFormat = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'short' });

async function projectRequest(path: string, init?: RequestInit): Promise<Response> {
  const response = await fetch(`/api/projects${path}`, init);
  if (response.status === 401) {
    window.location.replace('/sign-in');
    throw new Error('Sign in to continue.');
  }
  if (response.status === 413) throw new Error('Choose a PDF that is 50 MiB or smaller.');
  if (!response.ok) {
    const data = await response.json().catch(() => null);
    throw new Error(typeof data?.detail === 'string' ? data.detail : 'Could not reach the project service. Try again.');
  }
  return response;
}

function errorText(error: unknown, fallback: string) {
  return error instanceof Error && !(error instanceof TypeError) ? error.message : fallback;
}

function useProjects<T>(path: string) {
  const [attempt, setAttempt] = useState(0);
  const [result, setResult] = useState<{ path: string; attempt: number; value?: T; error?: string }>();

  useEffect(() => {
    const controller = new AbortController();
    void (async () => {
      try {
        const response = await projectRequest(path, { signal: controller.signal });
        const value: T = await response.json();
        if (!controller.signal.aborted) setResult({ path, attempt, value });
      } catch (error) {
        if (!controller.signal.aborted) {
          setResult({ path, attempt, error: errorText(error, 'Could not load projects. Try again.') });
        }
      }
    })();
    return () => controller.abort();
  }, [path, attempt]);

  const current = result?.path === path && result.attempt === attempt ? result : undefined;
  return { value: current?.value, error: current?.error, reload: () => setAttempt((current) => current + 1) };
}

function ProjectHeader(props: SessionProps) {
  return (
    <header className="app-header projects-header">
      <div className="project-title">
        <a className="workspace-home" href="/" aria-label="Projects"><Wordmark /></a>
      </div>
      <AccountControls {...props} />
    </header>
  );
}

function ProjectEditor({ project }: { project: Project }) {
  const date = dateFormat.format(new Date(project.updated_at));
  return (
    <div className="project-byline" aria-label={`Last edited by ${project.last_editor.display_name} on ${date}`}>
      <span className="project-editor">
        <span className="member-avatar" style={{ backgroundColor: project.last_editor.avatar_color }} aria-hidden="true" />
        <span>{project.last_editor.display_name}</span>
      </span>
      <time dateTime={project.updated_at}>{date}</time>
    </div>
  );
}

function DocumentIcon() {
  return <span className="document-icon" aria-hidden="true" />;
}

function ProjectCard({ project, onArchive }: { project: Project; onArchive: () => void }) {
  return (
    <li className="project-card">
      <div className="project-card-body">
        <h2><a href={`/projects/${project.id}`}>{project.name}</a></h2>
        <button className="archive-action" type="button" aria-label={`Archive ${project.name}`} onClick={onArchive}>Archive</button>
        <p className="project-problem">{project.problem_statement}</p>
        <div className="project-document" title={project.pdf_title}><DocumentIcon /><span>{project.pdf_title}</span></div>
      </div>
      <ProjectEditor project={project} />
    </li>
  );
}

function ProjectDialog({ title, busy, onDismiss, children }: {
  title: string; busy: boolean; onDismiss: () => void; children: ReactNode;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const element = dialog.current;
    element?.showModal();
    element?.querySelector<HTMLElement>('[data-dialog-focus]')?.focus();
    return () => element?.close();
  }, []);

  return (
    <dialog ref={dialog} className="project-dialog" aria-labelledby="project-dialog-title"
      onClose={onDismiss} onCancel={(event) => { if (busy) event.preventDefault(); }}>
      <div className="project-dialog-heading">
        <h2 id="project-dialog-title">{title}</h2>
        <button type="button" className="dialog-close" aria-label="Close" disabled={busy}
          onClick={() => dialog.current?.close()}>×</button>
      </div>
      {children}
    </dialog>
  );
}

function CreateProject({ csrfToken, onDismiss }: { csrfToken: string; onDismiss: () => void }) {
  const requestId = useRef<string | null>(null);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState('');

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (pending) return;
    const form = new FormData(event.currentTarget);
    const file = form.get('pdf');
    if (!(file instanceof File) || !file.size) {
      setError('Choose a reference PDF.');
      return;
    }
    if (file.size > MAX_PDF_BYTES) {
      setError('Choose a PDF that is 50 MiB or smaller.');
      return;
    }
    requestId.current ??= crypto.randomUUID();
    form.set('request_id', requestId.current);
    setPending(true);
    setError('');
    try {
      const response = await projectRequest('', { method: 'POST', headers: { 'X-SAM-CSRF': csrfToken }, body: form });
      const project: ProjectDetail = await response.json();
      window.location.assign(`/projects/${project.id}`);
    } catch (error) {
      setError(errorText(error, 'Could not create the project. Try again.'));
      setPending(false);
    }
  }

  return (
    <ProjectDialog title="New project" busy={pending} onDismiss={onDismiss}>
      <form className="project-form" onSubmit={submit} onChange={() => { requestId.current = null; setError(''); }}>
        <fieldset disabled={pending}>
          <label htmlFor="new-project-name">Project name</label>
          <input data-dialog-focus id="new-project-name" name="name" maxLength={120} required />
          <label htmlFor="new-project-problem">Problem statement</label>
          <input id="new-project-problem" name="problem_statement" maxLength={240} required />
          <label htmlFor="new-project-pdf">Reference PDF</label>
          <input id="new-project-pdf" name="pdf" type="file" accept=".pdf,application/pdf" aria-describedby="pdf-size-hint" required />
          <span className="project-hint" id="pdf-size-hint">PDF up to 50 MiB</span>
        </fieldset>
        {error && <p className="project-error" role="alert">{error}</p>}
        <div className="project-dialog-actions">
          <button type="button" className="secondary-button" disabled={pending}
            onClick={(event) => event.currentTarget.closest('dialog')?.close()}>Cancel</button>
          <button type="submit" className="project-primary" disabled={pending}>{pending ? 'Creating…' : 'Create project'}</button>
        </div>
      </form>
    </ProjectDialog>
  );
}

function ArchiveProject({ project, csrfToken, onDismiss, onArchived }: {
  project: Project; csrfToken: string; onDismiss: () => void; onArchived: () => void;
}) {
  const [pending, setPending] = useState(false);
  const [error, setError] = useState('');

  async function confirm(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (pending) return;
    setPending(true);
    setError('');
    try {
      await projectRequest(`/${project.id}/archive`, { method: 'POST', headers: { 'X-SAM-CSRF': csrfToken } });
      onArchived();
    } catch (error) {
      setError(errorText(error, 'Could not archive the project. Try again.'));
      setPending(false);
    }
  }

  return (
    <ProjectDialog title="Archive project?" busy={pending} onDismiss={onDismiss}>
      <form onSubmit={confirm}>
        <p className="archive-description"><strong>{project.name}</strong> will be removed from the project list.</p>
        {error && <p className="project-error" role="alert">{error}</p>}
        <div className="project-dialog-actions">
          <button data-dialog-focus type="button" className="secondary-button" disabled={pending}
            onClick={(event) => event.currentTarget.closest('dialog')?.close()}>Cancel</button>
          <button type="submit" className="project-primary" disabled={pending}>{pending ? 'Archiving…' : 'Archive project'}</button>
        </div>
      </form>
    </ProjectDialog>
  );
}

export function Dashboard(props: SessionProps) {
  const [query, setQuery] = useState('');
  const [creating, setCreating] = useState(false);
  const [archiving, setArchiving] = useState<Project>();
  const [notice, setNotice] = useState('');
  const search = useRef<HTMLInputElement>(null);
  const { value: projects, error, reload } = useProjects<Project[]>(`?q=${encodeURIComponent(query.trim())}`);

  return (
    <div className="projects-shell">
      <ProjectHeader {...props} />
      <main className="projects-main">
        <div className="projects-heading">
          <h1>Projects</h1>
          <button type="button" className="project-primary" onClick={() => setCreating(true)}><span aria-hidden="true">+</span> New project</button>
        </div>
        <div className="project-search">
          <span className="search-icon" aria-hidden="true" />
          <input ref={search} type="search" aria-label="Search projects by name" placeholder="Search projects" maxLength={120}
            value={query} onChange={(event) => { setQuery(event.target.value); setNotice(''); }} />
        </div>
        {notice && <p className="project-notice" role="status">{notice}</p>}
        {error ? <div className="projects-state"><p role="alert">{error}</p>
          <button type="button" className="secondary-button" onClick={reload}>Try again</button></div>
          : projects === undefined ? <div className="projects-state" role="status">Loading projects…</div>
          : projects.length ? <ul className="project-grid" aria-label="Projects">{projects.map((project) => (
            <ProjectCard key={project.id} project={project} onArchive={() => { setNotice(''); setArchiving(project); }} />
          ))}</ul>
          : <div className="projects-state">
            {query.trim() ? <p role="status">No projects match your search.</p>
              : <><h2>No projects yet</h2><p>Create a project to share a reference PDF with the team.</p></>}
          </div>}
        <footer className="projects-footer"><a href="/prototype">Canvas prototype</a></footer>
      </main>
      {creating && <CreateProject csrfToken={props.csrfToken} onDismiss={() => setCreating(false)} />}
      {archiving && <ArchiveProject project={archiving} csrfToken={props.csrfToken} onDismiss={() => setArchiving(undefined)}
        onArchived={() => {
          setNotice(`${archiving.name} archived.`);
          setArchiving(undefined);
          reload();
          requestAnimationFrame(() => search.current?.focus());
        }} />}
    </div>
  );
}

export function ProjectPage({ id, ...props }: SessionProps & { id: string }) {
  const { value: project, error, reload } = useProjects<ProjectDetail>(`/${encodeURIComponent(id)}`);
  return (
    <div className="projects-shell">
      <ProjectHeader {...props} />
      <main className="projects-main project-detail">
        <a className="projects-back" href="/">← All projects</a>
        {error ? <div className="projects-state"><p role="alert">{error}</p>
          {error !== 'Project not found' && <button type="button" className="secondary-button" onClick={reload}>Try again</button>}</div>
          : !project ? <div className="projects-state" role="status">Loading project…</div>
          : <>
            <div className="project-detail-heading">
              <h1>{project.name}</h1>
              <p>{project.problem_statement}</p>
              {project.archived_at && <p className="project-notice">Archived project</p>}
              <ProjectEditor project={project} />
            </div>
            <section className="project-detail-section" aria-labelledby="reference-heading">
              <h2 id="reference-heading">Reference PDF</h2>
              <div className="project-reference">
                <span className="project-document"><DocumentIcon /><span>{project.pdf_title}</span></span>
                <a className="project-primary" href={project.pdf_url} target="_blank" rel="noopener noreferrer">Open PDF <span aria-hidden="true">↗</span></a>
              </div>
            </section>
            <section className="project-detail-section" aria-labelledby="tabs-heading">
              <h2 id="tabs-heading">Project tabs</h2>
              <ul className="project-tab-list">{project.tabs.map((tab) => <li key={tab.id}>{tab.name}</li>)}</ul>
            </section>
          </>}
      </main>
    </div>
  );
}
