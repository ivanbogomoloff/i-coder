import { describe, expect, it, vi } from 'vitest';
import type { AnyWorkspaceFs } from '../fs/store';
import { collectSelectiveContext } from './context';
import { buildContextSnapshotText } from '../agent/system-prompt';
import { TERMINAL_MENTION_MAX_CHARS, terminalChatMention } from '../terminal/selection-mention';
import { httpChatMention } from '../http-client/response-mention';
import { planChatMention, planLinesMention, planWholeMention } from '../plan/mention';

function makeFs() {
  return {
    entryKind: vi.fn(async () => 'file' as const),
    readFile: vi.fn(async () => 'FILE_BODY'),
    gitignore: null,
  } as unknown as AnyWorkspaceFs;
}

describe('collectSelectiveContext: terminal selection', () => {
  it('sends the selected text as an attached block and never reads files', async () => {
    const fs = makeFs();
    const res = await collectSelectiveContext({
      fs,
      openFiles: [],
      openTabPaths: [],
      mentions: [terminalChatMention('$ ls\nREADME.md  src')],
      gitignore: null,
    });

    expect(fs.readFile).not.toHaveBeenCalled();
    expect(res.attachedFiles).toHaveLength(1);
    expect(res.attachedFiles[0]).toMatchObject({
      path: 'терминал',
      focus: 'terminal',
    });
    expect(res.attachedFiles[0].content).toContain('README.md  src');
    expect(res.contextItems).toContainEqual(expect.objectContaining({ path: 'терминал', kind: 'terminal' }));
  });

  it('renders the selection in the model snapshot as a terminal block', async () => {
    const res = await collectSelectiveContext({
      fs: makeFs(),
      openFiles: [],
      openTabPaths: [],
      mentions: [terminalChatMention('$ npm test')],
      gitignore: null,
      ru: true,
    });
    const snap = buildContextSnapshotText({
      projectStructure: '<project_structure>\n</project_structure>',
      activeFile: null,
      attachedFiles: res.attachedFiles,
      ru: true,
      provider: 'openai' as const,
      mode: 'agent' as const,
      workspaceName: 'demo',
    });
    expect(snap).toContain('Terminal selection from the user:');
    expect(snap).toContain('$ npm test');
  });

  it('marks a cut selection in the model text', async () => {
    const big = 'x'.repeat(TERMINAL_MENTION_MAX_CHARS + 100);
    const res = await collectSelectiveContext({
      fs: makeFs(),
      openFiles: [],
      openTabPaths: [],
      mentions: [terminalChatMention(big)],
      gitignore: null,
    });
    expect(res.attachedFiles[0].content).toContain('[обрезано]');
    expect(res.attachedFiles[0].content.length).toBeLessThan(TERMINAL_MENTION_MAX_CHARS + 500);
  });
});

describe('collectSelectiveContext: http response fragment', () => {
  it('sends the response text and never reads a file', async () => {
    const fs = makeFs();
    const res = await collectSelectiveContext({
      fs,
      openFiles: [],
      openTabPaths: [],
      mentions: [httpChatMention('{\n  "token": "abc"\n}')],
      gitignore: null,
      ru: true,
    });
    expect(fs.readFile).not.toHaveBeenCalled();
    expect(res.attachedFiles[0]).toMatchObject({ path: 'ответ', focus: 'http' });
    expect(res.attachedFiles[0].content).toContain('"token"');
    expect(res.contextItems).toContainEqual(expect.objectContaining({ path: 'ответ', kind: 'http' }));
    const snap = buildContextSnapshotText({
      projectStructure: '<project_structure>\n</project_structure>',
      activeFile: null,
      attachedFiles: res.attachedFiles,
      ru: true,
      provider: 'openai' as const,
      mode: 'agent' as const,
      workspaceName: 'demo',
    });
    expect(snap).toContain('HTTP response fragment from the user:');
    expect(snap).toContain('"token": "abc"');
  });
});

describe('collectSelectiveContext: plan selection', () => {
  const markdown = '# План\n\ncurl one\n\n- [ ] STEP: Проверить.';

  it('slices a line range from the current plan and never reads a file', async () => {
    const fs = makeFs();
    const res = await collectSelectiveContext({
      fs,
      openFiles: [],
      openTabPaths: [],
      mentions: [planLinesMention(5, 5)],
      gitignore: null,
      ru: true,
      planMarkdown: markdown,
    });
    expect(fs.readFile).not.toHaveBeenCalled();
    expect(res.attachedFiles[0]).toMatchObject({
      path: 'план',
      focus: 'plan',
      startLine: 5,
      endLine: 5,
      content: '- [ ] STEP: Проверить.',
    });
    expect(res.contextItems).toContainEqual(expect.objectContaining({ path: 'план', kind: 'plan' }));
    const snap = buildContextSnapshotText({
      projectStructure: '<project_structure>\n</project_structure>',
      activeFile: null,
      attachedFiles: res.attachedFiles,
      ru: true,
      provider: 'openai' as const,
      mode: 'agent' as const,
      workspaceName: 'demo',
    });
    expect(snap).toContain('Plan fragment:5-5:');
    expect(snap).toContain('- [ ] STEP: Проверить.');
  });

  it('sends a non-unique snapshot as stored text', async () => {
    const fs = makeFs();
    const mention = planChatMention('curl one\ncurl one', 'curl one');
    const res = await collectSelectiveContext({
      fs,
      openFiles: [],
      openTabPaths: [],
      mentions: [mention],
      gitignore: null,
      planMarkdown: 'позже',
    });
    expect(fs.readFile).not.toHaveBeenCalled();
    expect(res.attachedFiles[0].content).toBe('curl one');
    expect(res.attachedFiles[0].startLine).toBeUndefined();
  });

  it('sends the whole plan when the badge has no range', async () => {
    const res = await collectSelectiveContext({
      fs: makeFs(),
      openFiles: [],
      openTabPaths: [],
      mentions: [planWholeMention()],
      gitignore: null,
      planMarkdown: markdown,
    });
    expect(res.attachedFiles[0].content).toBe(markdown);
  });

  it('ignores a plan badge when the plan is empty', async () => {
    const res = await collectSelectiveContext({
      fs: makeFs(),
      openFiles: [],
      openTabPaths: [],
      mentions: [planWholeMention()],
      gitignore: null,
      ru: true,
      planMarkdown: '   ',
    });
    expect(res.attachedFiles).toHaveLength(0);
    expect(res.contextItems).toContainEqual(
      expect.objectContaining({ path: 'план', kind: 'plan', status: 'ignored', note: 'План пуст' }),
    );
  });
});
