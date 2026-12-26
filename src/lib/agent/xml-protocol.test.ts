import { describe, expect, it, vi } from 'vitest';

vi.mock('../search/project-search', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../search/project-search')>();
  return {
    ...actual,
    isProjectSearchAvailable: vi.fn(() => true),
    searchProject: vi.fn(async () => []),
  };
});

vi.mock('../parse/parse-document', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../parse/parse-document')>();
  return {
    ...actual,
    parseDocumentBytes: vi.fn(),
  };
});

import { registerDbRunner } from '../db/agent-run';
import { parseDocumentBytes } from '../parse/parse-document';
import { isProjectSearchAvailable, searchProject } from '../search/project-search';
import {
  applySearchReplace,
  editFileEmptyHunksMessage,
  createDiffAck,
  DIFF_HUNK_LINE_CAP,
  executeXmlActions,
  formatEditAck,
  formatReadFileForModel,
  formatSearchCodeResult,
  formatStateSyncAck,
  formatWriteAck,
  numberFileLines,
  parseXmlActions,
  replaceFileLineRange,
  rewriteDsmlCalls,
} from './xml-protocol';
import { formatActionXml, parseDisplaySegments, segmentsForFinalReply } from './display-segments';
import { validateConflictEdit } from '../git/merge/conflict-markers';

describe('parseXmlActions', () => {
  it('parses rename_file from/to', () => {
    const parsed = parseXmlActions(`
<thought>Move service under Services.</thought>
<rename_file from="src/UserService.php" to="src/Services/UserService.php"/>
`);
    expect(parsed.thought).toContain('Move service');
    expect(parsed.actions).toEqual([
      {
        type: 'rename_file',
        from: 'src/UserService.php',
        to: 'src/Services/UserService.php',
      },
    ]);
    expect(parsed.parseErrors).toEqual([]);
  });

  it('parses delete_file', () => {
    const parsed = parseXmlActions(`
<thought>Remove old copy.</thought>
<delete_file path="src/UserService.php"/>
`);
    expect(parsed.actions).toEqual([
      { type: 'delete_file', path: 'src/UserService.php' },
    ]);
    expect(parsed.parseErrors).toEqual([]);
  });

  it('parses read_file line range and rejects a bad line number', () => {
    const parsed = parseXmlActions(`
<thought>Read a slice.</thought>
<read_file path="src/main.ts" start_line="40" end_line="120"/>
`);
    expect(parsed.actions).toEqual([
      { type: 'read_file', path: 'src/main.ts', startLine: 40, endLine: 120 },
    ]);

    const bad = parseXmlActions(`
<thought>Bad range.</thought>
<read_file path="src/main.ts" start_line="0"/>
`);
    expect(bad.actions).toEqual([]);
    expect(bad.parseErrors[0].content).toContain('Error (read_file src/main.ts)');
    expect(bad.parseErrors[0].content).toContain('start_line="0"');
  });

  it('reports rename_file without from/to as parse error', () => {
    const parsed = parseXmlActions(`
<thought>Bad tag.</thought>
<rename_file path="src/a.php"/>
`);
    expect(parsed.actions).toEqual([]);
    expect(parsed.parseErrors.length).toBe(1);
    expect(parsed.parseErrors[0].toolName).toBe('rename_file');
    expect(parsed.parseErrors[0].content).toMatch(/Missing from\/to/i);
  });

  it('reports self-closing create_file as parse error', () => {
    const parsed = parseXmlActions(`<create_file path="src/Foo.php"/>`);
    expect(parsed.actions).toEqual([]);
    expect(parsed.parseErrors[0].content).toMatch(/self-closing/i);
  });

  it('reports unclosed create_file as parse error', () => {
    const parsed = parseXmlActions(
      `<create_file path="src/Foo.php">\n<?php\nclass Foo {}\n`,
    );
    expect(parsed.actions).toEqual([]);
    expect(parsed.parseErrors.length).toBe(1);
    expect(parsed.parseErrors[0].toolName).toBe('create_file');
    expect(parsed.parseErrors[0].path).toBe('src/Foo.php');
    expect(parsed.parseErrors[0].content).toMatch(/unclosed/i);
  });

  it('does not write a create_file that swallowed the next file and a reasoning tag', () => {
    const parsed = parseXmlActions(
      `<create_file path="frontend/src/pages/PostEdit.jsx">
    </form>
  )
}
</thinking>

<create_file path="frontend/src/pages/Users.jsx">
export default function Users() {}
</create_file>`,
    );
    expect(parsed.actions).toEqual([]);
    expect(parsed.parseErrors[0]?.path).toBe('frontend/src/pages/PostEdit.jsx');
    expect(parsed.parseErrors[0]?.content).toMatch(/unclosed/i);
    expect(parsed.parseErrors[0]?.content).not.toContain('Users.jsx');
  });

  it('rejects a source file whose body leaks a reasoning closer', () => {
    const parsed = parseXmlActions(
      `<create_file path="frontend/src/pages/PostEdit.jsx">
export default function PostEdit() { return null }
</parameter>
</create_file>`,
    );
    expect(parsed.actions).toEqual([]);
    expect(parsed.parseErrors[0]?.path).toBe('frontend/src/pages/PostEdit.jsx');
    expect(parsed.parseErrors[0]?.content).toMatch(/leaked reasoning tag/i);
  });

  it('allows a markdown file to quote a reasoning tag', () => {
    const parsed = parseXmlActions(
      `<create_file path="docs/protocol.md">
The model closes a thought with:
</thought>
</create_file>`,
    );
    expect(parsed.parseErrors).toEqual([]);
    expect(parsed.actions).toEqual([
      {
        type: 'create_file',
        path: 'docs/protocol.md',
        content: 'The model closes a thought with:\n</thought>',
      },
    ]);
  });

  it('reports create_file with bad path as parse error', () => {
    const parsed = parseXmlActions(
      `<create_file path="../outside.php">x</create_file>`,
    );
    expect(parsed.actions).toEqual([]);
    expect(parsed.parseErrors[0].content).toMatch(/\.\./);
  });

  it('parses inverted hunk with text after >>>>>>> REPLACE (no =======)', () => {
    const parsed = parseXmlActions(`
<thought>Fill method body.</thought>
<edit_file path="src/SymfonyDetector.php">
<<<<<<< SEARCH
    public function detect(string $address): float
    {
        // логика детектирования
    }
>>>>>>> REPLACE
    public function detect(string $address): float
    {
        $score = 0;
        return $score;
    }
</edit_file>
`);
    expect(parsed.parseErrors).toEqual([]);
    expect(parsed.actions).toHaveLength(1);
    const action = parsed.actions[0];
    expect(action.type).toBe('edit_file');
    if (action.type !== 'edit_file') return;
    expect(action.path).toBe('src/SymfonyDetector.php');
    expect(action.hunks).toHaveLength(1);
    expect(action.hunks[0].search).toContain('// логика детектирования');
    expect(action.hunks[0].replace).toContain('$score = 0');
    expect(action.hunks[0].replace).not.toContain('>>>>>>> REPLACE');
  });

  it('parses two inverted hunks in one edit_file', () => {
    const parsed = parseXmlActions(`
<thought>Two methods.</thought>
<edit_file path="src/CurlClient.php">
<<<<<<< SEARCH
        // реализация метода
>>>>>>> REPLACE
        return $this->request('GET', $url);
<<<<<<< SEARCH
        // реализация метода post
>>>>>>> REPLACE
        return $this->request('POST', $url, $data);
</edit_file>
`);
    expect(parsed.parseErrors).toEqual([]);
    const action = parsed.actions[0];
    expect(action.type).toBe('edit_file');
    if (action.type !== 'edit_file') return;
    expect(action.hunks).toHaveLength(2);
    expect(action.hunks[0].search.trim()).toBe('// реализация метода');
    expect(action.hunks[0].replace.trim()).toBe("return $this->request('GET', $url);");
    expect(action.hunks[1].search.trim()).toBe('// реализация метода post');
    expect(action.hunks[1].replace.trim()).toBe(
      "return $this->request('POST', $url, $data);",
    );
  });

  it('parses canonical SEARCH/=======/REPLACE and ignores trailing text after REPLACE', () => {
    const parsed = parseXmlActions(`
<thought>Canonical hunk.</thought>
<edit_file path="src/Foo.php">
<<<<<<< SEARCH
old
=======
new
>>>>>>> REPLACE
trailing should not be in replace
</edit_file>
`);
    expect(parsed.parseErrors).toEqual([]);
    const action = parsed.actions[0];
    expect(action.type).toBe('edit_file');
    if (action.type !== 'edit_file') return;
    expect(action.hunks).toEqual([{ search: 'old', replace: 'new' }]);
  });

  it('keeps git conflict markers inside SEARCH and a clean REPLACE', () => {
    const parsed = parseXmlActions(`
<edit_file path="src/Greeter.php">
<<<<<<< SEARCH
<<<<<<< HEAD
        return sprintf('Hi, %s!', $name);
=======
        return sprintf('Hi there, %s!', $name);
>>>>>>> feature-branch
=======
        return sprintf('Hi there, %s!', $name);
>>>>>>> REPLACE
</edit_file>
`, { conflictResolve: true });
    expect(parsed.parseErrors).toEqual([]);
    const action = parsed.actions[0];
    expect(action.type).toBe('edit_file');
    if (action.type !== 'edit_file') return;
    expect(action.hunks).toHaveLength(1);
    expect(action.hunks[0].search).toBe(
      [
        '<<<<<<< HEAD',
        "        return sprintf('Hi, %s!', $name);",
        '=======',
        "        return sprintf('Hi there, %s!', $name);",
        '>>>>>>> feature-branch',
      ].join('\n'),
    );
    expect(action.hunks[0].replace).toBe("        return sprintf('Hi there, %s!', $name);");
    const before = `<?php
<<<<<<< HEAD
        return sprintf('Hi, %s!', $name);
=======
        return sprintf('Hi there, %s!', $name);
>>>>>>> feature-branch
}
`;
    const after = applySearchReplace(before, action.hunks[0].search, action.hunks[0].replace);
    expect(validateConflictEdit({
      before,
      after,
      replaceBodies: [action.hunks[0].replace],
    })).toEqual({ isValid: true, error: null });
    expect(after).not.toContain('<<<<<<<');
    expect(after).toContain("return sprintf('Hi there, %s!', $name);");
  });

  it('parses start_stage and complete_stage without treating them as file actions', () => {
    const parsed = parseXmlActions(`
<start_stage name="Этап 1: Подготовка"/>
<thought>Начинаю этап.</thought>
<create_file path="config.json">{}</create_file>
`);
    expect(parsed.stages).toEqual([
      { type: 'start_stage', name: 'Этап 1: Подготовка' },
    ]);
    expect(parsed.actions.map((a) => a.type)).toEqual(['create_file']);
    expect(parsed.parseErrors).toEqual([]);
  });

  it('parses a closing stage tag and reports a missing name', () => {
    const parsed = parseXmlActions(`
<thought>Закрываю этап.</thought>
<complete_stage name="Stage 1: Preparation"></complete_stage>
<start_stage/>
`);
    expect(parsed.stages).toEqual([
      { type: 'complete_stage', name: 'Stage 1: Preparation' },
    ]);
    expect(parsed.parseErrors).toHaveLength(1);
    expect(parsed.parseErrors[0].toolName).toBe('start_stage');
    expect(parsed.parseErrors[0].content).toMatch(/missing name/i);
  });

  it('parses a hunk that omits >>>>>>> REPLACE before </edit_file>', () => {
    const parsed = parseXmlActions(`
<thought>Broken markers.</thought>
<edit_file path="src/Foo.php">
<<<<<<< SEARCH
old
=======
new without REPLACE marker
</edit_file>
`);
    expect(parsed.parseErrors).toEqual([]);
    const action = parsed.actions[0];
    expect(action.type).toBe('edit_file');
    if (action.type !== 'edit_file') return;
    expect(action.hunks).toEqual([{ search: 'old', replace: 'new without REPLACE marker' }]);
  });

  it('keeps a code fence inside an unclosed REPLACE out of SEARCH', () => {
    const parsed = parseXmlActions(`
<thought>Expand the doc.</thought>
<edit_file path="how-to-giga-chat-own-key.md">
<<<<<<< SEARCH
### Как запустить ИИ с собственным ключом

1. Идем в cloud.ru -> регаемся -> получаем ключ
=======
### Как запустить ИИ с собственным ключом через cloud.ru

\`\`\`python
import requests
\`\`\`
</edit_file>
`);
    expect(parsed.parseErrors).toEqual([]);
    const action = parsed.actions[0];
    expect(action.type).toBe('edit_file');
    if (action.type !== 'edit_file') return;
    expect(action.hunks).toHaveLength(1);
    expect(action.hunks[0].search).toBe(
      '### Как запустить ИИ с собственным ключом\n\n1. Идем в cloud.ru -> регаемся -> получаем ключ',
    );
    expect(action.hunks[0].replace).toContain('```python');
    expect(action.hunks[0].replace).toContain('import requests');
    expect(action.hunks[0].search).not.toContain('```');
  });

  it('splits two unclosed hunks on the next SEARCH marker', () => {
    const parsed = parseXmlActions(`
<thought>Two unclosed hunks.</thought>
<edit_file path="src/Foo.php">
<<<<<<< SEARCH
old-a
=======
new-a
<<<<<<< SEARCH
old-b
=======
new-b
</edit_file>
`);
    expect(parsed.parseErrors).toEqual([]);
    const action = parsed.actions[0];
    expect(action.type).toBe('edit_file');
    if (action.type !== 'edit_file') return;
    expect(action.hunks).toEqual([
      { search: 'old-a', replace: 'new-a' },
      { search: 'old-b', replace: 'new-b' },
    ]);
  });
});

