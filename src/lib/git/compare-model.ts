import type { GitFileStat } from './backend';

/** Файлы крупнее этого порога (строк ±) не раскрываются сами. */
export const COMPARE_HEAVY_LINES = 400;

export type CompareStat = { added: number; deleted: number; binary?: boolean };

export type CompareModeKey =
  | { kind: 'branches'; source: string; target: string }
  | { kind: 'commit'; oid: string; parent: string | null }
  | { kind: 'worktree'; scope: 'modified' | 'staged' };

/** Стабильный ключ режима сравнения. Совпадает — снимок переиспользуется. */
export function compareKey(mode: CompareModeKey): string {
  if (mode.kind === 'branches') return JSON.stringify(['branches', mode.source, mode.target]);
  if (mode.kind === 'commit') return JSON.stringify(['commit', mode.oid, mode.parent ?? '']);
  return JSON.stringify(['worktree', mode.scope]);
}

export function isHeavyStat(stat: CompareStat | undefined): boolean {
  if (!stat) return false;
  return !!stat.binary || stat.added + stat.deleted > COMPARE_HEAVY_LINES;
}

/**
 * Раскрыт ли файл. Явный выбор пользователя важнее умолчания.
 * Умолчание: при `collapseByDefault` всё свёрнуто (сейчас так для сравнения веток и коммитов),
 * иначе раскрыты не тяжёлые файлы.
 */
export function isCompareFileOpen(
  path: string,
  explicit: Record<string, boolean>,
  collapseByDefault: boolean,
  stat: CompareStat | undefined,
): boolean {
  const choice = explicit[path];
  if (choice !== undefined) return choice;
  return !collapseByDefault && !isHeavyStat(stat);
}

/** Счётчики из списка файлов. Файлы, у которых ± ещё считаются, пропускаются. */
export function statsFromFiles(files: GitFileStat[]): Record<string, CompareStat> {
  const out: Record<string, CompareStat> = {};
  for (const file of files) {
    if (file.pending) continue;
    out[file.path] = { added: file.added, deleted: file.deleted, binary: file.binary };
  }
  return out;
}

export type CompareTreeNode = {
  name: string;
  path: string;
  kind: 'file' | 'directory';
  children: CompareTreeNode[];
};

/**
 * Дерево изменённых путей. Строится за один проход по отсортированным сегментам,
 * без повторного копирования поддеревьев на каждый файл.
 */
export function buildCompareTree(paths: string[]): CompareTreeNode[] {
  const root: CompareTreeNode = { name: '', path: '', kind: 'directory', children: [] };
  const dirs = new Map<string, CompareTreeNode>([['', root]]);
  const seenFiles = new Set<string>();

  for (const path of paths) {
    const parts = path.split('/').filter(Boolean);
    if (!parts.length || seenFiles.has(path)) continue;
    seenFiles.add(path);
    let parentPath = '';
    let parent = root;
    for (let i = 0; i < parts.length - 1; i += 1) {
      const dirPath = parentPath ? `${parentPath}/${parts[i]}` : parts[i];
      let dir = dirs.get(dirPath);
      if (!dir) {
        dir = { name: parts[i], path: dirPath, kind: 'directory', children: [] };
        dirs.set(dirPath, dir);
        parent.children.push(dir);
      }
      parent = dir;
      parentPath = dirPath;
    }
    const name = parts[parts.length - 1];
    parent.children.push({ name, path, kind: 'file', children: [] });
  }

  const sortRec = (nodes: CompareTreeNode[]) => {
    nodes.sort((a, b) => {
      if (a.kind !== b.kind) return a.kind === 'directory' ? -1 : 1;
      return a.name.localeCompare(b.name);
    });
    for (const node of nodes) if (node.kind === 'directory') sortRec(node.children);
  };
  sortRec(root.children);
  return root.children;
}

/** Совпадение по имени файла или папки, плюс папки на пути к совпадению. */
export function filterCompareTreeByName(nodes: CompareTreeNode[], query: string): CompareTreeNode[] {
  const q = query.trim().toLowerCase();
  if (!q) return nodes;

  const walk = (list: CompareTreeNode[]): CompareTreeNode[] => {
    const out: CompareTreeNode[] = [];
    for (const node of list) {
      const nameHit = node.name.toLowerCase().includes(q);
      if (node.kind === 'file') {
        if (nameHit) out.push(node);
        continue;
      }
      const children = walk(node.children);
      if (nameHit || children.length) out.push({ ...node, children });
    }
    return out;
  };

  return walk(nodes);
}
