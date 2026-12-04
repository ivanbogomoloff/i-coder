import { describe, expect, it } from 'vitest';
import { isLaravelCompletionTrigger } from './laravel';

describe('isLaravelCompletionTrigger', () => {
  it('accepts Laravel LSP trigger characters including a dot', () => {
    for (const ch of ['.', '|', '@', "'", '"', '-', ':', 'x', '(']) {
      expect(isLaravelCompletionTrigger(ch), ch).toBe(true);
    }
  });

  it('accepts word characters for continued typing', () => {
    expect(isLaravelCompletionTrigger('a')).toBe(true);
    expect(isLaravelCompletionTrigger('Z')).toBe(true);
    expect(isLaravelCompletionTrigger('9')).toBe(true);
    expect(isLaravelCompletionTrigger('_')).toBe(true);
    expect(isLaravelCompletionTrigger('>')).toBe(true);
  });

  it('rejects characters that should not request Laravel completions', () => {
    expect(isLaravelCompletionTrigger(' ')).toBe(false);
    expect(isLaravelCompletionTrigger(',')).toBe(false);
    expect(isLaravelCompletionTrigger('[')).toBe(false);
    expect(isLaravelCompletionTrigger('')).toBe(false);
    expect(isLaravelCompletionTrigger('..')).toBe(false);
  });
});
