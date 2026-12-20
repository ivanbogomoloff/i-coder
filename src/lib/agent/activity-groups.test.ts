import { describe, expect, it } from 'vitest';
import type { ChatMessage } from '../types';
import { buildAnswerDisplayItems } from './answer-display';
import {
  activityStatusLine,
  buildActivityGroups,
  countModeSwitches,
  isExploreOnlyActivity,
  latestActivityStatus,
  modeSwitchParts,
} from './activity-groups';
import { parseDisplaySegments } from './display-segments';

function msg(partial: Partial<ChatMessage> & Pick<ChatMessage, 'role' | 'content'>): ChatMessage {
  return {
    id: partial.id ?? crypto.randomUUID(),
    createdAt: partial.createdAt ?? Date.now(),
    ...partial,
  };
}

function segmentsFor(m: ChatMessage) {
  return parseDisplaySegments(m.content).filter((s) => s.kind !== 'done');
}

describe('activityStatusLine', () => {
  it('uses a present-tense verb and path', () => {
    expect(activityStatusLine('read_file', 'src/foo.ts')).toBe('Reading src/foo.ts');
    expect(activityStatusLine('search_code', 'src')).toBe('Searching src');
    expect(activityStatusLine('edit_file', 'src/foo.ts')).toBe('Editing src/foo.ts');
    expect(activityStatusLine('list_directory', 'src')).toBe('Looking at src');
    expect(activityStatusLine('create_file', 'src/foo.ts')).toBe('Creating src/foo.ts');
    expect(activityStatusLine('http_request', 'api.http')).toBe('Running api.http');
    expect(activityStatusLine('web_search', 'rust tauri')).toBe('Searching the web rust tauri');
    expect(activityStatusLine('fetch_page_text', 'https://example.com')).toBe('Reading page https://example.com');
    expect(activityStatusLine('browser_navigate', 'http://127.0.0.1:5173/')).toBe(
      'Opening http://127.0.0.1:5173/',
    );
    expect(activityStatusLine('browser_snapshot')).toBe('Looking at the page');
    expect(activityStatusLine('db', 'local SELECT 1')).toBe('Database query local SELECT 1');
    expect(activityStatusLine('switch_mode', 'terminal')).toBe('Switching to terminal');
    expect(activityStatusLine('switch_mode', 'code')).toBe('Switching to code');
    expect(activityStatusLine('switch_mode')).toBe('Mode switch');
  });

  it('drops stage tags', () => {
    expect(activityStatusLine('start_stage', 'Шаг')).toBeNull();
    expect(activityStatusLine('complete_stage', 'Шаг')).toBeNull();
  });
});

describe('latestActivityStatus', () => {
  it('returns the last real action and skips stages', () => {
    const segs = parseDisplaySegments(
      '<read_file path="a.ts"/>\n<start_stage name="План"/>\n<edit_file path="b.ts">x</edit_file>\n<complete_stage name="План"/>',
    );
    const actions = segs.flatMap((s) =>
      s.kind === 'action' ? [{ name: s.name, path: s.path }] : [],
    );
    expect(latestActivityStatus(actions)).toBe('Editing b.ts');
  });
});

