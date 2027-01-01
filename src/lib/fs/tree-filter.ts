import { matchGlob } from '../llm/glob-match';
import type { FsNode } from './workspace';

function insertPath(nodes: FsNode[], path: string): FsNode[] {
  const parts = path.split('/').filter(Boolean);
  if (!parts.length) return nodes;
  const next = nodes.map((n) => ({ ...n }));
  let list = next;
  let acc = '';
  for (let i = 0; i < parts.length; i++) {
    const name = parts[i];
    acc = acc ? `${acc}/${name}` : name;
    const last = i === parts.length - 1;
    const index = list.findIndex((n) => n.name === name);
    let node = index >= 0 ? list[index] : undefined;
    if (!node) {
      node = {
        name,
        path: acc,
        kind: last ? 'file' : 'directory',
        children: last ? undefined : [],
      };
      list.push(node);
    } else if (!last) {
      node = {
        ...node,
        children: node.children ? [...node.children] : [],
      };
      list[index] = node;
    }
    if (!last && node.children) list = node.children;
  }
  const sort = (items: FsNode[]) => {
    items.sort((a, b) => {
      if (a.kind !== b.kind) return a.kind === 'directory' ? -1 : 1;
      return a.name.localeCompare(b.name);
    });
    for (const item of items) {
      if (item.children) sort(item.children);
    }
  };
  sort(next);
  return next;
}

/** Keep files in `paths` and the directories that contain them. Missing paths are added. */
export function filterTreeByPaths(nodes: FsNode[], paths: Set<string>): FsNode[] {
  const present = new Set<string>();

  const walk = (list: FsNode[]): FsNode[] => {
    const out: FsNode[] = [];
    for (const node of list) {
      if (node.kind === 'file') {
        if (paths.has(node.path)) {
          present.add(node.path);
          out.push(node);
        }
        continue;
      }
      const children = node.children ? walk(node.children) : [];
      if (paths.has(node.path) || children.length) {
        if (paths.has(node.path)) present.add(node.path);
        out.push({ ...node, children });
      }
    }
    return out;
  };

  let filtered = walk(nodes);
  for (const path of paths) {
    if (!present.has(path)) filtered = insertPath(filtered, path);
  }
  return filtered;
}

function looksLikeGlob(query: string): boolean {
  return /[*?[{\]]/.test(query);
}

function matchTreeGlob(pattern: string, path: string): boolean {
  if (matchGlob(pattern, path)) return true;
  if (pattern.includes('/') && !pattern.startsWith('**/')) {
    return matchGlob(`**/${pattern}`, path);
  }
  return false;
}

function pathEqualsOrSuffix(path: string, query: string): boolean {
  return path === query || path.endsWith(`/${query}`);
}

/** Keep nodes whose path matches `pattern`, plus directories that lead to such nodes. */
function filterTreeByGlob(nodes: FsNode[], pattern: string): FsNode[] {
  const pat = pattern.toLowerCase();
  const walk = (list: FsNode[]): FsNode[] => {
    const out: FsNode[] = [];
    for (const node of list) {
      const hit = matchTreeGlob(pat, node.path.toLowerCase());
      if (node.kind === 'file') {
        if (hit) out.push(node);
        continue;
      }
      const children = node.children ? walk(node.children) : undefined;
      if (hit || children?.length) {
        out.push(children ? { ...node, children } : node);
      }
    }
    return out;
  };
  return walk(nodes);
}

function filterTreeByPathSubstring(nodes: FsNode[], query: string): FsNode[] {
  const walk = (list: FsNode[]): FsNode[] => {
    const out: FsNode[] = [];
    for (const node of list) {
      const hit = node.path.toLowerCase().includes(query);
      if (node.kind === 'file') {
        if (hit) out.push(node);
        continue;
      }
      const children = node.children ? walk(node.children) : undefined;
      if (hit || children?.length) {
        out.push(children ? { ...node, children } : node);
      }
    }
    return out;
  };
  return walk(nodes);
}

/**
 * Keep nodes whose name contains `query`, plus directories that lead to such nodes.
 * A trailing slash switches to folder-only mode: match directory names, or path
 * suffixes when the query itself contains `/`, and keep the whole loaded subtree
 * of a matched directory. Unmatched parents stay only as a path.
 * A query with glob characters matches node paths instead of names; a slash glob
 * also matches as a path suffix. A non-glob query with `/` matches path substrings.
 */
export function filterTreeByName(nodes: FsNode[], query: string): FsNode[] {
  const trimmed = query.trim();
  if (!trimmed) return nodes;
  if (looksLikeGlob(trimmed)) return filterTreeByGlob(nodes, trimmed);

  const folderOnly = trimmed.endsWith('/');
  const q = (folderOnly ? trimmed.slice(0, -1) : trimmed).trim().toLowerCase();
  if (!q) return nodes;

  if (!folderOnly) {
    if (q.includes('/')) return filterTreeByPathSubstring(nodes, q);
    const walk = (list: FsNode[]): FsNode[] => {
      const out: FsNode[] = [];
      for (const node of list) {
        const nameHit = node.name.toLowerCase().includes(q);
        if (node.kind === 'file') {
          if (nameHit) out.push(node);
          continue;
        }
        const children = node.children ? walk(node.children) : undefined;
        if (nameHit || children?.length) {
          out.push(children ? { ...node, children } : node);
        }
      }
      return out;
    };
    return walk(nodes);
  }

  const pathQuery = q.includes('/');
  const walkFolders = (list: FsNode[]): FsNode[] => {
    const out: FsNode[] = [];
    for (const node of list) {
      if (node.kind !== 'directory') continue;
      const hit = pathQuery
        ? pathEqualsOrSuffix(node.path.toLowerCase(), q)
        : node.name.toLowerCase().includes(q);
      if (hit) {
        out.push(node);
        continue;
      }
      const children = node.children ? walkFolders(node.children) : undefined;
      if (children?.length) out.push({ ...node, children });
    }
    return out;
  };

  return walkFolders(nodes);
}
