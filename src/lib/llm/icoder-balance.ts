import { writable } from 'svelte/store';
import { tr } from '../i18n';
import type { AuthUsage } from '../auth/api';
import type { ProviderId } from '../types';
import { apiBase, icoderTariff, isIcoderFamily } from '../types';
import { formatTokenCount } from './context';

/** Last remaining balance reported by an i-coder API key SSE finish chunk. */
export const apiKeyTokenBalance = writable<number | null>(null);

export function rememberApiKeyBalance(patch: { balanceLite?: number; balancePro?: number }): void {
  const balance = patch.balanceLite ?? patch.balancePro;
  if (typeof balance !== 'number' || !Number.isFinite(balance)) return;
  apiKeyTokenBalance.set(Math.max(0, balance));
}

/** OpenAI base URL that targets this app's `/api/v1` gateway (profile Base URL). */
export function isIcoderApiBase(baseURL: string | undefined | null): boolean {
  const base = (baseURL || '').trim().replace(/\/$/, '');
  if (!base) return false;
  let url: URL;
  try {
    url = new URL(base);
  } catch {
    return false;
  }
  if (url.pathname.replace(/\/$/, '') !== '/api/v1') return false;
  if (url.hostname === 'localhost' || url.hostname === '127.0.0.1') return true;
  try {
    return url.origin === new URL(apiBase()).origin;
  } catch {
    return false;
  }
}

export function isIcoderApiModel(
  model: { provider?: ProviderId | null; baseURL?: string | null } | null | undefined,
): boolean {
  return !!model && model.provider === 'openai' && isIcoderApiBase(model.baseURL);
}

/** Remaining tokens for the active i-coder tariff, or null when not applicable / unknown. */
export function resolveIcoderTokenBalance(
  provider: ProviderId | undefined | null,
  usage: Pick<AuthUsage, 'balanceLite' | 'balancePro'> | null | undefined,
): number | null {
  if (!provider || !isIcoderFamily(provider) || !usage) return null;
  return icoderTariff(provider) === 'pro' ? usage.balancePro : usage.balanceLite;
}

export function formatIcoderTokenBalanceLabel(balance: number): string {
  return tr('lib.llm.balanceLeft', { count: formatTokenCount(balance) });
}

/** Whether the chat footer should reserve a slot for the token balance. */
export function shouldShowIcoderTokenBalance(
  provider: ProviderId | undefined | null,
  authStatus: string,
): boolean {
  return !!provider && isIcoderFamily(provider) && authStatus === 'authenticated';
}
