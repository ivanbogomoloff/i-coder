import { describe, expect, it } from 'vitest';
import { convertPostmanToHttp } from './postman-import';

describe('convertPostmanToHttp', () => {
  it('walks folders, rewrites :id and adds Content-Type for raw JSON', () => {
    const http = convertPostmanToHttp({
      info: { name: 'Demo' },
      item: [
        {
          name: 'Users',
          item: [
            {
              name: 'Create',
              request: {
                method: 'post',
                description: 'new user',
                url: {
                  raw: 'https://example.com/users/:id',
                  variable: [{ key: 'id', value: '1' }],
                },
                header: [
                  { key: 'Accept', value: 'application/json' },
                  { key: 'X-Skip', value: 'no', disabled: true },
                ],
                body: { mode: 'raw', raw: '{\n  "name": "Ada"\n}' },
              },
            },
          ],
        },
      ],
    });

    expect(http).toBe(
      [
        '###',
        '# Collection: Demo',
        '###',
        '',
        '',
        '### Create - new user',
        'POST https://example.com/users/{{id}}',
        'Accept: application/json',
        'Content-Type: application/json',
        '',
        '{',
        '  "name": "Ada"',
        '}',
      ].join('\n'),
    );
  });

  it('keeps a string URL and an explicit content type', () => {
    const http = convertPostmanToHttp({
      info: { name: 'Plain' },
      item: [
        {
          name: 'Ping',
          request: {
            url: 'https://example.com/ping',
            header: [{ key: 'Content-Type', value: 'text/plain' }],
            body: { mode: 'raw', raw: 'hello' },
          },
        },
      ],
    });

    expect(http).toContain('GET https://example.com/ping');
    expect(http).toContain('Content-Type: text/plain');
    expect(http).not.toContain('application/json');
    expect(http).toContain('\n\nhello');
  });

  it('rejects a collection without requests', () => {
    expect(() => convertPostmanToHttp({ info: { name: 'Empty' }, item: [] })).toThrow('The collection has no requests');
    expect(() => convertPostmanToHttp(null)).toThrow('Expected a Postman collection object');
  });
});
