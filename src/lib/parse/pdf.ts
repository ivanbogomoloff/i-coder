import { assemblePdfMarkdown, type ParsedSlice, type PdfTextItem } from './markdown';

type PdfWorkerModule = { WorkerMessageHandler: unknown };

/**
 * pdf.js 5+ has no disableWorker flag. Publishing its message handler on
 * globalThis makes PDF.js parse on this thread instead of spawning a nested
 * worker (WebKit in the desktop webview cannot host one).
 */
async function loadPdfjs() {
  const pdfjs = await import('pdfjs-dist');
  const scope = globalThis as { pdfjsWorker?: PdfWorkerModule };
  if (!scope.pdfjsWorker?.WorkerMessageHandler) {
    // The worker entry has no bundled declarations.
    const workerModule = (await import(
      // @ts-expect-error pdfjs-dist ships this file without types
      'pdfjs-dist/build/pdf.worker.mjs'
    )) as PdfWorkerModule;
    scope.pdfjsWorker = workerModule;
  }
  return pdfjs;
}

function textItems(content: { items: unknown[] }): PdfTextItem[] {
  const items: PdfTextItem[] = [];
  for (const raw of content.items) {
    if (!raw || typeof raw !== 'object' || !('str' in raw)) continue;
    const str = (raw as { str?: unknown }).str;
    if (typeof str !== 'string' || str === '') continue;
    const transform = (raw as { transform?: unknown }).transform;
    const x = Array.isArray(transform) ? Number(transform[4]) || 0 : 0;
    const y = Array.isArray(transform) ? Number(transform[5]) || 0 : 0;
    items.push({ str, x, y });
  }
  return items;
}

/** Extract PDF text into markdown. Pages are walked fully; only the window is kept. */
export async function parsePdfToMarkdown(
  bytes: Uint8Array,
  startLine?: number,
  endLine?: number,
): Promise<ParsedSlice> {
  const pdfjs = await loadPdfjs();
  const task = pdfjs.getDocument({
    data: bytes.slice(),
    useSystemFonts: true,
    useWasm: false,
    verbosity: pdfjs.VerbosityLevel.ERRORS,
  });
  try {
    const doc = await task.promise;
    const pages: PdfTextItem[][] = [];
    for (let pageNum = 1; pageNum <= doc.numPages; pageNum++) {
      const page = await doc.getPage(pageNum);
      const content = await page.getTextContent();
      pages.push(textItems(content));
      page.cleanup();
    }
    return assemblePdfMarkdown(pages, startLine, endLine);
  } finally {
    await task.destroy();
  }
}
