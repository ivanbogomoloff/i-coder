export type AppLocale = 'en' | 'ru';

export type TranslateParams = Record<string, string | number>;

export function normalizeLocale(raw: unknown, fallback: AppLocale): AppLocale {
  return raw === 'en' || raw === 'ru' ? raw : fallback;
}

/** BCP 47 tag for `toLocaleString` / `Intl`. */
export function intlLocale(locale: AppLocale): string {
  return locale === 'ru' ? 'ru-RU' : 'en-US';
}
