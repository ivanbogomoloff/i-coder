import { storageGet, storageRemove, storageSet } from '../platform/local-store';

const PENDING_OFFER_KEY = 'ai-context:pending-offer-accept';
const PENDING_LLM_TRANSFER_KEY = 'ai-context:pending-llm-transfer';

export type TermsOfferMeta = {
  offerVersion: string;
};

let cachedVersion: string | null = null;
let fetchPromise: Promise<string> | null = null;

export async function fetchOfferVersion(): Promise<string> {
  if (cachedVersion) return cachedVersion;
  if (!fetchPromise) {
    fetchPromise = (async () => {
      const res = await fetch('/terms.json');
      if (!res.ok) throw new Error('terms fetch failed');
      const json = (await res.json()) as { offerVersion?: string };
      const version = typeof json.offerVersion === 'string' ? json.offerVersion.trim() : '';
      if (!version) throw new Error('offerVersion missing');
      cachedVersion = version;
      return version;
    })().finally(() => {
      fetchPromise = null;
    });
  }
  return fetchPromise;
}

export function markPendingOfferAccept(version: string): void {
  try {
    storageSet(PENDING_OFFER_KEY, version);
  } catch {
    /* ignore */
  }
}

export function takePendingOfferAccept(): string | null {
  try {
    const v = storageGet(PENDING_OFFER_KEY)?.trim() || null;
    if (v) storageRemove(PENDING_OFFER_KEY);
    return v;
  } catch {
    return null;
  }
}

export function markPendingLlmTransfer(accepted: boolean): void {
  try {
    storageSet(PENDING_LLM_TRANSFER_KEY, accepted ? '1' : '0');
  } catch {
    /* ignore */
  }
}

export function takePendingLlmTransfer(): boolean {
  try {
    const v = storageGet(PENDING_LLM_TRANSFER_KEY);
    if (v == null) return false;
    storageRemove(PENDING_LLM_TRANSFER_KEY);
    return v === '1';
  } catch {
    return false;
  }
}

/** Offer modal only when offer version changed — not when LLM transfer consent is missing. */
export function needsOfferAccept(
  acceptedVersion: string | undefined,
  currentVersion: string,
  _llmTransferAccepted?: boolean,
): boolean {
  const accepted = (acceptedVersion ?? '').trim();
  const current = currentVersion.trim();
  if (!current) return false;
  return accepted !== current;
}
