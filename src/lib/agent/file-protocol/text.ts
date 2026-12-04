/** File lines without a phantom empty line from a trailing newline. */
export function fileLines(body: string): string[] {
  if (body === '') return [];
  const raw = body.endsWith('\n') ? body.slice(0, -1) : body;
  return raw.split('\n');
}
