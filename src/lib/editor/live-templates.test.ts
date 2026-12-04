import { describe, expect, it } from 'vitest';
import { javascript } from '@codemirror/lang-javascript';
import { hasNextSnippetField, nextSnippetField } from '@codemirror/autocomplete';
import { EditorState, type Transaction } from '@codemirror/state';
import { indentConfig } from './indent';
import {
  activeTemplates,
  expandLiveTemplate,
  normalizeLiveTemplates,
  templatesFor,
  type LiveTemplateChange,
} from './live-templates';

function session(doc: string, pos = doc.length, extensions: import('@codemirror/state').Extension[] = []) {
  let state = EditorState.create({
    doc,
    selection: { anchor: pos },
    extensions: [indentConfig('spaces', 4), ...extensions],
  });
  const editor = {
    get state() {
      return state;
    },
    dispatch(tr: Transaction) {
      state = tr.state;
    },
  };
  return editor;
}

function landOnFinalStop(editor: ReturnType<typeof session>) {
  let guard = 0;
  while (hasNextSnippetField(editor.state) && guard < 12) {
    nextSnippetField(editor);
    guard += 1;
  }
}

describe('live template merge', () => {
  it('overrides a builtin without changing another language copy', () => {
    const changes: LiveTemplateChange[] = [
      {
        language: 'javascript',
        abbreviation: 'log',
        description: 'свой лог',
        body: 'console.debug(${0});',
        enabled: true,
        custom: false,
      },
      {
        language: 'php',
        abbreviation: 'mine',
        description: 'свой',
        body: 'echo ${0};',
        enabled: true,
        custom: true,
      },
      {
        language: 'php',
        abbreviation: 'foreach',
        description: 'foreach',
        body: 'foreach ($${items} as $${item}) {\n\t${0}\n}',
        enabled: false,
        custom: false,
      },
    ];
    const php = templatesFor('php', changes);
    expect(php.find((row) => row.abbreviation === 'mine')?.custom).toBe(true);
    expect(php.find((row) => row.abbreviation === 'foreach')?.enabled).toBe(false);
    expect(activeTemplates('php', changes).some((row) => row.abbreviation === 'foreach')).toBe(false);

    const ts = templatesFor('typescript', changes);
    expect(ts.find((row) => row.abbreviation === 'log')?.body).toBe('console.log(${0});');
    expect(ts.some((row) => row.abbreviation === 'int')).toBe(true);
  });

  it('drops broken stored rows', () => {
    expect(
      normalizeLiveTemplates([
        { language: 'php', abbreviation: 'pubf', description: 'x', body: 'echo 1;', enabled: false, custom: false },
        { language: 'nope', abbreviation: 'pubf', description: '', body: 'x', enabled: true, custom: true },
        { language: 'php', abbreviation: '1bad', description: '', body: 'x', enabled: true, custom: true },
        null,
      ]),
    ).toEqual([
      {
        language: 'php',
        abbreviation: 'pubf',
        description: 'x',
        body: 'echo 1;',
        enabled: false,
        custom: false,
      },
    ]);
  });
});

describe('expandLiveTemplate', () => {
  it('expands pubf and leaves the caret at ${0} inside the function', () => {
    const doc = '    pubf';
    const editor = session(doc);
    expect(expandLiveTemplate(editor, 'Resolver.php', [])).toBe(true);
    const text = editor.state.doc.toString();
    expect(text).toBe('    public function name(params): return\n    {\n        \n    }');
    expect(text).not.toContain('pubf');
    landOnFinalStop(editor);
    const line = editor.state.doc.lineAt(editor.state.selection.main.head);
    expect(line.text.trim()).toBe('');
  });

  it('expands foreach and leaves the caret in the loop body', () => {
    const doc = 'foreach';
    const editor = session(doc);
    expect(expandLiveTemplate(editor, 'src/A.php', [])).toBe(true);
    const text = editor.state.doc.toString();
    expect(text).toBe('foreach ($items as $item) {\n    \n}');
    expect(text.endsWith('foreach')).toBe(false);
    landOnFinalStop(editor);
    const line = editor.state.doc.lineAt(editor.state.selection.main.head);
    expect(line.text.trim()).toBe('');
  });

  it('does not expand an unknown word, a disabled template, or a string', () => {
    const plain = session('hello');
    expect(expandLiveTemplate(plain, 'a.php', [])).toBe(false);
    expect(plain.state.doc.toString()).toBe('hello');

    const disabled: LiveTemplateChange[] = [
      {
        language: 'php',
        abbreviation: 'pubf',
        description: 'public function',
        body: 'public function ${name}() {}',
        enabled: false,
        custom: false,
      },
    ];
    const hidden = session('pubf');
    expect(expandLiveTemplate(hidden, 'a.php', disabled)).toBe(false);
    expect(hidden.state.doc.toString()).toBe('pubf');

    const source = 'const s = "foreach";';
    const inside = session(source, source.indexOf('foreach') + 'foreach'.length, [javascript()]);
    expect(expandLiveTemplate(inside, 'a.js', [])).toBe(false);
    expect(inside.state.doc.toString()).toBe(source);
  });
});