describe('editFileEmptyHunksMessage', () => {
  it('mentions missing ======= when SEARCH and REPLACE markers exist', () => {
    const msg = editFileEmptyHunksMessage(
      'src/Foo.php',
      '<<<<<<< SEARCH\nold\n>>>>>>> REPLACE\nnew',
    );
    expect(msg).toMatch(/src\/Foo\.php/);
    expect(msg).toMatch(/=======/);
    expect(msg).toMatch(/missing/i);
  });

  it('mentions missing markers when none are present', () => {
    const msg = editFileEmptyHunksMessage('src/Foo.php', 'just some text');
    expect(msg).toMatch(/no <<<<<<< SEARCH/i);
  });

  it('mentions a missing REPLACE marker when SEARCH and ======= remain unreadable', () => {
    const msg = editFileEmptyHunksMessage(
      'src/Foo.php',
      '=======\n<<<<<<< SEARCH\nold\n',
    );
    expect(msg).toMatch(/>>>>>>> REPLACE is missing/i);
  });
});

describe('applySearchReplace', () => {
  it('replaces a unique SEARCH', () => {
    const next = applySearchReplace('hello world', 'world', 'there');
    expect(next).toBe('hello there');
  });

  it('rejects non-unique SEARCH', () => {
    expect(() => applySearchReplace('aa aa aa', 'aa', 'bb')).toThrow(/matches 3 times/i);
  });

  it('rejects non-unique fuzzy SEARCH', () => {
    const content = 'foo  bar\nbaz\nfoo   bar\n';
    expect(() => applySearchReplace(content, 'foo bar', 'qux')).toThrow(/fuzzy|matches/i);
  });

  it('throws when SEARCH is missing', () => {
    expect(() => applySearchReplace('abc', 'zzz', 'y')).toThrow(/not found/i);
  });

  it('replaces a unique region when SEARCH drops blank lines', () => {
    const file = 'head\n\nfoo\n\n\nbar\ntail\n';
    const next = applySearchReplace(file, 'foo\n\nbar', 'foo\nbaz');
    expect(next).toBe('head\n\nfoo\nbaz\ntail\n');
  });

  it('rejects a blank-collapsed SEARCH that matches twice', () => {
    const file = 'foo\n\nbar\nfoo\n\n\nbar\n';
    expect(() => applySearchReplace(file, 'foo\nbar', 'qux')).toThrow(/blank lines ignored/i);
  });

  it('does not treat a blank-only SEARCH as a match', () => {
    expect(() => applySearchReplace('a\n\nb\n', '\n\n\n', 'x')).toThrow(/not found/i);
  });

  it('names the first differing line without dumping the file', () => {
    expect(() => applySearchReplace('alpha\n\nbeta\ngamma\n', 'alpha\nbeta\nDELTA\n', 'x')).toThrow(
      /First mismatch near line 4: file has "gamma", SEARCH has "DELTA"/,
    );
  });
});

