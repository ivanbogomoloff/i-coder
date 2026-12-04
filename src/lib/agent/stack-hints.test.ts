import { describe, expect, it } from 'vitest';
import {
  attachStackHints,
  buildStackHintsBlock,
  noteToolPaths,
  scanProjectPaths,
  stripStackHints,
} from './stack-hints';

describe('buildStackHintsBlock', () => {
  it('stays empty when the project has no known stack', () => {
    expect(buildStackHintsBlock([], 'shell')).toBe('');
    expect(buildStackHintsBlock(['README.md', 'docs/guide.md'], 'files')).toBe('');
  });

  it('adds only the ecosystems whose files are present', () => {
    const go = buildStackHintsBlock(['backend/go.mod', 'backend/main.go'], 'shell');
    expect(go).toContain('<stack_hints>');
    expect(go).toContain('go.sum');
    expect(go).toContain('go build ./...');
    expect(go).not.toContain('composer.lock');
    expect(go).not.toContain('package-lock.json');

    const php = buildStackHintsBlock(['composer.json'], 'shell');
    expect(php).toContain('composer.lock');
    expect(php).not.toContain('go.sum');

    const gradle = buildStackHintsBlock(['app/build.gradle.kts'], 'files');
    expect(gradle).toContain('gradle.lockfile');
    expect(gradle).not.toContain('./gradlew');

    const docker = buildStackHintsBlock(['deploy/Dockerfile', 'docker-compose.yml'], 'shell');
    expect(docker).toContain('Dockerfile COPY');
    expect(docker).toContain('docker ps');
    expect(docker).not.toContain('Cargo.lock');
  });

  it('drops shell commands in code mode and keeps the file rules', () => {
    const hints = buildStackHintsBlock(['go.mod', 'package.json', 'Dockerfile'], 'files');
    expect(hints).toContain('go.sum');
    expect(hints).toContain('package-lock.json');
    expect(hints).toContain('Dockerfile COPY');
    expect(hints).not.toContain('go build');
    expect(hints).not.toContain('npm run build');
    expect(hints).not.toContain('docker compose up');
  });
});

describe('scanProjectPaths', () => {
  it('reads the root and depth 1, skips dependency dirs, and keeps the open tree', async () => {
    const fs = {
      listChildNames: async (rel = '') => {
        if (!rel) {
          return [
            { name: 'backend', kind: 'directory' as const },
            { name: 'node_modules', kind: 'directory' as const },
            { name: 'README.md', kind: 'file' as const },
          ];
        }
        if (rel === 'backend') return [{ name: 'go.mod', kind: 'file' as const }];
        if (rel === 'node_modules') return [{ name: 'leftpad', kind: 'directory' as const }];
        return [];
      },
    };
    const paths = await scanProjectPaths(fs, [{ path: 'frontend/package.json' }]);
    expect(paths.has('backend/go.mod')).toBe(true);
    expect(paths.has('frontend/package.json')).toBe(true);
    expect(paths.has('node_modules')).toBe(true);
    expect([...paths].some((path) => path.includes('leftpad'))).toBe(false);
    const hints = buildStackHintsBlock(paths, 'shell');
    expect(hints).toContain('Go:');
    expect(hints).toContain('Node:');
  });

  it('records files created or listed during the run', () => {
    const paths = new Set<string>();
    noteToolPaths(paths, [
      { toolName: 'create_file', path: 'backend/go.mod', content: 'created' },
      {
        toolName: 'list_directory',
        path: 'api',
        content: JSON.stringify([{ name: 'composer.json', path: 'api/composer.json' }]),
      },
      { toolName: 'rename_file', path: 'old.lock → Cargo.lock', content: 'renamed' },
    ]);
    expect(buildStackHintsBlock(paths, 'files')).toContain('go.sum');
    expect(buildStackHintsBlock(paths, 'files')).toContain('composer.lock');
    expect(buildStackHintsBlock(paths, 'files')).toContain('Cargo.lock');
  });
});

describe('attachStackHints', () => {
  it('glues the block onto the outgoing copy and strips it before history', () => {
    const messages = [{ role: 'user', content: 'сделай блог' }];
    const outgoing = attachStackHints(messages, '<stack_hints>\n- Go: do not create or edit go.sum by hand.\n</stack_hints>');
    expect(outgoing[0]?.content).toContain('<stack_hints>');
    expect(messages[0]?.content).not.toContain('<stack_hints>');
    expect(stripStackHints(outgoing)[0]?.content).toBe('сделай блог');
  });
});
