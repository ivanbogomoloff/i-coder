import type { ChatMode } from '../types';

/** Directories the start-of-run scan does not open. */
const SKIP_DIRS = new Set([
  '.git',
  'node_modules',
  'vendor',
  'dist',
  'build',
  'target',
  '.venv',
  '__pycache__',
]);

const PATH_TOOLS = new Set([
  'create_file',
  'edit_file',
  'write_file',
  'apply_patch',
  'read_file',
  'rename_file',
  'list_directory',
]);

type HintStyle = 'files' | 'shell';

type HintRule = {
  test: (name: string) => boolean;
  /** Always included. No shell commands. */
  file: string;
  /** Added only when the active mode can run a shell. */
  shell?: string;
};

const RULES: HintRule[] = [
  {
    test: (name) => name === 'go.mod' || name === 'go.sum' || name.endsWith('.go'),
    file: 'Go: do not create or edit go.sum by hand.',
    shell: 'Generate it with `go mod tidy`. Before Docker, check the build with `go build ./...`.',
  },
  {
    test: (name) =>
      name === 'package.json' ||
      name === 'package-lock.json' ||
      name === 'yarn.lock' ||
      name === 'pnpm-lock.yaml' ||
      name === 'bun.lock' ||
      name === 'bun.lockb',
    file: 'Node: do not create or edit package-lock.json, yarn.lock, pnpm-lock.yaml, or bun.lock by hand.',
    shell:
      'Do not run `npm ci` when no lockfile exists; use `npm install`. Before Docker, check the build with `npm run build` or `tsc --noEmit`.',
  },
  {
    test: (name) => name === 'composer.json' || name === 'composer.lock',
    file: 'PHP: do not create or edit composer.lock by hand.',
    shell: 'Update it with `composer install` or `composer update`.',
  },
  {
    test: (name) => name === 'cargo.toml' || name === 'cargo.lock',
    file: 'Rust: do not create or edit Cargo.lock by hand.',
    shell: 'Update it with `cargo check` or `cargo build`.',
  },
  {
    test: (name) =>
      name === 'pyproject.toml' ||
      name === 'poetry.lock' ||
      name === 'uv.lock' ||
      name === 'pipfile' ||
      name === 'pipfile.lock' ||
      name === 'requirements.txt',
    file: 'Python: do not create or edit poetry.lock, uv.lock, or Pipfile.lock by hand.',
    shell: 'Generate the lockfile with poetry, uv, or pipenv.',
  },
  {
    test: (name) =>
      name === 'build.gradle' ||
      name === 'build.gradle.kts' ||
      name === 'settings.gradle' ||
      name === 'settings.gradle.kts' ||
      name === 'gradle.lockfile' ||
      name === 'pom.xml',
    file: 'Java/Kotlin: do not edit gradle.lockfile or generated Gradle wrapper artifacts by hand.',
    shell: 'Check the build with `./gradlew` or `mvn`.',
  },
  {
    test: (name) => name === 'gemfile' || name === 'gemfile.lock',
    file: 'Ruby: do not create or edit Gemfile.lock by hand.',
    shell: 'Update it with `bundle install`.',
  },
  {
    test: (name) => name.endsWith('.csproj') || name.endsWith('.sln') || name === 'packages.lock.json',
    file: '.NET: do not edit packages.lock.json by hand.',
    shell: 'Restore and build with `dotnet restore` and `dotnet build`.',
  },
  {
    test: (name) =>
      name === 'dockerfile' ||
      name.startsWith('dockerfile.') ||
      name.endsWith('.dockerfile') ||
      /^docker-compose.*\.(yml|yaml)$/.test(name) ||
      /^compose.*\.(yml|yaml)$/.test(name),
    file: 'Docker: keep Dockerfile COPY lines aligned with lockfiles that actually exist. Do not invent a lockfile for COPY.',
    shell:
      'Run the local build before `docker compose up`. If a port is already allocated or the address is in use, find the holder with `docker ps` and `lsof` or `ss`. Do not repeat `down` and `up` blindly.',
  },
];

function baseName(path: string): string {
  const norm = path.replace(/\\/g, '/').replace(/\/+$/, '');
  const name = norm.split('/').pop() ?? norm;
  return name.toLowerCase();
}

export function stackHintStyle(
  mode: ChatMode,
  activeMode: ChatMode,
  terminalAvailable: boolean,
): HintStyle {
  if (!terminalAvailable) return 'files';
  const effective = mode === 'general' ? activeMode : mode;
  if (effective === 'terminal' || effective === 'general') return 'shell';
  return 'files';
}