describe('buildActivityGroups', () => {
  it('splits explore and edits, keeps order, omits stages and thoughts', () => {
    const assistant = msg({
      id: 'a1',
      role: 'assistant',
      content: [
        '<thought>думаю</thought>',
        '<read_file path="a.ts"/>',
        '<edit_file path="b.ts">x</edit_file>',
        '<list_directory path="src"/>',
        '<start_stage name="Этап"/>',
        '<complete_stage name="Этап"/>',
        'Готово',
        '<done />',
      ].join('\n'),
    });
    const read = msg({
      id: 't1',
      role: 'tool',
      toolName: 'read_file',
      content: 'РЕЗУЛЬТАТ read_file для a.ts',
    });
    const edit = msg({
      id: 't2',
      role: 'tool',
      toolName: 'edit_file',
      content: 'РЕЗУЛЬТАТ edit_file для b.ts',
    });
    const list = msg({
      id: 't3',
      role: 'tool',
      toolName: 'list_directory',
      content: 'РЕЗУЛЬТАТ list_directory для src',
    });

    const items = buildAnswerDisplayItems([assistant, read, edit, list], segmentsFor);
    const groups = buildActivityGroups(items);

    expect(groups.map((g) => g.label)).toEqual(['Research', 'Edits']);
    expect(groups[0].blocks.map((b) => b.seg?.name)).toEqual(['read_file', 'list_directory']);
    expect(groups[0].blocks.map((b) => b.seg?.path)).toEqual(['a.ts', 'src']);
    expect(groups[0].blocks[0].result?.id).toBe('t1');
    expect(groups[1].blocks.map((b) => b.seg?.name)).toEqual(['edit_file']);
    expect(groups[1].blocks[0].result?.id).toBe('t2');
    expect(items.some((i) => i.kind === 'text')).toBe(true);
    expect(isExploreOnlyActivity(groups)).toBe(false);
  });

  it('lists run_command in its own Terminal group with the paired result', () => {
    const assistant = msg({
      id: 'a2',
      role: 'assistant',
      content: '<read_file path="a.ts"/>\n<run_command command="npm test"/>\n<done />',
    });
    const read = msg({ id: 'r1', role: 'tool', toolName: 'read_file', content: 'РЕЗУЛЬТАТ read_file для a.ts' });
    const cmd = msg({
      id: 'c1',
      role: 'tool',
      toolName: 'run_command',
      content: '<tool_response>\n<command>npm test</command>\n<exit_code>0</exit_code>\n</tool_response>',
    });

    const groups = buildActivityGroups(buildAnswerDisplayItems([assistant, read, cmd], segmentsFor));

    expect(groups.map((g) => g.label)).toEqual(['Research', 'Terminal']);
    expect(groups[1].blocks.map((b) => b.seg?.path)).toEqual(['npm test']);
    expect(groups[1].blocks[0].result?.id).toBe('c1');
    expect(groups[1].blocks[0].at).toBe(cmd.createdAt);
    expect(isExploreOnlyActivity(groups)).toBe(false);
  });

  it('uses the assistant time when the action has no tool result yet', () => {
    const assistant = msg({
      id: 'a-pending',
      role: 'assistant',
      createdAt: 1_700_000_000_000,
      content: '<edit_file path="b.ts">x</edit_file>',
    });
    const groups = buildActivityGroups(buildAnswerDisplayItems([assistant], segmentsFor));
    expect(groups[0].blocks[0].at).toBe(1_700_000_000_000);
  });

  it('prefers the tool result time over the assistant time', () => {
    const assistant = msg({
      id: 'a-edit',
      role: 'assistant',
      createdAt: 1_700_000_000_000,
      content: '<edit_file path="b.ts">x</edit_file>',
    });
    const edit = msg({
      id: 't-edit',
      role: 'tool',
      toolName: 'edit_file',
      createdAt: 1_700_000_000_500,
      content: 'РЕЗУЛЬТАТ edit_file для b.ts',
    });
    const groups = buildActivityGroups(buildAnswerDisplayItems([assistant, edit], segmentsFor));
    expect(groups[0].blocks[0].at).toBe(1_700_000_000_500);
  });

  it('shows a command that has no assistant segment as a terminal result', () => {
    const cmd = msg({ id: 'c2', role: 'tool', toolName: 'run_command', content: '<tool_response/>' });
    const groups = buildActivityGroups(buildAnswerDisplayItems([cmd], segmentsFor));
    expect(groups.map((g) => g.label)).toEqual(['Terminal']);
    expect(groups[0].blocks[0].result?.id).toBe('c2');
    expect(groups[0].blocks[0].at).toBe(cmd.createdAt);
  });

  it('uses a present-tense status for run_command', () => {
    expect(activityStatusLine('run_command', 'ls -la')).toBe('Running ls -la');
  });

  it('hides browser snapshots and keeps the other browser actions', () => {
    const assistant = msg({
      id: 'a3',
      role: 'assistant',
      content: [
        '<browser_navigate url="https://ya.ru/"/>',
        '<browser_snapshot/>',
        '<browser_click id="11"/>',
        '<browser_snapshot/>',
      ].join('\n'),
    });
    const groups = buildActivityGroups(buildAnswerDisplayItems([assistant], segmentsFor));
    expect(groups.map((g) => g.label)).toEqual(['Browser']);
    expect(groups[0].blocks.map((b) => b.seg?.name)).toEqual(['browser_navigate', 'browser_click']);
    expect(groups[0].blocks.map((b) => b.seg?.path)).toEqual(['https://ya.ru/', '11']);
  });

  it('treats read and list groups as explore-only', () => {
    const groups = buildActivityGroups(
      buildAnswerDisplayItems(
        [
          msg({
            role: 'assistant',
            content: '<read_file path="a.ts"/>',
          }),
          msg({
            id: 't1',
            role: 'tool',
            toolName: 'list_directory',
            content: 'src',
          }),
        ],
        segmentsFor,
      ),
    );
    expect(isExploreOnlyActivity(groups)).toBe(true);
    expect(isExploreOnlyActivity([])).toBe(false);
  });

  it('lists switch_mode in its own Switches group, ahead of research and edits', () => {
    const assistant = msg({
      id: 'a4',
      role: 'assistant',
      content: [
        '<thought>Сначала код.</thought>',
        '<switch_mode mode="code"/>',
        '<read_file path="a.ts"/>',
        '<switch_mode mode="terminal"/>',
        '<edit_file path="b.ts">x</edit_file>',
      ].join('\n'),
    });
    const groups = buildActivityGroups(buildAnswerDisplayItems([assistant], segmentsFor));
    expect(groups.map((g) => g.label)).toEqual(['Switches', 'Research', 'Edits']);
    expect(groups[0].blocks.map((b) => b.seg?.path)).toEqual(['code', 'terminal']);
    expect(groups[1].blocks.map((b) => b.seg?.name)).toEqual(['read_file']);
    expect(isExploreOnlyActivity(groups)).toBe(false);
  });

  it('does not treat a switch-only turn as research', () => {
    const groups = buildActivityGroups(
      buildAnswerDisplayItems(
        [msg({ role: 'assistant', content: '<switch_mode mode="browser"/>' })],
        segmentsFor,
      ),
    );
    expect(groups.map((g) => g.label)).toEqual(['Switches']);
    expect(isExploreOnlyActivity(groups)).toBe(false);
  });
});

describe('countModeSwitches', () => {
  it('counts every switch tag, including a refused one, and drops empty buckets', () => {
    const segments = parseDisplaySegments(
      [
        '<thought>Код.</thought>',
        '<switch_mode mode="code"/>',
        '<read_file path="a.ts"/>',
        '<switch_mode mode="terminal"/>',
        '<switch_mode mode="terminal"/>',
        '<switch_mode mode="plan"/>',
      ].join('\n'),
    );
    const counts = countModeSwitches(segments);
    expect(counts).toEqual({ total: 4, code: 1, terminal: 2, browser: 0 });
    expect(modeSwitchParts(counts)).toEqual([
      { label: 'code', count: 1 },
      { label: 'terminal', count: 2 },
    ]);
    expect(modeSwitchParts({ total: 0, code: 0, terminal: 0, browser: 0 })).toEqual([]);
  });
});
