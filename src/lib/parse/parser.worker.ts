import type { ParseWorkerRequest, ParseWorkerResponse } from './protocol';

function fail(id: number, error: unknown): ParseWorkerResponse {
  const message = error instanceof Error ? error.message : String(error);
  return { id, ok: false, error: message };
}

self.onmessage = (event: MessageEvent<ParseWorkerRequest>) => {
  const msg = event.data;
  if (!msg || typeof msg.id !== 'number') return;
  void (async () => {
    try {
      const bytes = new Uint8Array(msg.buffer);
      const parsed =
        msg.ext === 'xlsx'
          ? await import('./xlsx').then((mod) => mod.parseXlsxToMarkdown(bytes, msg.startLine, msg.endLine))
          : await import('./pdf').then((mod) => mod.parsePdfToMarkdown(bytes, msg.startLine, msg.endLine));
      const response: ParseWorkerResponse = {
        id: msg.id,
        ok: true,
        text: parsed.text,
        totalLines: parsed.totalLines,
        startLine: parsed.startLine,
      };
      self.postMessage(response);
    } catch (error) {
      self.postMessage(fail(msg.id, error));
    }
  })();
};
