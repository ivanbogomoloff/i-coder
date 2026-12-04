import { RESERVED_ENV_KEYS, type HttpRequestBlock, type MultipartPart, type ResolvedRequest } from './types';

const PLACEHOLDER_RE = /\{\{\s*([^{}]+?)\s*\}\}/g;

export type SubstituteContext = {
  /** Env values for {{}} (no reserved keys). */
  env: Record<string, string>;
  fileVars: Record<string, string>;
  runtimeVars: Record<string, string>;
  /** Pre-request `request.variables` for this run only. */
  requestVars?: Record<string, string>;
  /** Proxy from selected env (`proxy` key). */
  envProxy?: string | null;
  /** Toolbar override wins over envProxy. */
  proxyOverride?: string | null;
};

export type VarHitSource = 'dynamic' | 'request' | 'file' | 'vars' | 'env';

export const DYNAMIC_VAR_NAMES = ['$uuid', '$guid', '$timestamp', '$isoTimestamp', '$randomInt'] as const;

/** Human-readable note for dynamic placeholders. Null when `name` is not dynamic. */
export function dynamicVarDescription(name: string): string | null {
  const n = name.trim();
  if (n === '$uuid' || n === '$guid') return 'UUID при отправке';
  if (n === '$timestamp') return 'Unix-время в секундах';
  if (n === '$isoTimestamp') return 'ISO-время';
  if (n === '$randomInt') return 'Случайное целое 0–999';
  if (/^\$randomInt\s+\d+\s+\d+$/.test(n)) return 'Случайное целое в диапазоне';
  return null;
}

function dynamicValue(name: string): string | null {
  const n = name.trim();
  if (dynamicVarDescription(n) == null) return null;
  if (n === '$uuid' || n === '$guid') {
    return crypto.randomUUID();
  }
  if (n === '$timestamp') {
    return String(Math.floor(Date.now() / 1000));
  }
  if (n === '$isoTimestamp') {
    return new Date().toISOString();
  }
  if (n === '$randomInt') {
    return String(Math.floor(Math.random() * 1000));
  }
  const m = /^\$randomInt\s+(\d+)\s+(\d+)$/.exec(n);
  if (m) {
    const a = Number(m[1]);
    const b = Number(m[2]);
    const lo = Math.min(a, b);
    const hi = Math.max(a, b);
    return String(lo + Math.floor(Math.random() * (hi - lo + 1)));
  }
  return null;
}

export type VarLookup = {
  fileVars: Record<string, string>;
  runtimeVars: Record<string, string>;
  env: Record<string, string>;
  requestVars?: Record<string, string>;
};

/** One-step lookup. Priority: dynamic → request → @fileVars → runtime → env. */
export function resolveVarName(
  name: string,
  ctx: VarLookup,
): { ok: true; value: string; source: VarHitSource } | { ok: false } {
  const n = name.trim();
  const dyn = dynamicValue(n);
  if (dyn != null) return { ok: true, value: dyn, source: 'dynamic' };
  if (ctx.requestVars && Object.prototype.hasOwnProperty.call(ctx.requestVars, n)) {
    return { ok: true, value: ctx.requestVars[n], source: 'request' };
  }
  if (Object.prototype.hasOwnProperty.call(ctx.fileVars, n)) return { ok: true, value: ctx.fileVars[n], source: 'file' };
  if (Object.prototype.hasOwnProperty.call(ctx.runtimeVars, n)) return { ok: true, value: ctx.runtimeVars[n], source: 'vars' };
  if (Object.prototype.hasOwnProperty.call(ctx.env, n)) return { ok: true, value: ctx.env[n], source: 'env' };
  return { ok: false };
}

/**
 * Resolve `{{name}}` with priority: dynamic → request → @fileVars → runtime → env.
 * Nested placeholders (e.g. `@host = {{baseUrl}}`) are expanded up to a few passes.
 * Collects unresolved names (unique, order of appearance).
 */
