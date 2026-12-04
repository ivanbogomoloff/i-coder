import type { TranslateParams } from './types';

export type MessageCatalog = Record<string, string>;

export function translate(
  catalog: MessageCatalog,
  fallback: MessageCatalog,
  key: string,
  params?: TranslateParams,
): string {
  const template = catalog[key] ?? fallback[key];
  if (template == null) {
    if (import.meta.env?.DEV) console.warn(`[i18n] missing key: ${key}`);
    return key;
  }
  if (!params) return template;
  return template.replace(/\{(\w+)\}/g, (match, name: string) => {
    const value = params[name];
    return value == null ? match : String(value);
  });
}
