import { httpFetch } from '../platform/http';
import { apiBase } from '../types';

export type ApiKeyTariff = 'lite' | 'pro';

export type ApiKeyView = {
  id: string;
  name: string;
  tariff: ApiKeyTariff;
  key: string;
  createdAt: string;
};

export class ApiKeysApiError extends Error {
  code: string;
  status: number;

  constructor(message: string, status: number, code = '') {
    super(message);
    this.name = 'ApiKeysApiError';
    this.status = status;
    this.code = code;
  }
}

function str(v: unknown): string {
  return typeof v === 'string' ? v : '';
}

function parseKey(raw: unknown): ApiKeyView {
  const o = raw && typeof raw === 'object' ? (raw as Record<string, unknown>) : {};
  const tariff = str(o.tariff) === 'pro' ? 'pro' : 'lite';
  return {
    id: str(o.id),
    name: str(o.name),
    tariff,
    key: str(o.key),
    createdAt: str(o.created_at),
  };
}

async function readError(res: Response): Promise<ApiKeysApiError> {
  try {
    const j = (await res.json()) as { error?: { message?: string; code?: string } };
    return new ApiKeysApiError(j.error?.message || j.error?.code || `HTTP ${res.status}`, res.status, j.error?.code || '');
  } catch {
    return new ApiKeysApiError(`HTTP ${res.status}`, res.status);
  }
}

export async function listApiKeys(): Promise<ApiKeyView[]> {
  const res = await httpFetch(`${apiBase()}/api/api-keys`, {
    credentials: 'include',
    headers: { Accept: 'application/json' },
  });
  if (!res.ok) throw await readError(res);
  const j = (await res.json()) as { keys?: unknown };
  if (!Array.isArray(j.keys)) return [];
  return j.keys.map(parseKey);
}

export async function createApiKey(name: string, tariff: ApiKeyTariff): Promise<ApiKeyView> {
  const res = await httpFetch(`${apiBase()}/api/api-keys`, {
    method: 'POST',
    credentials: 'include',
    headers: { Accept: 'application/json', 'Content-Type': 'application/json' },
    body: JSON.stringify({ name, tariff }),
  });
  if (!res.ok) throw await readError(res);
  return parseKey(await res.json());
}

export async function deleteApiKey(id: string): Promise<void> {
  const res = await httpFetch(`${apiBase()}/api/api-keys/${encodeURIComponent(id)}`, {
    method: 'DELETE',
    credentials: 'include',
    headers: { Accept: 'application/json' },
  });
  if (!res.ok && res.status !== 204) throw await readError(res);
}
