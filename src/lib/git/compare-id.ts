export const COMPARE_TAB = '__compare__';

export function isCompareTab(path: string | null | undefined): boolean {
  return path === COMPARE_TAB;
}
