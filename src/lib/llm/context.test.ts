import { describe, expect, it } from 'vitest';
import type { FsNode } from '../fs/workspace';
import {
  attachPlanOverlayToLastUser,
  buildContextSnapshotText,
  buildImmutableSystemPrompt,
  buildPlanModeMessage,
  buildSystemPrompt,
  PLAN_CONTINUE_LINE_EN,
  planContinueLine,
  withPlanModeMarker,
} from '../agent/system-prompt';
import {
  ancestorDirsOf,
  estimateChatContextBreakdown,
  estimateChatContextTokens,
  estimateHistoryTokenStats,
  estimateTokens,
  formatProjectStructure,
  PROJECT_STRUCTURE_NODE_CAP,
  resolveContextWindow,
  DEFAULT_CONTEXT_WINDOW,
  ICODER_PRO_CONTEXT_WINDOW,
} from './context';
import { createIcoderLiteBuiltinModel, createIcoderProBuiltinModel } from '../types';

function dir(name: string, path: string, children: FsNode[]): FsNode {
  return { name, path, kind: 'directory', children };
}

function file(name: string, path: string): FsNode {
  return { name, path, kind: 'file' };
}

describe('resolveContextWindow', () => {
  it('defaults Lite to 128k and Pro to 256k', () => {
    expect(resolveContextWindow(createIcoderLiteBuiltinModel())).toBe(DEFAULT_CONTEXT_WINDOW);
    expect(resolveContextWindow(createIcoderProBuiltinModel())).toBe(ICODER_PRO_CONTEXT_WINDOW);
    expect(resolveContextWindow({ provider: 'openai', contextWindow: null })).toBe(
      DEFAULT_CONTEXT_WINDOW,
    );
  });

  it('prefers an explicit contextWindow', () => {
    expect(
      resolveContextWindow({
        ...createIcoderProBuiltinModel(),
        contextWindow: 64_000,
      }),
    ).toBe(64_000);
  });
});

const sampleTree: FsNode[] = [
  file('package.json', 'package.json'),
  file('README.md', 'README.md'),
  dir('src', 'src', [
    file('main.ts', 'src/main.ts'),
    dir('components', 'src/components', [
      file('Button.svelte', 'src/components/Button.svelte'),
      file('Modal.svelte', 'src/components/Modal.svelte'),
    ]),
    dir('services', 'src/services', [file('api.ts', 'src/services/api.ts')]),
  ]),
  dir('docs', 'docs', [file('guide.md', 'docs/guide.md')]),
];

describe('ancestorDirsOf', () => {
  it('returns parent chain', () => {
    expect(ancestorDirsOf('src/features/auth/SubmitButton.svelte')).toEqual([
      'src',
      'src/features',
      'src/features/auth',
    ]);
  });

  it('returns empty for root file or null', () => {
    expect(ancestorDirsOf('package.json')).toEqual([]);
    expect(ancestorDirsOf(null)).toEqual([]);
  });
});

describe('formatProjectStructure', () => {
  it('lists only root when nothing expanded and no active file', () => {
    const out = formatProjectStructure(sampleTree, { expanded: {} });
    expect(out).toContain('- package.json');
    expect(out).toContain('- README.md');
    expect(out).toContain('- src/ (collapsed)');
    expect(out).toContain('- docs/ (collapsed)');
    expect(out).not.toContain('main.ts');
    expect(out).not.toContain('guide.md');
  });

  it('includes children of expanded dirs only', () => {
    const out = formatProjectStructure(sampleTree, {
      expanded: { src: true, 'src/components': true },
    });
    expect(out).toContain('- src/');
    expect(out).toContain('- main.ts');
    expect(out).toContain('- Button.svelte');
    expect(out).toContain('- Modal.svelte');
    expect(out).toContain('- services/ (collapsed)');
    expect(out).not.toContain('api.ts');
    expect(out).toContain('- docs/ (collapsed)');
  });

  it('force-expands active file ancestors and shows siblings', () => {
    const out = formatProjectStructure(sampleTree, {
      expanded: {},
      activeFile: 'src/components/Button.svelte',
    });
    expect(out).toContain('- src/');
    expect(out).toContain('- components/');
    expect(out).toContain('- Button.svelte');
    expect(out).toContain('- Modal.svelte');
    expect(out).toContain('- main.ts');
    expect(out).toContain('- services/ (collapsed)');
    expect(out).not.toContain('api.ts');
    expect(out).toContain('- docs/ (collapsed)');
  });

  it('force-expands ancestors of all activeFiles (split panes)', () => {
    const out = formatProjectStructure(sampleTree, {
      expanded: {},
      activeFile: 'src/main.ts',
      activeFiles: ['src/main.ts', 'docs/guide.md'],
    });
    expect(out).toContain('- src/');
    expect(out).toContain('- main.ts');
    expect(out).toContain('- docs/');
    expect(out).toContain('- guide.md');
    expect(out).toContain('- components/ (collapsed)');
  });

  it('soft-caps at maxNodes', () => {
    const many: FsNode[] = Array.from({ length: 20 }, (_, i) =>
      file(`f${i}.ts`, `f${i}.ts`),
    );
    const out = formatProjectStructure(many, { maxNodes: 5 });
    expect(out).toContain('…');
    const fileLines = out.split('\n').filter((l) => l.includes('- f'));
    expect(fileLines.length).toBe(5);
  });

  it('keeps default cap constant available', () => {
    expect(PROJECT_STRUCTURE_NODE_CAP).toBe(500);
  });
});