describe('parseDisplaySegments', () => {
  it('shows from→to for rename_file', () => {
    const segs = parseDisplaySegments(
      `<thought>x</thought>\n<rename_file from="a.php" to="b/a.php"/>`,
    );
    const action = segs.find((s) => s.kind === 'action');
    expect(action && action.kind === 'action' && action.path).toBe('a.php → b/a.php');
  });

  it('hides a create_file body when the closing tag is a different action', () => {
    const segs = parseDisplaySegments(
      '<thought>ok</thought>\n<create_file path="game.js">\nSECRET_BODY\n</edit_file>\nОтчёт готов.\n<done />',
    );
    const texts = segs.filter((s) => s.kind === 'text').map((s) => (s.kind === 'text' ? s.body : ''));
    expect(texts.join('\n')).not.toContain('SECRET_BODY');
    expect(texts.join('\n')).toContain('Отчёт готов.');
    const action = segs.find((s) => s.kind === 'action' && s.name === 'create_file');
    expect(action && action.kind === 'action' && action.incomplete).toBe(true);
    expect(action && action.kind === 'action' && action.body).toContain('SECRET_BODY');
    const final = segmentsForFinalReply(segs.filter((s) => s.kind !== 'done'));
    const finalText = final
      .filter((s) => s.kind === 'text')
      .map((s) => (s.kind === 'text' ? s.body : ''))
      .join('\n');
    expect(finalText).not.toContain('SECRET_BODY');
    expect(finalText).toContain('Отчёт готов.');
  });

  it('marks incomplete create_file without synthesizing a closer in formatActionXml', () => {
    const segs = parseDisplaySegments(
      `<create_file path="src/Foo.php">\n<?php\necho 1;\n`,
    );
    const action = segs.find((s) => s.kind === 'action');
    expect(action && action.kind === 'action' && action.incomplete).toBe(true);
    if (action && action.kind === 'action') {
      const xml = formatActionXml(action);
      expect(xml).toContain('incomplete');
      expect(xml).not.toMatch(/<\/create_file>\s*$/);
    }
  });
});

describe('segmentsForFinalReply', () => {
  it('promotes thought to text when there is no plain-text body', () => {
    const segs = parseDisplaySegments(
      `<thought>Да, я умею писать код на PHP.</thought>\n<done />`,
    ).filter((s) => s.kind !== 'done');
    const final = segmentsForFinalReply(segs);
    expect(final).toEqual([{ kind: 'text', body: 'Да, я умею писать код на PHP.' }]);
  });

  it('hides a context tag and keeps the user-facing report', () => {
    const segs = parseDisplaySegments(
      '<context_tag>\nsecret summary\n</context_tag>\n<thought>Done.</thought>\nГотово.\n<done />',
    );
    const tag = segs.find((s) => s.kind === 'context_tag');
    expect(tag).toMatchObject({ kind: 'context_tag', body: 'secret summary' });
    const visible = segmentsForFinalReply(segs.filter((s) => s.kind !== 'done'));
    expect(visible.some((s) => s.kind === 'context_tag')).toBe(false);
    expect(visible.some((s) => s.kind === 'text' && s.body.includes('secret summary'))).toBe(false);
    expect(visible.some((s) => s.kind === 'text' && s.body.includes('Готово.'))).toBe(true);
  });

  it('does not promote a thought when the reply also changes files', () => {
    const segs = parseDisplaySegments(
      '<thought>Создам основу проекта.</thought>\n<create_file path="Dockerfile">FROM php</create_file>\n<done />',
    ).filter((s) => s.kind !== 'done');
    const final = segmentsForFinalReply(segs);
    expect(final.some((s) => s.kind === 'text')).toBe(false);
    expect(final.some((s) => s.kind === 'thought')).toBe(false);
    expect(final.some((s) => s.kind === 'action')).toBe(true);
  });

  it('hides thought and keeps the user-facing report when present', () => {
    const segs = parseDisplaySegments(
      `<thought>Done.</thought>\nБыла добавлена страница.\n<done />`,
    ).filter((s) => s.kind !== 'done');
    const final = segmentsForFinalReply(segs);
    expect(final.some((s) => s.kind === 'thought')).toBe(false);
    expect(final).toHaveLength(1);
    expect(final[0]).toMatchObject({ kind: 'text', body: expect.stringContaining('Была добавлена страница.') });
  });

  it('hides leaked control tokens and does not promote the thought next to actions', () => {
    const segs = parseDisplaySegments(
      [
        '<start_stage name="Этап 1"/>',
        '<edit_file path="js/level.js"></edit_file>',
        '<complete_stage name="Этап 1"/>',
        '</assistant<|channel|>analysis<|message|>Need to close tags correctly. It\'s close.',
        '<thought>Этап 1 выполнен, уровень переведён на фиксированный массив.</thought>',
        '<done />',
      ].join('\n'),
    );
    const final = segmentsForFinalReply(segs.filter((s) => s.kind !== 'done'));
    const finalText = final
      .filter((s) => s.kind === 'text')
      .map((s) => (s.kind === 'text' ? s.body : ''))
      .join('\n');
    expect(finalText).not.toContain('channel');
    expect(finalText).not.toContain('</assistant');
    expect(finalText).not.toContain('Need to close tags');
    expect(finalText).not.toContain('Этап 1 выполнен');
    expect(final.some((s) => s.kind === 'action' && s.name === 'edit_file')).toBe(true);
  });

  it('keeps a plain report that does not contain control tokens', () => {
    const segs = parseDisplaySegments('<thought>Done.</thought>\nГотово.\n<done />').filter(
      (s) => s.kind !== 'done',
    );
    const final = segmentsForFinalReply(segs);
    expect(final).toEqual([{ kind: 'text', body: expect.stringContaining('Готово.') }]);
  });

  it('hides an unclosed control-token prefix while the reply is still streaming', () => {
    const segs = parseDisplaySegments('<thought>Ещё пишу.</thought>\n<|channel');
    const texts = segs.filter((s) => s.kind === 'text');
    expect(texts).toEqual([]);
    expect(segs.some((s) => s.kind === 'thought')).toBe(true);
  });
});

describe('numberFileLines', () => {
  it('prefixes each line with a 1-based number and keeps a trailing newline', () => {
    expect(numberFileLines('a\nb\n')).toBe('1|a\n2|b\n');
    expect(numberFileLines('only')).toBe('1|only');
    expect(numberFileLines('')).toBe('');
  });
});

describe('formatReadFileForModel', () => {
  it('numbers the body and warns that the prefix is not file text', () => {
    const out = formatReadFileForModel('internal/handlers/api.go', 'package handlers\n\nfunc main() {}\n');
    expect(out).toContain('РЕЗУЛЬТАТ read_file для internal/handlers/api.go:');
    expect(out).toContain('Не копируй его в SEARCH/REPLACE.');
    expect(out).toContain('Showing lines 1 to 3 of 3 total lines.');
    expect(out).toContain('1|package handlers\n2|\n3|func main() {}');
  });

  it('returns an absolute line range and omits lines outside it', () => {
    const out = formatReadFileForModel('src/main.ts', 'alpha\nbeta\ngamma\ndelta\n', {
      startLine: 2,
      endLine: 4,
    });
    expect(out).toContain('Showing lines 2 to 4 of 4 total lines.');
    expect(out).toContain('2|beta\n3|gamma\n4|delta');
    expect(out).not.toContain('alpha');
  });

  it('rejects a start line past the end of the requested range', () => {
    const out = formatReadFileForModel('src/main.ts', 'a\nb\nc\n', { startLine: 5, endLine: 3 });
    expect(out).toContain('Error (read_file src/main.ts):');
    expect(out).toContain('cannot be greater than end_line');
  });
});

