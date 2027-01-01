<script lang="ts">
  import { tick } from 'svelte';
  import { get } from 'svelte/store';
  import { createSelect, createTabs, melt } from '@melt-ui/svelte';
  import {
    models,
    activeModelId,
    upsertModel,
    deleteModel,
    exportModelsSettings,
    importModelsSettings,
    parseModelsSettings,
    ui,
    webSearch,
    sequentialAgentMode,
    chatHistoryLimit,
    skillFolders,
  } from '../lib/stores/app';
  import {
    PROVIDERS,
    createId,
    defaultProxyUrlFor,
    icoderTariff,
    isIcoderBuiltin,
    isIcoderFamily,
    normalizeModelSecurity,
    normalizeReplyLanguage,
    providerSupportsExtras,
    type LlmModel,
    type ProviderId,
    type UiState,
  } from '../lib/types';
  import {
    EDITOR_THEME_OPTIONS,
    normalizeEditorTheme,
    type EditorThemeId,
  } from '../lib/editor/themes';
  import {
    EDITOR_FONT_OPTIONS,
    FONT_SIZE_OPTIONS,
    IDE_FONT_OPTIONS,
    IDE_THEME_OPTIONS,
    UI_FONT_OPTIONS,
    normalizeEditorFont,
    normalizeFontSize,
    normalizeIdeFont,
    normalizeIdeTheme,
    normalizeUiFont,
    type EditorFontId,
    type FontSizeId,
    type IdeFontId,
    type IdeThemeId,
    type UiFontId,
  } from '../lib/appearance';
  import {
    testModelConnection,
    listProviderModels,
    providerHasModelCatalog,
    LlmHttpError,
    type ProviderModelInfo,
  } from '../lib/llm/client';
  import { Check, ChevronDown, Copy, Pencil, Settings, Trash2, Plus } from 'lucide-svelte';
  import Dialog from './Dialog.svelte';
  import SettingsSelect from './SettingsSelect.svelte';
  import ModelFormContent from './settings/providers/ModelFormContent.svelte';
  import BuiltinModelForm from './settings/providers/BuiltinModelForm.svelte';
  import type { ModelFormTab } from './settings/providers/provider-meta';
  import { settingsFocusEpoch, settingsProjectSection, settingsSection } from '../lib/fs/editor';
  import { authState, signOut } from '../lib/stores/auth';
  import ProjectEmbeddingSettings from './ProjectEmbeddingSettings.svelte';
  import ProjectAutocompleteSettings from './ProjectAutocompleteSettings.svelte';
  import ProjectAutomationSettings from './ProjectAutomationSettings.svelte';
  import LiveTemplatesSection from './settings/LiveTemplatesSection.svelte';
  import LspServersSection from './settings/LspServersSection.svelte';
  import McpServersSection from './settings/McpServersSection.svelte';
  import ProjectLspSettings from './ProjectLspSettings.svelte';
  import ProjectFrameworkSettings from './ProjectFrameworkSettings.svelte';
  import ProjectSearchSettings from './ProjectSearchSettings.svelte';
  import ProjectCodeSettings from './ProjectCodeSettings.svelte';
  import ProjectDatabaseSettings from './ProjectDatabaseSettings.svelte';
  import ProjectConnectionsSettings from './ProjectConnectionsSettings.svelte';
  import { automationFormRequest } from '../lib/automation/prefs';
  import { frameworkSettingsRequest } from '../lib/php/prefs';
  import { isDesktop } from '../lib/platform/detect';
  import {
    BUILTIN_SEARCH_ENGINES,
    BUILTIN_WEB_SEARCH_ID,
    type BuiltinSearchEngine,
  } from '../lib/web-search';
  import { MAX_CHAT_HISTORY_LIMIT, normalizeChatHistoryLimit } from '../lib/stores/persist';
  import { ignoreSelectTypeaheadWhenClosed } from '../lib/ui/select-keys';
  import { t, tr, type AppLocale } from '../lib/i18n';
  import {
    loadIdeMcpSettings,
    mcpJsonSnippet,
    saveIdeMcpSettings,
    type IdeMcpStatus,
  } from '../lib/ide-mcp/settings';
  import './settings/providers/provider-form.css';

  type AppearanceSection = 'ide' | 'editor' | 'left' | 'right';
  const appearanceSections = $derived<{ id: AppearanceSection; label: string }[]>([
    { id: 'ide', label: $t('settings.appearance.section.ide') },
    { id: 'editor', label: $t('settings.appearance.section.editor') },
    { id: 'left', label: $t('settings.appearance.section.left') },
    { id: 'right', label: $t('settings.appearance.section.right') },
  ]);
  let appearanceSection = $state<AppearanceSection>('ide');
  let panelEl = $state<HTMLDivElement | undefined>();

  const LOCALE_OPTIONS: { id: AppLocale; label: string }[] = [
    { id: 'en', label: 'English' },
    { id: 'ru', label: 'Русский' },
  ];

  function withAppearanceLabels<T extends string>(
    options: { id: T; label: string; light?: boolean }[],
    translate: (key: string) => string,
  ) {
    return options.map((opt) => {
      if (opt.id === 'default') return { ...opt, label: translate('appearance.font.default') };
      if (opt.id === 'system') return { ...opt, label: translate('appearance.font.system') };
      return opt;
    });
  }

  const ideFontOptions = $derived(withAppearanceLabels(IDE_FONT_OPTIONS, $t));
  const editorFontOptions = $derived(withAppearanceLabels(EDITOR_FONT_OPTIONS, $t));
  const uiFontOptions = $derived(withAppearanceLabels(UI_FONT_OPTIONS, $t));
  const fontSizeOptions = $derived(withAppearanceLabels(FONT_SIZE_OPTIONS, $t));

  type CodeSection = 'templates' | 'lsp';
  const codeSections = $derived<{ id: CodeSection; label: string }[]>([
    { id: 'templates', label: $t('settings.code.section.templates') },
    { id: 'lsp', label: $t('settings.code.section.lsp') },
  ]);
  let codeSection = $state<CodeSection>('templates');

  type ModelSection = 'models' | 'skills' | 'extensions';
  const modelSections = $derived<{ id: ModelSection; label: string }[]>([
    { id: 'models', label: $t('settings.models.section.models') },
    { id: 'skills', label: $t('settings.models.section.skills') },
    { id: 'extensions', label: $t('settings.models.section.extensions') },
  ]);
  let modelSection = $state<ModelSection>('models');

  type ProjectSection =
    | 'automation'
    | 'lsp'
    | 'frameworks'
    | 'search'
    | 'embedding'
    | 'code'
    | 'autocomplete'
    | 'databases'
    | 'connections';
  const projectSections = $derived<{ id: ProjectSection; label: string }[]>([
    { id: 'automation', label: $t('settings.project.section.automation') },
    { id: 'lsp', label: $t('settings.project.section.lsp') },
    { id: 'frameworks', label: $t('settings.project.section.frameworks') },
    { id: 'search', label: $t('settings.project.section.search') },
    { id: 'embedding', label: $t('settings.project.section.embedding') },
    { id: 'code', label: $t('settings.project.section.code') },
    { id: 'autocomplete', label: $t('settings.project.section.autocomplete') },
    ...(isDesktop()
      ? [
          { id: 'databases' as const, label: $t('settings.project.section.databases') },
          { id: 'connections' as const, label: $t('settings.project.section.connections') },
        ]
      : []),
  ]);
  let projectSection = $state<ProjectSection>('automation');

  /** File tree «Автоматизация → Создать» opens the project tab on this subsection. */
  $effect(() => {
    if ($automationFormRequest) projectSection = 'automation';
  });

  $effect(() => {
    const next = $settingsProjectSection;
    if (!next) return;
    if (projectSections.some((section) => section.id === next)) {
      projectSection = next as ProjectSection;
    }
    settingsProjectSection.set(null);
  });

  function focusActiveSettingsTab() {
    const tab =
      panelEl?.querySelector<HTMLElement>('.settings-tab[data-state="active"]') ??
      panelEl?.querySelector<HTMLElement>('.settings-tab');
    tab?.focus();
  }

  /** After settings open, take focus from the header menu once the editor is shown. */
  $effect(() => {
    const epoch = $settingsFocusEpoch;
    if (epoch === 0 || !get(ui).editorVisible) return;
    let cancelled = false;
    void (async () => {
      await tick();
      for (let i = 0; i < 12 && document.querySelector('.settings-menu, .brand-menu'); i++) {
        await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));
      }
      await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));
      if (cancelled) return;
      focusActiveSettingsTab();
      await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));
      if (cancelled) return;
      if (!panelEl?.contains(document.activeElement)) focusActiveSettingsTab();
    })();
    return () => {
      cancelled = true;
    };
  });

  /** Framework toast opens the project tab on this subsection, then forgets the request. */
  $effect(() => {
    if ($frameworkSettingsRequest === 0) return;
    projectSection = 'frameworks';
    frameworkSettingsRequest.set(0);
  });

  let editing = $state<LlmModel | null>(null);
  let formOpen = $state(false);
  let modelFormTab = $state<ModelFormTab>('main');
  let builtinFormTab = $state<'main' | 'security'>('main');
  let status = $state('');
  let statusIsError = $state(false);

  function setStatus(message: string, isError = false) {
    status = message;
    statusIsError = isError;
  }
  let httpError = $state<string | null>(null);
  let testing = $state(false);
  let loadingModels = $state(false);
  let catalog = $state<ProviderModelInfo[]>([]);
  let catalogOpen = $state(false);
  let catalogFilter = $state('');
  let importInput: HTMLInputElement | undefined = $state();
  let transferStatus = $state('');
  let switchingProfile = $state(false);
  let mcpStatus = $state<IdeMcpStatus | null>(null);
  let mcpPort = $state(loadIdeMcpSettings().port);
  let mcpBusy = $state(false);
  let mcpError = $state('');
  let mcpCopied = $state(false);

  async function refreshMcpStatus() {
    if (!isDesktop()) return;
    try {
      const { invoke } = await import('@tauri-apps/api/core');
      mcpStatus = await invoke<IdeMcpStatus>('ide_mcp_status');
      if (mcpStatus) mcpPort = mcpStatus.port;
    } catch (error) {
      mcpError = error instanceof Error ? error.message : String(error);
    }
  }

  async function setMcpEnabled(enabled: boolean) {
    if (!isDesktop() || mcpBusy) return;
    mcpBusy = true;
    mcpError = '';
    try {
      const { invoke } = await import('@tauri-apps/api/core');
      const next = await invoke<IdeMcpStatus>('ide_mcp_set_enabled', {
        enabled,
        port: mcpPort,
      });
      mcpStatus = next;
      saveIdeMcpSettings({ enabled, port: next.port, token: next.token });
    } catch (error) {
      mcpError = error instanceof Error ? error.message : tr('settings.ideMcp.error');
      await refreshMcpStatus();
    } finally {
      mcpBusy = false;
    }
  }

  async function copyMcpJson() {
    if (!mcpStatus?.url || !mcpStatus.token) return;
    try {
      await navigator.clipboard.writeText(mcpJsonSnippet(mcpStatus.url, mcpStatus.token));
      mcpCopied = true;
      window.setTimeout(() => {
        mcpCopied = false;
      }, 1500);
    } catch (error) {
      mcpError = error instanceof Error ? error.message : String(error);
    }
  }

  $effect(() => {
    void refreshMcpStatus();
  });

  /** Logs out the current user so another account can sign in in this browser. */
  async function onSwitchProfile() {
    if (switchingProfile) return;
    switchingProfile = true;
    try {
      await signOut();
    } finally {
      switchingProfile = false;
    }
  }

  const noneLabel = $derived($t('settings.models.none'));
  const searchProviderOptions = $derived([
    { id: BUILTIN_WEB_SEARCH_ID, label: $t('settings.webSearch.builtin') },
    ...$webSearch.providers.map((provider) => ({ id: provider.id, label: provider.label })),
  ]);
  const builtinEngineOptions = $derived(
    BUILTIN_SEARCH_ENGINES.map((engine) => ({
      id: engine.id,
      label: $t(`settings.webSearch.engine.${engine.id}`),
    })),
  );

  const providerOptions = Object.entries(PROVIDERS)
    .filter(([, meta]) => !meta.icoderFamily)
    .map(([id, meta]) => ({
      value: id as ProviderId,
      label: meta.label,
    }));

  const {
    elements: {
      root: tabsRoot,
      list: tabsList,
      trigger: tabsTrigger,
      content: tabsContent,
    },
  } = createTabs({
    value: settingsSection,
  });

  const {
    elements: {
      trigger: activeTrigger,
      menu: activeMenu,
      option: activeOption,
      label: activeLabel,
    },
    states: {
      open: activeOpen,
      selected: activeSelected,
      selectedLabel: activeSelectedLabel,
    },
    helpers: { isSelected: activeIsSelected },
  } = createSelect<string>({
    forceVisible: true,
    positioning: { placement: 'bottom', sameWidth: true },
    onSelectedChange: ({ next }) => {
      const desired = next?.value ? next.value : null;
      if (($activeModelId ?? null) !== desired) activeModelId.set(desired);
      return next;
    },
  });

  let closingForm = $state(false);

  $effect(() => {
    if (closingForm) return;
    const id = $activeModelId ?? '';
    const m = $models.find((x) => x.id === id);
    const label = m ? `${m.name} (${m.provider})` : noneLabel;
    const current = activeSelected.get();
    if (current?.value === id && current?.label === label) return;
    activeSelected.set({ value: id, label });
  });

  const ideTheme = $derived(normalizeIdeTheme($ui.ideTheme));
  const editorTheme = $derived(normalizeEditorTheme($ui.editorTheme));
  const ideFont = $derived(normalizeIdeFont($ui.ideFont));
  const ideFontSize = $derived(normalizeFontSize($ui.ideFontSize));
  const editorFont = $derived(normalizeEditorFont($ui.editorFont));
  const editorFontSize = $derived(normalizeFontSize($ui.editorFontSize));
  const chatFont = $derived(normalizeUiFont($ui.chatFont));
  const chatFontSize = $derived(normalizeFontSize($ui.chatFontSize));
  const treeFont = $derived(normalizeUiFont($ui.treeFont));
  const treeFontSize = $derived(normalizeFontSize($ui.treeFontSize));

  function patchUi<K extends keyof UiState>(key: K, value: UiState[K]) {
    ui.update((u) => (u[key] === value ? u : { ...u, [key]: value }));
  }

  const filteredCatalog = $derived.by(() => {
    const q = catalogFilter.trim().toLowerCase();
    if (!q) return catalog.slice(0, 80);
    const hits = catalog.filter(
      (m) =>
        m.id.toLowerCase().includes(q) ||
        (m.name?.toLowerCase().includes(q) ?? false),
    );
    return hits.slice(0, 80);
  });

  function blankModel(): LlmModel {
    return {
      id: createId(),
      name: '',
      provider: 'openai',
      baseURL: PROVIDERS.openai.baseURL,
      modelId: 'gpt-4o',
      apiKey: '',
      proxyUrl: defaultProxyUrlFor('openai'),
      agentStepLimit: 12,
      nudgeLimit: 2,
      replyLanguage: normalizeReplyLanguage(undefined),
    };
  }

  function defaultModelIdFor(p: ProviderId): string {
    if (p === 'ollama') return 'llama3.2';
    if (p === 'llamacpp') return '';
    if (p === 'codex') return '';
    if (p === 'anthropic') return 'claude-sonnet-4-5';
    if (p === 'gemini') return 'gemini-2.5-flash';
    return 'gpt-4o';
  }

  function withoutNativeRoleFlags(model: LlmModel): LlmModel {
    const next = { ...model };
    delete next.embedding;
    delete next.reranker;
    delete next.fimSupport;
    return next;
  }

  function startAdd() {
    editing = blankModel();
    formOpen = true;
    modelFormTab = 'main';
    setStatus('');
    catalog = [];
    catalogOpen = false;
    catalogFilter = '';
  }

  function startBuiltinEdit(m: LlmModel) {
    editing = {
      ...m,
      replyLanguage: normalizeReplyLanguage(m.replyLanguage),
      security: m.security ? { ...m.security } : undefined,
    };
    formOpen = true;
    builtinFormTab = 'main';
    setStatus('');
  }

  function startEdit(m: LlmModel) {
    if (isIcoderBuiltin(m)) return;
    editing = {
      ...m,
      proxyUrl: typeof m.proxyUrl === 'string' ? m.proxyUrl : defaultProxyUrlFor(m.provider),
      agentStepLimit: m.agentStepLimit ?? 12,
      nudgeLimit: m.nudgeLimit ?? 2,
      replyLanguage: normalizeReplyLanguage(m.replyLanguage),
    };
    formOpen = true;
    modelFormTab = 'main';
    setStatus('');
    catalog = [];
    catalogOpen = false;
    catalogFilter = m.modelId ?? '';
  }

  function onProviderChange(p: ProviderId) {
    if (!editing || isIcoderFamily(p)) return;
    const nextId = defaultModelIdFor(p);
    let next: LlmModel = {
      ...editing,
      provider: p,
      baseURL: PROVIDERS[p].baseURL || editing.baseURL,
      proxyUrl: defaultProxyUrlFor(p),
      modelId: nextId,
      headers: providerSupportsExtras(p) ? editing.headers : undefined,
      payload: providerSupportsExtras(p) ? editing.payload : undefined,
    };
    if (p === 'anthropic' || p === 'gemini') next = withoutNativeRoleFlags(next);
    editing = next;
    catalog = [];
    catalogOpen = false;
    catalogFilter = nextId;
    setStatus('');
  }

  function pickLoadedModel() {
    if (!editing) return;
    const wanted = editing.modelId.trim();
    if (wanted && catalog.some((m) => m.id === wanted)) {
      applyCatalogPick(wanted);
      return;
    }
    if (!wanted && catalog.length === 1) applyCatalogPick(catalog[0].id);
  }

  function applyCatalogPick(modelId: string) {
    if (!editing) return;
    const hit = catalog.find((m) => m.id === modelId);
    if (!hit) {
      editing = { ...editing, modelId };
      catalogFilter = modelId;
      return;
    }
    editing = {
      ...editing,
      modelId: hit.id,
      ...(hit.contextLength ? { contextWindow: hit.contextLength } : {}),
      ...(editing.name.trim() ? {} : { name: hit.name ?? hit.id }),
    };
    catalogFilter = hit.id;
    catalogOpen = false;
  }

  function onModelIdInput(value: string) {
    if (!editing) return;
    editing = { ...editing, modelId: value };
    catalogFilter = value;
    if (catalog.length) catalogOpen = true;
  }

  async function onLoadModels() {
    if (!editing) return;
    loadingModels = true;
    setStatus('');
    try {
      if (editing.provider === 'codex') {
        const { ensureCodexSession } = await import('../lib/llm/codex-oauth');
        await ensureCodexSession(editing);
      }
      catalog = await listProviderModels(editing);
      catalogFilter = '';
      catalogOpen = catalog.length > 0;
      setStatus(
        catalog.length
          ? tr('settings.models.loaded', { count: catalog.length })
          : tr('settings.models.catalogEmpty'),
        catalog.length === 0,
      );
      pickLoadedModel();
    } catch (e) {
      catalog = [];
      catalogOpen = false;
      if (e instanceof LlmHttpError) httpError = e.message;
      else setStatus(e instanceof Error ? e.message : String(e), true);
    } finally {
      loadingModels = false;
    }
  }

  async function onTest() {
    if (!editing) return;
    testing = true;
    setStatus('');
    try {
      if (providerHasModelCatalog(editing.provider)) {
        catalog = await listProviderModels(editing);
        setStatus(await testModelConnection(editing, catalog));
        pickLoadedModel();
      } else {
        setStatus(await testModelConnection(editing));
      }
    } catch (e) {
      if (e instanceof LlmHttpError) httpError = e.message;
      else setStatus(e instanceof Error ? e.message : String(e), true);
    } finally {
      testing = false;
    }
  }

  function onSaveBuiltin() {
    if (!editing || !isIcoderBuiltin(editing)) return;
    upsertModel({
      ...editing,
      replyLanguage: normalizeReplyLanguage(editing.replyLanguage),
      security: normalizeModelSecurity(editing.security),
    });
    closeModelForm();
  }

  async function onSave() {
    if (!editing || isIcoderBuiltin(editing)) return;
    if (editing.provider === 'codex') {
      try {
        const { ensureCodexSession } = await import('../lib/llm/codex-oauth');
        await ensureCodexSession(editing);
      } catch (e) {
        modelFormTab = 'main';
        setStatus(e instanceof Error ? e.message : String(e), true);
        return;
      }
    }
    const modelId = editing.modelId.trim();
    if (!modelId) {
      modelFormTab = 'main';
      setStatus(tr('settings.models.idRequired'), true);
      return;
    }
    if (catalog.length > 0 && !catalog.some((m) => m.id === modelId)) {
      modelFormTab = 'main';
      setStatus(
        tr('settings.models.notInCatalog', { modelId }),
        true,
      );
      return;
    }
    const name = editing.name.trim() || modelId;
    const raw = editing.contextWindow;
    const contextWindow =
      raw == null || !Number.isFinite(raw) || raw <= 0 ? null : Math.floor(raw);
    const nativeChat = editing.provider === 'anthropic' || editing.provider === 'gemini';
    const saved = nativeChat ? withoutNativeRoleFlags(editing) : editing;
    upsertModel({
      ...saved,
      name,
      modelId,
      apiKey: editing.apiKey,
      contextWindow,
      proxyUrl: editing.proxyUrl.trim(),
      headers: providerSupportsExtras(editing.provider) ? editing.headers : undefined,
      payload: providerSupportsExtras(editing.provider) ? editing.payload : undefined,
      oauthFile: editing.provider === 'codex' ? editing.oauthFile?.trim() || undefined : undefined,
      folderId: undefined,
      replyLanguage: normalizeReplyLanguage(editing.replyLanguage),
      security: normalizeModelSecurity(editing.security),
      requestPauseSeconds: paceSeconds(editing.requestPauseSeconds, 300),
      retryAttempts: paceSeconds(editing.retryAttempts, 10),
      retryBackoffSeconds: paceSeconds(editing.retryBackoffSeconds, 300),
    });
    if (!$activeModelId) activeModelId.set(editing.id);
    closeModelForm();
  }

  function closeModelForm() {
    closingForm = true;
    activeOpen.set(false);
    formOpen = false;
    queueMicrotask(() => {
      editing = null;
      catalog = [];
      catalogOpen = false;
      catalogFilter = '';
      setTimeout(() => {
        closingForm = false;
      }, 0);
    });
  }

  function paceSeconds(raw: number | undefined, max: number): number {
    if (raw == null || !Number.isFinite(raw)) return 0;
    return Math.min(max, Math.max(0, Math.floor(raw)));
  }

  function setLimit(key: 'agentStepLimit' | 'nudgeLimit', raw: string, min: number, max: number, fallback: number) {
    if (!editing) return;
    if (raw.trim() === '') {
      editing = { ...editing, [key]: fallback };
      return;
    }
    const parsed = Number(raw);
    const value = Number.isFinite(parsed) ? Math.min(max, Math.max(min, Math.floor(parsed))) : fallback;
    editing = { ...editing, [key]: value };
  }

  function onDelete(id: string) {
    const m = $models.find((x) => x.id === id);
    if (m && isIcoderBuiltin(m)) return;
    if (confirm(tr('settings.models.deleteConfirm'))) deleteModel(id);
  }

  function uniqueCopyName(name: string): string {
    const base = name.trim().replace(/ \((?:копия|copy)(?: \d+)?\)$/i, '') || tr('settings.models.copyFallback');
    const taken = new Set($models.map((m) => m.name));
    const first = tr('settings.copy.named', { base });
    if (!taken.has(first)) return first;
    let n = 2;
    while (taken.has(tr('settings.copy.namedN', { base, n }))) n += 1;
    return tr('settings.copy.namedN', { base, n });
  }

  function onCopy(m: LlmModel) {
    if (isIcoderBuiltin(m)) return;
    upsertModel({
      ...m,
      id: createId(),
      name: uniqueCopyName(m.name),
      headers: m.headers ? { ...m.headers } : undefined,
      payload: m.payload ? structuredClone(m.payload) : undefined,
      folderId: undefined,
    });
  }

  function downloadModelsSettings() {
    const data = exportModelsSettings();
    const blob = new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = 'ai-context-models.json';
    a.click();
    URL.revokeObjectURL(url);
  }

  function openImportPicker() {
    if (!importInput) return;
    importInput.value = '';
    importInput.click();
  }

  async function onImportFile(e: Event) {
    const input = e.currentTarget as HTMLInputElement;
    const file = input.files?.[0];
    input.value = '';
    if (!file) return;
    try {
      const text = await file.text();
      const parsed = parseModelsSettings(JSON.parse(text) as unknown);
      if (!parsed) {
        alert(tr('settings.models.importInvalid'));
        return;
      }
      importModelsSettings(parsed);
      formOpen = false;
      editing = null;
      catalog = [];
      catalogOpen = false;
      catalogFilter = '';
      transferStatus = tr('settings.models.imported', { count: parsed.models.length });
    } catch {
      alert(tr('settings.models.importInvalid'));
    }
  }
