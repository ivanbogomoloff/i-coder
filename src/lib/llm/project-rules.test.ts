import { describe, expect, it } from 'vitest';
import { matchGlob } from './glob-match';
import {
  contextMdCandidates,
  loadProjectRulesFromFs,
  parseMdc,
  selectRulesForContext,
  type ProjectRulesIndex,
} from './project-rules';

describe('matchGlob', () => {
  it('matches nested component paths', () => {
    expect(matchGlob('src/components/**/*', 'src/components/Button.tsx')).toBe(true);
    expect(matchGlob('src/components/**/*', 'src/components/ui/Button.tsx')).toBe(true);
    expect(matchGlob('src/components/**/*', 'src/lib/Button.tsx')).toBe(false);
  });

  it('matches a bare extension anywhere', () => {
    expect(matchGlob('*.ts', 'src/foo.ts')).toBe(true);
    expect(matchGlob('*.{ts,tsx}', 'src/Button.tsx')).toBe(true);
  });
});

describe('parseMdc', () => {
  it('reads globs as a string or a list and keeps the body', () => {
    const asString = parseMdc(`---
description: Buttons
globs: src/components/**/*
alwaysApply: false
---

Use the button primitive.
`);
    expect(asString.description).toBe('Buttons');
    expect(asString.globs).toEqual(['src/components/**/*']);
    expect(asString.alwaysApply).toBe(false);
    expect(asString.body).toBe('Use the button primitive.');

    const asList = parseMdc(`---
globs:
  - src/**/*.ts
  - src/**/*.tsx
alwaysApply: true
---

Always.
`);
    expect(asList.globs).toEqual(['src/**/*.ts', 'src/**/*.tsx']);
    expect(asList.alwaysApply).toBe(true);
    expect(asList.body).toBe('Always.');
  });
});

describe('selectRulesForContext', () => {
  const index: ProjectRulesIndex = {
    globals: [{ path: 'AGENTS.md', body: 'global' }],
    mdcRules: [
      {
        path: '.cursor/rules/always.mdc',
        globs: [],
        alwaysApply: true,
        body: 'always',
      },
      {
        path: '.cursor/rules/src.mdc',
        globs: ['src/**/*.ts'],
        alwaysApply: false,
        body: 'src only',
      },
      {
        path: '.cursor/rules/manual.mdc',
        globs: [],
        alwaysApply: false,
        body: 'manual',
      },
    ],
  };

  it('includes globals and alwaysApply without a matching file', () => {
    const selected = selectRulesForContext(index, { activeFile: 'README.md' });
    expect(selected.map((r) => r.path)).toEqual(['AGENTS.md', '.cursor/rules/always.mdc']);
  });

  it('includes a glob rule when a mention matches even if the active file does not', () => {
    const selected = selectRulesForContext(index, {
      activeFile: 'README.md',
      mentionPaths: ['src/foo.ts'],
    });
    expect(selected.map((r) => r.path)).toContain('.cursor/rules/src.mdc');
  });
});

describe('contextMdCandidates', () => {
  it('lists CONTEXT.md from root-most ancestor to the file directory', () => {
    expect(contextMdCandidates(['src/ui/Button.tsx'])).toEqual([
      'src/CONTEXT.md',
      'src/ui/CONTEXT.md',
    ]);
  });
});

describe('loadProjectRulesFromFs', () => {
  it('loads globals in order and .mdc files', async () => {
    const files: Record<string, string> = {
      '.cursorrules': 'old',
      'AGENTS.md': 'agents',
      '.cursor/rules/b.mdc': '---\nalwaysApply: true\n---\n\nB',
      '.cursor/rules/a.mdc': '---\nglobs: "*.md"\n---\n\nA',
    };
    const index = await loadProjectRulesFromFs({
      readFile: async (path) => {
        if (!(path in files)) throw new Error(path);
        return files[path];
      },
      listChildNames: async (rel) => {
        if (rel !== '.cursor/rules') throw new Error(rel);
        return [
          { name: 'b.mdc', kind: 'file' },
          { name: 'a.mdc', kind: 'file' },
        ];
      },
    });
    expect(index.globals.map((g) => g.path)).toEqual(['.cursorrules', 'AGENTS.md']);
    expect(index.mdcRules.map((r) => r.path)).toEqual([
      '.cursor/rules/a.mdc',
      '.cursor/rules/b.mdc',
    ]);
  });
});
