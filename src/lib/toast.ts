export type ToastAction = {
  label: string;
  onClick: () => void;
};

export type ToastVariant = 'default' | 'error' | 'info';

export type ToastPosition =
  | 'top-left'
  | 'top-center'
  | 'top-right'
  | 'bottom-left'
  | 'bottom-center'
  | 'bottom-right';

export type ToastOpts = {
  sticky?: boolean;
  variant?: ToastVariant;
  action?: ToastAction;
  /** Auto-dismiss delay; ignored when sticky. Default 4200. */
  durationMs?: number;
  /** Screen corner/edge. Default bottom-center. */
  position?: ToastPosition;
};

export type ToastState = {
  text: string;
  sticky: boolean;
  variant: ToastVariant;
  action?: ToastAction;
  durationMs?: number;
  position: ToastPosition;
};

const POSITIONS = new Set<ToastPosition>([
  'top-left',
  'top-center',
  'top-right',
  'bottom-left',
  'bottom-center',
  'bottom-right',
]);

export function normalizeToastPosition(value: unknown): ToastPosition {
  if (typeof value === 'string' && POSITIONS.has(value as ToastPosition)) {
    return value as ToastPosition;
  }
  return 'bottom-center';
}

export type ToastHandler = (message: string, opts?: ToastOpts) => void;

let toastHandler: ToastHandler | null = null;

/** Wire the app-level toast UI (call from App onMount / showToast). */
export function setToastHandler(handler: ToastHandler | null): void {
  toastHandler = handler;
}

/** Fire-and-forget toast from non-UI modules (embedding, etc.). */
export function emitToast(message: string, opts?: ToastOpts): void {
  toastHandler?.(message, opts);
}

export function toastStateFrom(message: string, opts?: ToastOpts): ToastState {
  const sticky = !!opts?.sticky;
  return {
    text: message,
    sticky,
    variant: opts?.variant ?? (sticky ? 'error' : 'default'),
    action: opts?.action,
    durationMs: opts?.durationMs,
    position: normalizeToastPosition(opts?.position),
  };
}

/** Map a caught error to toast text; sticky only for HTTP 5xx. */
export function toastFromError(e: unknown): ToastState {
  const text = e instanceof Error ? e.message : String(e);
  const status =
    e && typeof e === 'object' && 'status' in e && typeof (e as { status: unknown }).status === 'number'
      ? (e as { status: number }).status
      : undefined;
  const sticky =
    typeof status === 'number' && ((status >= 500 && status < 600) || status === 409 || status === 410);
  return {
    text,
    sticky,
    variant: sticky ? 'error' : 'default',
    position: 'bottom-center',
  };
}

/** Show a toast for a caught error (sticky for 5xx). */
export function reportToastError(onToast: ToastHandler, e: unknown) {
  const t = toastFromError(e);
  onToast(t.text, { sticky: t.sticky, variant: t.variant });
}