describe('executeXmlActions', () => {
  it('returns SEARCH mismatch error with read_file hint and does NOT say file not found', async () => {
    const mockFs = {
      exists: vi.fn(async () => true),
      readFile: vi.fn(async () => 'const a = 1;\n'),
      writeFile: vi.fn(async () => {}),
    } as unknown as any;

    const results = await executeXmlActions(
      [
        {
          type: 'edit_file',
          path: 'script.js',
          body: '',
          hunks: [{ search: 'const nonExistent = 2;', replace: 'const a = 2;' }],
        },
      ],
      {
        fs: mockFs,
        mode: 'agent',
        onFsChanged: async () => {},
        confirmDangerous: async () => true,
      },
    );

    expect(results).toHaveLength(1);
    expect(results[0].toolName).toBe('edit_file');
    expect(results[0].content).toContain('SEARCH block not found in file');
    expect(results[0].content).toContain('First mismatch: SEARCH line "const nonExistent = 2;" was not found.');
    expect(results[0].content).toContain(
      'The file is unchanged. Do not call <read_file> again. Rebuild SEARCH from the read_file result you already have and copy every blank line as it is.',
    );
    expect(results[0].content).not.toContain('Call <read_file> to see current lines');
    expect(results[0].content).not.toContain('file not found. Use <create_file>');
  });

  it('rejects edit_file that leaves conflict markers unresolved', async () => {
    const conflict = `<<<<<<< HEAD
cur
=======
inc
>>>>>>> feature
`;
    const mockFs = {
      exists: vi.fn(async () => true),
      readFile: vi.fn(async () => conflict),
      writeFile: vi.fn(async () => {}),
    } as unknown as any;

    const results = await executeXmlActions(
      [
        {
          type: 'edit_file',
          path: 'a.php',
          body: '',
          hunks: [{ search: conflict.trimEnd(), replace: conflict.trimEnd() }],
        },
      ],
      {
        fs: mockFs,
        mode: 'agent',
        conflictResolve: true,
        onFsChanged: async () => {},
        confirmDangerous: async () => true,
      },
    );

    expect(results).toHaveLength(1);
    expect(results[0].content).toContain('Error: edit_file for a.php rejected');
    expect(results[0].content).toMatch(/REPLACE содержит маркеры|не уменьшилось/);
    expect(mockFs.writeFile).not.toHaveBeenCalled();
  });

  it('writes an edit that still contains conflict markers outside a conflict session', async () => {
    const conflict = `<<<<<<< HEAD
cur
=======
inc
>>>>>>> feature
`;
    let stored = conflict;
    const mockFs = {
      exists: vi.fn(async () => true),
      readFile: vi.fn(async () => stored),
      writeFile: vi.fn(async (_path: string, next: string) => {
        stored = next;
      }),
    } as unknown as any;

    const results = await executeXmlActions(
      [
        {
          type: 'edit_file',
          path: 'a.php',
          body: '',
          hunks: [{ search: 'cur', replace: 'kept' }],
        },
      ],
      {
        fs: mockFs,
        mode: 'agent',
        onFsChanged: async () => {},
        confirmDangerous: async () => true,
      },
    );

    expect(results[0].content).not.toContain('rejected');
    expect(mockFs.writeFile).toHaveBeenCalled();
  });

  it('reports standard file not found when file does not exist on disk', async () => {
    const mockFs = {
      exists: vi.fn(async () => false),
      readFile: vi.fn(async () => ''),
      writeFile: vi.fn(async () => {}),
    } as unknown as any;

    const results = await executeXmlActions(
      [
        {
          type: 'edit_file',
          path: 'missing.js',
          body: '',
          hunks: [{ search: 'const a = 1;', replace: 'const a = 2;' }],
        },
      ],
      {
        fs: mockFs,
        mode: 'agent',
        onFsChanged: async () => {},
        confirmDangerous: async () => true,
      },
    );

    expect(results).toHaveLength(1);
    expect(results[0].toolName).toBe('edit_file');
    expect(results[0].content).toContain(
      'Error (edit_file missing.js): file not found. Use <create_file> or <rename_file>',
    );
    expect(results[0].content).toContain('(path does not exist)');
  });

  it('reports non-unique SEARCH block without file not found message', async () => {
    const mockFs = {
      exists: vi.fn(async () => true),
      readFile: vi.fn(async () => 'line\nline\n'),
      writeFile: vi.fn(async () => {}),
    } as unknown as any;

    const results = await executeXmlActions(
      [
        {
          type: 'edit_file',
          path: 'script.js',
          body: '',
          hunks: [{ search: 'line', replace: 'newline' }],
        },
      ],
      {
        fs: mockFs,
        mode: 'agent',
        onFsChanged: async () => {},
        confirmDangerous: async () => true,
      },
    );

    expect(results).toHaveLength(1);
    expect(results[0].toolName).toBe('edit_file');
    expect(results[0].content).toContain(
      'SEARCH block matches 2 times in the file; it must be unique.',
    );
    expect(results[0].content).not.toContain('file not found');
  });

  it('reports file not found when readFile throws a missing file error', async () => {
    const mockFs = {
      exists: vi.fn(async () => true),
      readFile: vi.fn(async () => {
        throw new Error('Файл не найден: script.js');
      }),
      writeFile: vi.fn(async () => {}),
    } as unknown as any;

    const results = await executeXmlActions(
      [
        {
          type: 'edit_file',
          path: 'script.js',
          body: '',
          hunks: [{ search: 'foo', replace: 'bar' }],
        },
      ],
      {
        fs: mockFs,
        mode: 'agent',
        onFsChanged: async () => {},
        confirmDangerous: async () => true,
      },
    );

    expect(results).toHaveLength(1);
    expect(results[0].toolName).toBe('edit_file');
    expect(results[0].content).toContain(
      'Error (edit_file script.js): file not found. Use <create_file>',
    );
    expect(results[0].content).toContain('Файл не найден');
  });

  it('acks a successful edit without echoing the file body', async () => {
    let body = 'const a = 1;\n';
    const mockFs = {
      exists: vi.fn(async () => true),
      readFile: vi.fn(async () => body),
      writeFile: vi.fn(async (_path: string, next: string) => {
        body = next;
      }),
    } as unknown as any;

    const results = await executeXmlActions(
      [
        {
          type: 'edit_file',
          path: 'js/level.js',
          body: '',
          hunks: [{ search: 'const a = 1;', replace: 'const a = 2;' }],
        },
      ],
      {
        fs: mockFs,
        mode: 'agent',
        onFsChanged: async () => {},
        confirmDangerous: async () => true,
      },
    );

    const ack = results[0].content;
    expect(ack).toContain('Applied Diff Hunk:');
    expect(ack).toContain('-const a = 1;');
    expect(ack).toContain('+const a = 2;');
    expect(ack).not.toContain('РЕЗУЛЬТАТ edit_file');
    expect(formatWriteAck('js/level.js', 'a\nb\n')).toBe(
      'РЕЗУЛЬТАТ create_file для js/level.js: OK, файл ~2 строк.',
    );
  });

  it('reads a line range with absolute numbers and the whole file without them', async () => {
    const body = 'alpha\nbeta\ngamma\ndelta\n';
    const mockFs = {
      readFile: vi.fn(async () => body),
    } as unknown as any;
    const ctx = {
      fs: mockFs,
      mode: 'agent' as const,
      onFsChanged: async () => {},
      confirmDangerous: async () => true,
    };

    const ranged = await executeXmlActions(
      [{ type: 'read_file', path: 'src/main.ts', startLine: 2, endLine: 4 }],
      ctx,
    );
    expect(ranged[0].content).toContain('Showing lines 2 to 4 of 4 total lines.');
    expect(ranged[0].content).toContain('2|beta');
    expect(ranged[0].content).toContain('4|delta');
    expect(ranged[0].content).not.toContain('alpha');

    const whole = await executeXmlActions([{ type: 'read_file', path: 'src/main.ts' }], ctx);
    expect(whole[0].content).toContain('1|alpha');
    expect(whole[0].content).toContain('Showing lines 1 to 4 of 4 total lines.');
    expect(parseDocumentBytes).not.toHaveBeenCalled();
  });

  it('refuses a conflict read without a range and cuts a window wider than 400 lines', async () => {
    const lines = Array.from({ length: 500 }, (_, i) => `line-${i + 1}`);
    const mockFs = {
      readFile: vi.fn(async () => lines.join('\n')),
    } as unknown as any;
    const ctx = {
      fs: mockFs,
      mode: 'agent' as const,
      conflictResolve: true,
      onFsChanged: async () => {},
      confirmDangerous: async () => true,
    };

    const missing = await executeXmlActions([{ type: 'read_file', path: 'src/main.ts' }], ctx);
    expect(missing[0].content).toContain('pass start_line and end_line');
    expect(missing[0].content).not.toContain('line-1');
    expect(mockFs.readFile).not.toHaveBeenCalled();

    const wide = await executeXmlActions(
      [{ type: 'read_file', path: 'src/main.ts', startLine: 10, endLine: 500 }],
      ctx,
    );
    expect(wide[0].content).toContain('Showing lines 10 to 409 of 500 total lines.');
    expect(wide[0].content).toContain('10|line-10');
    expect(wide[0].content).toContain('409|line-409');
    expect(wide[0].content).not.toContain('410|line-410');
    expect(wide[0].content).toContain('Range truncated to 400 lines');
  });

  it('parses xlsx in read_file, shows парсинг... while waiting, and keeps absolute lines', async () => {
    const seen: (string | null)[] = [];
    vi.mocked(parseDocumentBytes).mockReset();
    vi.mocked(parseDocumentBytes).mockImplementation(async () => {
      seen.push('during');
      return { text: '## Лист: Data\n\n| a |', totalLines: 10, startLine: 1 };
    });
    const mockFs = {
      readFile: vi.fn(async () => 'binary-garbage'),
      readBytes: vi.fn(async () => new Uint8Array([1, 2, 3])),
    } as unknown as any;
    const results = await executeXmlActions([{ type: 'read_file', path: 'sheets/book.xlsx' }], {
      fs: mockFs,
      mode: 'agent',
      onFsChanged: async () => {},
      confirmDangerous: async () => true,
      onToolStatus: (line) => seen.push(line),
    });
    expect(seen).toEqual(['парсинг...', 'during', null]);
    expect(mockFs.readFile).not.toHaveBeenCalled();
    expect(mockFs.readBytes).toHaveBeenCalledWith('sheets/book.xlsx');
    expect(results[0].content).toContain('Showing lines 1 to 3 of 10 total lines.');
    expect(results[0].content).toContain('1|## Лист: Data');
    expect(results[0].content).toContain('3|| a |');
  });

  it('numbers a parsed slice from its absolute start line', async () => {
    vi.mocked(parseDocumentBytes).mockReset();
    vi.mocked(parseDocumentBytes).mockResolvedValue({
      text: 'row',
      totalLines: 40,
      startLine: 12,
    });
    const results = await executeXmlActions(
      [{ type: 'read_file', path: 'notes.pdf', startLine: 12, endLine: 12 }],
      {
        fs: { readBytes: async () => new Uint8Array([1]) } as unknown as any,
        mode: 'ask',
        onFsChanged: async () => {},
        confirmDangerous: async () => true,
      },
    );
    expect(results[0].content).toContain('Showing lines 12 to 12 of 40 total lines.');
    expect(results[0].content).toContain('12|row');
  });

  it('rejects create_file and edit_file for xlsx and pdf without writing', async () => {
    const writeFile = vi.fn();
    const createFile = vi.fn();
    const fs = {
      writeFile,
      createFile,
      exists: async () => true,
      readFile: async () => 'x',
    } as unknown as any;
    const ctx = {
      fs,
      mode: 'agent' as const,
      onFsChanged: async () => {},
      confirmDangerous: async () => true,
    };
    const [edited] = await executeXmlActions(
      [{ type: 'edit_file', path: 'a.xlsx', hunks: [], body: 'x' }],
      ctx,
    );
    const [created] = await executeXmlActions(
      [{ type: 'create_file', path: 'scan.pdf', content: 'hello' }],
      ctx,
    );
    expect(edited.content).toContain('xlsx and pdf are read-only');
    expect(created.content).toContain('xlsx and pdf are read-only');
    expect(writeFile).not.toHaveBeenCalled();
    expect(createFile).not.toHaveBeenCalled();
  });

  it('announces only the explore tool that runs in plan mode', async () => {
    const mockFs = {
      readFile: vi.fn(async () => 'alpha\n'),
    } as unknown as any;
    const beforeExplore = vi.fn(async () => {});
    const results = await executeXmlActions(
      [
        { type: 'read_file', path: 'a.ts' },
        { type: 'read_file', path: 'b.ts' },
      ],
      {
        fs: mockFs,
        mode: 'plan',
        onFsChanged: async () => {},
        confirmDangerous: async () => true,
        beforeExplore,
      },
    );
    expect(beforeExplore).toHaveBeenCalledTimes(2);
    expect(beforeExplore.mock.calls[0][0].path).toBe('a.ts');
    expect(beforeExplore.mock.calls[1][0].path).toBe('b.ts');
    expect(mockFs.readFile).toHaveBeenCalledTimes(2);
    expect(results[1].content).not.toContain('Skipped');
  });

  it('acks an edit with a local hunk and omits distant unchanged lines', () => {
    const oldBody = ['FAR_UNCHANGED_TOKEN', 'b', 'c', 'old line', 'e', 'f'].join('\n') + '\n';
    const ack = createDiffAck('js/level.js', oldBody, oldBody.replace('old line', 'new line'));
    expect(ack).toContain('<tool_output>');
    expect(ack).toContain('Changes: +1, -1');
    expect(ack).toContain('-old line');
    expect(ack).toContain('+new line');
    expect(ack).not.toContain('FAR_UNCHANGED_TOKEN');
  });

  it('reports an edit that does not change the file', () => {
    expect(createDiffAck('a.ts', 'same\n', 'same\n')).toBe(
      '<tool_output>\nFile "a.ts" parsed. No changes were made.\n</tool_output>',
    );
  });

  it('truncates a huge edit hunk', () => {
    const oldBody = Array.from({ length: DIFF_HUNK_LINE_CAP + 5 }, (_, i) => `old ${i}`).join('\n') + '\n';
    const newBody = Array.from({ length: DIFF_HUNK_LINE_CAP + 5 }, (_, i) => `new ${i}`).join('\n') + '\n';
    const ack = createDiffAck('big.ts', oldBody, newBody);
    expect(ack).toContain('Diff truncated. Call <read_file> for the full file.');
    expect(ack).not.toContain(`-old ${DIFF_HUNK_LINE_CAP + 4}`);
  });

  it('keeps env values in the edit hunk while masking is disabled', () => {
    const ack = formatEditAck('.env', 'TOKEN=hunter2\n', 'TOKEN=secret99\n');
    expect(ack).toContain('hunter2');
    expect(ack).toContain('secret99');
    expect(ack).toContain('TOKEN=');
  });

  it('formats a full state-sync view with numbered lines', () => {
    const ack = formatStateSyncAck('js/level.js', 'const a = 2;\n');
    expect(ack).toContain('Here is the complete current view of the file after multiple edits.');
    expect(ack).toContain('1|const a = 2;');
  });
});

