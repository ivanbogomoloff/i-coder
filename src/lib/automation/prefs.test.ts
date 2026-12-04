import { beforeEach, describe, expect, it, vi } from 'vitest';

const store = new Map<string, unknown>();

vi.mock('../fs/idb', () => ({
  loadHandleValue: vi.fn(async (key: string) => store.get(key) ?? null),
  saveHandleValue: vi.fn(async (key: string, value: unknown) => {
    store.set(key, value);
  }),
}));

import {
  automationPrefs,
  aiActionText,
  canonicalAiPrompt,
  DEFAULT_AI_MENU_ACTIONS,
  loadAutomationPrefs,
  normalizeExtensions,
  saveAutomationPrefs,
  scriptMatchesPath,
  buttonScripts,
  scriptsForEditor,
  scriptsForPath,
  type AutomationPrefs,
  type AutomationScript,
} from './prefs';

function script(partial: Partial<AutomationScript> & Pick<AutomationScript, 'id' | 'target' | 'name'>): AutomationScript {
  return {
    lang: 'js',
    mode: 'inline',
    script: 'return currentDir',
    scriptPath: '',
    params: [],
    scope: 'off',
    extensions: [],
    showInEditor: false,
    button: false,
    ...partial,
  };
}

beforeEach(() => {
  store.clear();
  automationPrefs.set({ enabled: false, scripts: [], aiActions: [], useMakefile: false, useTaskfile: false });
});

describe('normalizeExtensions', () => {
  it('strips dots and lowercases', () => {
    expect(normalizeExtensions('.PHP, Ts')).toEqual(['php', 'ts']);
  });
});

describe('scriptMatchesPath', () => {
  it('always matches the exact target', () => {
    const s = script({ id: '1', target: 'src', name: 'A', scope: 'off' });
    expect(scriptMatchesPath(s, 'src', 'directory')).toBe(true);
    expect(scriptMatchesPath(s, 'src/a.php', 'file')).toBe(false);
  });

  it('folders scope covers descendant directories only', () => {
    const s = script({ id: '1', target: 'src', name: 'A', scope: 'folders' });
    expect(scriptMatchesPath(s, 'src/lib', 'directory')).toBe(true);
    expect(scriptMatchesPath(s, 'src/a.php', 'file')).toBe(false);
  });

  it('files scope covers descendant files only', () => {
    const s = script({ id: '1', target: 'src', name: 'A', scope: 'files' });
    expect(scriptMatchesPath(s, 'src/a.php', 'file')).toBe(true);
    expect(scriptMatchesPath(s, 'src/lib', 'directory')).toBe(false);
  });

  it('all scope covers every descendant', () => {
    const s = script({ id: '1', target: 'src', name: 'A', scope: 'all' });
    expect(scriptMatchesPath(s, 'src/a.php', 'file')).toBe(true);
    expect(scriptMatchesPath(s, 'src/lib', 'directory')).toBe(true);
  });

  it('extensions matches case-insensitively and ignores siblings with a shared prefix', () => {
    const s = script({
      id: '1',
      target: 'src',
      name: 'A',
      scope: 'extensions',
      extensions: ['php'],
    });
    expect(scriptMatchesPath(s, 'src/a.PHP', 'file')).toBe(true);
    expect(scriptMatchesPath(s, 'src/a.ts', 'file')).toBe(false);
    expect(scriptMatchesPath(s, 'src-extra/a.php', 'file')).toBe(false);
  });
});

describe('scriptsForPath', () => {
  it('lists own scripts before inherited, nearest ancestor first among inherited', () => {
    const prefs: AutomationPrefs = {
      enabled: true,
      useMakefile: false,
      useTaskfile: false,
      aiActions: [],
      scripts: [
        script({ id: 'root', target: '', name: 'Root', scope: 'all' }),
        script({ id: 'src', target: 'src', name: 'Src', scope: 'all' }),
        script({ id: 'own', target: 'src/a.php', name: 'Own', scope: 'off' }),
      ],
    };
    const list = scriptsForPath(prefs, 'src/a.php', 'file');
    expect(list.map((s) => s.id)).toEqual(['own', 'src', 'root']);
  });

  it('returns nothing when automation is off', () => {
    const prefs: AutomationPrefs = {
      enabled: false,
      useMakefile: false,
      useTaskfile: false,
      aiActions: [],
      scripts: [script({ id: '1', target: 'src', name: 'A', scope: 'all' })],
    };
    expect(scriptsForPath(prefs, 'src/a.php', 'file')).toEqual([]);
  });
});

describe('scriptsForEditor', () => {
  it('keeps only showInEditor scripts that match the file', () => {
    const prefs: AutomationPrefs = {
      enabled: true,
      useMakefile: false,
      useTaskfile: false,
      aiActions: [],
      scripts: [
        script({ id: '1', target: 'src', name: 'A', scope: 'files', showInEditor: true }),
        script({ id: '2', target: 'src', name: 'B', scope: 'files', showInEditor: false }),
      ],
    };
    expect(scriptsForEditor(prefs, 'src/a.php').map((s) => s.id)).toEqual(['1']);
  });
});

