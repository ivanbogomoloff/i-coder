/** Browser stand-in for the Node builtins that web-tree-sitter references. */
export function readFileSync(): never {
  throw new Error('fs is unavailable in the browser');
}

export function dirname(value = ''): string {
  const index = Math.max(value.lastIndexOf('/'), value.lastIndexOf('\\'));
  return index >= 0 ? value.slice(0, index) : '';
}

export default { readFileSync, dirname };
