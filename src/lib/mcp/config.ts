import { tr } from '../i18n';

/** Project file the MCP settings read and write. */
export const MCP_CONFIG_PATH = '.agents/mcp.json';

export type McpServerConfig = {
  command?: string;
  args?: string[];
  env?: Record<string, string>;
  url?: string;
  disabled?: boolean;
  /** Fields this client does not interpret. A toggle must not drop them. */
  extra?: Record<string, unknown>;
};

export type McpConfig = {
  mcpServers: Record<string, McpServerConfig>;
  extra?: Record<string, unknown>;
};

export type McpServerRow = {
  name: string;
  commandLine: string;
  disabled: boolean;
  remote: boolean;
};

export type McpConfigResult = { ok: true; config: McpConfig } | { ok: false; error: string };

const KNOWN_SERVER_KEYS = new Set(['command', 'args', 'env', 'url', 'disabled']);

export function emptyMcpConfig(): McpConfig {
  return { mcpServers: {} };
}

export function serverSignature(server: McpServerConfig): string {
  return JSON.stringify({
    command: server.command ?? '',
    args: server.args ?? [],
    env: server.env ?? {},
  });
}

export function mcpServerRows(config: McpConfig): McpServerRow[] {
  return Object.keys(config.mcpServers)
    .sort()
    .map((name) => {
      const server = config.mcpServers[name];
      const command = server.command?.trim() ?? '';
      const url = server.url?.trim() ?? '';
      return {
        name,
        commandLine: command ? [command, ...(server.args ?? [])].join(' ') : url,
        disabled: server.disabled === true,
        remote: !command && !!url,
      };
    });
}

export function parseMcpConfig(text: string): McpConfigResult {
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    return { ok: false, error: tr('lib.mcp.invalidJson') };
  }
  return configFromDocument(parsed);
}

export function serializeMcpConfig(config: McpConfig): string {
  const servers: Record<string, unknown> = {};
  for (const name of Object.keys(config.mcpServers).sort()) {
    servers[name] = serializeServer(config.mcpServers[name]);
  }
  const body: Record<string, unknown> = { ...(config.extra ?? {}), mcpServers: servers };
  return `${JSON.stringify(body, null, 2)}\n`;
}

/** Merge a pasted document or one `{ name, command }` server into the current file. */
export function mergeMcpPaste(current: McpConfig, raw: string): McpConfigResult {
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return { ok: false, error: tr('lib.mcp.invalidJson') };
  }
  const record = asRecord(parsed);
  if (!record) return { ok: false, error: tr('lib.mcp.expectedObject') };

  const incoming = 'mcpServers' in record ? configFromDocument(parsed) : configFromSingle(record);
  if (!incoming.ok) return incoming;
  const names = Object.keys(incoming.config.mcpServers);
  if (names.length === 0) return { ok: false, error: tr('lib.mcp.noServers') };
  for (const name of names) {
    if (!incoming.config.mcpServers[name].command) {
      return { ok: false, error: tr('lib.mcp.serverNoCommand', { name }) };
    }
  }
  return {
    ok: true,
    config: {
      extra: current.extra,
      mcpServers: { ...current.mcpServers, ...incoming.config.mcpServers },
    },
  };
}

export function setServerDisabled(config: McpConfig, name: string, disabled: boolean): McpConfig {
  const server = config.mcpServers[name];
  if (!server) return config;
  return {
    extra: config.extra,
    mcpServers: {
      ...config.mcpServers,
      [name]: { ...server, disabled },
    },
  };
}

function configFromDocument(parsed: unknown): McpConfigResult {
  const record = asRecord(parsed);
  if (!record) return { ok: false, error: tr('lib.mcp.expectedObject') };
  const serversRaw = record.mcpServers;
  if (serversRaw === undefined) {
    return { ok: false, error: tr('lib.mcp.expectedDocument') };
  }
  const serversRecord = asRecord(serversRaw);
  if (!serversRecord) return { ok: false, error: tr('lib.mcp.serversMustBeObject') };
  const mcpServers: Record<string, McpServerConfig> = {};
  for (const [name, value] of Object.entries(serversRecord)) {
    const server = readServer(name, value);
    if (typeof server === 'string') return { ok: false, error: server };
    mcpServers[name] = server;
  }
  const extra: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(record)) {
    if (key !== 'mcpServers') extra[key] = value;
  }
  return { ok: true, config: { mcpServers, ...(Object.keys(extra).length ? { extra } : {}) } };
}

