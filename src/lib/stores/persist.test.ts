import { get } from 'svelte/store';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  LEGACY_PROJECT_KEY,
  SETTINGS_KEY,
  defaultPersist,
  defaultUi,
  loadPersist,
  parseModelsSettings,
  savePersist,
  normalizePlan,
} from './persist';
import { createIcoderLiteBuiltinModel, modelReplyLanguage } from '../types';
import { getDefaultLocale, productFeatures, registerProduct, resetDefaultLocale } from '../product/features';

function byok(extra: Record<string, unknown> = {}) {
  return {
    id: 'qwen',
    name: 'Qwen',
    provider: 'ollama',
    baseURL: 'http://localhost:11434/v1',
    modelId: 'qwen2.5-coder',
    apiKey: '',
    ...extra,
  };
}

describe('parseModelsSettings request pace', () => {
  it('keeps pauses and retries inside their ranges', () => {
    const parsed = parseModelsSettings({
      version: 1,
      models: [
        byok({ requestPauseSeconds: 5.9, retryAttempts: 2, retryBackoffSeconds: 10 }),
        byok({ id: 'clamped', requestPauseSeconds: 999, retryAttempts: 99, retryBackoffSeconds: -3 }),
        byok({ id: 'off', requestPauseSeconds: 0, retryAttempts: 0, retryBackoffSeconds: 0 }),
        byok({ id: 'missing' }),
      ],
      activeModelId: null,
    });
    const qwen = parsed?.models.find((model) => model.id === 'qwen');
    expect(qwen?.requestPauseSeconds).toBe(5);
    expect(qwen?.retryAttempts).toBe(2);
    expect(qwen?.retryBackoffSeconds).toBe(10);
    const clamped = parsed?.models.find((model) => model.id === 'clamped');
    expect(clamped?.requestPauseSeconds).toBe(300);
    expect(clamped?.retryAttempts).toBe(10);
    expect(clamped?.retryBackoffSeconds).toBe(0);
    const off = parsed?.models.find((model) => model.id === 'off');
    expect(off?.requestPauseSeconds).toBe(0);
    expect(off?.retryAttempts).toBe(0);
    expect(off?.retryBackoffSeconds).toBe(0);
    const missing = parsed?.models.find((model) => model.id === 'missing');
    expect(missing).not.toHaveProperty('requestPauseSeconds');
    expect(missing).not.toHaveProperty('retryAttempts');
    expect(missing).not.toHaveProperty('retryBackoffSeconds');
  });
});

describe('parseModelsSettings security', () => {
  it('keeps enabled flags and lists, and drops an empty object', () => {
    const parsed = parseModelsSettings({
      version: 1,
      models: [
        byok({
          security: {
            confineToProject: true,
            denyPaths: true,
            denyPathGlobs: '/etc\n/home/secure/dir',
            denyPrograms: true,
            denyProgramsList: 'ssh',
            denyUrls: true,
            denyUrlGlobs: 'https://evil.example',
          },
        }),
        byok({ id: 'plain', security: {} }),
        byok({ id: 'junk', security: { confineToProject: 'yes' } }),
      ],
      activeModelId: null,
    });
    expect(parsed?.models.find((model) => model.id === 'qwen')?.security).toEqual({
      confineToProject: true,
      denyPaths: true,
      denyPathGlobs: '/etc\n/home/secure/dir',
      denyPrograms: true,
      denyProgramsList: 'ssh',
      denyUrls: true,
      denyUrlGlobs: 'https://evil.example',
    });
    expect(parsed?.models.find((model) => model.id === 'plain')?.security).toBeUndefined();
    expect(parsed?.models.find((model) => model.id === 'junk')?.security).toBeUndefined();
  });
});

