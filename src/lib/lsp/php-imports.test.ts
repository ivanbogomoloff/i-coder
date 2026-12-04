import { describe, expect, it } from 'vitest';
import type { LspDiagnostic } from './laravel-diagnostics';
import { removeUnusedImportText } from './php-imports';
import { positionAt } from './rename';

function unused(text: string, needle: string, which = 0): LspDiagnostic {
  let from = -1;
  for (let n = 0; n <= which; n += 1) {
    from = text.indexOf(needle, from + 1);
    if (from < 0) throw new Error(`missing ${needle}`);
  }
  return {
    range: { start: positionAt(text, from), end: positionAt(text, from + needle.length) },
    message: `Symbol '${needle}' is declared but not used.`,
    code: 'P1003',
    source: 'intelephense',
    tags: [1],
  };
}

function cleaned(text: string, ...needles: string[]): { text: string; removed: number } {
  return removeUnusedImportText(
    text,
    needles.map((needle) => unused(text, needle)),
  );
}

describe('removeUnusedImportText', () => {
  it('removes a single unused import and its line', () => {
    const text = '<?php\n\nuse App\\Models\\UnusedPost;\n\nclass Post {}\n';
    expect(cleaned(text, 'use App\\Models\\UnusedPost;')).toEqual({
      text: '<?php\n\nclass Post {}\n',
      removed: 1,
    });
  });

  it('removes an aliased import', () => {
    const text = '<?php\nuse Foo\\Bar as Alias;\nclass A {}\n';
    expect(cleaned(text, 'use Foo\\Bar as Alias;').text).toBe('<?php\nclass A {}\n');
  });

  it('removes use function and use const', () => {
    const text = '<?php\nuse function Foo\\bar;\nuse const Foo\\BAZ;\nclass A {}\n';
    expect(cleaned(text, 'use function Foo\\bar;', 'use const Foo\\BAZ;').text).toBe('<?php\nclass A {}\n');
  });

  it('drops one name from a group and the whole group when every name is unused', () => {
    const partial = '<?php\nuse App\\Support\\{UsedA, UnusedB};\n';
    expect(cleaned(partial, 'UnusedB')).toEqual({
      text: '<?php\nuse App\\Support\\{UsedA};\n',
      removed: 1,
    });
    const full = '<?php\nuse App\\Other\\{UnusedC, UnusedD};\nclass A {}\n';
    expect(cleaned(full, 'UnusedC', 'UnusedD')).toEqual({
      text: '<?php\nclass A {}\n',
      removed: 2,
    });
  });

  it('drops one clause from a comma-separated use', () => {
    const text = '<?php\nuse App\\A, App\\B;\n';
    expect(cleaned(text, 'App\\A').text).toBe('<?php\nuse App\\B;\n');
    expect(cleaned(text, 'App\\B').text).toBe('<?php\nuse App\\A;\n');
  });

  it('keeps a trait import and an unused variable', () => {
    const text = '<?php\nuse App\\Keep;\nclass A {\n    use UnusedTrait;\n    public function f($u) {}\n}\n';
    expect(cleaned(text, 'UnusedTrait', '$u')).toEqual({ text, removed: 0 });
  });

  it('removes a namespaced import and keeps CRLF', () => {
    const text = '<?php\r\nnamespace App {\r\nuse Foo\\Bar;\r\n}\r\n';
    expect(cleaned(text, 'use Foo\\Bar;').text).toBe('<?php\r\nnamespace App {\r\n}\r\n');
  });

  it('ignores a diagnostic that is not an unused import', () => {
    const text = '<?php\nuse App\\Keep;\n';
    const diagnostic: LspDiagnostic = {
      ...unused(text, 'use App\\Keep;'),
      code: 'P1001',
      tags: undefined,
      message: 'Unexpected token',
    };
    expect(removeUnusedImportText(text, [diagnostic])).toEqual({ text, removed: 0 });
  });
});
