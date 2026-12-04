export const REFERENCES_TAB = '__references__';

export function isReferencesTab(path: string | null | undefined): boolean {
  return path === REFERENCES_TAB;
}
