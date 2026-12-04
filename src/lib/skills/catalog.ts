import { get } from 'svelte/store';
import { intlLocale, locale, tr } from '../i18n';
import { getWorkspace } from '../fs/store';
import { isDesktop } from '../platform/detect';
import { skillFolders } from '../stores/app';
import {
  readSessionConflictResolve,
  readSessionDbClient,
  readSessionHttpClient,
  readSessionPinnedSkills,
} from '../stores/chat-sessions';
import { parseSkillFolders } from './folders';
import { parseSkillMarkdown } from './parser';
import { scanPersonalRoots } from './personal';

export type SkillSource = 'project' | 'personal';

export type SkillRecord = {
  id: string;
  name: string;
  description: string;
  source: SkillSource;
  root: string;
  filePath: string;
  body: string;
  error?: string;
};

export type SkillScan = {
  skills: SkillRecord[];
  issues: string[];
};

type SkillDir = {
  listChildNames(relPath?: string): Promise<{ name: string; kind: 'file' | 'directory' }[]>;
  readFile(relPath: string): Promise<string>;
};

const SKIP_DIRS = new Set(['node_modules', '.git', 'dist', 'build', 'target', 'vendor']);
const MAX_FILES = 200;
const MAX_DEPTH = 5;

export function skillId(source: SkillSource, root: string, name: string): string {
  return `${source}:${root}:${name}`.replace(/[^A-Za-z0-9_.:/-]/g, '-');
}

export function skillInstruction(skill: Pick<SkillRecord, 'id' | 'name' | 'body'>): string {
  return `<skill id="${skill.id}" name="${skill.name}">\n${skill.body.trim()}\n</skill>`;
}

/** Draft inserted by «Создать скилл». The user sends it; the catalog does not. */
export const CREATE_SKILL_PROMPT = `Create one or more project skills in .agents/skills/<name>/SKILL.md.

Each skill is a directory. Its SKILL.md must start with YAML frontmatter:
---
name: SkillName
description: One sentence that says when to use this skill.
---
Write the skill instructions after the frontmatter.

Before you create any files, ask which skills are needed and what each one should do. Do not invent skills on your own.`;

const CREATE_SKILL_PROMPT_RU = `Создай один или несколько скиллов проекта в .agents/skills/<name>/SKILL.md.

Каждый скилл — это каталог. Файл SKILL.md должен начинаться с YAML-frontmatter:
---
name: SkillName
description: Одно предложение о том, когда использовать этот скилл.
---
Инструкции скилла напиши после frontmatter.

Прежде чем создавать файлы, спроси, какие скиллы нужны и что должен делать каждый. Не придумывай скиллы сам.`;

export function createSkillPrompt(ru: boolean): string {
  return ru ? CREATE_SKILL_PROMPT_RU : CREATE_SKILL_PROMPT;
}

export function filterSkills(skills: SkillRecord[], query: string): SkillRecord[] {
  const needle = query.trim().toLowerCase();
  if (!needle) return skills;
  return skills.filter(
    (skill) =>
      skill.name.toLowerCase().includes(needle) || skill.description.toLowerCase().includes(needle),
  );
}

/** Project skills replace personal skills with the same name. */
export function mergeSkillRecords(project: SkillRecord[], personal: SkillRecord[]): SkillRecord[] {
  const projectNames = new Set(project.map((skill) => skill.name.toLowerCase()));
  const keptPersonal = personal.filter((skill) => !projectNames.has(skill.name.toLowerCase()));
  return [...project, ...keptPersonal].sort((a, b) =>
    a.name.localeCompare(b.name, intlLocale(get(locale))),
  );
}

export function appendSkillInstructions(text: string, skills: SkillRecord[]): string {
  const missing = skills.filter((skill) => !skill.error && !text.includes(`<skill id="${skill.id}"`));
  if (!missing.length) return text;
  const block = missing.map(skillInstruction).join('\n\n');
  return text.trim() ? `${block}\n\n${text}` : block;
}

function fallbackName(filePath: string): string {
  const parts = filePath.split('/').filter(Boolean);
  parts.pop();
  return parts[parts.length - 1] || 'skill';
}

