import { derived, get, writable } from 'svelte/store';
import { getDefaultLocale } from '../product/features';
import { en } from './locales/en';
import { ru } from './locales/ru';
import { translate, type MessageCatalog } from './translate';
import { intlLocale, normalizeLocale, type AppLocale, type TranslateParams } from './types';

const catalogs: Record<AppLocale, MessageCatalog> = { en, ru };

export const locale = writable<AppLocale>(getDefaultLocale());

/** Reactive translator. In Svelte templates and `$derived`: `$t('key', params)`. */
export const t = derived(locale, ($locale) => {
  return (key: string, params?: TranslateParams) =>
    translate(catalogs[$locale], catalogs.en, key, params);
});

/** Non-reactive translator for `.ts` helpers called during render. */
export function tr(key: string, params?: TranslateParams): string {
  return translate(catalogs[get(locale)], catalogs.en, key, params);
}

export function setLocale(next: AppLocale): void {
  const normalized = normalizeLocale(next, 'en');
  if (get(locale) !== normalized) locale.set(normalized);
  syncDocumentLang(normalized);
}

export function syncDocumentLang(lang: AppLocale): void {
  if (typeof document === 'undefined') return;
  document.documentElement.lang = lang;
}

locale.subscribe(syncDocumentLang);

export { intlLocale, normalizeLocale };
export type { AppLocale, TranslateParams };
