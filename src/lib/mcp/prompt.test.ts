import { describe, expect, it } from 'vitest';
import { mcpCatalogText } from './prompt';

describe('mcpCatalogText', () => {
  it('groups tools under their server and skips an empty list', () => {
    expect(mcpCatalogText([])).toBe('');
    const text = mcpCatalogText([
      {
        server: 'github',
        name: 'create_issue',
        description: 'Creates an issue',
        inputSchema: { type: 'object', properties: { title: { type: 'string' } } },
      },
      { server: 'github', name: 'list_issues', description: '', inputSchema: {} },
    ]);
    expect(text).toContain('Server: github');
    expect(text).toContain('- Tool: create_issue');
    expect(text).toContain('Description: Creates an issue');
    expect(text).toContain('"title"');
    expect(text).toContain('- Tool: list_issues');
    expect(text.indexOf('create_issue')).toBeLessThan(text.indexOf('list_issues'));
  });
});
