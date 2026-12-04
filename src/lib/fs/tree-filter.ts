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

/** Keep nodes whose name contains `query`, plus directories that lead to such nodes. */
export function filterTreeByName(nodes: FsNode[], query: string): FsNode[] {
  const q = query.trim().toLowerCase();
  if (!q) return nodes;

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