export function substituteText(
  input: string,
  ctx: {
    fileVars: Record<string, string>;
    runtimeVars: Record<string, string>;
    env: Record<string, string>;
    requestVars?: Record<string, string>;
  },
  unresolved: string[],
): string {
  let text = input;
  for (let pass = 0; pass < 8; pass++) {
    let changed = false;
    text = text.replace(PLACEHOLDER_RE, (full, raw: string) => {
      const name = raw.trim();
      const hit = resolveVarName(name, ctx);
      if (hit.ok) {
        changed = true;
        return hit.value;
      }
      if (!unresolved.includes(name)) unresolved.push(name);
      return full;
    });
    if (!changed) break;
  }
  return text;
}

type ScriptQuote = '"' | "'" | '`';

type ScriptFrame =
  | { kind: 'code'; braces: number | null }
  | { kind: 'line' }
  | { kind: 'block' }
  | { kind: 'str'; quote: '"' | "'" }
  | { kind: 'tpl' };

/** Make `value` safe to splice into a JS string or template literal of `quote`. */
function escapeScriptLiteral(value: string, quote: ScriptQuote): string {
  let out = '';
  for (const ch of value) {
    if (ch === '\\') out += '\\\\';
    else if (ch === quote) out += `\\${quote}`;
    else if (quote === '`' && ch === '$') out += '\\$';
    else if (ch === '\n') out += '\\n';
    else if (ch === '\r') out += '\\r';
    else if (ch === '\u2028') out += '\\u2028';
    else if (ch === '\u2029') out += '\\u2029';
    else out += ch;
  }
  return out;
}

function placeholderAt(source: string, index: number): { name: string; raw: string } | null {
  if (source.charCodeAt(index) !== 123 || source.charCodeAt(index + 1) !== 123) return null;
  const match = /^\{\{\s*([^{}]+?)\s*\}\}/.exec(source.slice(index));
  if (!match) return null;
  return { name: match[1].trim(), raw: match[0] };
}

/** Resolve one script placeholder, expanding nested `{{ }}` inside the value only. */
function scriptVarValue(name: string, ctx: VarLookup, unresolved: string[]): string | null {
  const hit = resolveVarName(name, ctx);
  if (!hit.ok) {
    if (!unresolved.includes(name)) unresolved.push(name);
    return null;
  }
  const nested: string[] = [];
  const value = substituteText(hit.value, ctx, nested);
  for (const n of nested) {
    if (!unresolved.includes(n)) unresolved.push(n);
  }
  return value;
}

/**
 * Replace `{{name}}` in a pre-request or post-response script before it runs.
 * Inside `"..."`, `'...'`, and template text the value is escaped for that literal.
 * Outside strings it is inserted raw. Comments are left untouched.
 * Nested placeholders are expanded in the value; the script is not scanned again.
 */
