import { describe, expect, it } from 'vitest';
import { buildDesktopCommand, shQuote, validateParamsList } from './command';

describe('shQuote', () => {
  it('wraps and escapes apostrophes', () => {
    expect(shQuote("it's")).toBe(`'it'\\''s'`);
  });
});

describe('buildDesktopCommand', () => {
  it('runs a shell file with CURRENT_DIR, CURRENT_FILE and params from the project root', () => {
    const cmd = buildDesktopCommand({
      script: {
        lang: 'shell',
        mode: 'file',
        script: '',
        scriptPath: 'scripts/phpunit.sh',
      },
      rootPath: '/abs/project',
      currentDir: "tests/Unit's",
      currentFile: '',
      params: { FILTER: 'Unit' },
    });
    expect(cmd).toContain(`(cd '/abs/project' &&`);
    expect(cmd).toContain(`CURRENT_DIR='tests/Unit'\\''s'`);
    expect(cmd).toContain(`CURRENT_FILE=''`);
    expect(cmd).toContain(`CURRENT_SELECTION_TEXT=''`);
    expect(cmd).toContain(`CURRENT_CLASS=''`);
    expect(cmd).toContain(`FILTER='Unit'`);
    expect(cmd).toContain(`'/abs/project/scripts/phpunit.sh'`);
    expect(cmd).not.toContain('node');
  });

  it('sets editor context env vars', () => {
    const cmd = buildDesktopCommand({
      script: {
        lang: 'shell',
        mode: 'inline',
        script: 'echo "$CURRENT_METHOD"',
        scriptPath: '',
      },
      rootPath: '/abs/project',
      currentDir: 'src',
      currentFile: 'src/a.php',
      editorContext: {
        currentSelectionText: 'sel',
        currentCaretLineText: 'line text',
        currentClass: 'Foo',
        currentMethod: 'bar',
        caretIndex: 10,
      },
      params: {},
    });
    expect(cmd).toContain(`CURRENT_SELECTION_TEXT='sel'`);
    expect(cmd).toContain(`CURRENT_CARET_LINE_TEXT='line text'`);
    expect(cmd).toContain(`CURRENT_CLASS='Foo'`);
    expect(cmd).toContain(`CURRENT_METHOD='bar'`);
  });

  it('wraps JS with editor bindings', () => {
    const cmd = buildDesktopCommand({
      script: {
        lang: 'js',
        mode: 'inline',
        script: 'return currentClass + currentMethod',
        scriptPath: '',
      },
      rootPath: '/abs/project',
      currentDir: 'src',
      currentFile: 'src/a.js',
      editorContext: {
        currentSelectionText: '',
        currentCaretLineText: '',
        currentClass: 'A',
        currentMethod: 'm',
        caretIndex: 0,
      },
      params: {},
    });
    expect(cmd).toContain(`'currentSelectionText'`);
    expect(cmd).toContain(`'currentCaretLineText'`);
    expect(cmd).toContain(`'currentClass'`);
    expect(cmd).toContain(`'currentMethod'`);
    expect(cmd).toContain(`const currentClass = 'A';`);
    expect(cmd).toContain(`const currentMethod = 'm';`);
    expect(cmd).toContain('function files(dirPath)');
    expect(cmd).not.toContain('collectFiles');
    expect(cmd).not.toContain('max = 5000');
  });
});

describe('validateParamsList', () => {
  it('rejects reserved keys', () => {
    expect(validateParamsList([{ key: 'CURRENT_DIR', value: 'x' }])).toMatch(/зарезервирован/);
    expect(validateParamsList([{ key: 'CURRENT_CLASS', value: 'x' }])).toMatch(/зарезервирован/);
    expect(validateParamsList([{ key: '1bad', value: 'x' }])).toMatch(/Некорректный/);
  });
});
