import { httpFetch } from '../platform/http';
import { apiBase } from '../types';

export type AuthUser = {
  id: string;
  displayName: string;
  avatarUrl: string;
  acceptedOfferVersion: string;
  llmTransferAccepted: boolean;
};

export type AuthUsage = {
  balance: number;
  balanceLite: number;
  balancePro: number;
  rpm: number;
  burst: number;
  maxCompletionTokens: number;
  upstream: string;
};

export type AuthPlan = {
  projectCount: number;
  projectLimit: number;
  memberLimit: number;
};

export type AuthMe = {
  user: AuthUser;
  usage: AuthUsage;
  plan: AuthPlan;
};

export class AuthApiError extends Error {
  code: string;
  status: number;
  retryAfterSec: number;
  traceId: string;

  constructor(code: string, message: string, status: number, retryAfterSec = 0, traceId = '') {
    super(message);
    this.name = 'AuthApiError';
    this.code = code;
    this.status = status;
    this.retryAfterSec = retryAfterSec;
    this.traceId = traceId;
  }
}

async function readAuthError(res: Response): Promise<AuthApiError> {
  let code = 'error';
  let message = `request failed (${res.status})`;
  let retryAfterSec = 0;
  let traceId = '';
  try {
    const json = (await res.json()) as {
      error?: { code?: string; message?: string; retry_after_sec?: number; trace_id?: string };
    };
    if (json.error?.code) code = json.error.code;
    if (json.error?.message) message = json.error.message;
    if (typeof json.error?.retry_after_sec === 'number') {
      retryAfterSec = json.error.retry_after_sec;
    }
    if (typeof json.error?.trace_id === 'string') traceId = json.error.trace_id;
  } catch {
    /* ignore */
  }
  return new AuthApiError(code, message, res.status, retryAfterSec, traceId);
}

const projectShareNext = /^\/project\/share\/[0-9a-fA-F-]{36}\/?$/;
const desktopAuthNext =
  /^\/\?desktop_auth=([A-Za-z0-9_-]{16,128})(?:&desktop_port=(\d{1,5}))?$/;

/** Paths allowed as OAuth return targets. Anything else becomes "/". */
export function sanitizeAuthNext(path: string): string {
  const value = path.trim();
  if (
    value === '/' ||
    value === '/payments' ||
    value === '/payments/' ||
    value === '/profile' ||
    value === '/profile/' ||
    projectShareNext.test(value) ||
    isDesktopAuthNext(value)
  ) {
    return value;
  }
  return '/';
}

function isDesktopAuthNext(value: string): boolean {
  const match = desktopAuthNext.exec(value);
  if (!match) return false;
  if (!match[2]) return true;
  const port = Number(match[2]);
  return port >= 1024 && port <= 65535;
}

/** Relative return path after the site login, including the desktop loopback port. */
export function desktopAuthReturnPath(state: string, port: number | null): string {
  const path = `/?desktop_auth=${state}`;
  return port ? `${path}&desktop_port=${port}` : path;
}

const desktopAuthStateRe = /^[A-Za-z0-9_-]{16,128}$/;

/** State from `?desktop_auth=` when the system browser is finishing a desktop login. */
export function desktopAuthStateFromLocation(search: string): string | null {
  const raw = new URLSearchParams(search).get('desktop_auth') ?? '';
  return desktopAuthStateRe.test(raw) ? raw : null;
}

/** Loopback port carried through the site login as `desktop_port`. */
export function desktopAuthPortFromLocation(search: string): number | null {
  const raw = new URLSearchParams(search).get('desktop_port') ?? '';
  if (!/^\d{1,5}$/.test(raw)) return null;
  const port = Number(raw);
  return port >= 1024 && port <= 65535 ? port : null;
}

function authStartUrl(provider: 'yandex' | 'vk', next?: string): string {
  const url = new URL(`${apiBase()}/api/auth/${provider}`);
  const path = sanitizeAuthNext(next ?? (typeof window !== 'undefined' ? window.location.pathname : '/'));
  if (path !== '/') url.searchParams.set('next', path);
  return url.toString();
}

export function authYandexUrl(next?: string): string {
  return authStartUrl('yandex', next);
}

export function authVkUrl(next?: string): string {
  return authStartUrl('vk', next);
}

export type EmailCodeStartResult = {
  ok: true;
  expiresIn: number;
};

export async function requestEmailCode(email: string): Promise<EmailCodeStartResult> {
  const res = await httpFetch(`${apiBase()}/api/auth/email/start`, {
    method: 'POST',
    credentials: 'include',
    headers: { Accept: 'application/json', 'Content-Type': 'application/json' },
    body: JSON.stringify({ email }),
  });
  if (!res.ok) throw await readAuthError(res);
  const json = (await res.json()) as { ok?: boolean; expires_in?: number };
  return {
    ok: true,
    expiresIn: typeof json.expires_in === 'number' ? json.expires_in : 120,
  };
}

