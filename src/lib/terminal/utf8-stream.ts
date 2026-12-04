/** Reassembles a UTF-8 character split across PTY reads. One stream per attached view. */
export function createUtf8Stream(): { push(bytes: Uint8Array): string } {
  const decoder = new TextDecoder('utf-8', { fatal: false });
  return {
    push(bytes: Uint8Array): string {
      return decoder.decode(bytes, { stream: true });
    },
  };
}
