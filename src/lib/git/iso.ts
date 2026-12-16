import './buffer-polyfill';
import {
  add,
  checkout,
  commit,
  currentBranch,
  findMergeBase,
  listBranches,
  log,
  readBlob,
  readObject,
  resolveRef,
  statusMatrix,
  STAGE,
  TREE,
  walk,
} from 'isomorphic-git';
import { getWorkspace } from '../fs/store';
import type { ProjectFs } from '../fs/workspace';
import type {
  GitAuthor,
  GitBackend,
  GitCompareResult,
  GitFileStat,
  GitLogEntry,
  GitPathStatus,
  GitStatusSnapshot,
  GitWorktreeScope,
} from './backend';
import { GIT_INDEX_OID, GIT_WORKTREE_OID } from './backend';
import { pushLineCommit, textLineAt } from './line-log';
import { GIT_WORK_DIR, toGitFs, type GitDisk } from './fs';
import { branchFromOriginHead } from './origin-head';
import { commitMatchesQuery, isFullCommitOid } from './commit-query';
import { isModifiedRow, isStagedRow, pathKind } from './status';

let statusCache: object = {};
let stageOids: Promise<Map<string, string>> | null = null;

export function resetIsoGitCache(): void {
  statusCache = {};
  stageOids = null;
}

function diskOf(project: ProjectFs): GitDisk {
  if (!project.readBytes || !project.writeBytes) {
    throw new Error('Git недоступен для этого проекта');
  }
  return {
    readBytes: (path) => project.readBytes!(path),
    writeBytes: (path, data) => project.writeBytes!(path, data),
    listChildNames: (path) => project.listChildNames(path),
    entryKind: (path) => project.entryKind(path),
    deleteEntry: (path, opts) => project.deleteEntry(path, opts),
    createDirectory: (path) => project.createDirectory(path),
    fileSize: project.fileSize ? (path) => project.fileSize!(path) : undefined,
    fileStat: project.fileStat ? (path) => project.fileStat!(path) : undefined,
  };
}

function requireGit(): { fs: ReturnType<typeof toGitFs> } {
  const project = getWorkspace();
  if (!project) throw new Error('Проект не открыт');
  return { fs: toGitFs(diskOf(project)) };
}

async function readOriginDefaultBranch(fs: ReturnType<typeof toGitFs>): Promise<string | null> {
  try {
    const raw = await fs.promises.readFile(`${GIT_WORK_DIR}/.git/refs/remotes/origin/HEAD`, 'utf8');
    const text = typeof raw === 'string' ? raw : new TextDecoder().decode(raw);
    return branchFromOriginHead(text);
  } catch {
    return null;
  }
}

/**
 * Список изменённых путей по oid деревьев. Содержимое blob здесь не читается:
 * ± и binary считаются отдельно по одному файлу (`compareFileCounts` в repo.ts).
 */
async function treeDiff(
  fs: ReturnType<typeof toGitFs>,
  baseOid: string,
  headOid: string,
): Promise<GitFileStat[]> {
  const trees = baseOid
    ? [TREE({ ref: baseOid }), TREE({ ref: headOid })]
    : [TREE({ ref: headOid })];
  const rows: Array<GitFileStat | undefined> = await walk({
    fs,
    dir: GIT_WORK_DIR,
    trees,
    map: async (filepath, entries) => {
      if (!filepath || filepath === '.') return undefined;
      const [a, b] = baseOid ? entries : [null, entries[0]];
      const aType = a ? await a.type() : undefined;
      const bType = b ? await b.type() : undefined;
      if (aType === 'tree' || bType === 'tree') return undefined;
      const aOid = a ? await a.oid() : undefined;
      const bOid = b ? await b.oid() : undefined;
      if (aOid && aOid === bOid) return undefined;
      if (!aOid && !bOid) return undefined;
      return { path: filepath, added: 0, deleted: 0, binary: false, pending: true } satisfies GitFileStat;
    },
  });
  return rows.filter((row): row is GitFileStat => !!row).sort((x, y) => x.path.localeCompare(y.path));
}

function pendingFile(path: string): GitFileStat {
  return { path, added: 0, deleted: 0, binary: false, pending: true };
}