describe('search_code', () => {
  it('parses a body query with path filter and regex', () => {
    const parsed = parseXmlActions(`
<thought>Find the hook.</thought>
<search_code path_filter="src/" regex="true">export const useAuth</search_code>
`);
    expect(parsed.parseErrors).toEqual([]);
    expect(parsed.actions).toEqual([
      {
        type: 'search_code',
        query: 'export const useAuth',
        pathFilter: 'src',
        regex: true,
      },
    ]);
  });

  it('keeps quotes and a redirect inside the tag body', () => {
    const parsed = parseXmlActions('<search_code>"foo bar" > out</search_code>');
    expect(parsed.parseErrors).toEqual([]);
    expect(parsed.actions).toEqual([
      { type: 'search_code', query: '"foo bar" > out', regex: false },
    ]);
  });

  it('still parses the legacy query attribute', () => {
    const parsed = parseXmlActions(`
<thought>Find the hook.</thought>
<search_code query="export const useAuth" path_filter="src/" regex="true"/>
`);
    expect(parsed.parseErrors).toEqual([]);
    expect(parsed.actions).toEqual([
      {
        type: 'search_code',
        query: 'export const useAuth',
        pathFilter: 'src',
        regex: true,
      },
    ]);
  });

  it('reports a missing query when the body and attribute are empty', () => {
    const parsed = parseXmlActions('<search_code path_filter="src/"></search_code>');
    expect(parsed.actions).toEqual([]);
    expect(parsed.parseErrors[0].content).toContain('Error (search_code): missing query');
    expect(parsed.parseErrors[0].content).toContain('<search_code>query</search_code>');
  });

  it('reports an unclosed search_code tag as a parse error', () => {
    const parsed = parseXmlActions('<thought>Find it.</thought>\n<search_code>useAuth');
    expect(parsed.actions).toEqual([]);
    expect(parsed.parseErrors[0].toolName).toBe('search_code');
    expect(parsed.parseErrors[0].content).toMatch(/unclosed/i);
  });

  it('rejects an invalid regular expression before searching', () => {
    const parsed = parseXmlActions(`
<thought>Bad pattern.</thought>
<search_code regex="true">(</search_code>
`);
    expect(parsed.actions).toEqual([]);
    expect(parsed.parseErrors[0].content).toContain('Error (search_code): invalid regular expression');
  });

  it('formats content hits with absolute line numbers and drops filename-only hits', () => {
    const out = formatSearchCodeResult('useAuth', 'src', [
      { kind: 'file', path: 'src/auth.ts', score: 1 },
      {
        kind: 'content',
        path: 'src/auth.ts',
        score: 1,
        line: 12,
        snippet: [
          { line: 10, text: 'import { x } from "./x";' },
          { line: 12, text: 'export const useAuth' },
        ],
      },
    ]);
    expect(out).toContain('РЕЗУЛЬТАТ search_code query="useAuth" path_filter="src":');
    expect(out).toContain('src/auth.ts:12');
    expect(out).toContain('10|import { x } from "./x";');
    expect(out).toContain('12|export const useAuth');
    expect(out).not.toContain('WHOLE_FILE_BODY');
  });

  it('says there are no matches', () => {
    expect(formatSearchCodeResult('missing', undefined, [])).toContain('совпадений нет.');
  });

  it('returns search hits and a disabled error', async () => {
    vi.mocked(isProjectSearchAvailable).mockReturnValue(true);
    vi.mocked(searchProject).mockResolvedValue([
      {
        kind: 'content',
        path: 'src/auth.ts',
        score: 1,
        line: 3,
        snippet: [{ line: 3, text: 'export const useAuth = () => {}' }],
      },
    ]);
    const ctx = {
      fs: {} as never,
      mode: 'agent' as const,
      onFsChanged: async () => {},
      confirmDangerous: async () => true,
    };
    const found = await executeXmlActions(
      [{ type: 'search_code', query: 'useAuth', pathFilter: 'src', regex: false }],
      ctx,
    );
    expect(searchProject).toHaveBeenCalledWith('useAuth', 40, 'src', true, false);
    expect(found[0].content).toContain('src/auth.ts:3');
    expect(found[0].content).toContain('3|export const useAuth = () => {}');

    vi.mocked(isProjectSearchAvailable).mockReturnValue(false);
    const disabled = await executeXmlActions(
      [{ type: 'search_code', query: 'useAuth', regex: false }],
      ctx,
    );
    expect(disabled[0].content).toBe('Error (search_code): project search is disabled.');
  });
});

