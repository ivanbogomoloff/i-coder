import { get, writable } from 'svelte/store';
import { tr } from '../i18n';
import { loadHandleValue, saveHandleValue } from '../fs/idb';

// Shown until the user edits the field. Lines starting with # are comments:
// both the web index and the desktop walk drop them before matching.
export const SEARCH_RULES_HELP = `# Одна строка — одно правило. Пустые строки и строки с # не действуют.
# Без ! путь исключается из поиска. ! в начале снова его включает.
# Нижняя строка побеждает верхнюю.
# Пример: скрыть каталог целиком, но оставить в нём один тип файлов
# dist/**
# !dist/**/
# !dist/**/*.map`;

// Appended once for a project with composer.json, until the user edits the field.
// The whitelist of the vendor directory itself lets the walk enter a folder .gitignore already closed.
export const PHP_VENDOR_RULES = `# PHP: vendor не ищем, кроме исходников .php.
# !vendor/**/ нужен, чтобы поиск зашёл в каталог, который уже закрыт .gitignore.
vendor/**
!vendor/**/
!vendor/**/*.php
# Тесты, документация и миграции внутри vendor снова скрыты.
vendor/**/tests/**
vendor/**/test/**
vendor/**/docs/**
vendor/**/migrations/**`;

export type SearchRulesPrefs = {
  /** Project search in the header, the tree and the agent. */
  enabled: boolean;
  /** ripgrep/gitignore rules. Comments and blank lines are ignored by the parsers. */
  text: string;
  /** The user edited the rules. Until then a Composer project may receive the PHP block. */
  customized: boolean;
};

/** Rules and the enable flag for the open project. */
export function defaultSearchRules(): SearchRulesPrefs {
  return { enabled: true, text: tr('editor.search.rulesHelp'), customized: false };
}

export const searchRules = writable<SearchRulesPrefs>(defaultSearchRules());

function prefsKey(projectKey: string): string {
  return `searchRules:${projectKey}`;
}

/** Stored value, or null when this project has never saved search settings. */
export function normalizeSearchRules(raw: unknown): SearchRulesPrefs | null {
  if (!raw || typeof raw !== 'object') return null;
  const rec = raw as { enabled?: unknown; text?: unknown; customized?: unknown };
  if (typeof rec.text !== 'string') return null;
  return {
    enabled: rec.enabled !== false,
    text: rec.text,
    customized: rec.customized === true,
  };
}

export function withPhpVendorRules(text: string): string {
  if (text.includes('!vendor/**/*.php')) return text;
  const base = text.trim() ? text.replace(/\s+$/, '') : tr('editor.search.rulesHelp');
  return `${base}\n\n${tr('editor.search.phpVendorRules')}`;
}

export async function loadSearchRules(projectKey: string): Promise<SearchRulesPrefs> {
  const prefs = normalizeSearchRules(await loadHandleValue(prefsKey(projectKey))) ?? defaultSearchRules();
  searchRules.set(prefs);
  return prefs;
}

export async function saveSearchRules(projectKey: string, prefs: SearchRulesPrefs): Promise<void> {
  const next = {
    enabled: prefs.enabled !== false,
    text: typeof prefs.text === 'string' ? prefs.text : tr('editor.search.rulesHelp'),
    customized: prefs.customized === true,
  };
  await saveHandleValue(prefsKey(projectKey), next);
  searchRules.set(next);
}

/**
 * One-time PHP block. A project that already contains the vendor exception,
 * or whose rules the user edited, is left as stored.
 */
export async function maybeAppendPhpRules(projectKey: string | null, composer: boolean): Promise<void> {
  if (!projectKey || !composer) return;
  const current = get(searchRules);
  if (current.customized) return;
  const text = withPhpVendorRules(current.text);
  if (text === current.text) return;
  await saveSearchRules(projectKey, { ...current, text });
}

export function resetSearchRules(): void {
  searchRules.set(defaultSearchRules());
}
