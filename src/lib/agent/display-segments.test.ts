import { describe, expect, it } from 'vitest';
import {
  dbQueryText,
  parseDisplaySegments,
  searchQueryLabel,
  unwrapModelPayload,
  visibleModelReply,
} from './display-segments';

const commandAction = (command: string) => ({
  kind: 'action',
  name: 'run_command',
  path: command,
  attrs: '',
  body: command,
  selfClosing: false,
});

describe('parseDisplaySegments: run_command', () => {
  it('shows a body run_command as an action, not as text', () => {
    const segs = parseDisplaySegments('<thought>list</thought>\n<run_command>date</run_command>');
    expect(segs.some((s) => s.kind === 'text')).toBe(false);
    expect(segs).toContainEqual(commandAction('date'));
  });

  it('still shows a legacy attribute run_command as an action', () => {
    const segs = parseDisplaySegments('<thought>list</thought>\n<run_command command="date" />');
    expect(segs.some((s) => s.kind === 'text')).toBe(false);
    expect(segs).toContainEqual(commandAction('date'));
  });

  it('keeps text before the command and drops the raw tag from it', () => {
    const segs = parseDisplaySegments('Сейчас проверю дату.\n<run_command>date</run_command>');
    expect(segs).toEqual([{ kind: 'text', body: 'Сейчас проверю дату.\n' }, commandAction('date')]);
  });

  it('keeps the wait line and hides the poll tag', () => {
    const segs = parseDisplaySegments('Скрипт ещё выполняется, уже 60 секунд.\n<poll_command/>');
    expect(segs).toEqual([
      { kind: 'text', body: 'Скрипт ещё выполняется, уже 60 секунд.\n' },
      {
        kind: 'action',
        name: 'poll_command',
        attrs: '',
        body: '',
        selfClosing: true,
      },
    ]);
  });

  it('keeps shell redirects inside the command (the > must not end the tag)', () => {
    const segs = parseDisplaySegments('<run_command>npm test > out.txt 2>&1</run_command>');
    expect(segs).toEqual([commandAction('npm test > out.txt 2>&1')]);
  });

  it('hides a streaming, not yet closed tag', () => {
    const segs = parseDisplaySegments('Готово\n<run_command>da');
    const text = segs.map((s) => (s.kind === 'text' ? s.body : '')).join('');
    expect(text).toContain('Готово');
    expect(JSON.stringify(segs)).not.toContain('run_command');
  });

  it('hides a streaming tag name prefix', () => {
    const segs = parseDisplaySegments('Проверяю\n<run_');
    const text = segs.map((s) => (s.kind === 'text' ? s.body : '')).join('');
    expect(text).toContain('Проверяю');
    expect(text).not.toContain('<run_');
  });

  it('does not treat an ordinary less-than sign as a tag prefix', () => {
    const segs = parseDisplaySegments('Если a <b, то');
    expect(segs).toEqual([{ kind: 'text', body: 'Если a <b, то' }]);
  });
});

describe('searchQueryLabel', () => {
  it('shows the query and keeps the path filter in the title', () => {
    expect(searchQueryLabel('query="skill" path_filter="docs"')).toEqual({
      query: 'skill',
      title: 'skill · docs',
    });
  });

  it('reads the query from the tag body', () => {
    expect(searchQueryLabel('path_filter="docs"', 'skill')).toEqual({
      query: 'skill',
      title: 'skill · docs',
    });
  });
});

describe('parseDisplaySegments: search_code', () => {
  it('shows a body search_code as an action, not as text', () => {
    const segs = parseDisplaySegments('<search_code path_filter="src/">useAuth</search_code>');
    expect(segs).toEqual([
      {
        kind: 'action',
        name: 'search_code',
        path: 'src/',
        attrs: 'path_filter="src/"',
        body: 'useAuth',
        selfClosing: false,
      },
    ]);
  });
});

