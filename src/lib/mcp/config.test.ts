import { describe, expect, it } from 'vitest';
import {
  mergeMcpPaste,
  mcpServerRows,
  parseMcpConfig,
  serializeMcpConfig,
  setServerDisabled,
  emptyMcpConfig,
} from './config';

const file = `{
  "mcpServers": {
    "github": {
      "command": "npx",
      "args": ["-y", "server"],
      "env": {"GITHUB_TOKEN": "secret"},
      "note": "keep"
    },
    "remote": { "url": "https://example.test/mcp" }
  }
}`;

describe('parseMcpConfig', () => {
  it('reads command servers and remote urls', () => {
    const parsed = parseMcpConfig(file);
    expect(parsed.ok).toBe(true);
    if (!parsed.ok) return;
    expect(parsed.config.mcpServers.github.command).toBe('npx');
    expect(parsed.config.mcpServers.github.env).toEqual({ GITHUB_TOKEN: 'secret' });
    expect(parsed.config.mcpServers.github.extra).toEqual({ note: 'keep' });
    expect(mcpServerRows(parsed.config).map((row) => [row.name, row.remote, row.commandLine])).toEqual([
      ['github', false, 'npx -y server'],
      ['remote', true, 'https://example.test/mcp'],
    ]);
  });

  it('rejects invalid JSON and a server without command or url', () => {
    expect(parseMcpConfig('{').ok).toBe(false);
    expect(parseMcpConfig('{"mcpServers":{"x":{}}}').ok).toBe(false);
  });
});

describe('mergeMcpPaste', () => {
  it('merges a document and a single server by name', () => {
    const first = mergeMcpPaste(
      emptyMcpConfig(),
      '{"mcpServers":{"github":{"command":"npx","args":["-y","server"]}}}',
    );
    expect(first.ok).toBe(true);
    if (!first.ok) return;
    const second = mergeMcpPaste(first.config, '{"name":"fs","command":"uvx","args":["files"]}');
    expect(second.ok).toBe(true);
    if (!second.ok) return;
    expect(Object.keys(second.config.mcpServers).sort()).toEqual(['fs', 'github']);
    const replaced = mergeMcpPaste(second.config, '{"name":"fs","command":"node","args":["srv.js"]}');
    expect(replaced.ok).toBe(true);
    if (!replaced.ok) return;
    expect(replaced.config.mcpServers.fs.command).toBe('node');
    expect(replaced.config.mcpServers.github.command).toBe('npx');
  });

  it('does not change the config when command is missing', () => {
    const current = emptyMcpConfig();
    const pasted = mergeMcpPaste(current, '{"name":"remote","url":"https://example.test/mcp"}');
    expect(pasted.ok).toBe(false);
    expect(current.mcpServers).toEqual({});
    const mixed = mergeMcpPaste(
      current,
      '{"mcpServers":{"ok":{"command":"npx"},"remote":{"url":"https://example.test"}}}',
    );
    expect(mixed.ok).toBe(false);
  });
});

describe('setServerDisabled', () => {
  it('writes disabled only while the server is off', () => {
    const parsed = parseMcpConfig(file);
    expect(parsed.ok).toBe(true);
    if (!parsed.ok) return;
    const off = setServerDisabled(parsed.config, 'github', true);
    expect(serializeMcpConfig(off)).toContain('"disabled": true');
    expect(serializeMcpConfig(off)).toContain('"note": "keep"');
    expect(serializeMcpConfig(off)).toContain('"url": "https://example.test/mcp"');
    const on = setServerDisabled(off, 'github', false);
    expect(serializeMcpConfig(on)).not.toContain('"disabled"');
  });
});
