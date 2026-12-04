import { isGeneratedPath } from '../llm/context-filter';
import { pathHasAlwaysSkip, pathHasHardcodedSkip, type GitIgnoreMatcher } from '../llm/gitignore';
import type { FsNode, ProjectFs } from './workspace';

/** Directories shown in the tree, but not walked until the user expands them. */
const SHALLOW_DIRS = new Set(['.git', 'node_modules']);

export function isTreeIgnored(path: string, isDirectory: boolean, gitignore: GitIgnoreMatcher): boolean {
  if (pathHasAlwaysSkip(path) || pathHasHardcodedSkip(path) || isGeneratedPath(path)) return true;
  return gitignore.ignores(path, isDirectory);
}

function sortNodes(items: FsNode[]) {
  items.sort((a, b) => {
    if (a.kind !== b.kind) return a.kind === 'directory' ? -1 : 1;
    return a.name.localeCompare(b.name);
  });
}

/** List a directory; unreadable / locked folders (EACCES → NoModificationAllowedError) become []. */
export async function listTreeChildNames(
  fs: ProjectFs,
  relPath = '',
): Promise<{ name: string; kind: 'file' | 'directory' }[]> {
  try {
    return await fs.listChildNames(relPath);
  } catch (err) {
    console.warn(`[fs] cannot list «${relPath || '.'}»`, err);
    return [];
  }
}

/** Full project tree for the file panel. Does not apply the agent/search ignore filter. */
export async function walkVisibleTree(
  fs: ProjectFs,
  gitignore: GitIgnoreMatcher,
  maxDepth = 12,
  relPath = '',
  depth = 0,
): Promise<FsNode[]> {
  if (depth >= maxDepth) return [];
  const names = await listTreeChildNames(fs, relPath);
  const nodes: FsNode[] = [];
  for (const item of names) {
    const path = relPath ? `${relPath}/${item.name}` : item.name;
    const node: FsNode = {
      name: item.name,
      path,
      kind: item.kind,
      ignored: isTreeIgnored(path, item.kind === 'directory', gitignore),
    };
    if (item.kind === 'directory' && !SHALLOW_DIRS.has(item.name) && depth + 1 < maxDepth) {
      node.children = await walkVisibleTree(fs, gitignore, maxDepth, path, depth + 1);
    }
    nodes.push(node);
  }
  sortNodes(nodes);
  return nodes;
}