describe('http chat protocol', () => {
  it('parses http_request with and without need_body', () => {
    const flagged = parseXmlActions('<http_request path="api.http" line="4" need_body/>', {
      httpClient: true,
    });
    expect(flagged.actions).toEqual([
      { type: 'http_request', path: 'api.http', line: 4, needBody: true },
    ]);
    const quoted = parseXmlActions('<http_request path="api.http" line="4" need_body="true"/>', {
      httpClient: true,
    });
    expect(quoted.actions).toEqual([
      { type: 'http_request', path: 'api.http', line: 4, needBody: true },
    ]);
    const plain = parseXmlActions('<http_request path="api.http" line="4"/>', { httpClient: true });
    expect(plain.actions).toEqual([
      { type: 'http_request', path: 'api.http', line: 4, needBody: false },
    ]);
  });

  it('replaces a line range in an http chat and rejects SEARCH/REPLACE', () => {
    const edit = parseXmlActions(
      '<edit_file path="api.http" start_line="2" end_line="3">\nnew\n</edit_file>',
      { httpClient: true },
    );
    expect(edit.parseErrors).toEqual([]);
    expect(edit.actions).toEqual([
      {
        type: 'edit_file',
        path: 'api.http',
        hunks: [],
        body: 'new',
        lineRange: { startLine: 2, endLine: 3 },
      },
    ]);
    const search = parseXmlActions(
      `<edit_file path="api.http" start_line="1" end_line="1">
<<<<<<< SEARCH
a
=======
b
>>>>>>> REPLACE
</edit_file>`,
      { httpClient: true },
    );
    expect(search.actions).toEqual([]);
    expect(search.parseErrors[0]?.content).toContain('SEARCH/REPLACE');

    const normal = parseXmlActions(`<edit_file path="a.js">
<<<<<<< SEARCH
a
=======
b
>>>>>>> REPLACE
</edit_file>`);
    expect(normal.actions[0]).toMatchObject({
      type: 'edit_file',
      path: 'a.js',
      hunks: [{ search: 'a', replace: 'b' }],
    });
    const normalEdit = normal.actions[0];
    expect(normalEdit?.type === 'edit_file' ? normalEdit.lineRange : 'not-edit').toBeUndefined();
  });

  it('replaces an inclusive line range and deletes it when the body is empty', () => {
    expect(replaceFileLineRange('a\nb\nc\n', 2, 3, 'B\nC')).toEqual({ ok: true, text: 'a\nB\nC\n' });
    expect(replaceFileLineRange('a\nb\nc\n', 2, 2, '')).toEqual({ ok: true, text: 'a\nc\n' });
    const outside = replaceFileLineRange('a\n', 4, 4, 'z');
    expect(outside.ok).toBe(false);
    if (!outside.ok) expect(outside.error).toContain('outside the file');
  });

  it('runs every allowed tag on the bound file', async () => {
    const writeFile = vi.fn(async () => {});
    const mockFs = {
      exists: vi.fn(async () => true),
      readFile: vi.fn(async () => 'one\ntwo\nthree\n'),
      writeFile,
    } as unknown as any;
    const ctx = {
      fs: mockFs,
      mode: 'agent' as const,
      onFsChanged: async () => {},
      confirmDangerous: async () => true,
      httpClient: { path: 'api.http' },
    };
    const edited = await executeXmlActions(
      [
        {
          type: 'edit_file',
          path: 'api.http',
          hunks: [],
          body: 'TWO',
          lineRange: { startLine: 2, endLine: 2 },
        },
        { type: 'read_file', path: 'api.http' },
      ],
      ctx,
    );
    expect(writeFile).toHaveBeenCalledWith('api.http', 'one\nTWO\nthree\n', false);
    expect(edited[1]?.content).toContain('two');
    expect(edited[1]?.content).not.toContain('один шаг — один тег');

    writeFile.mockClear();
    const foreign = await executeXmlActions(
      [{ type: 'create_file', path: 'api.http', content: 'nope' }],
      ctx,
    );
    expect(foreign[0]?.content).toContain('not allowed in an HTTP chat');
    expect(writeFile).not.toHaveBeenCalled();

    const other = await executeXmlActions([{ type: 'read_file', path: 'other.http' }], ctx);
    expect(other[0]?.content).toContain('this chat can only read and edit api.http');

    const outside = await executeXmlActions(
      [
        {
          type: 'edit_file',
          path: 'api.http',
          hunks: [],
          body: 'x',
          lineRange: { startLine: 9, endLine: 9 },
        },
      ],
      ctx,
    );
    expect(outside[0]?.content).toContain('outside the file');
    expect(writeFile).not.toHaveBeenCalled();

    const denied = await executeXmlActions(
      [{ type: 'http_request', path: 'api.http', line: 1, needBody: false }],
      { ...ctx, httpClient: null },
    );
    expect(denied[0]?.content).toContain('available only in an HTTP chat tab');
  });
});

