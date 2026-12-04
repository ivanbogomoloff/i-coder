import { describe, expect, it } from 'vitest';
import { PARSED_DOCUMENT_BYTE_CAP, parseDocumentBytes } from './parse-document';

describe('parseDocumentBytes', () => {
  it('rejects a file over 32 MB without parsing it', async () => {
    const bytes = new Uint8Array(PARSED_DOCUMENT_BYTE_CAP + 1);
    await expect(parseDocumentBytes(bytes, 'huge.xlsx')).rejects.toThrow('32 MB');
  });

  it('rejects an already aborted read', async () => {
    await expect(
      parseDocumentBytes(new Uint8Array([1]), 'a.pdf', undefined, AbortSignal.abort()),
    ).rejects.toMatchObject({ name: 'AbortError' });
  });
});