export function substituteScript(source: string, ctx: VarLookup, unresolved: string[]): string {
  const frames: ScriptFrame[] = [{ kind: 'code', braces: null }];
  let out = '';
  let i = 0;

  const pushResolved = (raw: string, name: string, quote: ScriptQuote | null) => {
    const value = scriptVarValue(name, ctx, unresolved);
    out += value == null ? raw : quote ? escapeScriptLiteral(value, quote) : value;
  };

  while (i < source.length) {
    const frame = frames[frames.length - 1];
    const ch = source[i] ?? '';
    const next = source[i + 1];

    if (frame.kind === 'line') {
      out += ch;
      i++;
      if (ch === '\n') frames.pop();
      continue;
    }

    if (frame.kind === 'block') {
      if (ch === '*' && next === '/') {
        out += '*/';
        i += 2;
        frames.pop();
        continue;
      }
      out += ch;
      i++;
      continue;
    }

    if (frame.kind === 'str' || frame.kind === 'tpl') {
      const quote: ScriptQuote = frame.kind === 'str' ? frame.quote : '`';
      if (ch === '\\' && next != null) {
        out += ch + next;
        i += 2;
        continue;
      }
      if (frame.kind === 'tpl' && ch === '$' && next === '{') {
        out += '${';
        i += 2;
        frames.push({ kind: 'code', braces: 1 });
        continue;
      }
      if (ch === quote) {
        out += ch;
        i++;
        frames.pop();
        continue;
      }
      const inString = placeholderAt(source, i);
      if (inString) {
        pushResolved(inString.raw, inString.name, quote);
        i += inString.raw.length;
        continue;
      }
      out += ch;
      i++;
      continue;
    }

    if (ch === '/' && next === '/') {
      out += '//';
      i += 2;
      frames.push({ kind: 'line' });
      continue;
    }
    if (ch === '/' && next === '*') {
      out += '/*';
      i += 2;
      frames.push({ kind: 'block' });
      continue;
    }
    if (ch === '"' || ch === "'") {
      out += ch;
      i++;
      frames.push({ kind: 'str', quote: ch });
      continue;
    }
    if (ch === '`') {
      out += ch;
      i++;
      frames.push({ kind: 'tpl' });
      continue;
    }
    const inCode = placeholderAt(source, i);
    if (inCode) {
      pushResolved(inCode.raw, inCode.name, null);
      i += inCode.raw.length;
      continue;
    }
    if (frame.braces != null) {
      if (ch === '{') frame.braces += 1;
      else if (ch === '}') {
        frame.braces -= 1;
        out += ch;
        i++;
        if (frame.braces === 0) frames.pop();
        continue;
      }
    }
    out += ch;
    i++;
  }

  return out;
}

function mapParts(parts: MultipartPart[], sub: (s: string) => string): MultipartPart[] {
  return parts.map((p) => {
    if (p.kind === 'text') {
      return { ...p, name: sub(p.name), value: sub(p.value) };
    }
    return {
      ...p,
      name: sub(p.name),
      path: sub(p.path),
      contentType: p.contentType ? sub(p.contentType) : undefined,
      fileName: p.fileName ? sub(p.fileName) : undefined,
    };
  });
}

export function resolveRequest(block: HttpRequestBlock, ctx: SubstituteContext): ResolvedRequest {
  const unresolved: string[] = [];
  const subCtx = {
    fileVars: block.fileVars,
    runtimeVars: ctx.runtimeVars,
    env: ctx.env,
    requestVars: ctx.requestVars,
  };
  const sub = (s: string) => substituteText(s, subCtx, unresolved);

  const proxy =
    (ctx.proxyOverride && ctx.proxyOverride.trim()) ||
    (ctx.envProxy && ctx.envProxy.trim()) ||
    null;

  const hasBodyRef = !!(block.bodyFile || block.multipartParts || block.multipartRaw);
  return {
    method: block.method,
    url: sub(block.url),
    headers: block.headers.map((h) => ({ name: h.name, value: sub(h.value) })),
    bodyText: block.body ? sub(block.body) : hasBodyRef ? null : '',
    bodyFile: block.bodyFile ? sub(block.bodyFile) : null,
    multipartParts: block.multipartParts ? mapParts(block.multipartParts, sub) : null,
    multipartRaw: block.multipartRaw != null ? sub(block.multipartRaw) : null,
    postScript: block.postScript,
    unresolved,
    proxy,
  };
}

/** Env map for {{}} substitution — drops reserved keys. */
export function envForSubstitution(env: Record<string, string>): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(env)) {
    if (RESERVED_ENV_KEYS.has(k)) continue;
    out[k] = v;
  }
  return out;
}

export function splitEnv(env: Record<string, string>): {
  values: Record<string, string>;
  proxy: string | null;
} {
  return {
    values: envForSubstitution(env),
    proxy: env.proxy?.trim() || null,
  };
}
