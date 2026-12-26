import { isDesktop } from '../platform/detect';
import { tr } from '../i18n';
import { PROVIDERS, isCodexProvider, type LlmModel } from '../types';

export type CodexSessionKind = 'missing' | 'empty' | 'expired' | 'live';

export type CodexOAuthStatus = {
  npxAvailable: boolean;
  session: CodexSessionKind;
  authPath: string;
  proxyReady: boolean;
};

const ERROR_KEYS: Record<string, string> = {
  node_missing: 'lib.codex.nodeMissing',
  login_timeout: 'lib.codex.loginTimeout',
  login_cancelled: 'lib.codex.loginCancelled',
  login_failed: 'lib.codex.loginFailed',
  proxy_failed: 'lib.codex.proxyFailed',
  oauth_path_invalid: 'lib.codex.pathInvalid',
  desktop_only: 'lib.codex.desktopOnly',
};

export function isCodexModel(model: Pick<LlmModel, 'provider'>): boolean {
  return isCodexProvider(model.provider);
}

export function codexBaseUrl(model: Pick<LlmModel, 'baseURL' | 'provider'>): string {
  return (model.baseURL || PROVIDERS.codex.baseURL).replace(/\/$/, '');
}

export function mapCodexError(raw: unknown): Error {
  const text = raw instanceof Error ? raw.message : String(raw);
  const code = text.split(':')[0]?.trim() ?? '';
  const key = ERROR_KEYS[code];
  if (key) return new Error(tr(key));
  return raw instanceof Error ? raw : new Error(text);
}

async function invokeCodex<T>(command: string, args: Record<string, unknown>): Promise<T> {
  const { invoke } = await import('@tauri-apps/api/core');
  try {
    return await invoke<T>(command, args);
  } catch (error) {
    throw mapCodexError(error);
  }
}

function invokeArgs(model: Pick<LlmModel, 'oauthFile' | 'baseURL' | 'provider'>, forceLogin = false) {
  const oauthFile = model.oauthFile?.trim() || null;
  return {
    oauthFile,
    baseUrl: codexBaseUrl(model),
    forceLogin,
  };
}

/** Desktop: start login if needed and bring up the local openai-oauth proxy. Web is a no-op. */
export async function ensureCodexSession(
  model: Pick<LlmModel, 'provider' | 'oauthFile' | 'baseURL'>,
  opts?: { forceLogin?: boolean },
): Promise<void> {
  if (!isCodexModel(model) || !isDesktop()) return;
  await invokeCodex('codex_oauth_ensure', invokeArgs(model, opts?.forceLogin === true));
}

export async function readCodexStatus(
  model: Pick<LlmModel, 'provider' | 'oauthFile' | 'baseURL'>,
): Promise<CodexOAuthStatus | null> {
  if (!isCodexModel(model) || !isDesktop()) return null;
  return invokeCodex<CodexOAuthStatus>('codex_oauth_status', invokeArgs(model));
}

export async function loginCodex(model: Pick<LlmModel, 'provider' | 'oauthFile' | 'baseURL'>): Promise<void> {
  if (!isCodexModel(model) || !isDesktop()) return;
  await invokeCodex('codex_oauth_login', invokeArgs(model, true));
}

export async function pickCodexAuthFile(): Promise<string | null> {
  if (!isDesktop()) return null;
  const { open } = await import('@tauri-apps/plugin-dialog');
  const picked = await open({
    multiple: false,
    directory: false,
    title: tr('settings.models.codex.pickFile'),
    filters: [{ name: 'auth.json', extensions: ['json'] }],
  });
  return typeof picked === 'string' && picked ? picked : null;
}