export async function verifyEmailCode(email: string, code: string): Promise<AuthUser> {
  const res = await httpFetch(`${apiBase()}/api/auth/email/verify`, {
    method: 'POST',
    credentials: 'include',
    headers: { Accept: 'application/json', 'Content-Type': 'application/json' },
    body: JSON.stringify({ email, code }),
  });
  if (!res.ok) throw await readAuthError(res);
  const json = (await res.json()) as {
    user?: {
      id?: string;
      display_name?: string;
      avatar_url?: string;
      accepted_offer_version?: string;
      accepted_llm_transfer_at?: string;
      llm_transfer_accepted?: boolean;
    };
  };
  const id = json.user?.id;
  if (!id) throw new AuthApiError('internal', 'missing user in response', res.status);
  return {
    id,
    displayName: json.user?.display_name?.trim() || id,
    avatarUrl: json.user?.avatar_url?.trim() || '',
    acceptedOfferVersion: json.user?.accepted_offer_version?.trim() || '',
    llmTransferAccepted:
      Boolean(json.user?.llm_transfer_accepted) || Boolean(json.user?.accepted_llm_transfer_at?.trim()),
  };
}

function parseUsage(raw: unknown): AuthUsage {
  const u = raw && typeof raw === 'object' ? (raw as Record<string, unknown>) : {};
  const rate =
    u.rate_limit && typeof u.rate_limit === 'object'
      ? (u.rate_limit as Record<string, unknown>)
      : null;
  const balance = typeof u.balance === 'number' && Number.isFinite(u.balance) ? u.balance : 0;
  const balanceLite =
    typeof u.balance_lite === 'number' && Number.isFinite(u.balance_lite) ? u.balance_lite : 0;
  const balancePro =
    typeof u.balance_pro === 'number' && Number.isFinite(u.balance_pro) ? u.balance_pro : 0;
  const rpm =
    typeof u.rpm === 'number' && Number.isFinite(u.rpm)
      ? u.rpm
      : typeof rate?.rpm === 'number' && Number.isFinite(rate.rpm)
        ? rate.rpm
        : 0;
  const burst =
    typeof u.burst === 'number' && Number.isFinite(u.burst)
      ? u.burst
      : typeof rate?.burst === 'number' && Number.isFinite(rate.burst)
        ? rate.burst
        : 0;
  const maxCompletionTokens =
    typeof u.max_completion_tokens === 'number' && Number.isFinite(u.max_completion_tokens)
      ? u.max_completion_tokens
      : 0;
  const upstream = typeof u.upstream === 'string' ? u.upstream : '';
  return { balance, balanceLite, balancePro, rpm, burst, maxCompletionTokens, upstream };
}

function parsePlan(raw: unknown): AuthPlan {
  const p = raw && typeof raw === 'object' ? (raw as Record<string, unknown>) : {};
  const num = (v: unknown, fallback: number) =>
    typeof v === 'number' && Number.isFinite(v) && v >= 0 ? v : fallback;
  return {
    projectCount: num(p.project_count, 0),
    projectLimit: num(p.project_limit, 5),
    memberLimit: num(p.member_limit, 2),
  };
}

export async function fetchMe(): Promise<AuthMe | null> {
  const res = await httpFetch(`${apiBase()}/api/auth/me`, {
    method: 'GET',
    credentials: 'include',
    headers: { Accept: 'application/json' },
  });
  if (res.status === 401) return null;
  if (!res.ok) {
    throw new Error(`auth/me failed (${res.status})`);
  }
  const json = (await res.json()) as {
    user?: {
      id?: string;
      display_name?: string;
      avatar_url?: string;
      accepted_offer_version?: string;
      accepted_llm_transfer_at?: string;
      llm_transfer_accepted?: boolean;
    };
    usage?: unknown;
    plan?: unknown;
  };
  const id = json.user?.id;
  if (!id) return null;
  return {
    user: {
      id,
      displayName: json.user?.display_name?.trim() || id,
      avatarUrl: json.user?.avatar_url?.trim() || '',
      acceptedOfferVersion: json.user?.accepted_offer_version?.trim() || '',
      llmTransferAccepted:
        Boolean(json.user?.llm_transfer_accepted) ||
        Boolean(json.user?.accepted_llm_transfer_at?.trim()),
    },
    usage: parseUsage(json.usage),
    plan: parsePlan(json.plan),
  };
}

export async function acceptOffer(version: string, llmTransfer = true): Promise<{
  acceptedOfferVersion: string;
  llmTransferAccepted: boolean;
}> {
  const res = await httpFetch(`${apiBase()}/api/auth/accept-offer`, {
    method: 'POST',
    credentials: 'include',
    headers: { Accept: 'application/json', 'Content-Type': 'application/json' },
    body: JSON.stringify({ version, llm_transfer: llmTransfer }),
  });
  if (!res.ok) {
    throw await readAuthError(res);
  }
  const json = (await res.json()) as {
    accepted_offer_version?: string;
    accepted_llm_transfer_at?: string;
    llm_transfer_accepted?: boolean;
  };
  return {
    acceptedOfferVersion: json.accepted_offer_version?.trim() || version,
    llmTransferAccepted:
      Boolean(json.llm_transfer_accepted) || Boolean(json.accepted_llm_transfer_at?.trim()),
  };
}

export async function logout(): Promise<void> {
  const res = await httpFetch(`${apiBase()}/api/auth/logout`, {
    method: 'POST',
    credentials: 'include',
  });
  if (!res.ok && res.status !== 204) {
    throw new Error(`logout failed (${res.status})`);
  }
}

export async function deleteAccount(confirmName: string): Promise<void> {
  const res = await httpFetch(`${apiBase()}/api/auth/account`, {
    method: 'DELETE',
    credentials: 'include',
    headers: { Accept: 'application/json', 'Content-Type': 'application/json' },
    body: JSON.stringify({ confirm_name: confirmName }),
  });
  if (!res.ok && res.status !== 204) {
    throw await readAuthError(res);
  }
}
