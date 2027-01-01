import { isDesktop } from '../platform/detect';
import { noteBrowserOpened, openBrowserTab, setBrowserUrl } from '../browser/tab';

type AgentElement = {
  id: number;
  tag: string;
  role?: string;
  name?: string;
  placeholder?: string;
  inputType?: string;
  value?: string;
  filled?: boolean;
  secret?: boolean;
  rect?: number[];
};

type BrowserTypePayload = {
  ok?: boolean;
  error?: string;
  inputType?: string;
  value?: string;
  filled?: boolean;
  secret?: boolean;
};

type AgentLog = { type?: string; message?: string };

type AgentCanvas = { id?: string; w?: number; h?: number };

type AgentClickable = { tag?: string; name?: string; x?: number; y?: number };

type AgentPayload = {
  ok?: boolean;
  error?: string;
  url?: string;
  title?: string;
  elements?: AgentElement[];
  logs?: AgentLog[];
  text?: string;
  canvases?: AgentCanvas[];
  clickable?: AgentClickable[];
};

function gate(name: string): string | null {
  if (!isDesktop()) return `Error (${name}): доступно только в десктопной версии.`;
  return null;
}

function fail(name: string, error: unknown): string {
  const detail = error instanceof Error ? error.message : String(error);
  return `Error (${name}): ${detail}`;
}

async function invoke<T>(command: string, args?: Record<string, unknown>): Promise<T> {
  const { invoke } = await import('@tauri-apps/api/core');
  return invoke<T>(command, args);
}

function formatSnapshotBlock(label: string, lines: string[]): string {
  return lines.length ? `\n\n${label}:\n${lines.join('\n')}` : '';
}

function quoteAttr(value: string): string {
  return `"${value.replace(/\\/g, '\\\\').replace(/"/g, '\\"')}"`;
}

function isSecretField(el: { inputType?: string; secret?: boolean }): boolean {
  return el.secret === true || el.inputType === 'password';
}

function fieldStateBits(el: {
  inputType?: string;
  value?: string;
  filled?: boolean;
  secret?: boolean;
}): string[] {
  if (isSecretField(el)) return [el.filled ? 'filled' : 'empty'];
  if (typeof el.value === 'string' && el.value.length) return [`value=${quoteAttr(el.value)}`];
  if (el.filled === false) return ['empty'];
  if (el.filled === true) return ['filled'];
  return [];
}

/** Model-facing result of browser_type. Password values stay out of the text. */
export function formatBrowserTypeResult(id: number, payload: BrowserTypePayload): string {
  if (payload.ok === false) {
    return `Error (browser_type): ${payload.error || 'не удалось'}`;
  }
  const bits = fieldStateBits(payload);
  const state = bits.length ? ` ${bits.join(' ')}` : '';
  return `РЕЗУЛЬТАТ browser_type id=${id}: ok${state}`;
}

function messageText(content: unknown): string {
  if (typeof content === 'string') return content;
  if (!Array.isArray(content)) return '';
  let out = '';
  for (const part of content) {
    if (!part || typeof part !== 'object' || !('text' in part)) continue;
    const text = (part as { text?: unknown }).text;
    if (typeof text === 'string') out += text;
  }
  return out;
}

function isBrowserResultLine(line: string): boolean {
  return /^РЕЗУЛЬТАТ browser_/.test(line.trim());
}

