import { tr } from '../i18n';

/**
 * Text of an LSP failure.
 * `@codemirror/lsp-client` rejects with the JSON-RPC error object, not an `Error`,
 * and `String` of that object is `[object Object]`.
 */
export function lspErrorText(err: unknown): string {
  const fallback = tr('lib.lsp.unknown');
  if (typeof err === 'string') return err.trim() || fallback;
  if (err instanceof Error) return err.message.trim() || fallback;
  return readMessage(err, 0) || fallback;
}

function readMessage(value: unknown, depth: number): string {
  if (depth > 4 || value == null || typeof value !== 'object') return '';
  const rec = value as { message?: unknown; error?: unknown; data?: unknown; value?: unknown };
  if (typeof rec.message === 'string' && rec.message.trim()) return rec.message.trim();
  if (typeof rec.value === 'string' && rec.value.trim()) return rec.value.trim();
  return (
    readMessage(rec.message, depth + 1) ||
    readMessage(rec.error, depth + 1) ||
    readMessage(rec.data, depth + 1)
  );
}
