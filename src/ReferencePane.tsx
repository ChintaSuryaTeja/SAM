import { useCallback, useEffect, useRef, useState, type DragEvent, type FormEvent } from 'react';
import type { PDFDocumentProxy } from 'pdfjs-dist';
import { Document, Page, pdfjs } from 'react-pdf';
import type { PageProps } from 'react-pdf';
import 'react-pdf/dist/Page/TextLayer.css';
import { escapePdfText, findPdfMatches, indexPdf } from './pdfSearch';
import type { PdfMatch } from './pdfSearch';
import { maxQuoteLength, quote, quoteDragType, reference, type Quote } from './scene';

pdfjs.GlobalWorkerOptions.workerSrc = new URL('pdfjs-dist/build/pdf.worker.min.mjs', import.meta.url).toString();

export type ReferenceFile = { id: string; title: string; url: string };

type Props = {
  page: number;
  onPageChange: (page: number) => void;
  onQuote?: (card: Quote) => boolean | void;
  onReturnToProject?: () => void;
  file?: ReferenceFile;
  hidden?: boolean;
};

export function ReferencePane({ page, onPageChange, onQuote, onReturnToProject, file, hidden }: Props) {
  const stage = useRef<HTMLDivElement>(null);
  const documentArea = useRef<HTMLDivElement>(null);
  const textIndex = useRef<ReturnType<typeof indexPdf>>();
  const [pdf, setPdf] = useState<PDFDocumentProxy>();
  const [pageWidth, setPageWidth] = useState(300);
  const [pageEntry, setPageEntry] = useState(String(page));
  const [zoom, setZoom] = useState(100);
  const [selection, setSelection] = useState('');
  const [quoteFeedback, setQuoteFeedback] = useState('');
  const [findOpen, setFindOpen] = useState(false);
  const [submitted, setSubmitted] = useState<{ query: string }>();
  const [results, setResults] = useState<{ matches: PdfMatch[]; searchable: boolean }>();
  const [searchError, setSearchError] = useState(false);
  const [activeMatch, setActiveMatch] = useState(0);
  const pageCount = pdf?.numPages ?? 0;
  const match = results?.matches[activeMatch];
  const quoting = Boolean(onQuote);
  const source = file ?? reference;
  const pageUnavailable = pageCount > 0 && page > pageCount;
  const selectionTooLong = Array.from(selection).length > maxQuoteLength;

  const selectedPdfText = useCallback(() => {
    const selected = window.getSelection();
    const textLayer = documentArea.current?.querySelector(`[data-page-number="${page}"] .textLayer`);
    if (!selected?.anchorNode || !selected.focusNode || !textLayer?.contains(selected.anchorNode)
      || !textLayer.contains(selected.focusNode)) return '';
    return selected.toString().trim().replace(/\s+/g, ' ');
  }, [page]);

  useEffect(() => {
    if (!stage.current) return;
    const observer = new ResizeObserver(([entry]) => {
      const width = Math.floor(entry.contentRect.width);
      if (width > 0) setPageWidth(file ? width : Math.min(460, width));
    });
    observer.observe(stage.current);
    return () => observer.disconnect();
  }, [file]);

  useEffect(() => {
    setSelection('');
    setQuoteFeedback('');
    if (!quoting || hidden) return;
    function readSelection() {
      const text = selectedPdfText();
      setSelection(text);
      if (text) setQuoteFeedback('');
    }
    document.addEventListener('selectionchange', readSelection);
    return () => document.removeEventListener('selectionchange', readSelection);
  }, [hidden, quoting, selectedPdfText]);

  useEffect(() => {
    setPageEntry(String(page));
    stage.current?.scrollTo(0, 0);
  }, [page]);

  useEffect(() => {
    if (!pdf || !submitted) return;
    let cancelled = false;
    textIndex.current ??= indexPdf(pdf);
    void textIndex.current.then((pages) => {
      if (cancelled) return;
      const matches = findPdfMatches(pages, submitted.query);
      setResults({ matches, searchable: pages.length > 0 });
      if (matches.length) onPageChange(matches[0].page);
    }).catch(() => {
      textIndex.current = undefined;
      if (!cancelled) setSearchError(true);
    });
    return () => { cancelled = true; };
  }, [onPageChange, pdf, submitted]);

  const renderMatch = useCallback<NonNullable<PageProps['customTextRenderer']>>(({ str, itemIndex }) => {
    const part = match?.runs.get(itemIndex);
    if (!part) return escapePdfText(str);
    return `${escapePdfText(str.slice(0, part.start))}<mark class="pdf-match">${escapePdfText(str.slice(part.start, part.end))}</mark>${escapePdfText(str.slice(part.end))}`;
  }, [match]);

  const scrollToMatch = useCallback(() => {
    const viewport = stage.current;
    const active = documentArea.current?.querySelector('.pdf-match');
    if (!viewport || !active) return;
    const visible = viewport.getBoundingClientRect();
    const target = active.getBoundingClientRect();
    if (target.top < visible.top || target.bottom > visible.bottom) {
      viewport.scrollTop += target.top - visible.top - 32;
    }
    if (target.left < visible.left || target.right > visible.right) {
      viewport.scrollLeft += target.left - visible.left - 16;
    }
  }, []);

  function changePage(next: number) {
    if (quoting) {
      window.getSelection()?.removeAllRanges();
      setSelection('');
    }
    onPageChange(next);
  }

  function quoteSelection() {
    if (!selection || selectionTooLong || !onQuote) return;
    if (onQuote(quote(selection, page, source)) === false) {
      setQuoteFeedback('Open an editable canvas to add this quote.');
      return;
    }
    clearQuoteSelection();
  }

  function clearQuoteSelection() {
    if (selectedPdfText()) window.getSelection()?.removeAllRanges();
    setSelection('');
    setQuoteFeedback('');
  }

  function startQuoteDrag(event: DragEvent, text: string) {
    if (!text || Array.from(text).length > maxQuoteLength) {
      event.preventDefault();
      if (text) setQuoteFeedback('Select a shorter excerpt to create a quote.');
      return;
    }
    event.dataTransfer.clearData();
    event.dataTransfer.setData(quoteDragType, JSON.stringify(quote(text, page, source)));
    event.dataTransfer.effectAllowed = 'copy';
  }

  function search(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const query = String(new FormData(event.currentTarget).get('query')).trim();
    setSubmitted(query ? { query } : undefined);
    setResults(undefined);
    setSearchError(false);
    setActiveMatch(0);
  }

  function moveMatch(direction: number) {
    if (!results?.matches.length) return;
    const next = (activeMatch + direction + results.matches.length) % results.matches.length;
    setActiveMatch(next);
    onPageChange(results.matches[next].page);
  }

  function toggleFind() {
    if (findOpen) {
      setSubmitted(undefined);
      setResults(undefined);
      setSearchError(false);
    }
    setFindOpen(!findOpen);
  }

  const searchStatus = searchError ? 'Could not search the PDF. Try again.' : results
    ? results.matches.length ? `${activeMatch + 1} of ${results.matches.length} matches`
      : results.searchable ? 'No matches' : 'No searchable text'
    : submitted ? 'Searching…' : '';

  return (
    <aside id={file ? 'project-reference' : undefined} className="reference-pane" aria-label="Reference PDF" hidden={hidden}
      onDragEnd={file && quoting ? (event) => {
        if (event.dataTransfer.dropEffect === 'copy') clearQuoteSelection();
      } : undefined}>
      <header className="pane-header">
        <div className="pane-heading-row">
          <div className="eyebrow">Reference PDF</div>
          {file && <div className="pdf-heading-actions">
            <button type="button" className="secondary-button" aria-expanded={findOpen}
              aria-controls="pdf-find" disabled={!pageCount} onClick={toggleFind}>{findOpen ? 'Close find' : 'Find in PDF'}</button>
            <a className="icon-button pdf-open-link" href={file.url} target="_blank" rel="noopener noreferrer"
              aria-label="Open PDF" title="Open PDF in new tab">↗</a>
          </div>}
        </div>
        <h2>{source.title}</h2>
        {onReturnToProject && <button type="button" className="secondary-button pdf-return"
          onClick={onReturnToProject}>Back to project PDF</button>}
        {findOpen && <form className="pdf-find" id="pdf-find" onSubmit={search}>
          <div className="pdf-find-row">
            <input type="search" name="query" aria-label="Search PDF text" placeholder="Find text" maxLength={200} autoFocus />
            <button className="secondary-button" type="submit">Find</button>
          </div>
          <div className="pdf-find-row pdf-find-results">
            <span role="status">{searchStatus}</span>
            <button type="button" className="icon-button" aria-label="Previous match" disabled={(results?.matches.length ?? 0) < 2}
              onClick={() => moveMatch(-1)}>‹</button>
            <button type="button" className="icon-button" aria-label="Next match" disabled={(results?.matches.length ?? 0) < 2}
              onClick={() => moveMatch(1)}>›</button>
          </div>
        </form>}
      </header>
      <div className="pdf-stage" ref={stage}>
        <div className="pdf-document" ref={documentArea}
          onDragStart={file && quoting ? (event) => startQuoteDrag(event, selectedPdfText()) : undefined}>
          <Document file={source.url} onLoadSuccess={setPdf}
            loading={<p className="pdf-message">Opening PDF…</p>}
            error={<p className="pdf-message" role="alert">Could not open the PDF.</p>}>
            {pageUnavailable ? <p className="pdf-message" role="alert">This PDF page is unavailable.</p>
              : <Page key={page} pageNumber={page} width={pageWidth} scale={zoom / 100} renderAnnotationLayer={false}
                customTextRenderer={match?.page === page ? renderMatch : undefined} onRenderTextLayerSuccess={scrollToMatch} />}
          </Document>
        </div>
      </div>
      {(selectionTooLong || quoteFeedback) && <p className="pdf-quote-status" role="status">
        {quoteFeedback || 'Select a shorter excerpt to create a quote.'}
      </p>}
      <footer className="reference-footer">
        <div className="page-controls" aria-label="PDF navigation">
          <button type="button" className="icon-button" aria-label="Previous page"
            disabled={page <= 1 || pageUnavailable} onClick={() => changePage(page - 1)}>‹</button>
          {file ? <form className="pdf-page-entry" onSubmit={(event) => {
            event.preventDefault();
            const next = Number(pageEntry);
            if (Number.isInteger(next) && next >= 1 && next <= pageCount) changePage(next);
          }}>
            <input type="number" aria-label="Page number" min={1} max={pageCount || 1} disabled={!pageCount} required
              value={pageEntry} onChange={(event) => setPageEntry(event.target.value)} onBlur={() => setPageEntry(String(page))} />
            <span className="page-count">/ {pageCount || '–'}</span>
          </form> : <span role="status" className="page-count">{page} / {pageCount || '–'}</span>}
          <button type="button" className="icon-button" aria-label="Next page"
            disabled={!pageCount || page >= pageCount} onClick={() => changePage(page + 1)}>›</button>
        </div>
        {onQuote && <button type="button" className="secondary-button quote-selection" disabled={!selection || selectionTooLong}
          draggable={!!file && !!selection && !selectionTooLong}
          title={file ? 'Drag to the canvas or activate to insert' : undefined}
          onDragStart={file ? (event) => startQuoteDrag(event, selection) : undefined}
          onMouseDown={(event) => { if (!file) event.preventDefault(); }} onClick={quoteSelection}>
          Quote selection
        </button>}
        {file && <div className="pdf-zoom" aria-label="PDF zoom">
          <button type="button" className="icon-button" aria-label="Zoom out" disabled={!pageCount || zoom <= 50}
            onClick={() => setZoom(zoom - 25)}>−</button>
          <button type="button" className="secondary-button" aria-label={`Fit to width, current zoom ${zoom}%`}
            disabled={!pageCount} onClick={() => setZoom(100)}>{zoom === 100 ? 'Fit width' : `${zoom}%`}</button>
          <button type="button" className="icon-button" aria-label="Zoom in" disabled={!pageCount || zoom >= 250}
            onClick={() => setZoom(zoom + 25)}>+</button>
        </div>}
      </footer>
    </aside>
  );
}
