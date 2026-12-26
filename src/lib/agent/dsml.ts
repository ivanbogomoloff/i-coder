import { attrValue } from './xml-attrs';

const DSML_ACTIONS = new Set([
  'create_file',
  'edit_file',
  'read_file',
  'search_code',
  'list_directory',
  'delete_directory',
  'delete_file',
  'rename_file',
  'run_command',
  'poll_command',
  'http_request',
  'db',
  'web_search',
  'fetch_page_text',
  'use_mcp_tool',
  'browser_navigate',
  'browser_snapshot',
  'browser_click',
  'browser_type',
  'browser_key',
  'browser_scroll',
]);

/** Tags whose payload is the element body, not an attribute. */
const DSML_BODY_TAGS = new Set(['create_file', 'edit_file', 'db', 'search_code', 'use_mcp_tool']);

const DSML_BODY_PARAM: Record<string, string[]> = {
  create_file: ['content', 'body', 'text'],
  edit_file: ['content', 'body', 'patch', 'diff'],
  db: ['query', 'sql', 'body'],
  search_code: ['query', 'body', 'text'],
  use_mcp_tool: ['arguments', 'args'],
};

const DSML_OPEN_RE =
  /<\s*[|｜]\s*DSML\s*[|｜]\s*(tool_calls|calls|invoke|parameter)\b([^>]*)>/gi;

function dsmlCloseRe(kind: string): RegExp {
  return new RegExp(`</\\s*[|｜]\\s*DSML\\s*[|｜]\\s*(?<![A-Za-z_])${kind}\\s*>`, 'i');
}

function dsmlAttrText(name: string, value: string): string {
  if (!value.includes('"')) return `${name}="${value}"`;
  if (!value.includes("'")) return `${name}='${value}'`;
  return `${name}="${value.replace(/"/g, "'")}"`;
}

function dsmlParams(inner: string): { name: string; value: string }[] {
  const re =
    /<\s*[|｜]\s*DSML\s*[|｜]\s*parameter\b([^>]*)>([\s\S]*?)<\/\s*[|｜]\s*DSML\s*[|｜]\s*parameter\s*>/gi;
  const params: { name: string; value: string }[] = [];
  let m: RegExpExecArray | null;
  while ((m = re.exec(inner)) !== null) {
    const name = attrValue(m[1] ?? '', 'name')?.trim() ?? '';
    if (!/^[A-Za-z_][\w.-]*$/.test(name)) continue;
    params.push({ name, value: m[2] ?? '' });
  }
  return params;
}

function dsmlInvokeToXml(attrs: string, inner: string): string {
  const name = attrValue(attrs, 'name')?.trim().toLowerCase() ?? '';
  if (!DSML_ACTIONS.has(name)) return '';
  const params = dsmlParams(inner);
  if (name === 'use_mcp_tool') {
    const nested = params
      .map((param) => `<${param.name}>${param.value}</${param.name}>`)
      .join('\n');
    return nested ? `<use_mcp_tool>\n${nested}\n</use_mcp_tool>` : '';
  }
  let bodyIndex = -1;
  if (DSML_BODY_TAGS.has(name) && params.length) {
    const preferred = DSML_BODY_PARAM[name] ?? [];
    bodyIndex = params.findIndex((param) => preferred.includes(param.name));
    if (bodyIndex < 0) {
      bodyIndex = params.reduce(
        (best, param, index) => (param.value.length > params[best].value.length ? index : best),
        0,
      );
    }
  }
  const attrParts: string[] = [];
  let body = '';
  params.forEach((param, index) => {
    if (index === bodyIndex) body = param.value;
    else attrParts.push(dsmlAttrText(param.name, param.value.trim()));
  });
  const attrText = attrParts.length ? ` ${attrParts.join(' ')}` : '';
  if (body) return `<${name}${attrText}>${body}</${name}>`;
  return `<${name}${attrText}/>`;
}

function dsmlCallsToXml(inner: string): string {
  const re =
    /<\s*[|｜]\s*DSML\s*[|｜]\s*invoke\b([^>]*)>([\s\S]*?)<\/\s*[|｜]\s*DSML\s*[|｜]\s*invoke\s*>/gi;
  const tags: string[] = [];
  let m: RegExpExecArray | null;
  while ((m = re.exec(inner)) !== null) {
    const xml = dsmlInvokeToXml(m[1] ?? '', m[2] ?? '');
    if (xml) tags.push(xml);
  }
  return tags.join('\n');
}

/**
 * DeepSeek emits tool calls as DSML (`<｜DSML｜invoke>`) instead of the XML protocol.
 * A finished block becomes the tag the loop already runs. An unknown invoke and an
 * unclosed tail are dropped so they never show up as chat text.
 */
export function rewriteDsmlCalls(raw: string): string {
  if (!raw || !/DSML/i.test(raw)) return raw;
  let out = '';
  let cursor = 0;
  const openRe = new RegExp(DSML_OPEN_RE.source, 'gi');
  let m: RegExpExecArray | null;
  while ((m = openRe.exec(raw)) !== null) {
    if (m.index < cursor) continue;
    const kind = m[1].toLowerCase();
    out += raw.slice(cursor, m.index);
    const rest = raw.slice(m.index + m[0].length);
    const close = dsmlCloseRe(kind).exec(rest);
    if (!close) return out;
    const inner = rest.slice(0, close.index);
    if (kind === 'invoke') out += dsmlInvokeToXml(m[2] ?? '', inner);
    else if (kind === 'calls' || kind === 'tool_calls') out += dsmlCallsToXml(inner);
    cursor = m.index + m[0].length + close.index + close[0].length;
    openRe.lastIndex = cursor;
  }
  const tail = raw.slice(cursor);
  const partial = /<\s*[|｜]\s*DSML\b[^>]*$/i.exec(tail);
  if (partial && partial.index !== undefined) return out + tail.slice(0, partial.index);
  return out + tail;
}