describe('buttonScripts', () => {
  it('keeps button scripts in list order when automation is on', () => {
    const prefs: AutomationPrefs = {
      enabled: true,
      useMakefile: false,
      useTaskfile: false,
      aiActions: [],
      scripts: [
        script({ id: '1', target: '', name: 'A', button: false }),
        script({ id: '2', target: 'src', name: 'B', scope: 'off', button: true }),
        script({ id: '3', target: '', name: 'C', button: true }),
      ],
    };
    expect(buttonScripts(prefs).map((s) => s.id)).toEqual(['2', '3']);
  });

  it('returns nothing when automation is off', () => {
    const prefs: AutomationPrefs = {
      enabled: false,
      useMakefile: false,
      useTaskfile: false,
      aiActions: [],
      scripts: [script({ id: '1', target: '', name: 'A', button: true })],
    };
    expect(buttonScripts(prefs)).toEqual([]);
  });
});

describe('load/save', () => {
  it('round-trips prefs', async () => {
    const prefs: AutomationPrefs = {
      enabled: true,
      useMakefile: true,
      useTaskfile: true,
      aiActions: [
        { id: 'custom', prompt: '  Перепиши  ', runImmediately: true },
        { id: ' ', prompt: 'пусто', runImmediately: false },
      ],
      scripts: [
        script({
          id: '1',
          target: '/src/',
          name: ' Run ',
          scope: 'extensions',
          extensions: ['.PHP'],
          params: [{ key: 'FILTER', value: 'Unit' }],
          showInEditor: true,
          button: true,
        }),
      ],
    };
    await saveAutomationPrefs('local:1', prefs);
    automationPrefs.set({ enabled: false, scripts: [], aiActions: [], useMakefile: false, useTaskfile: false });
    const loaded = await loadAutomationPrefs('local:1');
    expect(loaded.enabled).toBe(true);
    expect(loaded.scripts[0]?.target).toBe('src');
    expect(loaded.scripts[0]?.name).toBe('Run');
    expect(loaded.scripts[0]?.extensions).toEqual(['php']);
    expect(loaded.scripts[0]?.showInEditor).toBe(true);
    expect(loaded.scripts[0]?.button).toBe(true);
    expect(loaded.useMakefile).toBe(true);
    expect(loaded.useTaskfile).toBe(true);
    expect(loaded.aiActions).toEqual([{ id: 'custom', prompt: 'Перепиши', runImmediately: true }]);
  });

  it('fills default AI actions when the field was never saved', async () => {
    store.set('automationPrefs:local:legacy-ai', { enabled: false, scripts: [] });
    const loaded = await loadAutomationPrefs('local:legacy-ai');
    expect(loaded.aiActions).toEqual(DEFAULT_AI_MENU_ACTIONS);
  });

  it('keeps an explicit empty AI action list', async () => {
    store.set('automationPrefs:local:empty-ai', { enabled: false, scripts: [], aiActions: [] });
    const loaded = await loadAutomationPrefs('local:empty-ai');
    expect(loaded.aiActions).toEqual([]);
  });

  it('ignores legacy hotkey field when loading', async () => {
    store.set('automationPrefs:local:legacy', {
      enabled: true,
      useMakefile: false,
      useTaskfile: false,
      scripts: [
        {
          id: '1',
          target: 'src',
          name: 'A',
          lang: 'js',
          mode: 'inline',
          script: 'return 0',
          scriptPath: '',
          params: [],
          scope: 'off',
          extensions: [],
          showInEditor: false,
          hotkey: 'Mod+Shift+T',
        },
      ],
    });
    const loaded = await loadAutomationPrefs('local:legacy');
    expect(loaded.scripts[0]?.name).toBe('A');
    expect(loaded.scripts[0]?.button).toBe(false);
    expect(loaded.useMakefile).toBe(false);
    expect(loaded.useTaskfile).toBe(false);
    expect((loaded.scripts[0] as { hotkey?: string }).hotkey).toBeUndefined();
  });
});

describe('built-in AI prompts', () => {
  it('follows the UI language and stores the canonical phrase', async () => {
    const { setLocale } = await import('../i18n');
    const action = DEFAULT_AI_MENU_ACTIONS[0]!;
    setLocale('en');
    expect(aiActionText(action)).toBe('What does this code do?');
    expect(canonicalAiPrompt(action.id, 'What does this code do?')).toBe(action.prompt);
    expect(aiActionText({ id: action.id, prompt: 'Rewrite this' })).toBe('Rewrite this');
    expect(canonicalAiPrompt(action.id, 'Rewrite this')).toBe('Rewrite this');
    setLocale('ru');
    expect(aiActionText(action)).toBe(action.prompt);
  });
});
