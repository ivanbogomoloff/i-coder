import { describe, expect, it, vi } from 'vitest';
import {
  makeTargetCommand,
  parseMakefileTargets,
  parseTaskfileTasks,
  rootMakefileName,
  rootTaskfileName,
  taskCommand,
} from './project-tasks';

describe('root file names', () => {
  it('picks the first known Makefile and Taskfile', () => {
    expect(rootMakefileName(['readme', 'makefile', 'Makefile'])).toBe('Makefile');
    expect(rootMakefileName(['GNUmakefile'])).toBe('GNUmakefile');
    expect(rootMakefileName(['README'])).toBeNull();
    expect(rootTaskfileName(['Taskfile.yaml', 'taskfile.yml'])).toBe('Taskfile.yaml');
    expect(rootTaskfileName(['tasks.yml'])).toBeNull();
  });
});

describe('parseMakefileTargets', () => {
  it('keeps rule targets and skips assignments, directives, and special names', () => {
    const source = [
      'CC := gcc',
      'CFLAGS += -Wall',
      'include config.mk',
      '.PHONY: all test',
      'all install: build',
      '\t@echo hi',
      'build: main.o',
      '%.o: %.c',
      'test ::',
      '# comment',
      'docs: # notes',
    ].join('\n');
    expect(parseMakefileTargets(source)).toEqual(['all', 'install', 'build', 'test', 'docs']);
  });
});

describe('parseTaskfileTasks', () => {
  it('reads only top-level keys under tasks', () => {
    const source = [
      'version: "3"',
      'tasks:',
      '  default:',
      '    cmds:',
      '      - echo hi',
      '  build:image:',
      '    desc: Build',
      '  "quoted:name":',
      '    cmds:',
      '      - echo q',
      'vars:',
      '  FOO: bar',
    ].join('\n');
    expect(parseTaskfileTasks(source)).toEqual(['default', 'build:image', 'quoted:name']);
  });

  it('returns nothing without a tasks block', () => {
    expect(parseTaskfileTasks('version: "3"\n')).toEqual([]);
  });
});

describe('commands', () => {
  it('quotes targets for the shell', () => {
    expect(makeTargetCommand("foo'bar")).toBe(`make 'foo'\\''bar'`);
    expect(taskCommand('build:image')).toBe(`task 'build:image'`);
  });

  it('quotes targets for PowerShell on Windows', () => {
    vi.stubGlobal('navigator', { platform: 'Win32', userAgent: 'Windows' });
    try {
      expect(makeTargetCommand("foo'bar")).toBe(`make 'foo''bar'`);
      expect(taskCommand("build'image")).toBe(`task 'build''image'`);
    } finally {
      vi.unstubAllGlobals();
    }
  });
});
