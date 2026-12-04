import { get } from 'svelte/store';
import { beforeEach, describe, expect, it } from 'vitest';
import { applyStreamBalance, authState } from './auth';

describe('applyStreamBalance', () => {
  beforeEach(() => {
    authState.set({
      status: 'authenticated',
      user: {
        id: 'u1',
        displayName: 'Test',
        avatarUrl: '',
        acceptedOfferVersion: '1',
        llmTransferAccepted: true,
      },
      usage: {
        balance: 1500,
        balanceLite: 1000,
        balancePro: 500,
        rpm: 60,
        burst: 10,
        maxCompletionTokens: 8192,
        upstream: 'auto',
      },
      plan: null,
    });
  });

  it('updates lite bucket and total', () => {
    applyStreamBalance({ balanceLite: 800 });
    const usage = get(authState).usage!;
    expect(usage.balanceLite).toBe(800);
    expect(usage.balancePro).toBe(500);
    expect(usage.balance).toBe(1300);
  });

  it('updates pro bucket and total', () => {
    applyStreamBalance({ balancePro: 100 });
    const usage = get(authState).usage!;
    expect(usage.balanceLite).toBe(1000);
    expect(usage.balancePro).toBe(100);
    expect(usage.balance).toBe(1100);
  });
});