describe('parseModelsSettings fimSupport', () => {
  it('keeps the checkbox when it is on', () => {
    const parsed = parseModelsSettings({
      version: 1,
      models: [byok({ fimSupport: true })],
      activeModelId: null,
    });
    expect(parsed?.models.find((model) => model.id === 'qwen')?.fimSupport).toBe(true);
  });

  it('leaves the checkbox off when the field is missing or false', () => {
    const parsed = parseModelsSettings({
      version: 1,
      models: [byok(), byok({ id: 'off', fimSupport: false })],
      activeModelId: null,
    });
    expect(parsed?.models.find((model) => model.id === 'qwen')?.fimSupport).toBeUndefined();
    expect(parsed?.models.find((model) => model.id === 'off')?.fimSupport).toBeUndefined();
  });
});

describe('model reply language', () => {
  afterEach(() => {
    localStorage.clear();
  });

  it('keeps an explicit language and leaves a missing one unset on import', () => {
    const parsed = parseModelsSettings({
      version: 1,
      models: [
        byok({ replyLanguage: 'en' }),
        byok({ id: 'plain' }),
        byok({ id: 'junk', replyLanguage: 'de' }),
      ],
      activeModelId: null,
    });
    expect(parsed?.models.find((model) => model.id === 'qwen')?.replyLanguage).toBe('en');
    expect(parsed?.models.find((model) => model.id === 'plain')?.replyLanguage).toBeUndefined();
    expect(parsed?.models.find((model) => model.id === 'junk')?.replyLanguage).toBeUndefined();
  });

  it('copies the old global language onto models that have none', () => {
    localStorage.setItem(
      SETTINGS_KEY,
      JSON.stringify({
        ...defaultPersist(),
        ui: { ...defaultPersist().ui, replyLanguage: 'en' },
        models: [byok()],
      }),
    );
    const loaded = loadPersist();
    expect(loaded.ui).not.toHaveProperty('replyLanguage');
    expect(loaded.models.find((model) => model.id === 'qwen')?.replyLanguage).toBe('en');
    expect(loaded.models.find((model) => model.provider === 'icoder_lite')?.replyLanguage).toBeUndefined();
    expect(modelReplyLanguage(loaded.models.find((model) => model.provider === 'icoder_pro'))).toBe('en');
  });

  it('keeps a model language when it is already stored', () => {
    localStorage.setItem(
      SETTINGS_KEY,
      JSON.stringify({
        ...defaultPersist(),
        ui: { ...defaultPersist().ui, replyLanguage: 'en' },
        models: [byok({ replyLanguage: 'ru' })],
      }),
    );
    expect(loadPersist().models.find((model) => model.id === 'qwen')?.replyLanguage).toBe('ru');
  });

  it('stores an explicit language on a built-in model', () => {
    const prev = get(productFeatures);
    productFeatures.set({ ...prev, icoderModels: true });
    try {
      const parsed = parseModelsSettings({
        version: 1,
        models: [{ ...createIcoderLiteBuiltinModel(), replyLanguage: 'en' }],
        activeModelId: null,
      });
      expect(parsed?.models[0]?.replyLanguage).toBe('en');
    } finally {
      productFeatures.set(prev);
    }
  });

  it('keeps a stored language on a built-in model and defaults the rest to the build', () => {
    const lite = { ...createIcoderLiteBuiltinModel(), replyLanguage: 'en' as const };
    expect(modelReplyLanguage(lite)).toBe('en');
    expect(modelReplyLanguage(createIcoderLiteBuiltinModel())).toBe('en');
    expect(modelReplyLanguage(null)).toBe('en');
    expect(modelReplyLanguage({ id: 'qwen', provider: 'ollama', replyLanguage: 'en' })).toBe('en');
  });

  it('uses English when the build has no registered locale', () => {
    resetDefaultLocale();
    try {
      expect(modelReplyLanguage(null)).toBe('en');
      expect(modelReplyLanguage(createIcoderLiteBuiltinModel())).toBe('en');
    } finally {
      registerProduct({ features: [], defaultLocale: 'ru' });
    }
  });
});

