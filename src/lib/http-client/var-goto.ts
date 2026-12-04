export type PlaceholderHit = {
  name: string;
  from: number;
  to: number;
};

const PLACEHOLDER_RE = /\{\{\s*([^{}]+?)\s*\}\}/g;
const FILE_VAR_RE = /^(\s*)@([A-Za-z_][\w.]*)(?=\s*=)/;

/** `{{name}}` covering `pos`, or the one ending at `pos`. */
export function placeholderAt(doc: string, pos: number): PlaceholderHit | null {
  return placeholderCovering(doc, pos) ?? (pos > 0 ? placeholderCovering(doc, pos - 1) : null);
}

function placeholderCovering(doc: string, pos: number): PlaceholderHit | null {
  const clamped = Math.max(0, Math.min(pos, doc.length));
  const lineStart = doc.lastIndexOf('\n', Math.max(0, clamped) - 1) + 1;
  const lineEndIdx = doc.indexOf('\n', clamped);
  const lineEnd = lineEndIdx < 0 ? doc.length : lineEndIdx;
  const line = doc.slice(lineStart, lineEnd);
  PLACEHOLDER_RE.lastIndex = 0;
  let match: RegExpExecArray | null;
  while ((match = PLACEHOLDER_RE.exec(line))) {
    const from = lineStart + match.index;
    const to = from + match[0].length;
    if (clamped >= from && clamped < to) {
      return { name: match[1].trim(), from, to };
    }
  }
  return null;
}

/**
 * Last `@name =` on the cursor line or above it.
 * The range covers `@name`, not the value.
 */
export function fileVarDefinition(
  doc: string,
  pos: number,
  name: string,
): { from: number; to: number } | null {
  const lines = doc.split('\n');
  const clamped = Math.max(0, Math.min(pos, doc.length));
  let lineIndex = 0;
  let offset = 0;
  for (let i = 0; i < lines.length; i++) {
    const lineEnd = offset + lines[i].length;
    if (clamped <= lineEnd) {
      lineIndex = i;
      break;
    }
    offset = lineEnd + 1;
    lineIndex = i;
  }

  let found: { from: number; to: number } | null = null;
  offset = 0;
  for (let i = 0; i <= lineIndex && i < lines.length; i++) {
    const line = lines[i] ?? '';
    const match = FILE_VAR_RE.exec(line);
    if (match && match[2] === name) {
      const from = offset + match[1].length;
      const to = from + 1 + name.length;
      if (i < lineIndex || from <= clamped) found = { from, to };
    }
    offset += line.length + 1;
  }
  return found;
}
