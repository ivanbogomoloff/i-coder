import { storageGet, storageSet } from '../platform/local-store';

export const IDE_MCP_SETTINGS_KEY = 'ai-coder:ide-mcp';
export const IDE_MCP_DEFAULT_PORT = 18790;

export type IdeMcpSettings = {
  enabled: boolean;
  port: number;
  token: string;
};

export type IdeMcpStatus = {
  enabled: boolean;
  envForced: boolean;
  port: number;
  boundPort: number | null;
  token: string;
  url: string;
  webviewReady: boolean;
};

export function defaultIdeMcpSettings(): IdeMcpSettings {
  return { enabled: false, port: IDE_MCP_DEFAULT_PORT, token: '' };
}

export function parseIdeMcpSettings(raw: unknown): IdeMcpSettings {
  const fallback = defaultIdeMcpSettings();
  if (!raw || typeof raw !== 'object') return fallback;
  const value = raw as Record<string, unknown>;
  const port =
    typeof value.port === 'number' && Number.isInteger(value.port) && value.port > 0 && value.port <= 65535
      ? value.port
      : fallback.port;
  return {
    enabled: value.enabled === true,
    port,
    token: typeof value.token === 'string' ? value.token : '',
  };
}

export function loadIdeMcpSettings(): IdeMcpSettings {
  const raw = storageGet(IDE_MCP_SETTINGS_KEY);
  if (!raw) return defaultIdeMcpSettings();
  try {
    return parseIdeMcpSettings(JSON.parse(raw) as unknown);
  } catch {
    return defaultIdeMcpSettings();
  }
}

export function saveIdeMcpSettings(settings: IdeMcpSettings): void {
  storageSet(IDE_MCP_SETTINGS_KEY, JSON.stringify(parseIdeMcpSettings(settings)));
}

export function mcpJsonSnippet(url: string, token: string): string {
  return JSON.stringify(
    {
      mcpServers: {
        'i-coder-ide': {
          url,
          headers: { Authorization: `Bearer ${token}` },
        },
      },
    },
    null,
    2,
  );
}
