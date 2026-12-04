import { invoke } from '@tauri-apps/api/core';
import { writable } from 'svelte/store';
import { tr } from '../i18n';
import { isDesktop } from '../platform/detect';
import {
  MCP_CONFIG_PATH,
  parseMcpConfig,
  serverSignature,
  type McpServerConfig,
} from './config';
import type { McpCatalogTool } from './prompt';

export type McpRuntimeStatus = {
  state: 'connecting' | 'ready' | 'error';
  toolCount: number;
  error?: string;
};

type ListedTool = {
  name: string;
  description: string;
  inputSchema: unknown;
};

type LiveServer = {
  root: string;
  signature: string;
  tools: McpCatalogTool[];
};

type McpFs = {
  exists(relPath: string): Promise<boolean>;
  readFile(relPath: string): Promise<string>;
};

export const mcpRuntime = writable<Record<string, McpRuntimeStatus>>({});

const live = new Map<string, LiveServer>();
let boundRoot: string | null = null;
let watchStarted = false;

export function bindMcpWorkspaceWatch(): void {
  if (watchStarted || typeof window === 'undefined') return;
  watchStarted = true;
  void import('../fs/store').then(({ fsStore }) => {
    let previous: string | null | undefined;
    fsStore.subscribe((fs) => {
      const root =
        fs && 'rootPath' in fs && typeof fs.rootPath === 'string' && fs.rootPath ? fs.rootPath : null;
      if (previous === undefined) {
        previous = root;
        return;
      }
      if (previous === root) return;
      previous = root;
      void stopAllMcp();
    });
  });
}

export async function stopAllMcp(): Promise<void> {
  live.clear();
  boundRoot = null;
  mcpRuntime.set({});
  if (!isDesktop()) return;
  await invoke('mcp_stop_all').catch(() => undefined);
}

/** Start or stop one server after the settings toggle. A matching live session is kept. */
export async function setMcpServerRunning(
  root: string,
  name: string,
  server: McpServerConfig,
  enabled: boolean,
): Promise<void> {
  if (!enabled) {
    forget(name);
    if (isDesktop()) await invoke('mcp_stop', { name }).catch(() => undefined);
    return;
  }
  if (!isDesktop() || !root || !server.command) return;
  const signature = serverSignature(server);
  const got = live.get(name);
  if (got && got.root === root && got.signature === signature) return;
  await startOne(root, name, server);
}

/**
 * Connect every enabled stdio server and return the tools for this run.
 * A server that fails to start is omitted. The list is empty on the web and without a local folder.
 */
export async function ensureMcpCatalog(fs: McpFs, root: string | undefined): Promise<McpCatalogTool[]> {
  bindMcpWorkspaceWatch();
  if (!isDesktop() || !root) {
    if (live.size) await stopAllMcp();
    return [];
  }
  if (boundRoot && boundRoot !== root) await stopAllMcp();
  boundRoot = root;

  let text = '';
  try {
    if (!(await fs.exists(MCP_CONFIG_PATH))) {
      if (live.size) await stopAllMcp();
      return [];
    }
    text = await fs.readFile(MCP_CONFIG_PATH);
  } catch {
    if (live.size) await stopAllMcp();
    return [];
  }
  const parsed = parseMcpConfig(text);
  if (!parsed.ok) {
    if (live.size) await stopAllMcp();
    return [];
  }

  const desired = new Map<string, McpServerConfig>();
  for (const [name, server] of Object.entries(parsed.config.mcpServers)) {
    if (!server.disabled && server.command) desired.set(name, server);
  }
  for (const name of [...live.keys()]) {
    const want = desired.get(name);
    const got = live.get(name);
    if (!want || !got || got.root !== root || got.signature !== serverSignature(want)) {
      forget(name);
      await invoke('mcp_stop', { name }).catch(() => undefined);
    }
  }

  const tools: McpCatalogTool[] = [];
  for (const [name, server] of desired) {
    const got = live.get(name);
    if (got && got.root === root && got.signature === serverSignature(server)) {
      tools.push(...got.tools);
      continue;
    }
    const started = await startOne(root, name, server);
    if (started) tools.push(...started);
  }
  return tools;
}

export async function callMcpTool(
  server: string,
  tool: string,
  args: Record<string, unknown>,
  signal?: AbortSignal,
): Promise<string> {
  if (signal?.aborted) throw new DOMException('Aborted', 'AbortError');
  if (!isDesktop()) throw new Error(tr('lib.mcp.desktopOnly'));
  const pending = invoke<string>('mcp_call', {
    name: server,
    tool,
    argumentsJson: JSON.stringify(args ?? {}),
  });
  if (!signal) return pending;
  return await new Promise<string>((resolve, reject) => {
    const onAbort = () => reject(new DOMException('Aborted', 'AbortError'));
    signal.addEventListener('abort', onAbort, { once: true });
    pending.then(resolve, reject).finally(() => signal.removeEventListener('abort', onAbort));
  });
}

async function startOne(root: string, name: string, server: McpServerConfig): Promise<McpCatalogTool[] | null> {
  const command = server.command?.trim() ?? '';
  if (!command) return null;
  patchStatus(name, { state: 'connecting', toolCount: 0 });
  try {
    const listed = await invoke<ListedTool[]>('mcp_start', {
      name,
      command,
      args: server.args ?? [],
      env: server.env ?? {},
      root,
    });
    const tools = listed.map((tool) => ({
      server: name,
      name: tool.name,
      description: tool.description ?? '',
      inputSchema: tool.inputSchema ?? {},
    }));
    live.set(name, { root, signature: serverSignature(server), tools });
    patchStatus(name, { state: 'ready', toolCount: tools.length });
    return tools;
  } catch (error) {
    live.delete(name);
    patchStatus(name, {
      state: 'error',
      toolCount: 0,
      error: errorText(error, tr('lib.mcp.connectFailed')),
    });
    return null;
  }
}

function errorText(error: unknown, fallback: string): string {
  if (typeof error === 'string' && error.trim()) return error;
  if (error instanceof Error && error.message) return error.message;
  return fallback;
}

function forget(name: string): void {
  live.delete(name);
  mcpRuntime.update((current) => {
    if (!(name in current)) return current;
    const next = { ...current };
    delete next[name];
    return next;
  });
}

function patchStatus(name: string, status: McpRuntimeStatus): void {
  mcpRuntime.update((current) => ({ ...current, [name]: status }));
}
