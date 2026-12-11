import { useEffect, useRef, useState } from 'react';
import { Document, Page, pdfjs } from 'react-pdf';
import 'react-pdf/dist/Page/TextLayer.css';
import { quote, reference, type Quote } from './scene';

pdfjs.GlobalWorkerOptions.workerSrc = new URL('pdfjs-dist/build/pdf.worker.min.mjs', import.meta.url).toString();

type Props = {
  page: number;
  onPageChange: (page: number) => void;
  onQuote: (card: Quote) => void;
};

export function ReferencePane({ page, onPageChange, onQuote }: Props) {
  const stage = useRef<HTMLDivElement>(null);
  const documentArea = useRef<HTMLDivElement>(null);
  const [pageCount, setPageCount] = useState(0);
  const [pageWidth, setPageWidth] = useState(300);
  const [selection, setSelection] = useState('');

  useEffect(() => {
    if (!stage.current) return;
    const observer = new ResizeObserver(([entry]) => {
      setPageWidth(Math.max(1, Math.min(460, Math.floor(entry.contentRect.width))));
    });
    observer.observe(stage.current);
    return () => observer.disconnect();
  }, []);

  useEffect(() => {
    function readSelection() {
      const selected = window.getSelection();
      const inDocument = selected?.anchorNode && selected.focusNode
        && documentArea.current?.contains(selected.anchorNode)
        && documentArea.current.contains(selected.focusNode);
      setSelection(inDocument ? selected.toString().trim().replace(/\s+/g, ' ') : '');
    }
    document.addEventListener('selectionchange', readSelection);
    return () => document.removeEventListener('selectionchange', readSelection);
  }, []);

  function changePage(next: number) {
    window.getSelection()?.removeAllRanges();
    setSelection('');
    stage.current?.scrollTo(0, 0);
    onPageChange(next);
  }

  function quoteSelection() {
    if (!selection) return;
    onQuote(quote(selection, page));
    window.getSelection()?.removeAllRanges();
    setSelection('');
  }

  return (
    <aside className="reference-pane" aria-label="Reference PDF">
      <header className="pane-header">
        <div className="eyebrow">Reference PDF</div>
        <h2>{reference.title}</h2>
      </header>
      <div className="pdf-stage" ref={stage}>
        <div className="pdf-document" ref={documentArea}>
          <Document file={reference.url} onLoadSuccess={({ numPages }) => setPageCount(numPages)}
            loading={<p className="pdf-message">Opening PDF…</p>}
            error={<p className="pdf-message" role="alert">Could not open the sample PDF.</p>}>
            <Page pageNumber={page} width={pageWidth} renderAnnotationLayer={false} />
          </Document>
        </div>
      </div>
      <footer className="reference-footer">
        <div className="page-controls" aria-label="PDF navigation">
          <button type="button" className="icon-button" aria-label="Previous page"
            disabled={page <= 1} onClick={() => changePage(page - 1)}>‹</button>
          <span role="status" className="page-count">{page} / {pageCount || '–'}</span>
          <button type="button" className="icon-button" aria-label="Next page"
            disabled={!pageCount || page >= pageCount} onClick={() => changePage(page + 1)}>›</button>
        </div>
        <button type="button" className="secondary-button" disabled={!selection}
          onPointerDown={(event) => event.preventDefault()} onClick={quoteSelection}>
          Quote selection
        </button>
      </footer>
    </aside>
  );
}