describe('db chat protocol', () => {
  it('parses the attribute form and the body form', () => {
    const flagged = parseXmlActions('<db conn="local" query="SELECT 1" />', { dbClient: true });
    expect(flagged.actions).toEqual([{ type: 'db', conn: 'local', query: 'SELECT 1' }]);
    const body = parseXmlActions('<db conn="local">\nSELECT id\nFROM users\nWHERE name = \'ann\'\n</db>', {
      dbClient: true,
    });
    expect(body.actions).toEqual([
      { type: 'db', conn: 'local', query: "SELECT id\nFROM users\nWHERE name = 'ann'" },
    ]);
    const empty = parseXmlActions('<db conn="local" />', { dbClient: true });
    expect(empty.actions).toEqual([]);
    expect(empty.parseErrors[0]?.content).toContain('missing query');
  });

  it('runs the bound connection and rejects another name or another tool', async () => {
    const stop = registerDbRunner('conn-1', async () => ({
      columns: ['n'],
      rows: [['42']],
      truncated: false,
      affected: null,
    }));
    const ctx = {
      fs: { exists: async () => false, readFile: async () => '', writeFile: async () => {} } as any,
      mode: 'agent' as const,
      onFsChanged: async () => {},
      confirmDangerous: async () => true,
      dbClient: { connectionId: 'conn-1', name: 'local', database: 'app' },
    };
    const [ok] = await executeXmlActions([{ type: 'db', conn: 'local', query: 'SELECT 1' }], ctx);
    expect(ok?.content).toContain('columns: n');
    expect(ok?.content).toContain('42');
    const [foreign] = await executeXmlActions([{ type: 'db', conn: 'other', query: 'SELECT 1' }], ctx);
    expect(foreign?.content).toContain('this chat can only query local');
    const [tool] = await executeXmlActions([{ type: 'read_file', path: 'a.ts' }], ctx);
    expect(tool?.content).toContain('not allowed in a database chat');
    const [outside] = await executeXmlActions(
      [{ type: 'db', conn: 'local', query: 'SELECT 1' }],
      { ...ctx, dbClient: null },
    );
    expect(outside?.content).toContain('available only in a database chat tab');
    stop();
  });
});

describe('use_mcp_tool', () => {
  const ctx = {
    fs: { exists: async () => false, readFile: async () => '', writeFile: async () => {} } as any,
    mode: 'agent' as const,
    onFsChanged: async () => {},
    confirmDangerous: async () => true,
    callMcp: async () => 'issue 1',
  };

  it('parses server, tool and JSON arguments', () => {
    const parsed = parseXmlActions(`<use_mcp_tool>
      <server_name>github</server_name>
      <tool_name>create_issue</tool_name>
      <arguments>{"title":"Hi","n":1}</arguments>
    </use_mcp_tool>`);
    expect(parsed.actions).toEqual([
      {
        type: 'use_mcp_tool',
        serverName: 'github',
        toolName: 'create_issue',
        arguments: { title: 'Hi', n: 1 },
      },
    ]);
    const bad = parseXmlActions(
      '<use_mcp_tool><server_name>github</server_name><tool_name>create_issue</tool_name><arguments>{</arguments></use_mcp_tool>',
    );
    expect(bad.actions).toEqual([]);
    expect(bad.parseErrors[0]?.content).toContain('arguments');
  });

  it('calls MCP in ask and plan and refuses special chats', async () => {
    const action = {
      type: 'use_mcp_tool' as const,
      serverName: 'github',
      toolName: 'create_issue',
      arguments: { title: 'Hi' },
    };
    const [ask] = await executeXmlActions([action], { ...ctx, mode: 'ask' });
    expect(ask?.content).toContain('<tool_response>');
    expect(ask?.content).toContain('issue 1');
    const [plan] = await executeXmlActions([action], { ...ctx, mode: 'plan' });
    expect(plan?.content).toContain('issue 1');
    expect(plan?.content).not.toContain('редактировании');
    const [http] = await executeXmlActions([action], { ...ctx, httpClient: { path: 'api.http' } });
    expect(http?.content).toContain('not allowed in an HTTP chat');
    const [db] = await executeXmlActions([action], {
      ...ctx,
      dbClient: { connectionId: '1', name: 'local', database: 'app' },
    });
    expect(db?.content).toContain('not allowed in a database chat');
  });

  it('runs several calls in order', async () => {
    const seen: string[] = [];
    const [first, second] = await executeXmlActions(
      [
        { type: 'use_mcp_tool', serverName: 's', toolName: 'one', arguments: {} },
        { type: 'use_mcp_tool', serverName: 's', toolName: 'two', arguments: {} },
      ],
      {
        ...ctx,
        callMcp: async (_server, tool) => {
          seen.push(tool);
          return tool;
        },
      },
    );
    expect(seen).toEqual(['one', 'two']);
    expect(first?.content).toContain('one');
    expect(second?.content).toContain('two');
  });
});

describe('web tools', () => {
  const ctx = {
    fs: { exists: async () => false, readFile: async () => '', writeFile: async () => {} } as any,
    mode: 'agent' as const,
    onFsChanged: async () => {},
    confirmDangerous: async () => true,
  };

  it('parses web_search and fetch_page_text', () => {
    const parsed = parseXmlActions(
      '<web_search query="rust tauri"/>\n<fetch_page_text url="https://example.com/docs"/>',
    );
    expect(parsed.actions).toEqual([
      { type: 'web_search', query: 'rust tauri' },
      { type: 'fetch_page_text', url: 'https://example.com/docs' },
    ]);
    const bad = parseXmlActions('<fetch_page_text url="ftp://files"/>');
    expect(bad.actions).toEqual([]);
    expect(bad.parseErrors[0]?.content).toContain('http or https');
  });

  it('refuses web tools outside the desktop and in special chats', async () => {
    const [search] = await executeXmlActions([{ type: 'web_search', query: 'rust' }], ctx);
    expect(search?.content).toContain('десктоп');
    const [page] = await executeXmlActions(
      [{ type: 'fetch_page_text', url: 'https://example.com' }],
      { ...ctx, mode: 'ask' },
    );
    expect(page?.content).toContain('десктоп');
    const [http] = await executeXmlActions([{ type: 'web_search', query: 'rust' }], {
      ...ctx,
      httpClient: { path: 'api.http' },
    });
    expect(http?.content).toContain('not allowed in an HTTP chat');
  });

  it('refuses fetch_page_text when the model URL restriction matches', async () => {
    const [page] = await executeXmlActions(
      [{ type: 'fetch_page_text', url: 'https://evil.example/docs' }],
      {
        ...ctx,
        mode: 'ask',
        security: { denyUrls: true, denyUrlGlobs: 'https://evil.example' },
      },
    );
    expect(page?.content).toContain('Error (fetch_page_text)');
    expect(page?.content).toContain('evil.example');
    expect(page?.content).not.toContain('десктоп');
  });
});

describe('browser tools', () => {
  const ctx = {
    fs: { exists: async () => false, readFile: async () => '', writeFile: async () => {} } as any,
    mode: 'agent' as const,
    onFsChanged: async () => {},
    confirmDangerous: async () => true,
  };

  it('parses browser tags and rejects a bad url or key', () => {
    const parsed = parseXmlActions(
      '<browser_navigate url="http://127.0.0.1:5173/"/>\n<browser_snapshot/>\n<browser_click id="2"/>\n<browser_type id="1" text="hi"/>\n<browser_key key="Enter"/>\n<browser_scroll dy="-200"/>',
    );
    expect(parsed.actions).toEqual([
      { type: 'browser_navigate', url: 'http://127.0.0.1:5173/' },
      { type: 'browser_snapshot' },
      { type: 'browser_click', id: 2 },
      { type: 'browser_type', id: 1, text: 'hi' },
      { type: 'browser_key', key: 'Enter' },
      { type: 'browser_scroll', dy: -200 },
    ]);
    expect(parseXmlActions('<browser_navigate url="ftp://files"/>').actions).toEqual([]);
    expect(parseXmlActions('<browser_key key="F5"/>').parseErrors[0]?.content).toContain('key must be');
  });

  it('refuses browser tags outside browser mode and runs several tags in browser mode', async () => {
    const [denied] = await executeXmlActions(
      [{ type: 'browser_click', id: 2 }],
      ctx,
    );
    expect(denied?.content).toContain('Агент (Браузер)');
    const [first, second] = await executeXmlActions(
      [
        { type: 'browser_snapshot' },
        { type: 'browser_click', id: 1 },
      ],
      { ...ctx, mode: 'browser' },
    );
    expect(first?.content).toContain('десктоп');
    expect(second?.content).toContain('десктоп');
    expect(second?.content).not.toContain('only one browser tag');
  });

  it('refuses delete and run_command in browser mode', async () => {
    const [removed] = await executeXmlActions([{ type: 'delete_file', path: 'a.ts' }], {
      ...ctx,
      mode: 'browser',
    });
    expect(removed?.content).toContain('режиме браузера');
    const [command] = await executeXmlActions([{ type: 'run_command', command: 'ls' }], {
      ...ctx,
      mode: 'browser',
    });
    expect(command?.content).toContain('Агент (Терминал)');
  });
});

