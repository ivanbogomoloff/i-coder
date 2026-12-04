import { httpFetch } from '../platform/http';
import { apiBase } from '../types';

export type PaymentsConfig = {
  provider: string;
  methods: string[];
};

export type PaymentInstruction = {
  kind: string;
  expiresAt: string;
  payload: string;
};

export type PaymentView = {
  id: string;
  packageId: string;
  amountRub: number;
  tokens: number;
  method: string;
  provider: string;
  status: string;
  createdAt: string;
  expiresAt: string;
  paidAt: string;
  instruction?: PaymentInstruction;
};

function str(v: unknown): string {
  return typeof v === 'string' ? v : '';
}

function num(v: unknown): number {
  return typeof v === 'number' && Number.isFinite(v) ? v : 0;
}

function parsePayment(raw: unknown): PaymentView {
  const o = raw && typeof raw === 'object' ? (raw as Record<string, unknown>) : {};
  const instrRaw =
    o.instruction && typeof o.instruction === 'object'
      ? (o.instruction as Record<string, unknown>)
      : null;
  const instruction = instrRaw
    ? {
        kind: str(instrRaw.kind),
        expiresAt: str(instrRaw.expires_at),
        payload: str(instrRaw.payload),
      }
    : undefined;
  return {
    id: str(o.id),
    packageId: str(o.package_id),
    amountRub: num(o.amount_rub),
    tokens: num(o.tokens),
    method: str(o.method),
    provider: str(o.provider),
    status: str(o.status),
    createdAt: str(o.created_at),
    expiresAt: str(o.expires_at),
    paidAt: str(o.paid_at),
    instruction,
  };
}

export class PaymentsApiError extends Error {
  traceId: string;

  constructor(message: string, traceId = '') {
    super(message);
    this.name = 'PaymentsApiError';
    this.traceId = traceId;
  }
}

async function readError(res: Response): Promise<PaymentsApiError> {
  try {
    const j = (await res.json()) as { error?: { message?: string; code?: string; trace_id?: string } };
    const message = j.error?.message || j.error?.code || `HTTP ${res.status}`;
    const traceId = typeof j.error?.trace_id === 'string' ? j.error.trace_id : '';
    return new PaymentsApiError(message, traceId);
  } catch {
    return new PaymentsApiError(`HTTP ${res.status}`);
  }
}

export async function fetchPaymentsConfig(): Promise<PaymentsConfig> {
  const res = await httpFetch(`${apiBase()}/api/payments/config`, {
    credentials: 'include',
    headers: { Accept: 'application/json' },
  });
  if (!res.ok) throw await readError(res);
  const j = (await res.json()) as { provider?: string; methods?: unknown };
  const methods = Array.isArray(j.methods)
    ? j.methods.filter((m): m is string => typeof m === 'string')
    : [];
  return { provider: typeof j.provider === 'string' ? j.provider : '', methods };
}

export async function createPayment(packageId: string, method: string): Promise<PaymentView> {
  const res = await httpFetch(`${apiBase()}/api/payments`, {
    method: 'POST',
    credentials: 'include',
    headers: { Accept: 'application/json', 'Content-Type': 'application/json' },
    body: JSON.stringify({ package_id: packageId, method }),
  });
  if (!res.ok) throw await readError(res);
  return parsePayment(await res.json());
}

export async function getPayment(id: string): Promise<PaymentView> {
  const res = await httpFetch(`${apiBase()}/api/payments/${encodeURIComponent(id)}`, {
    credentials: 'include',
    headers: { Accept: 'application/json' },
  });
  if (!res.ok) throw await readError(res);
  return parsePayment(await res.json());
}

export async function listPayments(): Promise<PaymentView[]> {
  const res = await httpFetch(`${apiBase()}/api/payments`, {
    credentials: 'include',
    headers: { Accept: 'application/json' },
  });
  if (!res.ok) throw await readError(res);
  const j = (await res.json()) as { payments?: unknown };
  if (!Array.isArray(j.payments)) return [];
  return j.payments.map(parsePayment);
}