describe('parseModelsSettings providers', () => {
  it('keeps llama.cpp, anthropic and gemini with their extras', () => {
    const parsed = parseModelsSettings({
      version: 1,
      models: [
        byok({
          id: 'ant',
          provider: 'anthropic',
          baseURL: 'https://api.anthropic.com/v1',
          modelId: 'claude-sonnet-4-5',
          apiKey: 'sk-ant',
          headers: { 'X-Test': '1' },
          payload: { top_p: 0.5 },
        }),
        byok({
          id: 'gem',
          provider: 'gemini',
          baseURL: 'https://generativelanguage.googleapis.com/v1beta',
          modelId: 'gemini-2.5-flash',
        }),
        byok({
          id: 'llama',
          provider: 'llamacpp',
          baseURL: 'http://localhost:8080/v1',
          modelId: 'model.gguf',
        }),
      ],
      activeModelId: null,
    });
    expect(parsed?.models.find((model) => model.id === 'ant')).toMatchObject({
      provider: 'anthropic',
      headers: { 'X-Test': '1' },
      payload: { top_p: 0.5 },
    });
    expect(parsed?.models.find((model) => model.id === 'gem')?.provider).toBe('gemini');
    expect(parsed?.models.find((model) => model.id === 'llama')?.provider).toBe('llamacpp');
  });

  it('keeps a Codex oauthFile path', () => {
    const parsed = parseModelsSettings({
      version: 1,
      models: [
        byok({
          id: 'codex',
          provider: 'codex',
          baseURL: 'http://127.0.0.1:10531/v1',
          modelId: 'gpt-5.4',
          oauthFile: ' /Users/me/.codex/auth.json ',
        }),
      ],
      activeModelId: null,
    });
    expect(parsed?.models.find((model) => model.id === 'codex')).toMatchObject({
      provider: 'codex',
      oauthFile: '/Users/me/.codex/auth.json',
    });
  });
});

describe('parseModelsSettings fileEditMode', () => {
  it('keeps line-patches and drops the default and unknown values', () => {
    const parsed = parseModelsSettings({
      version: 1,
      models: [
        byok({ fileEditMode: 'line-patches' }),
        byok({ id: 'plain' }),
        byok({ id: 'search', fileEditMode: 'search-replace' }),
        byok({ id: 'junk', fileEditMode: 'diff' }),
      ],
      activeModelId: null,
    });
    expect(parsed?.models.find((model) => model.id === 'qwen')?.fileEditMode).toBe('line-patches');
    expect(parsed?.models.find((model) => model.id === 'plain')?.fileEditMode).toBeUndefined();
    expect(parsed?.models.find((model) => model.id === 'search')?.fileEditMode).toBeUndefined();
    expect(parsed?.models.find((model) => model.id === 'junk')?.fileEditMode).toBeUndefined();
  });
});

describe('left panel width', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    localStorage.clear();
  });

  function stored(leftWidth: unknown) {
    localStorage.setItem(
      SETTINGS_KEY,
      JSON.stringify({ ...defaultPersist(), ui: { ...defaultPersist().ui, leftWidth } }),
    );
  }

  it('keeps a saved width above 400 when the window is wide enough', () => {
    vi.stubGlobal('window', { innerWidth: 1800 });
    stored(700);
    expect(loadPersist().ui.leftWidth).toBe(700);
  });

  it('caps a saved width at half of the window', () => {
    vi.stubGlobal('window', { innerWidth: 1000 });
    stored(900);
    expect(loadPersist().ui.leftWidth).toBe(500);
  });

  it('keeps the minimum and falls back when the value is invalid', () => {
    vi.stubGlobal('window', { innerWidth: 1600 });
    stored(40);
    expect(loadPersist().ui.leftWidth).toBe(180);
    stored('wide');
    expect(loadPersist().ui.leftWidth).toBe(260);
  });
});