</script>

<div class="settings-host">
<div class="panel" bind:this={panelEl} use:melt={$tabsRoot}>
  <div class="settings-tabs" use:melt={$tabsList}>
    <button type="button" class="settings-tab" use:melt={$tabsTrigger('appearance')}>
      {$t('settings.tab.appearance')}
    </button>
    <button type="button" class="settings-tab" use:melt={$tabsTrigger('code')}>
      {$t('settings.tab.code')}
    </button>
    <button type="button" class="settings-tab" use:melt={$tabsTrigger('models')}>
      {$t('settings.tab.models')}
    </button>
    <button type="button" class="settings-tab" use:melt={$tabsTrigger('project')}>
      {$t('settings.tab.project')}
    </button>
    <button type="button" class="settings-tab" use:melt={$tabsTrigger('other')}>
      {$t('settings.tab.other')}
    </button>
  </div>

  <div use:melt={$tabsContent('appearance')}>
    <div class="code-tab">
      <nav class="code-subnav" aria-label={$t('settings.nav.appearance')}>
        {#each appearanceSections as section (section.id)}
          <button
            type="button"
            class="code-subnav-item"
            class:active={appearanceSection === section.id}
            aria-current={appearanceSection === section.id ? 'page' : undefined}
            onclick={() => (appearanceSection = section.id)}
          >
            {section.label}
          </button>
        {/each}
      </nav>
      <div class="code-subpanel appearance-panel">
        <SettingsSelect
          label={$t('settings.appearance.language')}
          hint={$t('settings.appearance.language.hint')}
          value={$ui.locale}
          options={LOCALE_OPTIONS}
          onChange={(id: AppLocale) => patchUi('locale', id)}
        />
        <h3 class="appearance-title">
          {appearanceSections.find((section) => section.id === appearanceSection)?.label}
        </h3>
        {#if appearanceSection === 'ide'}
          <SettingsSelect
            label={$t('settings.appearance.ideTheme')}
            value={ideTheme}
            options={IDE_THEME_OPTIONS}
            hint={$t('settings.appearance.ideTheme.hint')}
            onChange={(id: IdeThemeId) => patchUi('ideTheme', id)}
          />
          <SettingsSelect
            label={$t('settings.appearance.ideFont')}
            value={ideFont}
            options={ideFontOptions}
            onChange={(id: IdeFontId) => patchUi('ideFont', id)}
          />
          <SettingsSelect
            label={$t('settings.appearance.ideFontSize')}
            value={ideFontSize}
            options={fontSizeOptions}
            onChange={(id: FontSizeId) => patchUi('ideFontSize', id)}
          />
        {:else if appearanceSection === 'editor'}
          <SettingsSelect
            label={$t('settings.appearance.editorTheme')}
            value={editorTheme}
            options={EDITOR_THEME_OPTIONS}
            hint={$t('settings.appearance.editorTheme.hint')}
            onChange={(id: EditorThemeId) => patchUi('editorTheme', id)}
          />
          <SettingsSelect
            label={$t('settings.appearance.editorFont')}
            value={editorFont}
            options={editorFontOptions}
            onChange={(id: EditorFontId) => patchUi('editorFont', id)}
          />
          <SettingsSelect
            label={$t('settings.appearance.editorFontSize')}
            value={editorFontSize}
            options={fontSizeOptions}
            onChange={(id: FontSizeId) => patchUi('editorFontSize', id)}
          />
          <label class="check-row">
            <input
              type="checkbox"
              checked={$ui.editorTabsNoScroll === true}
              onchange={(e) => {
                patchUi('editorTabsNoScroll', (e.currentTarget as HTMLInputElement).checked);
              }}
            />
            <span>
              <span class="check-label">{$t('settings.appearance.tabsNoScroll')}</span>
              <span class="hint">{$t('settings.appearance.tabsNoScroll.hint')}</span>
            </span>
          </label>
        {:else if appearanceSection === 'left'}
          <SettingsSelect
            label={$t('settings.appearance.treeFont')}
            value={treeFont}
            options={uiFontOptions}
            onChange={(id: UiFontId) => patchUi('treeFont', id)}
          />
          <SettingsSelect
            label={$t('settings.appearance.treeFontSize')}
            value={treeFontSize}
            options={fontSizeOptions}
            onChange={(id: FontSizeId) => patchUi('treeFontSize', id)}
          />
        {:else}
          <SettingsSelect
            label={$t('settings.appearance.chatFont')}
            value={chatFont}
            options={uiFontOptions}
            onChange={(id: UiFontId) => patchUi('chatFont', id)}
          />
          <SettingsSelect
            label={$t('settings.appearance.chatFontSize')}
            value={chatFontSize}
            options={fontSizeOptions}
            onChange={(id: FontSizeId) => patchUi('chatFontSize', id)}
          />
        {/if}
      </div>
    </div>
  </div>

  <div use:melt={$tabsContent('code')}>
    <div class="code-tab">
      <nav class="code-subnav" aria-label={$t('settings.nav.code')}>
        {#each codeSections as section (section.id)}
          <button
            type="button"
            class="code-subnav-item"
            class:active={codeSection === section.id}
            aria-current={codeSection === section.id ? 'page' : undefined}
            onclick={() => (codeSection = section.id)}
          >
            {section.label}
          </button>
        {/each}
      </nav>
      <div class="code-subpanel">
        {#if codeSection === 'templates'}
          <LiveTemplatesSection
            changes={$ui.liveTemplates}
            onChange={(next) => patchUi('liveTemplates', next)}
          />
        {:else}
          <LspServersSection />
        {/if}
      </div>
    </div>
  </div>

  <div use:melt={$tabsContent('models')}>
    <div class="code-tab">
      <nav class="code-subnav" aria-label={$t('settings.nav.models')}>
        {#each modelSections as section (section.id)}
          <button
            type="button"
            class="code-subnav-item"
            class:active={modelSection === section.id}
            aria-current={modelSection === section.id ? 'page' : undefined}
            onclick={() => (modelSection = section.id)}
          >
            {section.label}
          </button>
        {/each}
      </nav>
      <div class="code-subpanel">
        {#if modelSection === 'skills'}
          <label class="field skill-folders">
            <span class="field-label">{$t('settings.models.skills.folders')}</span>
            <textarea
              rows="14"
              spellcheck="false"
              value={$skillFolders}
              oninput={(e) => skillFolders.set((e.currentTarget as HTMLTextAreaElement).value)}
            ></textarea>
            <span class="hint">
              {$t('settings.models.skills.hint')}
            </span>
          </label>
        {:else if modelSection === 'extensions'}
          <label class="check-row">
            <input
              type="checkbox"
              checked={$webSearch.enabled}
              disabled={!isDesktop()}
              onchange={(e) => {
                const enabled = (e.currentTarget as HTMLInputElement).checked;
                webSearch.update((current) => ({ ...current, enabled, userSet: true }));
              }}
            />
            <span>
              <span class="check-label">{$t('settings.models.webSearch.enabled')}</span>
              <span class="hint">
                {#if isDesktop()}
                  {$t('settings.models.webSearch.desktopHint')}
                {:else}
                  {$t('settings.models.webSearch.webOnly')}
                {/if}
              </span>
            </span>
          </label>
          {#if isDesktop()}
            <SettingsSelect
              label={$t('settings.models.webSearch.provider')}
              value={$webSearch.activeProviderId}
              options={searchProviderOptions}
              onChange={(id: string) => {
                webSearch.update((current) => ({ ...current, activeProviderId: id }));
              }}
            />
            {#if $webSearch.activeProviderId === BUILTIN_WEB_SEARCH_ID}
              <SettingsSelect
                label={$t('settings.models.webSearch.engine')}
                value={$webSearch.builtinEngine}
                options={builtinEngineOptions}
                hint={$t('settings.models.webSearch.engine.hint')}
                onChange={(id: BuiltinSearchEngine) => {
                  webSearch.update((current) => ({ ...current, builtinEngine: id }));
                }}
              />
            {/if}
          {/if}
          <label class="check-row">
            <input
              type="checkbox"
              checked={$sequentialAgentMode}
              onchange={(e) =>
                sequentialAgentMode.set((e.currentTarget as HTMLInputElement).checked)}
            />
            <span>
              <span class="check-label">{$t('settings.models.sequential')}</span>
              <span class="hint">{$t('settings.models.sequential.hint')}</span>
            </span>
          </label>
          <label class="field history-limit">
            <span class="field-label">{$t('settings.models.history')}</span>
            <input
              type="number"
              min="0"
              max={MAX_CHAT_HISTORY_LIMIT}
              step="1"
              inputmode="numeric"
              value={$chatHistoryLimit}
              onchange={(e) => {
                const input = e.currentTarget as HTMLInputElement;
                const next = normalizeChatHistoryLimit(input.value);
                chatHistoryLimit.set(next);
                input.value = String(next);
              }}
            />
            <span class="hint">
              {$t('settings.models.history.hint')}
            </span>
          </label>
          <McpServersSection />
        {:else}
  <div class="field">
    <span class="field-label" use:melt={$activeLabel}>{$t('settings.models.active')}</span>
    <button
      type="button"
      class="select-trigger"
      use:melt={$activeTrigger}
      onkeydowncapture={(e) => ignoreSelectTypeaheadWhenClosed(e, $activeOpen)}
    >
      <span class="select-value">{$activeSelectedLabel || noneLabel}</span>
      <span class="select-chevron" aria-hidden="true"><ChevronDown size={16} /></span>
    </button>
    {#if $activeOpen}
      <div class="select-menu" use:melt={$activeMenu}>
        <div
          class="select-option"
          use:melt={$activeOption({ value: '', label: noneLabel })}
        >
          <span>{noneLabel}</span>
          {#if $activeIsSelected('')}
            <Check size={14} aria-hidden="true" />
          {/if}
        </div>
        {#each $models as m (m.id)}
          <div
            class="select-option"
            use:melt={$activeOption({ value: m.id, label: `${m.name} (${m.provider})` })}
          >
            <span>{m.name} ({m.provider})</span>
            {#if $activeIsSelected(m.id)}
              <Check size={14} aria-hidden="true" />
            {/if}
          </div>
        {/each}
      </div>
    {/if}
    <p class="hint">{$t('settings.models.active.hint')}</p>
  </div>

  <div class="list-head">
    <div class="list-head-actions">
      <button class="btn btn-sm" type="button" onclick={startAdd}><Plus size={14} /> {$t('settings.models.add')}</button>
    </div>
  </div>

  <ul class="models">
    {#each $models as m (m.id)}
      <li>
        <div>
          <strong>{m.name}</strong>
          {#if isIcoderBuiltin(m)}
            <span>{$t('settings.models.builtinTariff', { tariff: icoderTariff(m.provider) })}</span>
          {:else}
            <span>{m.provider} · {m.modelId}</span>
          {/if}
        </div>
        {#if isIcoderBuiltin(m)}
          <div class="row-actions">
            <button
              class="btn btn-ghost btn-sm"
              type="button"
              onclick={() => startBuiltinEdit(m)}
              aria-label={$t('settings.models.configure')}
            >
              <Settings size={14} />
            </button>
          </div>
        {:else}
          <div class="row-actions">
            <button class="btn btn-ghost btn-sm" type="button" onclick={() => onCopy(m)} aria-label={$t('settings.common.copy')}>
              <Copy size={14} />
            </button>
            <button class="btn btn-ghost btn-sm" type="button" onclick={() => startEdit(m)} aria-label={$t('settings.common.editAction')}>
              <Pencil size={14} />
            </button>
            <button class="btn btn-danger btn-sm" type="button" onclick={() => onDelete(m.id)} aria-label={$t('settings.common.delete')}>
              <Trash2 size={14} />
            </button>
          </div>
        {/if}
      </li>
    {:else}
      <li class="empty">{$t('settings.models.empty')}</li>
    {/each}
  </ul>
        {/if}
      </div>
    </div>
  </div>

  <div use:melt={$tabsContent('project')}>
    <div class="code-tab">
      <nav class="code-subnav" aria-label={$t('settings.nav.project')}>
        {#each projectSections as section (section.id)}
          <button
            type="button"
            class="code-subnav-item"
            class:active={projectSection === section.id}
            aria-current={projectSection === section.id ? 'page' : undefined}
            onclick={() => (projectSection = section.id)}
          >
            {section.label}
          </button>
        {/each}
      </nav>
      <div class="code-subpanel">
        {#if projectSection === 'automation'}
          <ProjectAutomationSettings />
        {:else if projectSection === 'lsp'}
          <ProjectLspSettings />
        {:else if projectSection === 'frameworks'}
          <ProjectFrameworkSettings />
        {:else if projectSection === 'search'}
          <ProjectSearchSettings />
        {:else if projectSection === 'databases'}
          <ProjectDatabaseSettings />
        {:else if projectSection === 'connections'}
          <ProjectConnectionsSettings />
        {:else if projectSection === 'code'}
          <ProjectCodeSettings />
        {:else if projectSection === 'autocomplete'}
          <ProjectAutocompleteSettings />
        {:else}
          <ProjectEmbeddingSettings />
        {/if}
      </div>
    </div>
  </div>

  <div use:melt={$tabsContent('other')}>
    <div class="field">
      <div class="other-actions">
        <button class="btn btn-sm" type="button" onclick={openImportPicker}>{$t('settings.models.importSettings')}</button>
        <button class="btn btn-sm" type="button" onclick={downloadModelsSettings}>{$t('settings.models.exportSettings')}</button>
      </div>
      {#if transferStatus}
        <p class="status transfer-status">{transferStatus}</p>
      {/if}
      <input
        type="file"
        accept="application/json,.json"
        class="import-input"
        bind:this={importInput}
        onchange={onImportFile}
      />
    </div>
    {#if $authState.status === 'authenticated'}
      <div class="field">
        <div class="other-actions">
          <button
            class="btn btn-ghost btn-sm"
            type="button"
            disabled={switchingProfile}
            onclick={() => void onSwitchProfile()}
          >
            {switchingProfile ? $t('settings.models.signingOut') : $t('settings.models.switchProfile')}
          </button>
        </div>
        <p class="hint">{$t('settings.models.switchProfile.hint')}</p>
      </div>
    {/if}
    {#if isDesktop()}
      <div class="field mcp-settings">
        <h3 class="appearance-title">{$t('settings.ideMcp.title')}</h3>
        <label class="check-row">
          <input
            type="checkbox"
            checked={mcpStatus?.enabled === true}
            disabled={mcpBusy}
            onchange={(e) => void setMcpEnabled((e.currentTarget as HTMLInputElement).checked)}
          />
          <span>
            <span class="check-label">{$t('settings.ideMcp.enable')}</span>
            <span class="hint">{$t('settings.ideMcp.hint')}</span>
            {#if mcpStatus?.envForced}
              <span class="hint">{$t('settings.ideMcp.env')}</span>
            {/if}
          </span>
        </label>
        <label class="mcp-port">
          <span>{$t('settings.ideMcp.port')}</span>
          <input
            type="number"
            min="1"
            max="65535"
            bind:value={mcpPort}
            disabled={mcpBusy || mcpStatus?.enabled === true}
          />
        </label>
        {#if mcpStatus?.enabled}
          <p class="hint">{$t('settings.ideMcp.url')}: {mcpStatus.url}</p>
          <p class="hint">{$t('settings.ideMcp.token')}: {mcpStatus.token}</p>
          <div class="other-actions">
            <button class="btn btn-sm" type="button" onclick={() => void copyMcpJson()}>
              {mcpCopied ? $t('settings.ideMcp.copied') : $t('settings.ideMcp.copy')}
            </button>
          </div>
        {/if}
        {#if mcpError}
          <p class="status transfer-status">{mcpError}</p>
        {/if}
      </div>
    {/if}
  </div>
</div>
</div>

<Dialog
  open={formOpen && !!editing}
  wide
  title={
    editing && isIcoderBuiltin(editing)
      ? $t('settings.models.builtinTitle')
      : editing && $models.some((m) => m.id === editing?.id)
        ? $t('settings.models.editTitle')
        : $t('settings.models.newTitle')
  }
  onClose={closeModelForm}
>
  {#if editing && isIcoderBuiltin(editing)}
    <BuiltinModelForm
      bind:model={editing}
      bind:tab={builtinFormTab}
      onSave={onSaveBuiltin}
      onCancel={closeModelForm}
    />
  {:else if editing}
    <ModelFormContent
      bind:model={editing}
      bind:tab={modelFormTab}
      {providerOptions}
      {catalog}
      bind:catalogOpen
      bind:catalogFilter
      {filteredCatalog}
      {loadingModels}
      {testing}
      {status}
      {statusIsError}
      onProviderChange={onProviderChange}
      onModelIdInput={onModelIdInput}
      onApplyCatalogPick={applyCatalogPick}
      onLoadModels={onLoadModels}
      onSetLimit={setLimit}
      onTest={onTest}
      onSave={onSave}
      onCancel={closeModelForm}
    />
  {/if}
</Dialog>

<Dialog open={!!httpError} title={$t('settings.models.requestError')} onClose={() => (httpError = null)}>
  {#if httpError}
    <p class="http-error-body">{httpError}</p>
    <div class="dialog-actions">
      <button class="btn" type="button" onclick={() => (httpError = null)}>{$t('settings.common.gotIt')}</button>
    </div>
  {/if}
</Dialog>

<style>
  .http-error-body {
    margin: 0 0 0.75rem;
    color: var(--fg-muted);
    line-height: 1.5;
    white-space: pre-wrap;
  }

  .settings-host {
    width: 100%;
    min-width: 0;
    max-width: 100%;
    container-type: inline-size;
    container-name: settings-panel;
  }

  .panel {
    padding: 1.25rem 1.5rem 2rem;
    width: 100%;
    min-width: 0;
    max-width: 100%;
    box-sizing: border-box;
    overflow-wrap: anywhere;
  }

  .skill-folders textarea {
    width: min(100%, 36rem);
    min-height: 5.5rem;
    padding: 0.45rem 0.55rem;
    border: 1px solid var(--border);
    border-radius: 6px;
    background: var(--bg);
    color: var(--fg);
    font: inherit;
    resize: vertical;
  }

  .skill-folders .hint {
    display: block;
    margin-top: 0.35rem;
    color: var(--fg-muted);
    font-size: 0.75rem;
    line-height: 1.4;
  }

  .settings-tabs {
    display: flex;
    flex-wrap: nowrap;
    gap: 0.25rem;
    margin: 0 0 1.25rem;
    border-bottom: 1px solid var(--border);
  }

  .settings-tab {
    appearance: none;
    background: transparent;
    border: none;
    border-bottom: 2px solid transparent;
    margin-bottom: -1px;
    padding: 0.55rem 0.85rem;
    font: inherit;
    font-size: 0.9rem;
    font-weight: 550;
    color: var(--fg-muted);
    cursor: pointer;
    flex-shrink: 0;
    white-space: nowrap;
  }

  .settings-tab:hover {
    color: var(--fg);
  }

  .settings-tab[data-state='active'] {
    color: var(--fg);
    border-bottom-color: var(--fg);
  }

  .appearance-title {
    margin: 0 0 0.85rem;
    font-size: 0.95rem;
  }

  .appearance-panel :global(.field) {
    max-width: 36rem;
  }

  .list-head {
    display: flex;
    align-items: center;
    justify-content: flex-end;
    gap: 0.75rem;
    margin: 1rem 0 0.5rem;
  }

  .list-head-actions {
    display: flex;
    align-items: center;
    gap: 0.4rem;
    flex-shrink: 0;
  }

  .other-actions {
    display: flex;
    flex-wrap: wrap;
    gap: 0.5rem;
  }

  .mcp-settings {
    margin-top: 1.25rem;
  }

  .mcp-port {
    display: flex;
    align-items: center;
    gap: 0.5rem;
    margin-top: 0.75rem;
    font-size: 0.85rem;
  }

  .mcp-port input {
    width: 7rem;
  }

  .code-tab {
    display: flex;
    flex-wrap: nowrap;
    gap: 1.25rem;
    align-items: flex-start;
    min-width: 0;
  }

  .code-subnav {
    display: flex;
    flex-direction: column;
    gap: 0.15rem;
    min-width: 11rem;
    flex-shrink: 0;
    border-right: 1px solid var(--border);
    padding-right: 0.75rem;
  }

  .code-subnav-item {
    appearance: none;
    background: transparent;
    border: none;
    border-radius: 6px;
    color: var(--fg-muted);
    cursor: pointer;
    font: inherit;
    padding: 0.4rem 0.6rem;
    text-align: left;
    white-space: nowrap;
  }

  .code-subnav-item:hover {
    color: var(--fg);
    background: var(--bg-elevated);
  }

  .code-subnav-item.active {
    color: var(--fg);
    background: var(--accent-muted);
  }

  .code-subpanel {
    flex: 1 1 auto;
    min-width: 0;
    max-width: 100%;
  }

  .check-row {
    display: flex;
    align-items: flex-start;
    gap: 0.65rem;
    margin: 1rem 0 0;
    cursor: pointer;
    max-width: 36rem;
  }

  .check-row input {
    margin-top: 0.2rem;
    flex-shrink: 0;
  }

  .check-label {
    display: block;
    font-size: 0.9rem;
    font-weight: 500;
  }

  .check-row .hint {
    display: block;
    margin-top: 0.25rem;
    font-size: 0.75rem;
    color: var(--fg-muted);
    line-height: 1.4;
  }

  .history-limit {
    margin-top: 1rem;
    max-width: 22rem;
  }

  .history-limit input {
    width: 6rem;
  }

  .history-limit .hint {
    font-size: 0.75rem;
    color: var(--fg-muted);
    line-height: 1.4;
  }

  .import-input {
    display: none;
  }

  .transfer-status {
    margin: 0.5rem 0 0;
  }

  .models {
    list-style: none;
    margin: 0;
    padding: 0;
    display: flex;
    flex-direction: column;
    gap: 0.4rem;
  }

  .models li {
    display: flex;
    justify-content: space-between;
    align-items: center;
    gap: 0.75rem;
    padding: 0.65rem 0.75rem;
    border: 1px solid var(--border);
    border-radius: 10px;
    background: var(--bg);
    min-width: 0;
  }

  .models li > div:first-child {
    min-width: 0;
  }

  .models strong {
    display: block;
  }

  .models span {
    font-size: 0.75rem;
    color: var(--fg-muted);
  }

  .empty {
    color: var(--fg-muted);
    justify-content: center !important;
  }

  .row-actions {
    display: flex;
    gap: 0.35rem;
  }

  .btn-sm {
    flex-shrink: 0;
    white-space: nowrap;
    font-size: 0.8rem;
    padding: 0.35rem 0.6rem;
  }

  .status {
    font-size: 0.85rem;
    color: var(--accent-hover);
  }

  @container settings-panel (max-width: 720px) {
    .panel {
      padding: 1rem 0.85rem 1.5rem;
    }

    .settings-tabs {
      flex-wrap: wrap;
    }

    .code-tab {
      flex-direction: column;
      gap: 0.85rem;
    }

    .code-subnav {
      flex-direction: row;
      flex-wrap: wrap;
      min-width: 0;
      width: 100%;
      border-right: none;
      border-bottom: 1px solid var(--border);
      padding-right: 0;
      padding-bottom: 0.5rem;
    }

    .code-subnav-item {
      white-space: normal;
    }

    .models li {
      flex-wrap: wrap;
    }
  }
</style>
