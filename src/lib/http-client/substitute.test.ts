import { describe, expect, it } from 'vitest';
import { substituteScript, type VarLookup } from './substitute';

function lookup(partial: Partial<VarLookup> = {}): VarLookup {
  return {
    fileVars: {},
    runtimeVars: {},
    env: {},
    ...partial,
  };
}

describe('substituteScript', () => {
  it('escapes a value inside double quotes, single quotes, and template text', () => {
    const ctx = lookup({ env: { username: 'a"b\\c\'d`e$f\n\r\u2028\u2029' } });
    const unresolved: string[] = [];

    expect(substituteScript('row.name === "{{username}}"', ctx, unresolved)).toBe(
      'row.name === "a\\"b\\\\c\'d`e$f\\n\\r\\u2028\\u2029"',
    );
    expect(substituteScript("row.name === '{{username}}'", ctx, unresolved)).toBe(
      "row.name === 'a\"b\\\\c\\'d`e$f\\n\\r\\u2028\\u2029'",
    );
    expect(substituteScript('row.name === `{{username}}`', ctx, unresolved)).toBe(
      'row.name === `a"b\\\\c\'d\\`e\\$f\\n\\r\\u2028\\u2029`',
    );
    expect(unresolved).toEqual([]);
  });

  it('inserts raw text outside strings, including inside ${}', () => {
    const ctx = lookup({ env: { count: '3', username: 'a"b' } });
    const unresolved: string[] = [];

    expect(substituteScript('const n = {{count}};', ctx, unresolved)).toBe('const n = 3;');
    expect(substituteScript('`n=${ {{count}} }`', ctx, unresolved)).toBe('`n=${ 3 }`');
    expect(substituteScript('`n=${ { v: "{{username}}" }.v }`', ctx, unresolved)).toBe(
      '`n=${ { v: "a\\"b" }.v }`',
    );
    expect(unresolved).toEqual([]);
  });

  it('leaves placeholders in comments and does not report them', () => {
    const unresolved: string[] = [];
    const source = '// {{missing}}\nconst n = {{count}}; /* {{also}} */';
    expect(substituteScript(source, lookup({ env: { count: '1' } }), unresolved)).toBe(
      '// {{missing}}\nconst n = 1; /* {{also}} */',
    );
    expect(unresolved).toEqual([]);
  });

  it('prefers request, then file, then runtime, then env', () => {
    const full = lookup({
      requestVars: { username: 'from-request' },
      fileVars: { username: 'from-file' },
      runtimeVars: { username: 'from-runtime' },
      env: { username: 'from-env' },
    });
    const unresolved: string[] = [];
    expect(substituteScript('"{{username}}"', full, unresolved)).toBe('"from-request"');
    expect(
      substituteScript('"{{username}}"', lookup({ ...full, requestVars: {} }), unresolved),
    ).toBe('"from-file"');
    expect(
      substituteScript(
        '"{{username}}"',
        lookup({ runtimeVars: full.runtimeVars, env: full.env }),
        unresolved,
      ),
    ).toBe('"from-runtime"');
    expect(substituteScript('"{{username}}"', lookup({ env: full.env }), unresolved)).toBe('"from-env"');
    expect(unresolved).toEqual([]);
  });

  it('expands nested placeholders in the value and does not rescan the script', () => {
    const ctx = lookup({
      fileVars: { host: '{{baseUrl}}', left: '{{', right: 'name}}' },
      env: { baseUrl: 'https://ex', name: 'should-not-appear' },
    });
    const unresolved: string[] = [];
    expect(substituteScript('const url = "{{host}}";', ctx, unresolved)).toBe(
      'const url = "https://ex";',
    );
    expect(substituteScript('{{left}}{{right}}', ctx, unresolved)).toBe('{{name}}');
    expect(unresolved).toEqual([]);
  });

  it('keeps an unresolved placeholder and records the name once', () => {
    const unresolved: string[] = [];
    const source = 'rows.find((row) => row.name === "{{username}}" || row.name === "{{username}}")';
    expect(substituteScript(source, lookup(), unresolved)).toBe(source);
    expect(unresolved).toEqual(['username']);
  });

  it('replaces a dynamic placeholder', () => {
    const unresolved: string[] = [];
    const out = substituteScript('const id = "{{$uuid}}";', lookup(), unresolved);
    expect(out).toMatch(/^const id = "[0-9a-f-]{36}";$/);
    expect(unresolved).toEqual([]);
  });
});