describe('settings localStorage', () => {
  afterEach(() => {
    vi.useRealTimers();
    localStorage.clear();
  });

  it('removes the old project blob without parsing it', () => {
    const heavy = JSON.stringify({
      version: 1,
      messages: [{ role: 'user', content: 'secret-history' }],
      plan: { markdown: 'secret-plan' },
      workspaceName: 'quest-loader',
    });
    localStorage.setItem(LEGACY_PROJECT_KEY, heavy);
    const parse = vi.spyOn(JSON, 'parse');
    const loaded = loadPersist();
    expect(localStorage.getItem(LEGACY_PROJECT_KEY)).toBeNull();
    expect(parse.mock.calls.some((call) => String(call[0]).includes('secret-history'))).toBe(false);
    expect(JSON.stringify(loaded)).not.toContain('quest-loader');
    expect(JSON.stringify(loaded)).not.toContain('secret-plan');
    parse.mockRestore();
  });

  it('drops project fields even if they are present in the settings key', () => {
    localStorage.setItem(
      SETTINGS_KEY,
      JSON.stringify({
        ...defaultPersist(),
        messages: [{ role: 'user', content: 'secret-history' }],
        plan: { markdown: 'secret-plan' },
        workspaceName: 'quest-loader',
      }),
    );
    const loaded = loadPersist();
    const saved = JSON.stringify(loaded);
    expect(saved).not.toContain('secret-history');
    expect(saved).not.toContain('secret-plan');
    expect(saved).not.toContain('quest-loader');
    expect(loaded.chatMode).toBe('agent');
    expect(loaded.models).toEqual([]);
  });

  it('saves models, chat mode, UI, and web search only', async () => {
    vi.useFakeTimers();
    const state = defaultPersist();
    savePersist(state);
    await vi.advanceTimersByTimeAsync(250);
    const raw = localStorage.getItem(SETTINGS_KEY);
    expect(raw).toBeTruthy();
    const saved = JSON.parse(raw!) as Record<string, unknown>;
    expect(saved.messages).toBeUndefined();
    expect(saved.plan).toBeUndefined();
    expect(saved.workspaceName).toBeUndefined();
    expect(saved.chatMode).toBe('agent');
    expect(Array.isArray(saved.models)).toBe(true);
    expect(saved.ui).toBeTruthy();
    expect(saved.webSearch).toBeTruthy();
    expect(saved.chatHistoryLimit).toBe(3);
  });
});

describe('editor font', () => {
  afterEach(() => {
    localStorage.clear();
  });

  it('defaults to JetBrains Mono and migrates a stored default', () => {
    expect(defaultPersist().ui.editorFont).toBe('jetbrains-mono');
    expect(defaultPersist().ui.ideFont).toBe('jetbrains-mono');

    localStorage.setItem(
      SETTINGS_KEY,
      JSON.stringify({
        ...defaultPersist(),
        ui: { ...defaultPersist().ui, editorFont: 'default', ideFont: 'default' },
      }),
    );
    expect(loadPersist().ui.editorFont).toBe('jetbrains-mono');
    expect(loadPersist().ui.ideFont).toBe('jetbrains-mono');

    localStorage.setItem(
      SETTINGS_KEY,
      JSON.stringify({
        ...defaultPersist(),
        ui: { ...defaultPersist().ui, editorFont: 'hack', ideFont: 'inter' },
      }),
    );
    expect(loadPersist().ui.editorFont).toBe('hack');
    expect(loadPersist().ui.ideFont).toBe('inter');

    localStorage.setItem(
      SETTINGS_KEY,
      JSON.stringify({
        ...defaultPersist(),
        ui: { ...defaultPersist().ui, editorFont: 'nope' },
      }),
    );
    expect(loadPersist().ui.editorFont).toBe('jetbrains-mono');
  });
});

