import { beforeEach, describe, expect, it } from 'vitest';
import { get } from 'svelte/store';
import {
  apiKeyTokenBalance,
  formatIcoderTokenBalanceLabel,
  isIcoderApiBase,
  isIcoderApiModel,
  rememberApiKeyBalance,
  resolveIcoderTokenBalance,
  shouldShowIcoderTokenBalance,
} from './icoder-balance';

describe('resolveIcoderTokenBalance', () => {
  const usage = { balanceLite: 1200, balancePro: 16284 };

  it('returns lite bucket for icoder_lite', () => {
    expect(resolveIcoderTokenBalance('icoder_lite', usage)).toBe(1200);
  });

  it('returns pro bucket for icoder_pro', () => {
    expect(resolveIcoderTokenBalance('icoder_pro', usage)).toBe(16284);
  });

  it('returns null for non-icoder or missing usage', () => {
    expect(resolveIcoderTokenBalance('openai', usage)).toBeNull();
    expect(resolveIcoderTokenBalance('icoder_pro', null)).toBeNull();
    expect(resolveIcoderTokenBalance(undefined, usage)).toBeNull();
  });

  it('keeps zero as a real balance', () => {
    expect(resolveIcoderTokenBalance('icoder_lite', { balanceLite: 0, balancePro: 5 })).toBe(0);
  });
});

describe('formatIcoderTokenBalanceLabel', () => {
  it('formats compact count', () => {
    expect(formatIcoderTokenBalanceLabel(16284)).toBe('осталось ~16k');
    expect(formatIcoderTokenBalanceLabel(0)).toBe('осталось ~0');
  });
});

describe('isIcoderApiBase', () => {
  it('accepts the local and loopback gateway base URL', () => {
    expect(isIcoderApiBase('http://localhost/api/v1')).toBe(true);
    expect(isIcoderApiBase('http://localhost/api/v1/')).toBe(true);
    expect(isIcoderApiBase('http://127.0.0.1:8787/api/v1')).toBe(true);
  });

  it('rejects other OpenAI-compatible bases', () => {
    expect(isIcoderApiBase('https://api.openai.com/v1')).toBe(false);
    expect(isIcoderApiBase('http://localhost:11434/v1')).toBe(false);
    expect(isIcoderApiBase('http://localhost/v1')).toBe(false);
    expect(isIcoderApiBase('')).toBe(false);
  });
});

describe('isIcoderApiModel', () => {
  it('matches only an OpenAI model pointed at the gateway', () => {
    expect(isIcoderApiModel({ provider: 'openai', baseURL: 'http://localhost/api/v1' })).toBe(true);
    expect(isIcoderApiModel({ provider: 'openai', baseURL: 'https://api.openai.com/v1' })).toBe(false);
    expect(isIcoderApiModel({ provider: 'llamacpp', baseURL: 'http://localhost/api/v1' })).toBe(false);
    expect(isIcoderApiModel(null)).toBe(false);
  });
});

describe('rememberApiKeyBalance', () => {
  beforeEach(() => {
    apiKeyTokenBalance.set(null);
  });

  it('keeps the tariff field the key reported', () => {
    rememberApiKeyBalance({ balanceLite: 1995615 });
    expect(get(apiKeyTokenBalance)).toBe(1995615);
    rememberApiKeyBalance({ balancePro: 40 });
    expect(get(apiKeyTokenBalance)).toBe(40);
  });

  it('prefers lite when both fields are present and keeps zero', () => {
    rememberApiKeyBalance({ balanceLite: 0, balancePro: 9 });
    expect(get(apiKeyTokenBalance)).toBe(0);
  });
});

describe('shouldShowIcoderTokenBalance', () => {
  it('shows only for authenticated i-coder models', () => {
    expect(shouldShowIcoderTokenBalance('icoder_pro', 'authenticated')).toBe(true);
    expect(shouldShowIcoderTokenBalance('icoder_lite', 'authenticated')).toBe(true);
    expect(shouldShowIcoderTokenBalance('icoder_pro', 'anonymous')).toBe(false);
    expect(shouldShowIcoderTokenBalance('openai', 'authenticated')).toBe(false);
  });
});
