export const COMMIT_SEARCH_TAB = '__commit_search__';

export function isCommitSearchTab(path: string | null | undefined): boolean {
  return path === COMMIT_SEARCH_TAB;
}