function configFromSingle(record: Record<string, unknown>): McpConfigResult {
  const name = typeof record.name === 'string' ? record.name : '';
  if (!validName(name)) return { ok: false, error: tr('lib.mcp.nameRequired') };
  const rest = { ...record };
  delete rest.name;
  const server = readServer(name, rest);
  if (typeof server === 'string') return { ok: false, error: server };
  return { ok: true, config: { mcpServers: { [name]: server } } };
}

function readServer(name: string, value: unknown): McpServerConfig | string {
  if (!validName(name)) return tr('lib.mcp.badName', { name });
  const record = asRecord(value);
  if (!record) return tr('lib.mcp.serverMustBeObject', { name });

  const command = readOptionalString(record.command, tr('lib.mcp.commandMustBeString', { name }));
  if (!command.ok) return command.error;
  const url = readOptionalString(record.url, tr('lib.mcp.urlMustBeString', { name }));
  if (!url.ok) return url.error;
  const commandText = command.value?.trim() ?? '';
  const urlText = url.value?.trim() ?? '';
  if (!commandText && !urlText) return tr('lib.mcp.needCommandOrUrl', { name });
  if (commandText && (commandText.length > 1024 || /[\u0000-\u001f]/.test(commandText))) {
    return tr('lib.mcp.badCommand', { name });
  }

  const args = readArgs(name, record.args);
  if (typeof args === 'string') return args;
  const env = readEnv(name, record.env);
  if (typeof env === 'string') return env;
  if (record.disabled !== undefined && typeof record.disabled !== 'boolean') {
    return tr('lib.mcp.disabledMustBeBoolean', { name });
  }

  const extra: Record<string, unknown> = {};
  for (const [key, item] of Object.entries(record)) {
    if (!KNOWN_SERVER_KEYS.has(key)) extra[key] = item;
  }
  return {
    ...(commandText ? { command: commandText } : {}),
    ...(args ? { args } : {}),
    ...(env ? { env } : {}),
    ...(urlText ? { url: urlText } : {}),
    ...(record.disabled === true ? { disabled: true } : {}),
    ...(Object.keys(extra).length ? { extra } : {}),
  };
}

function readArgs(name: string, value: unknown): string[] | undefined | string {
  if (value === undefined) return undefined;
  if (!Array.isArray(value) || value.length > 64) return tr('lib.mcp.argsMustBeStrings', { name });
  const args: string[] = [];
  for (const item of value) {
    if (typeof item !== 'string' || item.length > 4096 || item.includes('\u0000')) {
      return tr('lib.mcp.argsMustBeStrings', { name });
    }
    args.push(item);
  }
  return args;
}

function readEnv(name: string, value: unknown): Record<string, string> | undefined | string {
  if (value === undefined) return undefined;
  const record = asRecord(value);
  if (!record) return tr('lib.mcp.envMustBeStrings', { name });
  const keys = Object.keys(record);
  if (keys.length > 64) return tr('lib.mcp.tooManyEnv', { name });
  const env: Record<string, string> = {};
  for (const key of keys.sort()) {
    if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(key)) {
      return tr('lib.mcp.badEnvName', { name, key });
    }
    const item = record[key];
    if (typeof item !== 'string' || item.length > 8192 || item.includes('\u0000')) {
      return tr('lib.mcp.envMustBeStrings', { name });
    }
    env[key] = item;
  }
  return Object.keys(env).length ? env : undefined;
}

function readOptionalString(
  value: unknown,
  typeError: string,
): { ok: true; value?: string } | { ok: false; error: string } {
  if (value === undefined || value === null) return { ok: true };
  if (typeof value !== 'string') return { ok: false, error: typeError };
  return { ok: true, value };
}

function serializeServer(server: McpServerConfig): Record<string, unknown> {
  return {
    ...(server.extra ?? {}),
    ...(server.command ? { command: server.command } : {}),
    ...(server.args?.length ? { args: server.args } : {}),
    ...(server.env && Object.keys(server.env).length ? { env: server.env } : {}),
    ...(server.url ? { url: server.url } : {}),
    ...(server.disabled ? { disabled: true } : {}),
  };
}

function asRecord(value: unknown): Record<string, unknown> | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  return value as Record<string, unknown>;
}

function validName(name: string): boolean {
  return name.length >= 1 && name.length <= 64 && name === name.trim() && !/[\\/\u0000-\u001f]/.test(name);
}