describe('rewriteDsmlCalls', () => {
  const bar = '\uFF5C';

  function dsml(kind: string, attrs = '', body = ''): string {
    const open = `<${bar}DSML${bar}${kind}${attrs ? ` ${attrs}` : ''}>`;
    const close = `</${bar}DSML${bar}${kind}>`;
    return `${open}${body}${close}`;
  }

  it('turns the screenshot calls into protocol tags', () => {
    const read = [
      'На порту 8000 соединение отклонено.',
      dsml(
        'calls',
        '',
        dsml('invoke', 'name="read_file"', dsml('parameter', 'name="path" string="true"', 'docker-compose.yml')),
      ),
    ].join('\n');
    const navigate = [
      'Nginx проброшен на порт 8080 — открываю его.',
      dsml(
        'calls',
        '',
        dsml(
          'invoke',
          'name="browser_navigate"',
          dsml('parameter', 'name="url" string="true"', 'http://127.0.0.1:8080/'),
        ),
      ),
    ].join('\n');
    expect(rewriteDsmlCalls(read)).toBe(
      'На порту 8000 соединение отклонено.\n<read_file path="docker-compose.yml"/>',
    );
    expect(rewriteDsmlCalls(navigate)).toBe(
      'Nginx проброшен на порт 8080 — открываю его.\n<browser_navigate url="http://127.0.0.1:8080/"/>',
    );
    expect(parseXmlActions(rewriteDsmlCalls(read)).actions).toEqual([
      { type: 'read_file', path: 'docker-compose.yml' },
    ]);
    expect(parseXmlActions(rewriteDsmlCalls(navigate)).actions).toEqual([
      { type: 'browser_navigate', url: 'http://127.0.0.1:8080/' },
    ]);
  });

  it('accepts spaced ascii pipes and tool_calls', () => {
    const raw =
      '< | DSML | tool_calls> < | DSML | invoke name="browser_click"> < | DSML | parameter name="id" string="true">11</ | DSML | parameter> </ | DSML | invoke> </ | DSML | tool_calls>';
    expect(rewriteDsmlCalls(raw)).toBe('<browser_click id="11"/>');
  });

  it('keeps a long file body out of the attributes', () => {
    const raw = dsml(
      'calls',
      '',
      dsml(
        'invoke',
        'name="create_file"',
        `${dsml('parameter', 'name="path" string="true"', 'a.txt')}${dsml('parameter', 'name="content" string="true"', 'hello')}`,
      ),
    );
    expect(rewriteDsmlCalls(raw)).toBe('<create_file path="a.txt">hello</create_file>');
  });

  it('puts a search_code query into the tag body', () => {
    const raw = dsml(
      'calls',
      '',
      dsml(
        'invoke',
        'name="search_code"',
        `${dsml('parameter', 'name="path_filter" string="true"', 'src/')}${dsml('parameter', 'name="query" string="true"', 'useAuth')}`,
      ),
    );
    expect(rewriteDsmlCalls(raw)).toBe('<search_code path_filter="src/">useAuth</search_code>');
    expect(parseXmlActions(rewriteDsmlCalls(raw)).actions).toEqual([
      { type: 'search_code', query: 'useAuth', pathFilter: 'src', regex: false },
    ]);
  });

  it('drops an unknown invoke and an unclosed tail', () => {
    const unknown = `Смотрю.\n${dsml('invoke', 'name="shell"', dsml('parameter', 'name="cmd"', 'ls'))}`;
    expect(rewriteDsmlCalls(unknown)).toBe('Смотрю.\n');
    expect(rewriteDsmlCalls('Открываю.\n<｜DSML｜calls>\n<｜DSML｜invoke name="browser_snapshot">')).toBe(
      'Открываю.\n',
    );
  });
});

describe('switch_mode', () => {
  const ctx = {
    fs: { exists: async () => false, readFile: async () => '', writeFile: async () => {} } as any,
    mode: 'agent' as const,
    onFsChanged: async () => {},
    confirmDangerous: async () => true,
  };

  it('parses a switch and rejects an unknown mode', () => {
    expect(parseXmlActions('<thought>Нужен терминал.</thought>\n<switch_mode mode="terminal"/>').actions).toEqual([
      { type: 'switch_mode', mode: 'terminal' },
    ]);
    expect(parseXmlActions('<switch_mode mode="plan"/>').actions).toEqual([]);
    expect(parseXmlActions('<switch_mode mode="plan"/>').parseErrors[0]?.content).toContain('mode must be');
  });

  it('refuses the tag outside the general agent and refuses tools before a switch', async () => {
    const denied = await executeXmlActions([{ type: 'switch_mode', mode: 'code' }], ctx);
    expect(denied[0]?.content).toContain('Агент');
    const early = await executeXmlActions([{ type: 'read_file', path: 'a.ts' }], { ...ctx, mode: 'general' });
    expect(early[0]?.content).toContain('switch_mode');
  });
});

describe('edit_script', () => {
  it('parses a whole-script body and SEARCH/REPLACE hunks', () => {
    const whole = parseXmlActions('<edit_script>\nreturn 1;\n</edit_script>', { automationScript: true });
    expect(whole.parseErrors).toEqual([]);
    expect(whole.actions).toEqual([{ type: 'edit_script', body: 'return 1;', hunks: [] }]);

    const hunks = parseXmlActions(
      `<edit_script>
<<<<<<< SEARCH
old
=======
new
>>>>>>> REPLACE
</edit_script>`,
      { automationScript: true },
    );
    expect(hunks.parseErrors).toEqual([]);
    expect(hunks.actions[0]).toMatchObject({
      type: 'edit_script',
      hunks: [{ search: 'old', replace: 'new' }],
    });
  });

  it('refuses create_file in an automation script chat and names edit_script', () => {
    const parsed = parseXmlActions('<create_file path="a.js">x</create_file>', { automationScript: true });
    expect(parsed.actions).toEqual([]);
    expect(parsed.parseErrors[0]?.content).toContain('<edit_script>');
    const edit = parseXmlActions(
      `<edit_file path="a.js">
<<<<<<< SEARCH
a
=======
b
>>>>>>> REPLACE
</edit_file>`,
      { automationScript: true },
    );
    expect(edit.actions).toEqual([]);
    expect(edit.parseErrors[0]?.content).toContain('<edit_script>');
  });

  it('refuses edit_script outside an automation script chat', () => {
    const parsed = parseXmlActions('<edit_script>return 1;</edit_script>');
    expect(parsed.actions).toEqual([]);
    expect(parsed.parseErrors[0]?.content).toContain('automation script chat');
  });

  it('writes the open form buffer and refuses when the form is closed', async () => {
    const { publishAutomationScriptBuffer, clearAutomationScriptBuffer, readAutomationScriptBuffer } =
      await import('../automation/script-chat');
    publishAutomationScriptBuffer({
      formKey: 'script-1',
      script: '',
      lang: 'js',
      name: 'Demo',
      target: '',
      scope: 'off',
      params: [],
      extensions: '',
      showInEditor: false,
      button: false,
    });
    const ctx = {
      fs: { exists: async () => false, readFile: async () => '', writeFile: async () => {} } as any,
      mode: 'agent' as const,
      onFsChanged: async () => {},
      confirmDangerous: async () => true,
      automationScript: { formKey: 'script-1' },
    };
    const filled = await executeXmlActions(
      [{ type: 'edit_script', body: 'return currentDir;', hunks: [] }],
      ctx,
    );
    expect(filled[0]?.content).toContain('Updated the automation script');
    expect(readAutomationScriptBuffer()?.script).toBe('return currentDir;');

    const edited = await executeXmlActions(
      [
        {
          type: 'edit_script',
          body: '<<<<<<< SEARCH\ncurrentDir\n=======\ncurrentFile\n>>>>>>> REPLACE',
          hunks: [{ search: 'currentDir', replace: 'currentFile' }],
        },
      ],
      ctx,
    );
    expect(edited[0]?.content).toContain('Updated the automation script');
    expect(readAutomationScriptBuffer()?.script).toBe('return currentFile;');

    clearAutomationScriptBuffer();
    const closed = await executeXmlActions(
      [{ type: 'edit_script', body: 'return 1;', hunks: [] }],
      ctx,
    );
    expect(closed[0]?.content).toContain('form is closed');
  });
});
