import { get } from 'svelte/store';
import { openFiles } from '../fs/editor';
import { currentProjectKey } from '../stores/project-history';
import { loadHttpEnvironments, loadProxyOverride, loadSelectedEnvName } from './env';
import { parseHttpFile } from './parse';
import { runVisibleHttpBlock } from './run';
import { splitEnv } from './substitute';
import type { HttpRunResult } from './types';

/** Body sent back to the model. The HTTP history keeps the full client response. */
export const HTTP_MODEL_BODY_CAP = 32_000;

export async function readHttpSource(path: string, readDisk: () => Promise<string>): Promise<string> {
  const open = get(openFiles).find((file) => file.path === path);
  if (open) return open.content;
  return readDisk();
}

export function formatHttpRequestForModel(result: HttpRunResult, needBody: boolean): string {
  const bits: string[] = [];
  if (result.status != null) bits.push(`http_status=${result.status}`);
  bits.push(`content_length=${result.sizeBytes}`);
  bits.push(`duration_ms=${result.durationMs}`);
  if (result.tests.length) {
    const passed = result.tests.filter((test) => test.ok).length;
    bits.push(`tests=${passed}/${result.tests.length}`);
  }
  if (result.error) bits.push(`error=${result.error}`);
  if (result.scriptError) bits.push(`script_error=${result.scriptError}`);
  let text = `RESULT: ${bits.join(', ')}`;
  if (!needBody) return text;
  let body = result.bodyText.replace(/<\/body>/gi, '<\\/body>');
  if (body.length > HTTP_MODEL_BODY_CAP) {
    body = `${body.slice(0, HTTP_MODEL_BODY_CAP)}\n… обрезано`;
  }
  text += `\n<body>${body}</body>`;
  return text;
}

function methodLineList(text: string): string {
  const blocks = parseHttpFile(text);
  if (!blocks.length) return 'none';
  return blocks.map((block) => `${block.startLine + 1} ${block.method} ${block.url}`).join(', ');
}

/** Run one request from the bound file and format the model-facing result. */
export async function executeSessionHttpRequest(opts: {
  path: string;
  line: number;
  needBody: boolean;
  signal?: AbortSignal;
}): Promise<string> {
  let text: string;
  try {
    text = await readHttpSource(opts.path, async () => {
      const { getWorkspace } = await import('../fs/store');
      const ws = getWorkspace();
      if (!ws) throw new Error('Проект не открыт');
      return ws.readFile(opts.path);
    });
  } catch (e) {
    return `Error (http_request ${opts.path}): ${e instanceof Error ? e.message : String(e)}`;
  }

  const blocks = parseHttpFile(text);
  const block = blocks.find((item) => item.startLine === opts.line - 1);
  if (!block) {
    return `Error (http_request ${opts.path}): no request at line ${opts.line}. Method lines: ${methodLineList(text)}`;
  }

  const projectKey = currentProjectKey() ?? 'default';
  let env: Record<string, string> = {};
  let envProxy: string | null = null;
  try {
    const { names, byName } = await loadHttpEnvironments(opts.path);
    const selected = loadSelectedEnvName(projectKey);
    const envName = selected && names.includes(selected) ? selected : (names[0] ?? null);
    env = envName ? (byName[envName] ?? {}) : {};
    envProxy = splitEnv(env).proxy;
  } catch (e) {
    return `Error (http_request ${opts.path}): ${e instanceof Error ? e.message : String(e)}`;
  }
  const proxyOverride = loadProxyOverride(projectKey).trim() || null;
  const result = await runVisibleHttpBlock({
    projectKey,
    httpFilePath: opts.path,
    block,
    env,
    envProxy,
    proxyOverride,
    signal: opts.signal,
  });
  return formatHttpRequestForModel(result, opts.needBody);
}
