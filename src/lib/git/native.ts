import { invoke } from '@tauri-apps/api/core';
import type {
  GitAuthor,
  GitBackend,
  GitBranches,
  GitCompareResult,
  GitLineLog,
  GitLogEntry,
  GitStatusSnapshot,
} from './backend';

type NativeLogRow = {
  oid: string;
  author: string;
  timestamp: number;
  parent: string | null;
  message: string;
};

let available: Promise<boolean> | null = null;

function toEntries(rows: NativeLogRow[]): GitLogEntry[] {
  return rows.map((row) => ({
    oid: row.oid,
    author: row.author,
    date: new Date(row.timestamp * 1000),
    message: row.message,
    parent: row.parent,
  }));
}

/** One probe per app session. A missing git binary falls back to isomorphic-git. */
export function nativeGitAvailable(): Promise<boolean> {
  if (!available) {
    available = invoke<boolean>('git_available').catch(() => false);
  }
  return available;
}

/** Сравнение всегда открывается свёрнутым, как в веб-версии (`iso.ts`). */
function collapsed(result: GitCompareResult): GitCompareResult {
  return { ...result, collapseByDefault: true };
}

export function nativeGit(rootPath: string): GitBackend {
  return {
    async logFile(filepath, depth): Promise<GitLogEntry[]> {
      const rows = await invoke<NativeLogRow[]>('git_log', {
        dir: rootPath,
        path: filepath,
        depth,
      });
      return toEntries(rows);
    },
    async logLine(filepath, line, depth): Promise<GitLineLog> {
      const row = await invoke<{ entries: NativeLogRow[]; origin: NativeLogRow | null }>('git_log_line', {
        dir: rootPath,
        path: filepath,
        line,
        depth,
      });
      return {
        entries: toEntries(row.entries),
        origin: row.origin ? toEntries([row.origin])[0] : null,
      };
    },
    blobText(oid, filepath) {
      return invoke<string>('git_show', { dir: rootPath, oid, path: filepath });
    },
    indexText(filepath) {
      return invoke<string>('git_show_index', { dir: rootPath, path: filepath });
    },
    headOid() {
      return invoke<string>('git_head', { dir: rootPath });
    },
    checkoutFile(filepath) {
      return invoke<void>('git_checkout_file', { dir: rootPath, path: filepath });
    },
    stagedPaths() {
      return invoke<string[]>('git_staged', { dir: rootPath });
    },
    statusSnapshot() {
      return invoke<GitStatusSnapshot>('git_status_snapshot', { dir: rootPath });
    },
    addFile(filepath) {
      return invoke<void>('git_add', { dir: rootPath, path: filepath });
    },
    commitHead(message, author: GitAuthor) {
      return invoke<string>('git_commit', {
        dir: rootPath,
        message,
        name: author.name,
        email: author.email,
      });
    },
    branches() {
      return invoke<GitBranches>('git_branches', { dir: rootPath });
    },
    compareBranches(source, target) {
      return invoke<GitCompareResult>('git_diff_numstat', {
        dir: rootPath,
        source,
        target,
        threeDot: true,
      }).then(collapsed);
    },
    compareCommit(oid, parent) {
      return invoke<GitCompareResult>('git_diff_numstat', {
        dir: rootPath,
        source: oid,
        target: parent ?? '',
        threeDot: false,
      }).then(collapsed);
    },
    compareWorktree(scope) {
      return invoke<GitCompareResult>('git_diff_worktree', {
        dir: rootPath,
        staged: scope === 'staged',
      }).then(collapsed);
    },
    async searchCommits(query, depth) {
      const rows = await invoke<NativeLogRow[]>('git_log_grep', {
        dir: rootPath,
        query,
        depth,
      });
      return toEntries(rows);
    },
  };
}
