import { describe, expect, it, vi } from 'vitest';
import { reportToastError, toastFromError, toastStateFrom } from './toast';

describe('toastFromError', () => {
  it('marks 5xx sticky', () => {
    const err = Object.assign(new Error('server failed'), { status: 503 });
    expect(toastFromError(err)).toMatchObject({
      text: 'server failed',
      sticky: true,
      variant: 'error',
      position: 'bottom-center',
    });
  });

  it('keeps 4xx and plain errors non-sticky', () => {
    const err = Object.assign(new Error('not found'), { status: 404 });
    expect(toastFromError(err).sticky).toBe(false);
    expect(toastFromError(new Error('clipboard')).sticky).toBe(false);
  });
});

describe('reportToastError', () => {
  it('passes sticky flag to handler', () => {
    const onToast = vi.fn();
    reportToastError(onToast, Object.assign(new Error('x'), { status: 500 }));
    expect(onToast).toHaveBeenCalledWith('x', { sticky: true, variant: 'error' });
  });
});

describe('toastStateFrom', () => {
  it('defaults sticky toasts to error variant', () => {
    expect(toastStateFrom('boom', { sticky: true })).toMatchObject({
      sticky: true,
      variant: 'error',
    });
  });

  it('keeps info variant for embedding notice', () => {
    expect(toastStateFrom('info', { sticky: true, variant: 'info' }).variant).toBe('info');
  });
});
