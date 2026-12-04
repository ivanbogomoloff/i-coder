import { describe, expect, it } from 'vitest';
import { tokenizeHttp, type HttpToken } from './language';

function token(tokens: HttpToken[], text: string): HttpToken | undefined {
  return tokens.find((item) => item.text === text);
}

describe('http highlighter', () => {
  it('marks {{placeholders}} as special variables, including in the body', () => {
    const tokens = tokenizeHttp('GET {{host}}/users\n\n{"email":"{{email}}"}\n');
    expect(token(tokens, '{{host}}')?.style).toBe('variableName.special');
    expect(token(tokens, '{{email}}')?.style).toBe('variableName.special');
    expect(tokens.some((item) => item.text === '{' && item.style === 'string')).toBe(true);
  });

  it('highlights javascript inside > {% %}', () => {
    const doc = [
      'POST {{host}}/login',
      '',
      '> {%',
      'const token = "abc"; // note',
      'client.global.set("t", {{token}});',
      '/*',
      'return hidden',
      '*/',
      'return 1;',
      '%}',
    ].join('\n');
    const tokens = tokenizeHttp(doc);
    expect(token(tokens, '> {%')?.style).toBe('processingInstruction');
    expect(token(tokens, 'const')?.style).toBe('keyword');
    expect(token(tokens, '"abc"')?.style).toBe('string');
    expect(token(tokens, '// note')?.style).toBe('comment');
    expect(token(tokens, 'client')?.style).toBe('variableName.standard');
    expect(token(tokens, '{{token}}')?.style).toBe('variableName.special');
    expect(token(tokens, 'return hidden')?.style).toBe('comment');
    expect(token(tokens, 'return')?.style).toBe('keyword');
    expect(token(tokens, '1')?.style).toBe('number');
    expect(token(tokens, '%}')?.style).toBe('processingInstruction');
  });

  it('highlights a one-line script and an indented opener', () => {
    const tokens = tokenizeHttp('  > {% const ok = true; %}\n');
    expect(token(tokens, '  > {%')?.style).toBe('processingInstruction');
    expect(token(tokens, 'const')?.style).toBe('keyword');
    expect(token(tokens, 'true')?.style).toBe('atom');
    expect(token(tokens, '%}')?.style).toBe('processingInstruction');
  });

  it('stops an unclosed script at the next request separator', () => {
    const tokens = tokenizeHttp('> {%\nconst x = 1\n### Next\nGET /\n');
    expect(token(tokens, '### Next')?.style).toBe('heading');
    expect(token(tokens, 'GET')?.style).toBe('keyword');
  });

  it('highlights javascript inside < {% %}', () => {
    const doc = [
      '### Настройки',
      '< {%',
      'const settings = JSON.parse(client.global.get("activitySettings"));',
      'client.global.set("activitySettings", JSON.stringify(settings));',
      '%}',
      '# @name patchActivitySettings',
      'PATCH {{whHost}}/wh/v1/activities/{{activityId}}',
    ].join('\n');
    const tokens = tokenizeHttp(doc);
    expect(token(tokens, '< {%')?.style).toBe('processingInstruction');
    expect(token(tokens, 'const')?.style).toBe('keyword');
    expect(token(tokens, 'client')?.style).toBe('variableName.standard');
    expect(token(tokens, '%}')?.style).toBe('processingInstruction');
    expect(token(tokens, '# @name patchActivitySettings')?.style).toBe('comment');
    expect(token(tokens, 'PATCH')?.style).toBe('keyword');
    expect(token(tokens, '{{whHost}}')?.style).toBe('variableName.special');
  });

  it('highlights @name and other @ directives, but keeps @key = as a variable', () => {
    expect(token(tokenizeHttp('@name loginRequest\nPOST /login\n'), '@name loginRequest')?.style).toBe('meta');
    expect(token(tokenizeHttp('@no-redirect\nGET /health\n'), '@no-redirect')?.style).toBe('meta');
    expect(token(tokenizeHttp('@host = {{baseUrl}}\nGET /\n'), '@host =')?.style).toBe('def');
  });
});