/** Compact block for the outgoing request. Empty when no ecosystem matches. */
export function buildStackHintsBlock(paths: Iterable<string>, style: HintStyle): string {
  const names = [...paths].map(baseName).filter(Boolean);
  if (!names.length) return '';
  const lines: string[] = [];
  for (const rule of RULES) {
    if (!names.some(rule.test)) continue;
    const text = style === 'shell' && rule.shell ? `${rule.file} ${rule.shell}` : rule.file;
    lines.push(`- ${text}`);
  }
  if (!lines.length) return '';
  return `<stack_hints>\n${lines.join('\n')}\n</stack_hints>`;
}

type TreeNode = { path?: string; children?: TreeNode[] };

function addTree(paths: Set<string>, nodes: TreeNode[] | undefined) {
  if (!nodes) return;
  for (const node of nodes) {
    if (node.path) paths.add(node.path);
    if (node.children?.length) addTree(paths, node.children);
  }
}

type NameEntry = { name: string; kind: 'file' | 'directory' };

/**
 * Root and depth-1 names, plus whatever the file tree has already loaded.
 * Skips dependency and build directories.
 */
export async function scanProjectPaths(
  fs: { listChildNames?: (relPath?: string) => Promise<NameEntry[]> },
  tree: TreeNode[],
): Promise<Set<string>> {
  const paths = new Set<string>();
  addTree(paths, tree);
  if (typeof fs.listChildNames !== 'function') return paths;
  let root: NameEntry[] = [];
  try {
    root = await fs.listChildNames('');
  } catch {
    return paths;
  }
  for (const entry of root) {
    if (!entry?.name || entry.name === '.' || entry.name === '..') continue;
    paths.add(entry.name);
    if (entry.kind !== 'directory' || SKIP_DIRS.has(entry.name)) continue;
    try {
      const children = await fs.listChildNames(entry.name);
      for (const child of children) {
        if (!child?.name || child.name === '.' || child.name === '..') continue;
        paths.add(`${entry.name}/${child.name}`);
      }
    } catch {
      // Unreadable directory: the tree may still have the names.
    }
  }
  return paths;
}

/** Remember paths the model just created, edited, read, renamed, or listed. */
export function noteToolPaths(
  paths: Set<string>,
  results: { toolName: string; path?: string; content: string }[],
) {
  for (const result of results) {
    if (!PATH_TOOLS.has(result.toolName)) continue;
    if (result.toolName === 'rename_file' && result.path) {
      for (const part of result.path.split('→')) {
        const path = part.trim();
        if (path) paths.add(path);
      }
      continue;
    }
    if (result.toolName === 'list_directory') {
      if (result.path && result.path !== '.') paths.add(result.path);
      const base = (result.path ?? '').replace(/\\/g, '/').replace(/^\.\/?$/, '').replace(/\/+$/, '');
      for (const match of result.content.matchAll(/"path"\s*:\s*"([^"]+)"/g)) {
        if (match[1]) paths.add(match[1]);
      }
      for (const match of result.content.matchAll(/"name"\s*:\s*"([^"]+)"/g)) {
        const name = match[1];
        if (!name) continue;
        paths.add(base ? `${base}/${name}` : name);
      }
      continue;
    }
    if (result.path) paths.add(result.path);
  }
}

type TextMessage = { role: string; content: unknown };

/** Glue hints onto the outgoing copy. History is not modified. */
export function attachStackHints<T extends TextMessage>(messages: T[], block: string): T[] {
  if (!block) return messages;
  const last = messages.at(-1);
  if (last && last.role === 'user' && typeof last.content === 'string') {
    if (last.content.includes('<stack_hints>')) return messages;
    return [...messages.slice(0, -1), { ...last, content: `${last.content}\n\n${block}` }];
  }
  return [...messages, { role: 'user', content: block } as T];
}

/** Drop hints that were merged into an outgoing copy before that copy is stored. */
export function stripStackHints<T extends TextMessage>(messages: T[]): T[] {
  const last = messages.at(-1);
  if (!last || last.role !== 'user' || typeof last.content !== 'string') return messages;
  if (last.content.startsWith('<stack_hints>')) return messages.slice(0, -1);
  const idx = last.content.lastIndexOf('\n\n<stack_hints>');
  if (idx < 0) return messages;
  return [...messages.slice(0, -1), { ...last, content: last.content.slice(0, idx) }];
}
