import { isDesktop } from '../platform/detect';
import { noteBrowserOpened, openBrowserTab, setBrowserUrl } from '../browser/tab';

type AgentElement = {
  id: number;
  tag: string;
  role?: string;
  name?: string;
  placeholder?: string;
  inputType?: string;
  rect?: number[];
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
    await invoke('browser_type', { session: sessionId, id, text });
    return `РЕЗУЛЬТАТ browser_type id=${id}: ok`;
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