describe('panel fonts', () => {
  afterEach(() => {
    localStorage.clear();
  });

  it('defaults tree and chat to JetBrains Mono and keeps an explicit default', () => {
    expect(defaultPersist().ui.chatFont).toBe('jetbrains-mono');
    expect(defaultPersist().ui.treeFont).toBe('jetbrains-mono');

    localStorage.setItem(
      SETTINGS_KEY,
      JSON.stringify({
        ...defaultPersist(),
        ui: { ...defaultPersist().ui, chatFont: 'default', treeFont: 'default' },
      }),
    );
    expect(loadPersist().ui.chatFont).toBe('default');
    expect(loadPersist().ui.treeFont).toBe('default');
  });
});

describe('chat history limit', () => {
  afterEach(() => {
    localStorage.clear();
  });

  it('defaults a missing limit to 3 and keeps an explicit 0', () => {
    expect(defaultPersist().chatHistoryLimit).toBe(3);
    const stored = { ...defaultPersist() };
    delete stored.chatHistoryLimit;
    localStorage.setItem(SETTINGS_KEY, JSON.stringify(stored));
    expect(loadPersist().chatHistoryLimit).toBe(3);

    localStorage.setItem(SETTINGS_KEY, JSON.stringify({ ...defaultPersist(), chatHistoryLimit: 0 }));
    expect(loadPersist().chatHistoryLimit).toBe(0);

    localStorage.setItem(SETTINGS_KEY, JSON.stringify({ ...defaultPersist(), chatHistoryLimit: 3.8 }));
    expect(loadPersist().chatHistoryLimit).toBe(3);

    localStorage.setItem(SETTINGS_KEY, JSON.stringify({ ...defaultPersist(), chatHistoryLimit: -2 }));
    expect(loadPersist().chatHistoryLimit).toBe(3);

    localStorage.setItem(SETTINGS_KEY, JSON.stringify({ ...defaultPersist(), chatHistoryLimit: 500 }));
    expect(loadPersist().chatHistoryLimit).toBe(100);
  });
});

describe('ui locale', () => {
  afterEach(() => {
    localStorage.clear();
    resetDefaultLocale();
    registerProduct({ features: [], defaultLocale: 'ru' });
  });

  it('defaults to English until a product pack registers Russian', () => {
    resetDefaultLocale();
    expect(getDefaultLocale()).toBe('en');
    expect(defaultUi().locale).toBe('en');
    registerProduct({ features: [], defaultLocale: 'ru' });
    expect(defaultUi().locale).toBe('ru');
  });

  it('keeps a saved locale and fills a missing one from the build default', () => {
    localStorage.setItem(
      SETTINGS_KEY,
      JSON.stringify({ ...defaultPersist(), ui: { ...defaultPersist().ui, locale: 'en' } }),
    );
    expect(loadPersist().ui.locale).toBe('en');

    const { locale: _locale, ...uiWithoutLocale } = defaultPersist().ui;
    const stored = { ...defaultPersist(), ui: uiWithoutLocale };
    localStorage.setItem(SETTINGS_KEY, JSON.stringify(stored));
    expect(loadPersist().ui.locale).toBe('ru');

    localStorage.setItem(
      SETTINGS_KEY,
      JSON.stringify({ ...defaultPersist(), ui: { ...defaultPersist().ui, locale: 'de' } }),
    );
    expect(loadPersist().ui.locale).toBe('ru');
  });
});

describe('normalizePlan questions', () => {
  it('keeps clarifying questions and does not restore a ready status', () => {
    const plan = normalizePlan({
      markdown: '- [ ] CREATE (`index.html`): Страница.',
      tasks: [
        {
          id: 't1',
          action: 'CREATE',
          filePath: 'index.html',
          description: 'Страница.',
          completed: false,
          progress: 'pending',
        },
      ],
      status: 'ready',
      questions: [{ id: 'q1', prompt: 'Какой объём?', options: ['Прототип'] }],
    });
    expect(plan?.status).toBe('drafting');
    expect(plan?.questions).toEqual([{ id: 'q1', prompt: 'Какой объём?', options: ['Прототип'] }]);
  });
});
