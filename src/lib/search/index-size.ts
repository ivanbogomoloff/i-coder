const encoder = new TextEncoder();

/**
 * Number of indexed files and their size in UTF-8 bytes (path plus content of each entry).
 * Pure function: the worker passes its content map, tests pass plain arrays.
 */
export function measureIndex(entries: Iterable<[string, string]>): { files: number; bytes: number } {
  let files = 0;
  let bytes = 0;
  for (const [path, content] of entries) {
    files += 1;
    bytes += encoder.encode(path).byteLength + encoder.encode(content).byteLength;
  }
  return { files, bytes };
}