function isNonBrowserToolText(text: string): boolean {
  return /(?:^|\n)(?:РЕЗУЛЬТАТ (?!browser_)|Error \((?!browser_)|<tool_response>|<tool_output>)/.test(
    text,
  );
}

const BROWSER_CHAIN_LIMIT = 16;

/** Last successful browser tool results after the latest non-browser tool. */
export function lastSuccessfulBrowserChain(
  messages: { content?: unknown }[],
): string[] {
  let lastBreak = -1;
  messages.forEach((message, index) => {
    const text = messageText(message.content);
    if (isNonBrowserToolText(text) && !text.split('\n').some(isBrowserResultLine)) {
      lastBreak = index;
    }
  });
  const lines: string[] = [];
  for (const message of messages.slice(lastBreak + 1)) {
    for (const line of messageText(message.content).split('\n')) {
      const trimmed = line.trim();
      if (!isBrowserResultLine(trimmed)) continue;
      if (/^Error\b/i.test(trimmed)) continue;
      lines.push(trimmed);
    }
  }
  return lines.slice(-BROWSER_CHAIN_LIMIT);
}

/** Keep the last browser chain in the compaction summary so the next step can continue the form. */
export function appendBrowserChainToSummary(
  summary: string,
  messages: { content?: unknown }[],
  ru: boolean,
): string {
  const chain = lastSuccessfulBrowserChain(messages);
  if (!chain.length) return summary.trim();
  const title = ru
    ? 'Последние успешные действия браузера:'
    : 'Last successful browser actions:';
  return `${summary.trim()}\n\n${title}\n${chain.map((line) => `- ${line}`).join('\n')}`;
}

/** Text the model sees for one browser_snapshot, including an empty console. */
export function formatSnapshot(payload: AgentPayload): string {
  const url = payload.url || '';
  const title = payload.title ? ` title="${payload.title}"` : '';
  const lines = (payload.elements ?? []).map((el) => {
    const bits = [`${el.id}. ${el.tag}`];
    if (el.inputType) bits.push(el.inputType);
    if (el.role) bits.push(`role=${el.role}`);
    if (el.name) bits.push(`"${el.name}"`);
    if (el.placeholder) bits.push(`placeholder="${el.placeholder}"`);
    bits.push(...fieldStateBits(el));
    const rect = el.rect ?? [];
    if (rect.length >= 2) bits.push(`@${rect[0]},${rect[1]}`);
    return bits.join(' ');
  });
  const body = lines.length ? lines.join('\n') : 'интерактивных элементов не видно';
  const text = (payload.text || '').trim();
  const textBlock = text ? `\n\ntext:\n${text}` : '';
  const canvasBlock = formatSnapshotBlock(
    'canvas',
    (payload.canvases ?? []).map((canvas) => {
      const id = canvas.id ? `#${canvas.id} ` : '';
      const w = Number.isFinite(canvas.w) ? canvas.w : 0;
      const h = Number.isFinite(canvas.h) ? canvas.h : 0;
      return `- ${id}${w}x${h}`;
    }),
  );
  const clickBlock = formatSnapshotBlock(
    'clickable',
    (payload.clickable ?? []).map((el) => {
      const name = el.name ? ` "${el.name}"` : '';
      const at =
        Number.isFinite(el.x) && Number.isFinite(el.y) ? ` @${el.x},${el.y}` : '';
      return `- ${el.tag || 'el'}${name}${at}`;
    }),
  );
  const logs = (payload.logs ?? [])
    .map((entry) => `- ${entry.type || 'log'}: ${entry.message || ''}`)
    .filter((line) => line.trim() !== '-');
  const logBlock = logs.length ? `\n\nlogs:\n${logs.join('\n')}` : '\n\nlogs: no new entries';
  return `РЕЗУЛЬТАТ browser_snapshot url="${url}"${title}:\n\n${body}${textBlock}${canvasBlock}${clickBlock}${logBlock}`;
}

function needSession(name: string, sessionId: string | undefined): string | null {
  if (!sessionId) return `Error (${name}): нет чата для сессии браузера.`;
  return null;
}

/** `<browser_navigate>` — open the embedded tab and load an http(s) URL. */
export async function runBrowserNavigate(url: string, sessionId?: string): Promise<string> {
  const blocked = gate('browser_navigate') ?? needSession('browser_navigate', sessionId);
  if (blocked) return blocked;
  try {
    openBrowserTab(sessionId!);
    setBrowserUrl(sessionId!, url);
    await invoke('browser_open', { session: sessionId, url });
    noteBrowserOpened();
    return `РЕЗУЛЬТАТ browser_navigate url="${url}"`;
  } catch (error) {
    return fail('browser_navigate', error);
  }
}

export async function runBrowserSnapshot(sessionId?: string): Promise<string> {
  const blocked = gate('browser_snapshot') ?? needSession('browser_snapshot', sessionId);
  if (blocked) return blocked;
  try {
    const raw = await invoke<string>('browser_snapshot', { session: sessionId });
    const value = JSON.parse(raw) as unknown;
    if (!value || typeof value !== 'object') return 'Error (browser_snapshot): пустой ответ. Откройте страницу.';
    const payload = value as AgentPayload;
    if (payload.ok === false) return `Error (browser_snapshot): ${payload.error || 'не удалось'}`;
    return formatSnapshot(payload);
  } catch (error) {
    return fail('browser_snapshot', error);
  }
}

export async function runBrowserClick(id: number, sessionId?: string): Promise<string> {
  const blocked = gate('browser_click') ?? needSession('browser_click', sessionId);
  if (blocked) return blocked;
  try {
    await invoke('browser_click', { session: sessionId, id });
    return `РЕЗУЛЬТАТ browser_click id=${id}: ok`;
  } catch (error) {
    return fail('browser_click', error);
  }
}

export async function runBrowserType(id: number, text: string, sessionId?: string): Promise<string> {
  const blocked = gate('browser_type') ?? needSession('browser_type', sessionId);
  if (blocked) return blocked;
  try {
    const raw = await invoke<string>('browser_type', { session: sessionId, id, text });
    const value = JSON.parse(raw) as unknown;
    if (!value || typeof value !== 'object') return `РЕЗУЛЬТАТ browser_type id=${id}: ok`;
    return formatBrowserTypeResult(id, value as BrowserTypePayload);
  } catch (error) {
    return fail('browser_type', error);
  }
}

export async function runBrowserKey(key: string, sessionId?: string): Promise<string> {
  const blocked = gate('browser_key') ?? needSession('browser_key', sessionId);
  if (blocked) return blocked;
  try {
    await invoke('browser_key', { session: sessionId, key });
    return `РЕЗУЛЬТАТ browser_key key=${key}: ok`;
  } catch (error) {
    return fail('browser_key', error);
  }
}

export async function runBrowserScroll(dy: number, sessionId?: string): Promise<string> {
  const blocked = gate('browser_scroll') ?? needSession('browser_scroll', sessionId);
  if (blocked) return blocked;
  try {
    await invoke('browser_scroll', { session: sessionId, dy });
    return `РЕЗУЛЬТАТ browser_scroll dy=${dy}: ok`;
  } catch (error) {
    return fail('browser_scroll', error);
  }
}
