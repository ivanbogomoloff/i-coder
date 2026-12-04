import { parser as jsonParser } from '@lezer/json';
import { linter, lintGutter, type Diagnostic } from '@codemirror/lint';
import type { Extension } from '@codemirror/state';

export type DuplicateJsonKey = { from: number; to: number; message: string };

/** Decoded JSON string key, or null when the token is not a valid JSON string. */
function decodeKey(raw: string): string | null {
  try {
    const value = JSON.parse(raw) as unknown;
    return typeof value === 'string' ? value : null;
  } catch {
    return null;
  }
}

/**
 * Duplicate property names inside one object.
 * `text` is what the parser sees. `keyText` is the string those offsets are
 * sliced from (same length), so a parallel original can keep real key names
 * when `text` was rewritten in place.
 * Only the second and later copies are reported. Nested objects are separate.
 */
export function findDuplicateJsonKeys(text: string, keyText = text): DuplicateJsonKey[] {
  if (!text) return [];
  const keys = keyText.length === text.length ? keyText : text;
  const out: DuplicateJsonKey[] = [];
  const cursor = jsonParser.parse(text).cursor();
  do {
    if (cursor.name !== 'Object') continue;
    const seen = new Set<string>();
    for (const prop of cursor.node.getChildren('Property')) {
      const name = prop.getChild('PropertyName');
      if (!name || name.to <= name.from) continue;
      const key = decodeKey(keys.slice(name.from, name.to));
      if (key == null) continue;
      if (!seen.has(key)) {
        seen.add(key);
        continue;
      }
      out.push({
        from: name.from,
        to: name.to,
        message: `Дублируется ключ «${key}»`,
      });
    }
  } while (cursor.next());
  return out;
}

export function jsonDuplicateKeyDiagnostics(text: string): Diagnostic[] {
  return findDuplicateJsonKeys(text).map((err) => ({
    from: err.from,
    to: Math.max(err.to, err.from + 1),
    severity: 'error',
    message: err.message,
  }));
}

/** Underline duplicate JSON keys and show them in the lint gutter. */
export function jsonDuplicateKeyLintExtensions(): Extension[] {
  return [
    linter((view) => jsonDuplicateKeyDiagnostics(view.state.doc.toString()), { delay: 300 }),
    lintGutter(),
  ];
}
