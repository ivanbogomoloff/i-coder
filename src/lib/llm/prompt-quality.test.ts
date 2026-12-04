import { describe, expect, it } from 'vitest';
import { assessPromptQuality } from './prompt-quality';
import { maskData } from './client-data-masker';

describe('assessPromptQuality', () => {
  it('rejects fully masked phone leftover', () => {
    const masked = maskData('+79001234567').text;
    expect(assessPromptQuality(masked).verdict).toBe('reject');
  });

  it('rejects +7********** style text', () => {
    expect(assessPromptQuality('+7**********').verdict).toBe('reject');
  });

  it('rejects short digit-only noise', () => {
    expect(assessPromptQuality('12345').verdict).toBe('reject');
  });

  it('asks for 3–4 letter prompts', () => {
    expect(assessPromptQuality('что').verdict).toBe('ask');
    expect(assessPromptQuality('куда').verdict).toBe('ask');
  });

  it('ok for short informative prompts (≥ 5 letters)', () => {
    expect(assessPromptQuality('привет').verdict).toBe('ok');
    expect(assessPromptQuality('что это?').verdict).toBe('ok');
    expect(assessPromptQuality('продолжи').verdict).toBe('ok');
  });

  it('asks when letters exist but ratio is low', () => {
    const text = 'дада 123456789012345678901234567890 *** ###';
    const r = assessPromptQuality(text);
    expect(r.letters).toBeGreaterThanOrEqual(3);
    expect(r.letterRatio).toBeLessThan(0.45);
    expect(r.verdict).toBe('ask');
  });

  it('ok for a normal coding request', () => {
    const text = 'Добавь кнопку сохранения в форму регистрации и обработчик submit';
    expect(assessPromptQuality(text).verdict).toBe('ok');
  });

  it('ok for a longer question with good letter ratio', () => {
    const text = 'Как сделать кнопку в Svelte и привязать обработчик клика?';
    expect(assessPromptQuality(text).verdict).toBe('ok');
  });
});
