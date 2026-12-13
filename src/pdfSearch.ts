import type { PDFDocumentProxy } from 'pdfjs-dist';

type TextRun = { item: number; start: number; end: number };
type IndexedPage = { number: number; text: string; runs: TextRun[] };
export type PdfMatch = { page: number; runs: Map<number, { start: number; end: number }> };

export async function indexPdf(pdf: PDFDocumentProxy) {
  const pages: IndexedPage[] = [];
  for (let number = 1; number <= pdf.numPages; number += 1) {
    const content = await (await pdf.getPage(number)).getTextContent();
    const runs: TextRun[] = [];
    let text = '';
    content.items.forEach((item, index) => {
      if (!('str' in item)) return;
      if (item.str) {
        runs.push({ item: index, start: text.length, end: text.length + item.str.length });
        text += item.str;
      }
      if (item.hasEOL) text += '\n';
    });
    if (text.trim()) pages.push({ number, text, runs });
  }
  return pages;
}

export function findPdfMatches(pages: IndexedPage[], query: string) {
  const phrase = query.split(/\s+/u).map((word) => word.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('\\s+');
  const pattern = new RegExp(phrase, 'giu');
  const matches: PdfMatch[] = [];
  for (const page of pages) {
    let firstRun = 0;
    for (const match of page.text.matchAll(pattern)) {
      const start = match.index;
      const end = start + match[0].length;
      while (page.runs[firstRun]?.end <= start) firstRun += 1;
      const runs: PdfMatch['runs'] = new Map();
      for (let index = firstRun; page.runs[index]?.start < end; index += 1) {
        const run = page.runs[index];
        runs.set(run.item, { start: Math.max(start, run.start) - run.start, end: Math.min(end, run.end) - run.start });
      }
      matches.push({ page: page.number, runs });
    }
  }
  return matches;
}

export function escapePdfText(value: string) {
  return value.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;');
}