describe('dbQueryText', () => {
  it('keeps the query attribute and decodes entities', () => {
    expect(dbQueryText('conn="local" query="SELECT a &lt; b"', 'SELECT 1')).toBe('SELECT a < b');
  });

  it('uses the tag body when the attribute is absent and keeps line breaks', () => {
    expect(dbQueryText('conn="local"', '\nSELECT\n  1\n')).toBe('SELECT\n  1');
  });
});

describe('parseDisplaySegments: mcp', () => {
  it('labels a use_mcp_tool call with server and tool', () => {
    const segs = parseDisplaySegments(`<use_mcp_tool>
<server_name>github</server_name>
<tool_name>create_issue</tool_name>
<arguments>{"title":"Hi"}</arguments>
</use_mcp_tool>`);
    expect(segs[0]).toMatchObject({
      kind: 'action',
      name: 'use_mcp_tool',
      path: 'github/create_issue',
    });
  });
});

describe('parseDisplaySegments: web tools', () => {
  it('shows web_search and fetch_page_text as actions', () => {
    const segs = parseDisplaySegments(
      '<web_search query="rust tauri"/>\n<fetch_page_text url="https://example.com"/>',
    );
    expect(segs).toEqual([
      {
        kind: 'action',
        name: 'web_search',
        path: 'rust tauri',
        attrs: 'query="rust tauri"',
        body: '',
        selfClosing: true,
      },
      {
        kind: 'action',
        name: 'fetch_page_text',
        path: 'https://example.com',
        attrs: 'url="https://example.com"',
        body: '',
        selfClosing: true,
      },
    ]);
  });
});

describe('parseDisplaySegments: browser', () => {
  it('shows browser tags as actions', () => {
    const segs = parseDisplaySegments(
      '<browser_navigate url="http://127.0.0.1:5173/"/>\n<browser_click id="2"/>',
    );
    expect(segs).toEqual([
      {
        kind: 'action',
        name: 'browser_navigate',
        path: 'http://127.0.0.1:5173/',
        attrs: 'url="http://127.0.0.1:5173/"',
        body: '',
        selfClosing: true,
      },
      {
        kind: 'action',
        name: 'browser_click',
        path: '2',
        attrs: 'id="2"',
        body: '',
        selfClosing: true,
      },
    ]);
  });
});

describe('parseDisplaySegments: DSML', () => {
  it('shows a rewritten browser action and hides the DSML markup', () => {
    const bar = '\uFF5C';
    const raw = [
      'Nginx проброшен на порт 8080 — открываю его.',
      `<${bar}DSML${bar}calls>`,
      `<${bar}DSML${bar}invoke name="browser_navigate">`,
      `<${bar}DSML${bar}parameter name="url" string="true">http://127.0.0.1:8080/<` +
        `/${bar}DSML${bar}parameter>`,
      `</${bar}DSML${bar}invoke>`,
      `</${bar}DSML${bar}calls>`,
    ].join('\n');
    const segs = parseDisplaySegments(raw);
    expect(raw).toContain('DSML');
    expect(segs.map((seg) => (seg.kind === 'text' ? seg.body : seg.kind === 'action' ? seg.name : seg.kind))).toEqual([
      'Nginx проброшен на порт 8080 — открываю его.\n',
      'browser_navigate',
    ]);
    expect(JSON.stringify(segs)).not.toContain('DSML');
  });
});

describe('parseDisplaySegments: list_directory root', () => {
  it.each([
    '<list_directory path=""/>',
    '<list_directory path="."/>',
    '<list_directory path="./"/>',
    '<list_directory/>',
    `<list_directory path='./'></list_directory>`,
  ])('labels %s as ./', (raw) => {
    const segs = parseDisplaySegments(raw);
    const action = segs.find((s) => s.kind === 'action');
    expect(action).toMatchObject({ name: 'list_directory', path: './' });
  });

  it('keeps a nested directory path', () => {
    const segs = parseDisplaySegments('<list_directory path="./src"/>');
    const action = segs.find((s) => s.kind === 'action');
    expect(action).toMatchObject({ name: 'list_directory', path: './src' });
  });
});

