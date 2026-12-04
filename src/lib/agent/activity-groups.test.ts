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
    expect(activityStatusLine('read_file', 'src/foo.ts')).toBe('Читаю src/foo.ts');
    expect(activityStatusLine('search_code', 'src')).toBe('Ищу src');
    expect(activityStatusLine('edit_file', 'src/foo.ts')).toBe('Правлю src/foo.ts');
    expect(activityStatusLine('list_directory', 'src')).toBe('Смотрю src');
    expect(activityStatusLine('create_file', 'src/foo.ts')).toBe('Создаю src/foo.ts');
    expect(activityStatusLine('http_request', 'api.http')).toBe('Запускаю api.http');
    expect(activityStatusLine('web_search', 'rust tauri')).toBe('Ищу в сети rust tauri');
    expect(activityStatusLine('fetch_page_text', 'https://example.com')).toBe('Читаю страницу https://example.com');
    expect(activityStatusLine('browser_navigate', 'http://127.0.0.1:5173/')).toBe(
      'Открываю http://127.0.0.1:5173/',
    );
    expect(activityStatusLine('browser_snapshot')).toBe('Смотрю страницу');
    expect(activityStatusLine('db', 'local SELECT 1')).toBe('Запрос к БД local SELECT 1');
    expect(activityStatusLine('switch_mode', 'терминал')).toBe('Переключение на терминал');
    expect(activityStatusLine('switch_mode', 'код')).toBe('Переключение на код');
    expect(activityStatusLine('switch_mode')).toBe('Переключение режима');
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
    expect(latestActivityStatus(actions)).toBe('Правлю b.ts');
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

    expect(groups.map((g) => g.label)).toEqual(['Исследование', 'Правки']);
    expect(groups[0].blocks.map((b) => b.seg?.name)).toEqual(['read_file', 'list_directory']);
    expect(groups[0].blocks.map((b) => b.seg?.path)).toEqual(['a.ts', 'src']);
    expect(groups[0].blocks[0].result?.id).toBe('t1');
    expect(groups[1].blocks.map((b) => b.seg?.name)).toEqual(['edit_file']);
    expect(groups[1].blocks[0].result?.id).toBe('t2');
    expect(items.some((i) => i.kind === 'text')).toBe(true);
    expect(isExploreOnlyActivity(groups)).toBe(false);
  });

  it('lists run_command in its own Терминал group with the paired result', () => {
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

    expect(groups.map((g) => g.label)).toEqual(['Исследование', 'Терминал']);
    expect(groups[1].blocks.map((b) => b.seg?.path)).toEqual(['npm test']);
    expect(groups[1].blocks[0].result?.id).toBe('c1');
    expect(isExploreOnlyActivity(groups)).toBe(false);
  });

  it('shows a command that has no assistant segment as a terminal result', () => {
    const cmd = msg({ id: 'c2', role: 'tool', toolName: 'run_command', content: '<tool_response/>' });
    const groups = buildActivityGroups(buildAnswerDisplayItems([cmd], segmentsFor));
    expect(groups.map((g) => g.label)).toEqual(['Терминал']);
    expect(groups[0].blocks[0].result?.id).toBe('c2');
  });

  it('uses a present-tense status for run_command', () => {
    expect(activityStatusLine('run_command', 'ls -la')).toBe('Выполняю ls -la');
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
    expect(groups.map((g) => g.label)).toEqual(['Браузер']);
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

  it('lists switch_mode in its own Переключения group, ahead of research and edits', () => {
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
    expect(groups.map((g) => g.label)).toEqual(['Переключения', 'Исследование', 'Правки']);
    expect(groups[0].blocks.map((b) => b.seg?.path)).toEqual(['код', 'терминал']);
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
    expect(groups.map((g) => g.label)).toEqual(['Переключения']);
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
      { label: 'код', count: 1 },
      { label: 'терминал', count: 2 },
    ]);
    expect(modeSwitchParts({ total: 0, code: 0, terminal: 0, browser: 0 })).toEqual([]);
  });
});
