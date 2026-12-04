import { normalizeLanguageVersion } from './prefs';

export type IntelephensePhpVersionParams = {
  settings: { intelephense: { environment: { phpVersion: string } } };
};

/** `workspace/didChangeConfiguration` body. Null when the project keeps Intelephense's default. */
export function intelephensePhpVersionParams(version: string): IntelephensePhpVersionParams | null {
  const phpVersion = normalizeLanguageVersion(version);
  if (!phpVersion) return null;
  return { settings: { intelephense: { environment: { phpVersion } } } };
}
