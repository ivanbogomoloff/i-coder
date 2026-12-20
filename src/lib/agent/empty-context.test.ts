import { describe, expect, it } from 'vitest';
import { emptyContextParts, estimateEmptyContextTokens } from './empty-context';

const base = {
  provider: 'icoder_lite' as const,
  mode: 'agent' as const,
  workspaceName: 'demo',
  projectStructure: '<project_structure>\n  - a.ts\n</project_structure>',
  projectRules: [{ path: 'AGENTS.md', body: 'be brief' }],
};

describe('emptyContextParts', () => {
  it('includes project structure and always-on rules, not open file bodies', () => {
    const { snapshot } = emptyContextParts(base);
    expect(snapshot).toContain('a.ts');
    expect(snapshot).toContain('AGENTS.md');
    expect(snapshot).toContain('No active file.');
    expect(snapshot).not.toContain('Open editor files');
    expect(snapshot).not.toContain('Attached files from chat');
    expect(snapshot).not.toContain('SECRET_FILE_BODY');
  });

  it('adds the MCP catalog to the same system prefix the run sends', () => {
    const catalog = '## MCP tools\nServer: github';
    const { system } = emptyContextParts({ ...base, mcpTools: true, mcpCatalog: catalog });
    expect(system).toContain('<use_mcp_tool>');
    expect(system).toContain('Server: github');
    const plain = estimateEmptyContextTokens(base);
    const withMcp = estimateEmptyContextTokens({ ...base, mcpTools: true, mcpCatalog: catalog });
    expect(withMcp).toBeGreaterThan(plain);
  });

  it('keeps per-project stack hints out of the cached system prefix', () => {
    const { system } = emptyContextParts(base);
    expect(system).not.toContain('<stack_hints>');
    expect(system).not.toContain('go mod tidy');
    expect(system).not.toContain('composer.lock');
  });

  it('grows with the project structure', () => {
    const small = estimateEmptyContextTokens({
      ...base,
      projectStructure: '<project_structure>\n</project_structure>',
    });
    const large = estimateEmptyContextTokens(base);
    expect(large).toBeGreaterThan(small);
  });

  it('drops the IDE snapshot and MCP catalog for a conflict-resolve chat', () => {
    const { system, snapshot } = emptyContextParts({
      ...base,
      conflictResolve: true,
      mcpTools: true,
      mcpCatalog: '## MCP tools\nServer: github',
    });
    expect(snapshot).toBe('');
    expect(system).toContain('You resolve Git merge conflicts');
    expect(system).not.toContain('AGENTS.md');
    expect(system).not.toContain('a.ts');
    expect(system).not.toContain('Server: github');
    expect(estimateEmptyContextTokens({ ...base, conflictResolve: true })).toBeLessThan(
      estimateEmptyContextTokens(base),
    );
  });

  it('includes the same host environment block the run sends', () => {
    const { system } = emptyContextParts({
      ...base,
      hostEnvironment: {
        os: 'linux',
        arch: 'x86_64',
        shell: '/bin/bash',
        date: '2026-12-20',
        installedCli: ['rg', 'git'],
        uid: 1000,
        gid: 1000,
      },
    });
    expect(system).toContain('### HOST ENVIRONMENT');
    expect(system).toContain('- Date: 2026-12-20');
    expect(system).toContain('- Installed CLI: rg, git');
  });
});
