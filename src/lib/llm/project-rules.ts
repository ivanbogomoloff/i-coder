import { matchGlob } from './glob-match';

/** Global instruction files. Later entries are appended after earlier ones. */
export const GLOBAL_INSTRUCTION_FILES = [
  '.cursorrules',
  '.github/copilot-instructions.md',
  'CLAUDE.md',
  'AGENTS.md',
] as const;

export type InstructionBlock = {
  path: string;
  body: string;
};

export type MdcRule = {
  path: string;
  description?: string;
  globs: string[];
  alwaysApply: boolean;
  body: string;
};

export type ProjectRulesIndex = {
  globals: InstructionBlock[];
  mdcRules: MdcRule[];
};

export type RulesFs = {
  readFile: (path: string) => Promise<string>;
  listChildNames: (relPath: string) => Promise<{ name: string; kind: 'file' | 'directory' }[]>;
};

export function emptyProjectRules(): ProjectRulesIndex {
  return { globals: [], mdcRules: [] };
}

function unquote(value: string): string {
  const v = value.trim();
  if ((v.startsWith('"') && v.endsWith('"')) || (v.startsWith("'") && v.endsWith("'"))) {
    return v.slice(1, -1);
  }
  return v;
}

function splitList(value: string): string[] {
  return value
    .split(',')
    .map((s) => unquote(s))
    .filter(Boolean);
}

export type ParsedMdc = {
  description?: string;
  globs: string[];
  alwaysApply: boolean;
  body: string;
};

/** Parse a Cursor `.mdc` file (YAML-ish frontmatter + markdown body). */
export function parseMdc(text: string): ParsedMdc {
  const trimmed = text.replace(/^\uFEFF/, '');
  if (!trimmed.startsWith('---')) {
    return { globs: [], alwaysApply: false, body: trimmed.trim() };
  }
  const end = trimmed.indexOf('\n---', 3);
  if (end < 0) return { globs: [], alwaysApply: false, body: trimmed.trim() };
  const fm = trimmed.slice(3, end).replace(/^\r?\n/, '');
  const body = trimmed.slice(end + 4).replace(/^\r?\n/, '').trim();
  return { ...parseFrontmatter(fm), body };
}

function parseFrontmatter(fm: string): Omit<ParsedMdc, 'body'> {
  let description: string | undefined;
  let alwaysApply = false;
  const globs: string[] = [];
  let inGlobsArray = false;

  for (const raw of fm.split(/\r?\n/)) {
    const line = raw.trim();
    if (!line || line.startsWith('#')) continue;
    if (inGlobsArray) {
      if (line.startsWith('- ')) {
        globs.push(unquote(line.slice(2)));
        continue;
      }
      inGlobsArray = false;
    }
    const m = line.match(/^([A-Za-z0-9_]+)\s*:\s*(.*)$/);
    if (!m) continue;
    const key = m[1];
    const val = m[2].trim();
    if (key === 'description') description = unquote(val);
    else if (key === 'alwaysApply') alwaysApply = val === 'true' || val === 'yes';
    else if (key === 'globs') {
      if (!val || val === '|' || val === '>') {
        inGlobsArray = true;
        continue;
      }
      if (val.startsWith('[')) {
        const inner = val.replace(/^\[/, '').replace(/\]$/, '');
        globs.push(...splitList(inner));
      } else {
        globs.push(...splitList(unquote(val)));
      }
    }
  }

  return { description, globs: globs.filter(Boolean), alwaysApply };
}

export async function loadProjectRulesFromFs(fs: RulesFs): Promise<ProjectRulesIndex> {
  const globals: InstructionBlock[] = [];
  for (const path of GLOBAL_INSTRUCTION_FILES) {
    try {
      const body = (await fs.readFile(path)).trim();
      if (body) globals.push({ path, body });
    } catch {
      /* missing */
    }
  }

  const mdcRules: MdcRule[] = [];
  try {
    const children = await fs.listChildNames('.cursor/rules');
    const files = children
      .filter((c) => c.kind === 'file' && c.name.endsWith('.mdc'))
      .sort((a, b) => a.name.localeCompare(b.name));
    for (const f of files) {
      const path = `.cursor/rules/${f.name}`;
      try {
        const parsed = parseMdc(await fs.readFile(path));
        mdcRules.push({
          path,
          description: parsed.description,
          globs: parsed.globs,
          alwaysApply: parsed.alwaysApply,
          body: parsed.body,
        });
      } catch {
        /* unreadable */
      }
    }
  } catch {
    /* no .cursor/rules */
  }

  return { globals, mdcRules };
}

/**
 * Globals, then alwaysApply rules, then glob rules that match the active file
 * or an @mention path.
 */
export function selectRulesForContext(
  index: ProjectRulesIndex,
  opts: { activeFile?: string | null; mentionPaths?: string[] },
): InstructionBlock[] {
  const triggers = [opts.activeFile, ...(opts.mentionPaths ?? [])].filter(
    (p): p is string => !!p,
  );
  const out: InstructionBlock[] = index.globals.map((g) => ({ path: g.path, body: g.body }));
  const matched: MdcRule[] = [];
  for (const rule of index.mdcRules) {
    if (rule.alwaysApply) {
      out.push({ path: rule.path, body: rule.body });
      continue;
    }
    if (!rule.globs.length) continue;
    if (triggers.some((p) => rule.globs.some((g) => matchGlob(g, p)))) matched.push(rule);
  }
  for (const rule of matched) out.push({ path: rule.path, body: rule.body });
  return out;
}

/**
 * `CONTEXT.md` files on ancestor directories of the given paths (subfolders only,
 * root-to-leaf, de-duplicated).
 */
export function contextMdCandidates(paths: (string | null | undefined)[]): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  const add = (p: string) => {
    if (seen.has(p)) return;
    seen.add(p);
    out.push(p);
  };
  for (const raw of paths) {
    if (!raw) continue;
    const parts = raw.replace(/^\/+/, '').replace(/\/+$/, '').split('/').filter(Boolean);
    if (parts.length < 2) continue;
    let acc = '';
    for (let i = 0; i < parts.length - 1; i++) {
      acc = acc ? `${acc}/${parts[i]}` : parts[i];
      add(`${acc}/CONTEXT.md`);
    }
  }
  return out;
}

export async function loadContextMdBlocks(
  fs: { readFile: (path: string) => Promise<string> },
  paths: (string | null | undefined)[],
): Promise<InstructionBlock[]> {
  const blocks: InstructionBlock[] = [];
  for (const path of contextMdCandidates(paths)) {
    try {
      const body = (await fs.readFile(path)).trim();
      if (!body) continue;
      blocks.push({ path, body });
    } catch {
      /* missing */
    }
  }
  return blocks;
}

/** Paths whose on-disk change should reload the rules index. */
export function isProjectRuleSourcePath(path: string): boolean {
  if ((GLOBAL_INSTRUCTION_FILES as readonly string[]).includes(path)) return true;
  if (path.startsWith('.cursor/rules/') && path.endsWith('.mdc')) return true;
  return path === 'CONTEXT.md' || path.endsWith('/CONTEXT.md');
}
