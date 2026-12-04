/** Protected chat/completions body keys — never overwritten by model.payload. */
const PROTECTED_PAYLOAD_KEYS = new Set(['model', 'messages', 'stream', 'contents']);

export type KvRow = { key: string; value: string };

export function mapToRows(m: Record<string, unknown> | undefined): KvRow[] {
  if (!m) return [];
  return Object.entries(m).map(([key, value]) => ({
    key,
    value: typeof value === 'string' ? value : JSON.stringify(value),
  }));
}

export function rowsToHeaderMap(rows: KvRow[]): Record<string, string> {
  const out: Record<string, string> = {};
  for (const r of rows) {
    const k = r.key.trim();
    if (!k) continue;
    out[k] = r.value;
  }
  return out;
}

export function rowsToPayloadMap(rows: KvRow[]): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const r of rows) {
    const k = r.key.trim();
    if (!k) continue;
    const raw = r.value.trim();
    if (raw === 'true') out[k] = true;
    else if (raw === 'false') out[k] = false;
    else if (raw !== '' && !Number.isNaN(Number(raw)) && /^-?\d+(\.\d+)?$/.test(raw)) {
      out[k] = Number(raw);
    } else {
      try {
        out[k] = JSON.parse(raw);
      } catch {
        out[k] = r.value;
      }
    }
  }
  return out;
}

/** Resolve model.headers with `{api_key}` → apiKey substitution. */
export function resolveModelHeaders(
  headers: Record<string, string> | undefined,
  apiKey: string,
): Record<string, string> {
  if (!headers) return {};
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(headers)) {
    const key = k.trim();
    if (!key || v == null) continue;
    const val = String(v).trim();
    if (!val) continue;
    out[key] = val.replaceAll('{api_key}', apiKey);
  }
  return out;
}

/** Shallow-merge payload into a JSON body object; skips protected keys. */
export function mergePayloadIntoBody(
  body: Record<string, unknown>,
  payload: Record<string, unknown> | undefined,
): Record<string, unknown> {
  if (!payload || Object.keys(payload).length === 0) return body;
  const out = { ...body };
  for (const [k, v] of Object.entries(payload)) {
    if (PROTECTED_PAYLOAD_KEYS.has(k)) continue;
    out[k] = v;
  }
  return out;
}

/** Merge payload into a JSON string body; returns original body on parse failure. */
export function mergePayloadIntoBodyJson(
  bodyJson: string,
  payload: Record<string, unknown> | undefined,
): string {
  if (!payload || Object.keys(payload).length === 0) return bodyJson;
  try {
    const parsed = JSON.parse(bodyJson) as unknown;
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return bodyJson;
    return JSON.stringify(mergePayloadIntoBody(parsed as Record<string, unknown>, payload));
  } catch {
    return bodyJson;
  }
}

export function normalizeHeaderMap(raw: unknown): Record<string, string> | undefined {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return undefined;
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(raw as Record<string, unknown>)) {
    const key = k.trim();
    if (!key || typeof v !== 'string') continue;
    out[key] = v;
  }
  return Object.keys(out).length ? out : undefined;
}

export function normalizePayloadMap(raw: unknown): Record<string, unknown> | undefined {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return undefined;
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(raw as Record<string, unknown>)) {
    const key = k.trim();
    if (!key) continue;
    out[key] = v;
  }
  return Object.keys(out).length ? out : undefined;
}