function recordFromText(
  source: SkillSource,
  root: string,
  filePath: string,
  text: string,
): SkillRecord {
  const parsed = parseSkillMarkdown(text, fallbackName(filePath));
  return {
    id: skillId(source, root, parsed.name),
    name: parsed.name,
    description: parsed.description,
    source,
    root,
    filePath,
    body: parsed.body,
    ...(parsed.error ? { error: parsed.error } : {}),
  };
}

export async function scanProjectRoot(fs: SkillDir, root: string): Promise<{ skills: SkillRecord[]; issues: string[] }> {
  const found: { path: string }[] = [];
  const issues: string[] = [];

  const walk = async (dir: string, depth: number) => {
    if (depth > MAX_DEPTH || found.length >= MAX_FILES) return;
    let children: { name: string; kind: 'file' | 'directory' }[];
    try {
      children = await fs.listChildNames(dir);
    } catch {
      if (depth === 0) issues.push(tr('chat.skills.folderMissing', { root }));
      return;
    }
    for (const child of children) {
      if (!child.name || child.name === '.' || child.name === '..' || child.name.includes('..')) continue;
      const path = dir ? `${dir}/${child.name}` : child.name;
      if (child.kind === 'directory') {
        if (!SKIP_DIRS.has(child.name)) await walk(path, depth + 1);
        continue;
      }
      if (child.name === 'SKILL.md' && found.length < MAX_FILES) found.push({ path });
    }
  };

  await walk(root, 0);
  const skills: SkillRecord[] = [];
  for (const file of found) {
    try {
      const text = await fs.readFile(file.path);
      skills.push(recordFromText('project', root, file.path, text));
    } catch (error) {
      issues.push(`${file.path}: ${error instanceof Error ? error.message : tr('chat.skills.readFailed')}`);
    }
  }
  return { skills, issues };
}

let lastScan: SkillScan | null = null;

export async function scanSkills(): Promise<SkillScan> {
  const { roots, rejected } = parseSkillFolders(get(skillFolders));
  const issues = rejected.map((path) => tr('chat.skills.unsafePath', { path }));
  const projectSkills: SkillRecord[] = [];
  const personalSkills: SkillRecord[] = [];
  const fs = getWorkspace();
  for (const root of roots) {
    if (root.source === 'project') {
      if (!fs) {
        issues.push(tr('chat.skills.openProject', { path: root.raw }));
        continue;
      }
      const scanned = await scanProjectRoot(fs, root.raw);
      projectSkills.push(...scanned.skills);
      issues.push(...scanned.issues);
      continue;
    }
    if (!isDesktop()) {
      issues.push(tr('chat.skills.desktopOnly', { path: root.raw }));
    }
  }
  const personalRoots = roots.filter((root) => root.source === 'personal').map((root) => root.raw);
  if (personalRoots.length && isDesktop()) {
    try {
      const scanned = await scanPersonalRoots(personalRoots);
      for (const file of scanned.files) {
        personalSkills.push(recordFromText('personal', file.root, file.relative, file.text));
      }
      issues.push(...scanned.issues);
    } catch (error) {
      issues.push(error instanceof Error ? error.message : tr('chat.skills.personalReadFailed'));
    }
  }
  const result = { skills: mergeSkillRecords(projectSkills, personalSkills), issues };
  lastScan = result;
  return result;
}

export async function messageWithPinnedSkills(sessionId: string, text: string): Promise<string> {
  if (
    readSessionConflictResolve(sessionId) ||
    readSessionHttpClient(sessionId) ||
    readSessionDbClient(sessionId)
  ) {
    return text;
  }
  const ids = readSessionPinnedSkills(sessionId);
  if (!ids.length) return text;
  try {
    const cached = lastScan?.skills.filter((skill) => ids.includes(skill.id)) ?? [];
    const skills = cached.length === ids.length ? cached : (await scanSkills()).skills.filter((skill) => ids.includes(skill.id));
    return appendSkillInstructions(text, skills);
  } catch {
    return text;
  }
}