describe('unwrapModelPayload', () => {
  it('reads the model text out of an SDK validation dump and hides the thought', () => {
    const raw =
      'Type validation failed: Value: {"choices":[{"delta":{"content":"<thought>Mock review.</thought>\\nМок: Поясни строку 5"},"finish_reason":"stop"}]}.\n' +
      'Error message: [{"code":"invalid_union","expected":"number"}]';
    expect(unwrapModelPayload(raw)).toBe('<thought>Mock review.</thought>\nМок: Поясни строку 5');
    expect(visibleModelReply(raw)).toBe('Мок: Поясни строку 5');
  });

  it('leaves an ordinary reply untouched', () => {
    expect(unwrapModelPayload('Обычный ответ')).toBeNull();
    expect(visibleModelReply('<thought>скрыто</thought>\nГотово\n<done />')).toBe('Готово');
  });
});

describe('parseDisplaySegments: orphan closing tags', () => {
  it('drops a closing tag after a self-closing read_file', () => {
    const segs = parseDisplaySegments(
      '<read_file path="a.http" start_line="1" end_line="2"/>\n</read_file>',
    );
    expect(segs.some((s) => s.kind === 'text')).toBe(false);
    expect(segs).toContainEqual(
      expect.objectContaining({ kind: 'action', name: 'read_file', selfClosing: true }),
    );
  });

  it('drops a second closing tag after edit_file', () => {
    const segs = parseDisplaySegments(
      '<edit_file path="a.http">\nx\n</edit_file>\n</edit_file>',
    );
    expect(segs.some((s) => s.kind === 'text')).toBe(false);
    expect(segs).toContainEqual(
      expect.objectContaining({ kind: 'action', name: 'edit_file', body: 'x' }),
    );
  });

  it('keeps the report line that follows an orphan closing tag', () => {
    const segs = parseDisplaySegments(
      '<read_file path="a.http" start_line="1" end_line="2"/>\n</read_file>\nГотово',
    );
    const text = segs
      .filter((s) => s.kind === 'text')
      .map((s) => s.body)
      .join('');
    expect(text.trim()).toBe('Готово');
    expect(text).not.toContain('</read_file>');
  });

  it('keeps a closing tag that is inside an edit body', () => {
    const segs = parseDisplaySegments(
      '<edit_file path="a.http">\nline\n</read_file>\n</edit_file>',
    );
    const action = segs.find((s) => s.kind === 'action');
    expect(action).toMatchObject({ name: 'edit_file', body: 'line\n</read_file>' });
    expect(segs.some((s) => s.kind === 'text')).toBe(false);
  });

  it('hides a streaming closing tag that has no > yet', () => {
    const segs = parseDisplaySegments('Готово\n</read');
    const text = segs
      .filter((s) => s.kind === 'text')
      .map((s) => s.body)
      .join('');
    expect(text).toContain('Готово');
    expect(text).not.toContain('</');
  });
});

describe('parseDisplaySegments: plan_questions', () => {
  it('consumes the question block as a protocol tag, not as chat text', () => {
    const segs = parseDisplaySegments(
      'Черновик.\n<plan_questions>\n  <question id="q1"><prompt>Объём?</prompt></question>\n</plan_questions>',
    );
    expect(segs.some((s) => s.kind === 'text' && s.body.includes('plan_questions'))).toBe(false);
    expect(segs.some((s) => s.kind === 'action' && s.name === 'plan_questions')).toBe(true);
  });
});

describe('parseDisplaySegments: http_request', () => {
  it('shows a request tag as an action', () => {
    const segs = parseDisplaySegments(
      '<thought>run</thought>\n<http_request path="api.http" line="4" need_body/>',
    );
    expect(segs).toContainEqual({
      kind: 'action',
      name: 'http_request',
      path: 'api.http',
      attrs: 'path="api.http" line="4" need_body',
      body: '',
      selfClosing: true,
    });
  });
});
