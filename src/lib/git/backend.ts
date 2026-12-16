export type GitLogEntry = {
  oid: string;
  author: string;
  date: Date;
  message: string;
  parent: string | null;
};

/** Правки одной строки: `entries` — от новых к старым, `origin` — коммит, где строка появилась. */
export type GitLineLog = {
  entries: GitLogEntry[];
  origin: GitLogEntry | null;
};

export type GitAuthor = {
  name: string;
  email: string;
};

export type GitBranches = {
  current: string;
  names: string[];
  /** Короткая базовая ветка remote (`refs/remotes/origin/HEAD`), либо null. */
  defaultBranch: string | null;
};

export type GitFileStat = {
  path: string;
  added: number;
  deleted: number;
  binary: boolean;
  /** Список уже готов, счётчики ± ещё считаются в фоне (web). */
  pending?: boolean;
};

export type GitCompareResult = {
  baseOid: string;
  headOid: string;
  files: GitFileStat[];
  /** Все файлы сравнения свёрнуты, пока пользователь не раскроет их сам (web и desktop). */
  collapseByDefault?: boolean;
};

/** Правая сторона «Индекс» и левая сторона «Изменённые»: содержимое индекса. */
export const GIT_INDEX_OID = ':index';
/** Правая сторона «Изменённые»: буфер редактора или файл на диске. */
export const GIT_WORKTREE_OID = ':worktree';

export type GitWorktreeScope = 'modified' | 'staged';

/** Цвет вкладки относительно HEAD. Удаление важнее правки, отсутствие в HEAD — новый файл. */
export type GitPathKind = 'added' | 'modified' | 'deleted';

export type GitPathStatus = {
  path: string;
  kind: GitPathKind;
};

/** Один `git status`: индекс для дерева и вид файла для вкладок. */
export type GitStatusSnapshot = {
  staged: string[];
  paths: GitPathStatus[];
};

/** Operations the IDE already uses. Web and desktop implement this the same way. */
export interface GitBackend {
  logFile(filepath: string, depth: number): Promise<GitLogEntry[]>;
  /** История правок строки `line` (1-based) и коммит, в котором она появилась. */
  logLine(filepath: string, line: number, depth: number): Promise<GitLineLog>;
  blobText(oid: string, filepath: string): Promise<string>;
  /** Stage 0 of the index. Empty when the path is not staged. */
  indexText(filepath: string): Promise<string>;
  headOid(): Promise<string>;
  checkoutFile(filepath: string): Promise<void>;
  stagedPaths(): Promise<string[]>;
  /** Свежий статус без кеша isomorphic-git: и staged-пути, и вид каждого файла. */
  statusSnapshot(): Promise<GitStatusSnapshot>;
  addFile(filepath: string): Promise<void>;
  commitHead(message: string, author: GitAuthor): Promise<string>;
  branches(): Promise<GitBranches>;
  /** Three-dot diff `target...source` (GitLab compare): changes on source since it left target. */
  compareBranches(source: string, target: string): Promise<GitCompareResult>;
  /** One commit against its parent. Empty parent is a root commit. */
  compareCommit(oid: string, parent: string | null): Promise<GitCompareResult>;
  /**
   * `modified`: worktree against the index, plus untracked files.
   * `staged`: index against HEAD.
   */
  compareWorktree(scope: GitWorktreeScope): Promise<GitCompareResult>;
  searchCommits(query: string, depth: number): Promise<GitLogEntry[]>;
}

/** Desktop system git only for a local folder when the git binary answers. */
export function useNativeGit(input: {
  desktop: boolean;
  backend: string;
  rootPath?: string;
  gitAvailable: boolean;
}): boolean {
  return input.desktop && input.backend === 'native' && Boolean(input.rootPath) && input.gitAvailable;
}
