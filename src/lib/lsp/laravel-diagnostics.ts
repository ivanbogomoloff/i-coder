export type LspPosition = { line: number; character: number };

export type LspRange = { start: LspPosition; end: LspPosition };

export type LspDiagnostic = {
  range: LspRange;
  severity?: number;
  message: string;
  code?: string | number;
  source?: string;
  tags?: number[];
};

const UNRESOLVED = /undefined (method|function|property|type|class|constant)/i;
const METHOD_OR_FUNCTION = /undefined (method|function)/i;
const SYMBOL = /undefined (?:method|function|property|type|class|constant)\s+['"]([^'"]+)['"]/i;

export function isUnresolvedSymbol(message: string): boolean {
  return UNRESOLVED.test(message);
}

export function isMethodOrFunction(message: string): boolean {
  return METHOD_OR_FUNCTION.test(message);
}

/** Name inside the Intelephense message, such as `user` in `Undefined method 'user'.` */
export function symbolNameFromMessage(message: string): string | null {
  const match = SYMBOL.exec(message);
  return match?.[1] ?? null;
}

export function diagnosticKey(diagnostic: LspDiagnostic): string {
  const { start, end } = diagnostic.range;
  return `${start.line}:${start.character}:${end.line}:${end.character}:${diagnostic.message}`;
}

export function probeKey(uri: string, version: number, diagnostic: LspDiagnostic): string {
  return `${uri}\0${version}\0${diagnosticKey(diagnostic)}`;
}

/**
 * Diagnostics to draw.
 * Unresolved PHP symbols stay hidden while `hold` is true and drop when `hide` is true.
 * Laravel diagnostics are always included once its server is ready.
 */
export function visibleDiagnostics(input: {
  php: readonly LspDiagnostic[];
  laravel: readonly LspDiagnostic[];
  laravelReady: boolean;
  hold: (diagnostic: LspDiagnostic) => boolean;
  hide: (diagnostic: LspDiagnostic) => boolean;
}): LspDiagnostic[] {
  if (!input.laravelReady) return [...input.php];
  const kept = input.php.filter((diagnostic) => {
    if (!isUnresolvedSymbol(diagnostic.message)) return true;
    if (input.hide(diagnostic)) return false;
    if (input.hold(diagnostic)) return false;
    return true;
  });
  return dedupe([...kept, ...input.laravel]);
}

function dedupe(items: readonly LspDiagnostic[]): LspDiagnostic[] {
  const seen = new Set<string>();
  const out: LspDiagnostic[] = [];
  for (const item of items) {
    const key = diagnosticKey(item);
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(item);
  }
  return out;
}

export function asDiagnostics(raw: unknown): LspDiagnostic[] {
  if (!Array.isArray(raw)) return [];
  const out: LspDiagnostic[] = [];
  for (const item of raw) {
    if (!item || typeof item !== 'object') continue;
    const rec = item as {
      range?: LspRange;
      message?: unknown;
      severity?: unknown;
      code?: unknown;
      source?: unknown;
      tags?: unknown;
    };
    const range = rec.range;
    if (!range?.start || !range.end || typeof rec.message !== 'string' || !rec.message) continue;
    const diagnostic: LspDiagnostic = {
      range,
      message: rec.message,
      severity: typeof rec.severity === 'number' ? rec.severity : undefined,
    };
    if (typeof rec.code === 'string' || typeof rec.code === 'number') diagnostic.code = rec.code;
    if (typeof rec.source === 'string' && rec.source) diagnostic.source = rec.source;
    if (Array.isArray(rec.tags)) {
      const tags = rec.tags.filter((tag): tag is number => typeof tag === 'number');
      if (tags.length) diagnostic.tags = tags;
    }
    out.push(diagnostic);
  }
  return out;
}

function hoverPlain(result: unknown): string {
  if (!result || typeof result !== 'object') return '';
  const contents = (result as { contents?: unknown }).contents;
  if (typeof contents === 'string') return contents;
  if (Array.isArray(contents)) return contents.map((item) => hoverPlain({ contents: item })).join('\n');
  if (contents && typeof contents === 'object' && typeof (contents as { value?: unknown }).value === 'string') {
    return (contents as { value: string }).value;
  }
  return '';
}

export function hoverHasContent(result: unknown): boolean {
  return hoverPlain(result).trim().length > 0;
}

/** Hover counts only when it describes this symbol, not a neighbouring token. */
export function hoverMentions(result: unknown, name: string): boolean {
  const text = hoverPlain(result);
  if (!text.trim() || !name) return false;
  const escaped = name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  return new RegExp(`(^|[^A-Za-z0-9_])${escaped}([^A-Za-z0-9_]|$)`).test(text);
}

function isPosition(value: unknown): value is LspPosition {
  if (!value || typeof value !== 'object') return false;
  const rec = value as { line?: unknown; character?: unknown };
  return typeof rec.line === 'number' && typeof rec.character === 'number';
}

function asRange(value: unknown): LspRange | null {
  if (!value || typeof value !== 'object') return null;
  const rec = value as { start?: unknown; end?: unknown };
  if (!isPosition(rec.start) || !isPosition(rec.end)) return null;
  return { start: rec.start, end: rec.end };
}

function locationOf(item: unknown): { uri: string; range: LspRange } | null {
  if (!item || typeof item !== 'object') return null;
  const rec = item as {
    uri?: unknown;
    range?: unknown;
    targetUri?: unknown;
    targetRange?: unknown;
    targetSelectionRange?: unknown;
  };
  if (typeof rec.targetUri === 'string') {
    const range = asRange(rec.targetSelectionRange) ?? asRange(rec.targetRange);
    return range ? { uri: rec.targetUri, range } : null;
  }
  if (typeof rec.uri === 'string') {
    const range = asRange(rec.range);
    return range ? { uri: rec.uri, range } : null;
  }
  return null;
}

function sameRange(a: LspRange, b: LspRange): boolean {
  return (
    a.start.line === b.start.line &&
    a.start.character === b.start.character &&
    a.end.line === b.end.line &&
    a.end.character === b.end.character
  );
}

/**
 * True when `textDocument/definition` points at a place other than the diagnostic itself.
 * A location on the same range in the same file is the symbol under the caret, not a jump.
 */
export function definitionPointsElsewhere(result: unknown, uri: string, range: LspRange): boolean {
  const items = Array.isArray(result) ? result : result ? [result] : [];
  return items.some((item) => {
    const loc = locationOf(item);
    if (!loc) return false;
    return loc.uri !== uri || !sameRange(loc.range, range);
  });
}

export function completionHasLabel(result: unknown, name: string): boolean {
  const items = Array.isArray(result) ? result : (result as { items?: unknown } | null)?.items;
  if (!Array.isArray(items)) return false;
  return items.some((item) => {
    const label = item && typeof item === 'object' ? (item as { label?: unknown }).label : '';
    if (typeof label !== 'string') return false;
    return label === name || label === `${name}()` || label.startsWith(`${name}(`);
  });
}
