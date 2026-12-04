/** @vitest-environment happy-dom */
import { get } from 'svelte/store';
import { afterEach, describe, expect, it } from 'vitest';
import { locale, setLocale, tr } from './index';
import { en } from './locales/en';
import { ru } from './locales/ru';
import { translate } from './translate';
import { intlLocale, normalizeLocale } from './types';

describe('catalogs', () => {
  it('keeps the same keys in English and Russian', () => {
    expect(Object.keys(ru).sort()).toEqual(Object.keys(en).sort());
  });
});

describe('normalizeLocale', () => {
  it('keeps supported locales and falls back otherwise', () => {
    expect(normalizeLocale('en', 'ru')).toBe('en');
    expect(normalizeLocale('ru', 'en')).toBe('ru');
    expect(normalizeLocale('de', 'en')).toBe('en');
    expect(normalizeLocale(undefined, 'ru')).toBe('ru');
  });
});

describe('translate', () => {
  const en = { 'greet.name': 'Hello, {name}', only: 'English only' };
  const ru = { 'greet.name': 'Привет, {name}' };

  it('interpolates params and falls back to English', () => {
    expect(translate(ru, en, 'greet.name', { name: 'Ada' })).toBe('Привет, Ada');
    expect(translate(ru, en, 'only')).toBe('English only');
  });

  it('returns the key when both catalogs miss it', () => {
    expect(translate(ru, en, 'missing')).toBe('missing');
  });

  it('leaves unknown placeholders in place', () => {
    expect(translate(en, en, 'greet.name', {})).toBe('Hello, {name}');
  });
});

describe('locale store', () => {
  afterEach(() => setLocale('ru'));

  it('switches the active catalog and html lang', () => {
    setLocale('en');
    expect(tr('settings.appearance.language')).toBe('Language');
    expect(document.documentElement.lang).toBe('en');
    setLocale('ru');
    expect(get(locale)).toBe('ru');
    expect(tr('settings.appearance.language')).toBe('Язык');
    expect(document.documentElement.lang).toBe('ru');
    expect(intlLocale('ru')).toBe('ru-RU');
    expect(intlLocale('en')).toBe('en-US');
  });
});
