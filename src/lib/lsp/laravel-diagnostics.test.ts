import { describe, expect, it } from 'vitest';
import {
  asDiagnostics,
  completionHasLabel,
  definitionPointsElsewhere,
  hoverHasContent,
  hoverMentions,
  symbolNameFromMessage,
  visibleDiagnostics,
  type LspDiagnostic,
} from './laravel-diagnostics';

const range = { start: { line: 1, character: 2 }, end: { line: 1, character: 6 } };

function diag(message: string, start = 2): LspDiagnostic {
  return { range: { start: { line: 1, character: start }, end: { line: 1, character: start + 4 } }, message };
}

const syntax = diag('Unexpected token');
const user = diag("Undefined method 'user'.");
const route = diag('Route [missing] not defined.', 10);

describe('asDiagnostics', () => {
  it('keeps the code, source and tags Intelephense sends', () => {
    expect(
      asDiagnostics([
        {
          range,
          message: "Symbol 'Unused' is declared but not used.",
          severity: 4,
          code: 'P1003',
          source: 'intelephense',
          tags: [1, 'nope'],
        },
      ]),
    ).toEqual([
      {
        range,
        message: "Symbol 'Unused' is declared but not used.",
        severity: 4,
        code: 'P1003',
        source: 'intelephense',
        tags: [1],
      },
    ]);
  });
});

describe('visibleDiagnostics', () => {
  it('returns PHP diagnostics when Laravel LSP is off', () => {
    expect(
      visibleDiagnostics({
        php: [syntax, user],
        laravel: [route],
        laravelReady: false,
        hold: () => true,
        hide: () => true,
      }),
    ).toEqual([syntax, user]);
  });

  it('keeps real PHP errors, holds unresolved symbols, and always shows Laravel errors', () => {
    expect(
      visibleDiagnostics({
        php: [syntax, user],
        laravel: [route],
        laravelReady: true,
        hold: (item) => item === user,
        hide: () => false,
      }),
    ).toEqual([syntax, route]);
  });

  it('drops an unresolved symbol Laravel recognized and shows one Laravel did not', () => {
    const missing = diag("Undefined method 'nope'.", 20);
    expect(
      visibleDiagnostics({
        php: [user, missing],
        laravel: [route],
        laravelReady: true,
        hold: () => false,
        hide: (item) => item === user,
      }),
    ).toEqual([missing, route]);
  });

  it('dedupes the same message and range', () => {
    const shared = { ...route, range };
    expect(
      visibleDiagnostics({
        php: [shared],
        laravel: [shared],
        laravelReady: true,
        hold: () => false,
        hide: () => false,
      }),
    ).toEqual([shared]);
  });
});

describe('definitionPointsElsewhere', () => {
  const here = 'file:///app/Http/Controllers/DemoController.php';
  const span = { start: { line: 11, character: 36 }, end: { line: 11, character: 41 } };

  it('rejects an empty definition', () => {
    expect(definitionPointsElsewhere(null, here, span)).toBe(false);
    expect(definitionPointsElsewhere([], here, span)).toBe(false);
    expect(definitionPointsElsewhere({}, here, span)).toBe(false);
  });

  it('accepts a Location in another file', () => {
    expect(
      definitionPointsElsewhere(
        { uri: 'file:///vendor/laravel/framework/src/Illuminate/Foundation/Application.php', range: span },
        here,
        span,
      ),
    ).toBe(true);
  });

  it('accepts a LocationLink and ignores a jump onto the same range', () => {
    expect(
      definitionPointsElsewhere(
        {
          targetUri: 'file:///vendor/laravel/framework/src/Illuminate/Foundation/helpers.php',
          targetRange: span,
          targetSelectionRange: { start: { line: 40, character: 9 }, end: { line: 40, character: 13 } },
        },
        here,
        span,
      ),
    ).toBe(true);
    expect(definitionPointsElsewhere({ uri: here, range: span }, here, span)).toBe(false);
    expect(
      definitionPointsElsewhere(
        { uri: here, range: { start: { line: 20, character: 0 }, end: { line: 20, character: 4 } } },
        here,
        span,
      ),
    ).toBe(true);
  });
});

describe('symbol checks', () => {
  it('reads the symbol name from an undefined-method message', () => {
    expect(symbolNameFromMessage("Undefined method 'user'.")).toBe('user');
    expect(symbolNameFromMessage('Unexpected token')).toBeNull();
  });

  it('treats hover text and a matching completion as recognition', () => {
    expect(hoverHasContent({ contents: { kind: 'markdown', value: 'User' } })).toBe(true);
    expect(hoverHasContent({ contents: '' })).toBe(false);
    expect(hoverMentions({ contents: { kind: 'markdown', value: 'function auth(): Guard' } }, 'user')).toBe(false);
    expect(hoverMentions({ contents: { kind: 'markdown', value: 'user(): mixed' } }, 'user')).toBe(true);
    expect(hoverMentions({ contents: 'username' }, 'user')).toBe(false);
    expect(completionHasLabel({ items: [{ label: 'user()' }] }, 'user')).toBe(true);
    expect(completionHasLabel({ items: [{ label: 'email' }] }, 'user')).toBe(false);
  });
});