/** One walk of the index, shared by every file of the current compare. */
function stageOidMap(fs: ReturnType<typeof toGitFs>): Promise<Map<string, string>> {
  if (!stageOids) {
    const pending = walk({
      fs,
      dir: GIT_WORK_DIR,
      trees: [STAGE()],
      map: async (filepath, [entry]) => {
        if (!filepath || filepath === '.' || !entry) return undefined;
        if ((await entry.type()) !== 'blob') return undefined;
        const oid = await entry.oid();
        // Объект, не массив: walk склеивает массивы в один плоский список.
        return oid ? { path: filepath, oid } : undefined;
      },
    }).then((rows: unknown) => {
      const map = new Map<string, string>();
      if (!Array.isArray(rows)) return map;
      for (const row of rows) {
        if (row && typeof row === 'object' && 'path' in row && 'oid' in row) {
          const path = row.path;
          const oid = row.oid;
          if (typeof path === 'string' && typeof oid === 'string') map.set(path, oid);
        }
      }
      return map;
    });
    stageOids = pending;
    pending.catch(() => {
      if (stageOids === pending) stageOids = null;
    });
  }
  return stageOids;
}

async function indexBlobText(fs: ReturnType<typeof toGitFs>, filepath: string): Promise<string> {
  const oid = (await stageOidMap(fs)).get(filepath);
  if (!oid) return '';
  try {
    const result = await readObject({ fs, dir: GIT_WORK_DIR, oid, format: 'content' });
    if (result.format === 'content' && result.object instanceof Uint8Array) {
      return new TextDecoder().decode(result.object);
    }
    return '';
  } catch {
    return '';
  }
}

/** `cache` пустой для вкладок: общий `statusCache` может отстать от только что записанного файла. */
async function readStatusSnapshot(cache: object): Promise<GitStatusSnapshot> {
  const { fs } = requireGit();
  const matrix = await statusMatrix({
    fs,
    dir: GIT_WORK_DIR,
    cache,
    refresh: false,
  });
  const staged: string[] = [];
  const paths: GitPathStatus[] = [];
  for (const [path, head, workdir, stage] of matrix) {
    if (isStagedRow(head, stage)) staged.push(path);
    const kind = pathKind(head, workdir, stage);
    if (kind) paths.push({ path, kind });
  }
  return { staged, paths };
}

async function worktreeFiles(fs: ReturnType<typeof toGitFs>, scope: GitWorktreeScope): Promise<GitFileStat[]> {
  const matrix = await statusMatrix({
    fs,
    dir: GIT_WORK_DIR,
    cache: {},
    refresh: false,
  });
  const files: GitFileStat[] = [];
  for (const [path, head, workdir, stage] of matrix) {
    const keep = scope === 'staged' ? isStagedRow(head, stage) : isModifiedRow(workdir, stage);
    if (keep) files.push(pendingFile(path));
  }
  files.sort((a, b) => a.path.localeCompare(b.path));
  return files;
}

