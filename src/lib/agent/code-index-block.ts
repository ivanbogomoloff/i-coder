/** Matches the embedding preview block that retrieval adds to a user request. */
const CODE_INDEX_BLOCK = /<code_index>[\s\S]*?<\/code_index>/g;

/**
 * Removes `<code_index>…</code_index>` previews from user text.
 * Legacy sessions stored the preview inside `content`; new sessions never do.
 */
export function stripCodeIndexBlocks(text: string): string {
  if (!text.includes('<code_index>')) return text;
  return text.replace(CODE_INDEX_BLOCK, '').trim();
}