describe('estimateChatContextBreakdown', () => {
  it('matches estimateChatContextTokens and lists protocol for empty agent chat', () => {
    const opts = {
      provider: 'openai' as const,
      mode: 'agent' as const,
      workspaceName: 'demo',
      projectStructure: '<project_structure>\n  - a.ts\n</project_structure>',
      activeFile: null,
      messages: [] as { role: string; content: string }[],
    };
    const breakdown = estimateChatContextBreakdown(opts);
    expect(breakdown.total).toBe(estimateChatContextTokens(opts));
    expect(breakdown.total).toBeGreaterThan(500);
    const ids = breakdown.sections.map((s) => s.id);
    expect(ids).toEqual([
      'protocol',
      'meta',
      'projectRules',
      'structure',
      'openFiles',
      'attachedFiles',
      'messages',
      'draft',
    ]);
    const protocol = breakdown.sections.find((s) => s.id === 'protocol');
    expect(protocol?.tokens ?? 0).toBeGreaterThan(400);
    expect(breakdown.sections.find((s) => s.id === 'openFiles')?.tokens).toBe(0);
    expect(breakdown.sections.find((s) => s.id === 'messages')?.tokens).toBe(0);
  });

  it('adds the attached index block once, however long the history is', () => {
    const base = {
      provider: 'openai' as const,
      mode: 'agent' as const,
      workspaceName: 'demo',
      projectStructure: '<project_structure>\n  - a.ts\n</project_structure>',
      activeFile: null,
    };
    const block = '12345678';
    const history = [
      { role: 'user', content: 'abcd' },
      { role: 'assistant', content: 'abcd' },
    ];
    const longer = [...history, { role: 'user', content: 'abcd' }];
    const plain = estimateChatContextTokens({ ...base, messages: history });
    const withIndex = estimateChatContextTokens({ ...base, messages: history, codeIndexBlock: block });
    expect(withIndex - plain).toBe(estimateTokens(block));
    const plainLong = estimateChatContextTokens({ ...base, messages: longer });
    const withIndexLong = estimateChatContextTokens({
      ...base,
      messages: longer,
      codeIndexBlock: block,
    });
    expect(withIndexLong - plainLong).toBe(estimateTokens(block));
    const breakdown = estimateChatContextBreakdown({ ...base, messages: history, codeIndexBlock: block });
    const messages = breakdown.sections.find((s) => s.id === 'messages');
    expect(messages?.items?.find((item) => item.label === 'Индекс кода')?.tokens).toBe(2);
    expect(messages?.tokens).toBe(
      (messages?.items ?? []).reduce((sum, item) => sum + item.tokens, 0),
    );
  });

  it('folds every read_file into one share of incoming plus outgoing', () => {
    const stats = estimateHistoryTokenStats([
      { role: 'user', content: 'abcd' },
      { role: 'tool', toolName: 'read_file', content: '12345678' },
      { role: 'tool', toolName: 'read_file', content: '12345678' },
      { role: 'assistant', content: 'abcd' },
      { role: 'error', content: 'ignored!!' },
    ]);
    expect(stats.incoming).toBe(1);
    expect(stats.outgoing).toBe(5);
    expect(stats.total).toBe(6);
    const read = stats.slices.find((slice) => slice.id === 'read_file');
    expect(read?.tokens).toBe(4);
    expect(read?.label).toBe('Прочитал файл');
    expect(read?.share).toBeCloseTo(4 / 6);
    expect(stats.slices[0]?.id).toBe('read_file');
  });

  it('counts only the conflict protocol, not project rules or the tree', () => {
    const agent = {
      provider: 'openai' as const,
      mode: 'agent' as const,
      workspaceName: 'demo',
      projectStructure: '<project_structure>\n  - a.ts\n</project_structure>',
      activeFile: 'CLAUDE.md',
      messages: [] as { role: string; content: string }[],
      projectRules: [{ path: 'CLAUDE.md', body: '<<<<<<< HEAD\nkeep\n=======\ndrop\n>>>>>>> incoming\n' }],
    };
    const conflict = estimateChatContextBreakdown({ ...agent, conflictResolve: true });
    const full = estimateChatContextBreakdown(agent);
    expect(conflict.total).toBeLessThan(full.total);
    expect(conflict.sections.find((s) => s.id === 'structure')).toBeUndefined();
    expect(conflict.sections.find((s) => s.id === 'projectRules')?.tokens).toBe(0);
    const prompt = buildSystemPrompt({ ...agent, conflictResolve: true });
    expect(prompt).toContain('You resolve Git merge conflicts');
    expect(prompt).not.toContain('>>>>>>> incoming');
    expect(prompt).not.toContain('CLAUDE.md');
    expect(prompt).not.toContain('a.ts');
  });

  it('buildSystemPrompt is immutable protocol + context snapshot', () => {
    const opts = {
      provider: 'openai' as const,
      mode: 'agent' as const,
      workspaceName: 'demo',
      projectStructure: '<project_structure>\n  - a.ts\n</project_structure>',
      activeFile: 'a.ts' as string | null,
      openFiles: [{ path: 'a.ts' }],
      attachedFiles: [{ path: 'b.ts', content: 'export {}\n' }],
    };
    expect(buildSystemPrompt(opts)).toBe(
      [buildImmutableSystemPrompt(opts), buildContextSnapshotText(opts)].join('\n\n'),
    );
  });

  it('immutable system stays stable when open files change', () => {
    const base = {
      provider: 'icoder_lite' as const,
      mode: 'agent' as const,
      workspaceName: 'demo',
      projectStructure: '<project_structure>\n  - a.ts\n</project_structure>',
      activeFile: 'a.ts' as string | null,
    };
    const a = buildImmutableSystemPrompt(base);
    const b = buildImmutableSystemPrompt({
      ...base,
      activeFile: 'b.ts',
      openFiles: [{ path: 'b.ts' }],
    });
    expect(a).toBe(b);
    expect(a).toContain('<thought>');
    const snapA = buildContextSnapshotText({ ...base, openFiles: [{ path: 'a.ts' }] });
    const snapB = buildContextSnapshotText({ ...base, openFiles: [{ path: 'b.ts' }] });
    expect(snapA).not.toBe(snapB);
    expect(snapA).toContain('<ide_context>');
  });

  it('lists open files as paths without bodies', () => {
    const snap = buildContextSnapshotText({
      provider: 'icoder_lite' as const,
      mode: 'agent' as const,
      workspaceName: 'demo',
      projectStructure: '<project_structure>\n  - js/level.js\n</project_structure>',
      activeFile: 'js/level.js' as string | null,
      openFiles: [{ path: 'js/level.js' }],
      attachedFiles: [{ path: 'notes.md', content: 'ATTACHED_BODY_TOKEN' }],
    });
    expect(snap).toContain('<project_structure>');
    expect(snap).toContain('File @js/level.js');
    expect(snap).toContain('ATTACHED_BODY_TOKEN');
  });

  it('labels compare as the focus and an attached diff as the second focus', () => {
    const snap = buildContextSnapshotText({
      provider: 'icoder_lite' as const,
      mode: 'agent' as const,
      workspaceName: 'demo',
      projectStructure: '<project_structure>\n</project_structure>',
      activeFile: null,
      attachedFiles: [
        { path: 'src/a.txt', content: 'diff --git a/src/a.txt b/src/a.txt\n+line', focus: 'diff' },
        { path: '__compare__', content: 'Сравнение: feature → main\nsrc/a.txt  +1 −0', focus: 'compare' },
      ],
    });
    expect(snap.indexOf('Focus: compare mode')).toBeLessThan(snap.indexOf('Second focus: diff @src/a.txt'));
    expect(snap).toContain('This is a unified diff');
    expect(snap).toContain('src/a.txt  +1 −0');
    expect(snap).toContain('+line');
    expect(snap).toContain('File contents are not included');
  });

  it('uses a dedicated immutable system protocol for plan mode', () => {
    const base = {
      provider: 'openai' as const,
      workspaceName: 'demo',
      projectStructure: '<project_structure>\n  - a.ts\n</project_structure>',
      activeFile: 'a.ts' as string | null,
    };
    expect(buildImmutableSystemPrompt({ ...base, mode: 'plan' })).not.toBe(
      buildImmutableSystemPrompt({ ...base, mode: 'agent' }),
    );
    expect(buildImmutableSystemPrompt({ ...base, mode: 'plan' })).toContain(
      'PHASE 1: PLANNING',
    );
    expect(buildImmutableSystemPrompt({ ...base, mode: 'plan' })).toContain('CLARIFYING QUESTIONS');
    expect(buildImmutableSystemPrompt({ ...base, mode: 'plan' })).toContain('<plan_questions>');
    expect(
      buildImmutableSystemPrompt({ ...base, provider: 'icoder_lite', mode: 'plan' }),
    ).toContain('PHASE 1: PLANNING');
    expect(buildImmutableSystemPrompt({ ...base, mode: 'agent' })).toContain('[PLAN MODE]');
    expect(buildImmutableSystemPrompt({ ...base, mode: 'agent' })).toContain('VAGUE REQUESTS');
    expect(
      buildImmutableSystemPrompt({ ...base, provider: 'icoder_lite', mode: 'agent' }),
    ).toContain('VAGUE REQUESTS');
    expect(buildImmutableSystemPrompt({ ...base, mode: 'ask' })).toContain('vague requests');
    expect(buildImmutableSystemPrompt({ ...base, mode: 'ask' })).not.toBe(
      buildImmutableSystemPrompt({ ...base, mode: 'agent' }),
    );
  });

  it('plan overlay carries [PLAN MODE] and is not duplicated', () => {
    const overlay = buildPlanModeMessage('openai');
    expect(overlay.startsWith('[PLAN MODE]\n\n')).toBe(true);
    expect(overlay).toContain('PLAN MODE');
    expect(withPlanModeMarker(overlay)).toBe(
      `[PLAN MODE]\n\n${PLAN_CONTINUE_LINE_EN}\n\n${overlay.slice('[PLAN MODE]\n\n'.length)}`,
    );
    expect(withPlanModeMarker(overlay)).toBe(withPlanModeMarker(withPlanModeMarker(overlay)));
    expect(withPlanModeMarker('hello')).toBe(
      `[PLAN MODE]\n\n${PLAN_CONTINUE_LINE_EN}\n\nhello`,
    );
    expect(withPlanModeMarker('hello', true)).toBe(
      `[PLAN MODE]\n\n${PLAN_CONTINUE_LINE_EN}\n\nhello`,
    );
    expect(buildPlanModeMessage('icoder_lite')).toContain('PHASE 1: PLANNING');
  });

  it('withPlanModeMarker does not duplicate continue-line already in content', () => {
    const body = `${planContinueLine(false)}\n\nРЕЗУЛЬТАТ read_file`;
    const once = withPlanModeMarker(body);
    expect(once.startsWith('[PLAN MODE]\n\n')).toBe(true);
    expect(once.split(PLAN_CONTINUE_LINE_EN).length - 1).toBe(1);
    expect(withPlanModeMarker(once)).toBe(once);
  });

  it('attachPlanOverlayToLastUser prefixes overlay before the task on the last user', () => {
    const msgs = [
      { role: 'user' as const, content: 'earlier' },
      { role: 'assistant' as const, content: 'ok' },
      { role: 'user' as const, content: 'перепиши в ооп стиле' },
    ];
    const once = attachPlanOverlayToLastUser(msgs, 'openai');
    expect(once).toHaveLength(3);
    expect(once[0]).toEqual(msgs[0]);
    expect(once[1]).toEqual(msgs[1]);
    expect(once[2].content.startsWith('[PLAN MODE]\n\n')).toBe(true);
    expect(once[2].content).toContain('PHASE 1: PLANNING');
    expect(once[2].content.endsWith('перепиши в ооп стиле')).toBe(true);
    expect(once[2].content.indexOf('[PLAN MODE]')).toBeLessThan(
      once[2].content.indexOf('перепиши в ооп стиле'),
    );

    const twice = attachPlanOverlayToLastUser(once, 'openai');
    expect(twice[2].content).toBe(once[2].content);
    expect(twice[2].content.split('[PLAN MODE]').length - 1).toBe(1);
  });
});