export function isoGit(): GitBackend {
  return {
    async logFile(filepath, depth) {
      const { fs } = requireGit();
      const commits = await log({ fs, dir: GIT_WORK_DIR, filepath, depth });
      return commits.map((entry) => ({
        oid: entry.oid,
        author: entry.commit.author.name,
        date: new Date(entry.commit.author.timestamp * 1000),
        message: entry.commit.message,
        parent: entry.commit.parent[0] ?? null,
      }));
    },
    async logLine(filepath, line, depth) {
      const { fs } = requireGit();
      const limit = Math.max(1, depth);
      const commits = await log({ fs, dir: GIT_WORK_DIR, filepath });
      const cache = new Map<string, Promise<string | null>>();
      const lineOf = (oid: string) => {
        let pending = cache.get(oid);
        if (!pending) {
          pending = readBlob({ fs, dir: GIT_WORK_DIR, oid, filepath })
            .then(({ blob }) => textLineAt(new TextDecoder().decode(blob), line))
            .catch(() => null);
          cache.set(oid, pending);
        }
        return pending;
      };
      let acc = { entries: [] as GitLogEntry[], origin: null as GitLogEntry | null, stopped: false };
      for (const entry of commits) {
        const parentOid = entry.commit.parent[0] ?? null;
        const current = await lineOf(entry.oid);
        const parent = parentOid ? await lineOf(parentOid) : null;
        acc = pushLineCommit(
          acc,
          {
            oid: entry.oid,
            author: entry.commit.author.name,
            date: new Date(entry.commit.author.timestamp * 1000),
            message: entry.commit.message,
            parent: parentOid,
          },
          current,
          parent,
          limit,
        );
        if (acc.stopped) break;
      }
      return { entries: acc.entries, origin: acc.origin };
    },
    async blobText(oid, filepath) {
      const { fs } = requireGit();
      try {
        const { blob } = await readBlob({ fs, dir: GIT_WORK_DIR, oid, filepath });
        return new TextDecoder().decode(blob);
      } catch {
        return '';
      }
    },
    async indexText(filepath) {
      const { fs } = requireGit();
      return indexBlobText(fs, filepath);
    },
    async headOid() {
      const { fs } = requireGit();
      return resolveRef({ fs, dir: GIT_WORK_DIR, ref: 'HEAD' });
    },
    async checkoutFile(filepath) {
      const { fs } = requireGit();
      await checkout({
        fs,
        dir: GIT_WORK_DIR,
        ref: 'HEAD',
        filepaths: [filepath],
        force: true,
      });
    },
    async stagedPaths() {
      return (await readStatusSnapshot(statusCache)).staged;
    },
    async statusSnapshot() {
      return readStatusSnapshot({});
    },
    async addFile(filepath) {
      const { fs } = requireGit();
      await add({ fs, dir: GIT_WORK_DIR, filepath });
    },
    async commitHead(message, author: GitAuthor) {
      const { fs } = requireGit();
      return commit({ fs, dir: GIT_WORK_DIR, message, author });
    },
    async branches() {
      const { fs } = requireGit();
      const names = await listBranches({ fs, dir: GIT_WORK_DIR });
      const current = (await currentBranch({ fs, dir: GIT_WORK_DIR })) || 'HEAD';
      const defaultBranch = await readOriginDefaultBranch(fs);
      return { current, names, defaultBranch };
    },
    async compareBranches(source, target): Promise<GitCompareResult> {
      const { fs } = requireGit();
      const headOid = await resolveRef({ fs, dir: GIT_WORK_DIR, ref: source });
      const targetOid = await resolveRef({ fs, dir: GIT_WORK_DIR, ref: target });
      let baseOid = targetOid;
      try {
        const bases = await findMergeBase({ fs, dir: GIT_WORK_DIR, oids: [targetOid, headOid] });
        if (bases[0]) baseOid = bases[0];
      } catch {
        baseOid = targetOid;
      }
      return { baseOid, headOid, files: await treeDiff(fs, baseOid, headOid), collapseByDefault: true };
    },
    async compareCommit(oid, parent): Promise<GitCompareResult> {
      const { fs } = requireGit();
      const headOid = await resolveRef({ fs, dir: GIT_WORK_DIR, ref: oid });
      const baseOid = parent ? await resolveRef({ fs, dir: GIT_WORK_DIR, ref: parent }) : '';
      return { baseOid, headOid, files: await treeDiff(fs, baseOid, headOid), collapseByDefault: true };
    },
    async compareWorktree(scope): Promise<GitCompareResult> {
      const { fs } = requireGit();
      stageOids = null;
      const head = await resolveRef({ fs, dir: GIT_WORK_DIR, ref: 'HEAD' });
      const files = await worktreeFiles(fs, scope);
      if (scope === 'staged') {
        return { baseOid: head, headOid: GIT_INDEX_OID, files, collapseByDefault: true };
      }
      return { baseOid: GIT_INDEX_OID, headOid: GIT_WORKTREE_OID, files, collapseByDefault: true };
    },
    async searchCommits(query, depth) {
      const { fs } = requireGit();
      const toEntry = (entry: {
        oid: string;
        commit: {
          message: string;
          author: { name: string; timestamp: number };
          parent: string[];
        };
      }) => ({
        oid: entry.oid,
        author: entry.commit.author.name,
        date: new Date(entry.commit.author.timestamp * 1000),
        message: entry.commit.message,
        parent: entry.commit.parent[0] ?? null,
      });
      const commits = await log({ fs, dir: GIT_WORK_DIR, depth });
      const rows = commits
        .filter((entry) => commitMatchesQuery(entry.oid, entry.commit.message, query))
        .map(toEntry);
      const needle = query.trim();
      if (
        isFullCommitOid(needle) &&
        !rows.some((row) => row.oid.toLowerCase() === needle.toLowerCase())
      ) {
        try {
          const oid = await resolveRef({ fs, dir: GIT_WORK_DIR, ref: needle });
          const [entry] = await log({ fs, dir: GIT_WORK_DIR, ref: oid, depth: 1 });
          if (entry && !rows.some((row) => row.oid === entry.oid)) rows.unshift(toEntry(entry));
        } catch {
          /* полного oid нет в репозитории */
        }
      }
      return rows;
    },
  };
}
