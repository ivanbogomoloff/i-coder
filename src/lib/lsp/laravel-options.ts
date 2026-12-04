import type { FrameworkPrefs, LaravelPhpMode } from '../php/prefs';
import { tr } from '../i18n';

const MEMORY_LIMIT = '512M';

export type LaravelInit =
  | { ok: true; options: Record<string, unknown> }
  | { ok: false; error: string };

/** Split a command on whitespace. Quotes keep spaces inside one argument. No shell is spawned. */
export function splitCommand(raw: string): string[] {
  const out: string[] = [];
  let cur = '';
  let quote: '"' | "'" | null = null;
  for (const ch of raw) {
    if (quote) {
      if (ch === quote) quote = null;
      else cur += ch;
      continue;
    }
    if (ch === '"' || ch === "'") {
      quote = ch;
      continue;
    }
    if (ch === ' ' || ch === '\t' || ch === '\n' || ch === '\r') {
      if (cur) {
        out.push(cur);
        cur = '';
      }
      continue;
    }
    cur += ch;
  }
  if (cur) out.push(cur);
  return out;
}

/**
 * `initializationOptions` for laravel-lsp.
 * `phpCommand` is an argument array. Docker is only that array: the server has no docker-compose mode.
 */
export function laravelInitializationOptions(
  prefs: Pick<FrameworkPrefs, 'laravelPhpMode' | 'laravelPhpCommand'>,
): LaravelInit {
  const mode: LaravelPhpMode = prefs.laravelPhpMode;
  const command = splitCommand(prefs.laravelPhpCommand);
  if (mode === 'sail') {
    return { ok: true, options: { phpEnvironment: 'sail', memoryLimit: MEMORY_LIMIT } };
  }
  if (mode === 'docker') {
    if (command.length === 0) return { ok: false, error: tr('settings.frameworks.phpCommandRequired') };
    return { ok: true, options: { phpCommand: command, memoryLimit: MEMORY_LIMIT } };
  }
  if (command.length > 0) {
    return { ok: true, options: { phpEnvironment: 'local', phpCommand: command, memoryLimit: MEMORY_LIMIT } };
  }
  return { ok: true, options: { phpEnvironment: 'auto', memoryLimit: MEMORY_LIMIT } };
}
