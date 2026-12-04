import type { GitIgnoreMatcher } from '../llm/gitignore';
import type { FsNode } from './workspace';
import { isTreeIgnored } from './visible-tree';

/** Directories shown in the tree, but not walked until the user expands them. */
const SHALLOW_DIRS = new Set(['.git', 'node_modules']);

export function parentDirOf(path: string): string {
  const i = path.lastIndexOf('/');
  return i === -1 ? '' : path.slice(0, i);
}

function sortNodes(items: FsNode[]) {
  items.sort((a, b) => {
    if (a.kind !== b.kind) return a.kind === 'directory' ? -1 : 1;
    return a.name.localeCompare(b.name);
  });
}

/**
 * Replace one directory's direct children with a fresh listing.
 * Directories that were already loaded keep their descendants.
 */
export function mergeListedChildren(
  existing: FsNode[] | undefined,
  listed: { name: string; kind: 'file' | 'directory' }[],
  parentPath: string,
  gitignore: GitIgnoreMatcher,
): FsNode[] {
  const previous = new Map((existing ?? []).map((node) => [node.name, node]));
  const nodes: FsNode[] = [];
  for (const item of listed) {
    const path = parentPath ? `${parentPath}/${item.name}` : item.name;
    const ignored = isTreeIgnored(path, item.kind === 'directory', gitignore);
    const prev = previous.get(item.name);
    if (prev && prev.kind === item.kind) {
      nodes.push({ ...prev, path, ignored });
      continue;
    }
    const node: FsNode = { name: item.name, path, kind: item.kind, ignored };
    if (item.kind === 'directory' && !SHALLOW_DIRS.has(item.name)) node.children = [];
    nodes.push(node);
  }
  sortNodes(nodes);
  return nodes;
}

/** Move a loaded node (and its descendants) onto a new path. */
export function rewriteMovedNode(node: FsNode, toPath: string, gitignore: GitIgnoreMatcher): FsNode {
  const name = toPath.split('/').pop() || node.name;
  const next: FsNode = {
    name,
    path: toPath,
    kind: node.kind,
    ignored: isTreeIgnored(toPath, node.kind === 'directory', gitignore),
  };
  if (node.kind === 'directory' && node.children !== undefined) {
    next.children = node.children.map((child) => rewriteMovedNode(child, `${toPath}/${child.name}`, gitignore));
  }
  return next;
}

/** Swap a node by path. Returns the same array when the path is not loaded. */
export function replaceTreeNode(nodes: FsNode[], path: string, next: FsNode): FsNode[] {
  let changed = false;
  const out = nodes.map((node) => {
    if (node.path === path) {
      changed = true;
      return next;
    }
    if (node.kind === 'directory' && node.children && path.startsWith(`${node.path}/`)) {
      const children = replaceTreeNode(node.children, path, next);
      if (children !== node.children) {
        changed = true;
        return { ...node, children };
      }
    }
    return node;
  });
  return changed ? out : nodes;
}

export function omitTreeChild(nodes: FsNode[], parentPath: string, name: string): FsNode[] {
  if (!parentPath) return nodes.filter((node) => node.name !== name);
  let changed = false;
  const out = nodes.map((node) => {
    if (node.path === parentPath) {
      if (node.children === undefined) return node;
      changed = true;
      return { ...node, children: node.children.filter((child) => child.name !== name) };
    }
    if (node.kind === 'directory' && node.children && parentPath.startsWith(`${node.path}/`)) {
      const children = omitTreeChild(node.children, parentPath, name);
      if (children !== node.children) {
        changed = true;
        return { ...node, children };
      }
    }
    return node;
  });
  return changed ? out : nodes;
}
