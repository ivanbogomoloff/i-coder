import { describe, expect, it } from 'vitest';
import {
  appendSkillInstructions,
  CREATE_SKILL_PROMPT,
  createSkillPrompt,
  filterSkills,
  mergeSkillRecords,
  scanProjectRoot,
  type SkillRecord,
} from './catalog';
import { DEFAULT_SKILL_FOLDERS, normalizeSkillFolders, parseSkillFolders } from './folders';

function skill(partial: Partial<SkillRecord> & Pick<SkillRecord, 'name' | 'source'>): SkillRecord {
  return {
    id: `${partial.source}:${partial.name}`,
    description: partial.description ?? '',
    root: partial.root ?? 'root',
    filePath: partial.filePath ?? 'SKILL.md',
    body: partial.body ?? 'body',
    ...partial,
  };
}

describe('skill folders', () => {
  it('keeps project paths and home paths, and drops parent traversal', () => {
    const parsed = parseSkillFolders('.agents/skills/\n~/.agents/skills/\n../secret\n~/../.ssh');
    expect(parsed.roots.map((root) => root.raw)).toEqual(['.agents/skills', '~/.agents/skills']);
    expect(parsed.rejected).toEqual(['../secret', '~/../.ssh']);
  });

  it('parses the multi-tool default into project then personal roots', () => {
    const parsed = parseSkillFolders(DEFAULT_SKILL_FOLDERS);
    expect(parsed.rejected).toEqual([]);
    expect(parsed.roots.map((root) => root.raw)).toEqual([
      '.agents/skills',
      '.cursor/skills',
      '.claude/skills',
      '.codex/skills',
      '.github/skills',
      '.gemini/skills',
      '.opencode/skills',
      '~/.agents/skills',
      '~/.cursor/skills',
      '~/.claude/skills',
      '~/.codex/skills',
      '~/.copilot/skills',
      '~/.gemini/skills',
      '~/.config/opencode/skills',
    ]);
  });

  it('migrates the legacy two-folder default to the multi-tool list', () => {
    expect(normalizeSkillFolders('.agents/skills/\n~/.agents/skills/')).toBe(DEFAULT_SKILL_FOLDERS);
    expect(normalizeSkillFolders('.agents/skills\n~/.agents/skills')).toBe(DEFAULT_SKILL_FOLDERS);
  });

  it('leaves a custom folder list unchanged', () => {
    const custom = '.agents/skills/\n.cursor/skills/';
    expect(normalizeSkillFolders(custom)).toBe('.agents/skills/\n.cursor/skills/');
  });
});

describe('skill catalog', () => {
  it('asks for project skills before creating files', () => {
    expect(CREATE_SKILL_PROMPT).toContain('.agents/skills/<name>/SKILL.md');
    expect(CREATE_SKILL_PROMPT).toContain('name:');
    expect(CREATE_SKILL_PROMPT).toContain('description:');
    expect(CREATE_SKILL_PROMPT).toContain('Before you create any files');
  });

  it('uses a Russian prompt when the model replies in Russian', () => {
    const prompt = createSkillPrompt(true);
    expect(prompt).toContain('.agents/skills/<name>/SKILL.md');
    expect(prompt).toContain('name:');
    expect(prompt).toContain('description:');
    expect(prompt).toContain('Прежде чем создавать файлы');
    expect(createSkillPrompt(false)).toBe(CREATE_SKILL_PROMPT);
  });

  it('lets a project skill replace a personal skill with the same name', () => {
    const merged = mergeSkillRecords(
      [skill({ name: 'Review', source: 'project', body: 'project' })],
      [skill({ name: 'Review', source: 'personal', body: 'personal' }), skill({ name: 'Own', source: 'personal' })],
    );
    expect(merged.map((item) => `${item.source}:${item.name}:${item.body}`)).toEqual([
      'personal:Own:body',
      'project:Review:project',
    ]);
  });

  it('filters by name and description', () => {
    const skills = [
      skill({ name: 'Review', source: 'project', description: 'diff' }),
      skill({ name: 'Tests', source: 'project', description: 'запуск' }),
    ];
    expect(filterSkills(skills, 'ЗАП').map((item) => item.name)).toEqual(['Tests']);
    expect(filterSkills(skills, '   ')).toHaveLength(2);
  });

  it('adds a pinned skill once and leaves an already inserted skill', () => {
    const review = skill({ name: 'Review', source: 'project', id: 'project:review', body: 'Смотри diff' });
    const once = appendSkillInstructions('проверь', [review]);
    expect(once).toContain('<skill id="project:review"');
    expect(once.endsWith('проверь')).toBe(true);
    expect(appendSkillInstructions(once, [review])).toBe(once);
  });

  it('reads SKILL.md under the configured project folder and ignores parent names', async () => {
    const files = new Map<string, string>([
      ['.agents/skills/review/SKILL.md', '---\nname: Review\ndescription: diff\n---\nСмотри'],
      ['.agents/skills/../outside/SKILL.md', 'secret'],
    ]);
    const tree = new Map<string, { name: string; kind: 'file' | 'directory' }[]>([
      ['.agents/skills', [{ name: 'review', kind: 'directory' }, { name: '..', kind: 'directory' }]],
      ['.agents/skills/review', [{ name: 'SKILL.md', kind: 'file' }]],
    ]);
    const scanned = await scanProjectRoot(
      {
        listChildNames: async (path = '') => tree.get(path) ?? [],
        readFile: async (path) => {
          const text = files.get(path);
          if (text == null) throw new Error('missing');
          return text;
        },
      },
      '.agents/skills',
    );
    expect(scanned.skills.map((item) => item.name)).toEqual(['Review']);
    expect(scanned.skills[0]?.body).toBe('Смотри');
    expect(JSON.stringify(scanned)).not.toContain('secret');
  });
});
