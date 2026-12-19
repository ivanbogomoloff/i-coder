<script lang="ts">
  import { ChevronRight, Copy, Pencil, Plus, Trash2 } from 'lucide-svelte';
  import { tick } from 'svelte';
  import { isDesktop } from '../lib/platform/detect';
  import { rootMakefileName, rootTaskfileName } from '../lib/automation/project-tasks';
  import { treeStore } from '../lib/fs/store';
  import { currentProjectKey } from '../lib/stores/project-history';
  import {
    automationFormRequest,
    aiActionText,
    automationPrefs,
    canonicalAiPrompt,
    createAiActionId,
    createScriptId,
    normalizeExtensions,
    normalizeRelPath,
    saveAutomationPrefs,
    type AutomationAiAction,
    type AutomationLang,
    type AutomationMode,
    type AutomationParam,
    type AutomationScope,
    type AutomationScript,
  } from '../lib/automation/prefs';
  import { validateParamsList } from '../lib/automation/command';
  import { runAutomationScript } from '../lib/automation/run';
  import {
    automationScriptBuffer,
    clearAutomationScriptBuffer,
    publishAutomationScriptBuffer,
    rebindAutomationScriptBuffer,
  } from '../lib/automation/script-chat';
  import { configuredAutocompleteModel, generateCodeAtCursor } from '../lib/editor/ai-complete';
  import { autocompletePrefs } from '../lib/editor/ai-complete-prefs';
  import { models } from '../lib/stores/app';
  import { rebindAutomationScriptFormKey, requestOpenChat } from '../lib/stores/chat-sessions';
  import { emitToast } from '../lib/toast';
  import SettingsSelect from './SettingsSelect.svelte';
  import AutomationRunDialog from './AutomationRunDialog.svelte';
  import ContextMenu, { type MenuItem } from './ContextMenu.svelte';
  import { t, tr } from '../lib/i18n';

  const desktop = isDesktop();

  const scopeOptions = $derived<{ id: AutomationScope; label: string }[]>([
    { id: 'off', label: $t('settings.automation.scope.off') },
    { id: 'folders', label: $t('settings.automation.scope.folders') },
    { id: 'files', label: $t('settings.automation.scope.files') },
    { id: 'all', label: $t('settings.automation.scope.all') },
    { id: 'extensions', label: $t('settings.automation.scope.extensions') },
  ]);

  let error = $state('');
  let status = $state('');
  let editing = $state(false);
  let editId = $state<string | null>(null);
  let copyAfterId = $state<string | null>(null);

  let target = $state('');
  let name = $state('');
  let lang = $state<AutomationLang>(desktop ? 'shell' : 'js');
  let mode = $state<AutomationMode>('inline');
  let script = $state('');
  let scriptPath = $state('');
  let params = $state<AutomationParam[]>([]);
  let scope = $state<AutomationScope>('off');
  let extensionsText = $state('');
  let showInEditor = $state(false);
  let button = $state(false);

  let checkOpen = $state(false);
  let checkBusy = $state(false);
  let formEl = $state<HTMLDivElement | null>(null);
  let nameInput = $state<HTMLInputElement | null>(null);
  let scriptArea = $state<HTMLTextAreaElement | null>(null);
  let aiFormEl = $state<HTMLDivElement | null>(null);
  let draftKey = $state('');
  let appliedRevision = $state(0);
  let menuOpen = $state(false);
  let menuX = $state(0);
  let menuY = $state(0);
  let menuStart = $state(0);
  let menuEnd = $state(0);
  let generating = $state(false);
  const formKey = $derived(editId ?? draftKey);
  const canGenerateCode = $derived.by(() => {
    void $autocompletePrefs.modelId;
    void $models;
    return !!configuredAutocompleteModel();
  });

  const scripts = $derived($automationPrefs.scripts);
  const showCreateForm = $derived(editing && editId === null && copyAfterId === null);
  const enabled = $derived($automationPrefs.enabled);
  const aiActions = $derived($automationPrefs.aiActions ?? []);
  const rootFileNames = $derived($treeStore.filter((node) => node.kind === 'file').map((node) => node.name));
  const makefileName = $derived(rootMakefileName(rootFileNames));
  const taskfileName = $derived(rootTaskfileName(rootFileNames));

  let aiEditing = $state(false);
  let aiEditId = $state<string | null>(null);
  const showAiCreateForm = $derived(aiEditing && aiEditId === null);
  let aiPrompt = $state('');
  let aiRunImmediately = $state(false);
  let aiError = $state('');
  let aiStatus = $state('');

  $effect(() => {
    const req = $automationFormRequest;
    if (!req) return;
    automationFormRequest.set(null);
    openCreate(req.target);
  });

  $effect(() => {
    if (!editing || mode !== 'inline' || !formKey) {
      clearAutomationScriptBuffer();
      return;
    }
    publishAutomationScriptBuffer({
      formKey,
      script,
      lang: desktop ? lang : 'js',
      name,
      target,
      scope,
      params,
      extensions: extensionsText,
      showInEditor,
      button,
    });
  });

  $effect(() => {
    const buf = $automationScriptBuffer;
    if (!editing || mode !== 'inline' || !buf || buf.formKey !== formKey) return;
    if (buf.revision === appliedRevision) return;
    appliedRevision = buf.revision;
    if (script !== buf.script) script = buf.script;
  });

  function onScriptContextMenu(event: MouseEvent) {
    event.preventDefault();
    const area = scriptArea;
    if (!area) return;
    menuStart = area.selectionStart;
    menuEnd = area.selectionEnd;
    menuX = event.clientX;
    menuY = event.clientY;
    menuOpen = true;
  }

  function restoreScriptSelection() {
    const area = scriptArea;
    if (!area) return;
    area.focus();
    area.setSelectionRange(menuStart, menuEnd);
  }

  async function copyScriptSelection() {
    menuOpen = false;
    const text = script.slice(menuStart, menuEnd);
    if (!text) return;
    try {
      await navigator.clipboard.writeText(text);
    } catch (error) {
      emitToast(error instanceof Error ? error.message : String(error), { variant: 'error' });
    }
  }

  async function cutScriptSelection() {
    menuOpen = false;
    const text = script.slice(menuStart, menuEnd);
    if (!text) return;
    try {
      await navigator.clipboard.writeText(text);
    } catch (error) {
      emitToast(error instanceof Error ? error.message : String(error), { variant: 'error' });
      return;
    }
    script = script.slice(0, menuStart) + script.slice(menuEnd);
    menuEnd = menuStart;
    await tick();
    restoreScriptSelection();
  }

  async function pasteScriptSelection() {
    menuOpen = false;
    let text = '';
    try {
      text = await navigator.clipboard.readText();
    } catch (error) {
      emitToast(error instanceof Error ? error.message : String(error), { variant: 'error' });
      return;
    }
    script = script.slice(0, menuStart) + text + script.slice(menuEnd);
    menuStart = menuStart + text.length;
    menuEnd = menuStart;
    await tick();
    restoreScriptSelection();
  }

  function selectAllScript() {
    menuOpen = false;
    menuStart = 0;
    menuEnd = script.length;
    restoreScriptSelection();
  }

  function openScriptChat() {
    menuOpen = false;
    if (!formKey) return;
    requestOpenChat('', name.trim() || tr('settings.automation.chatTitle'), {
      automationScript: { formKey },
    });
  }

  async function generateScriptCode() {
    if (generating || !configuredAutocompleteModel()) return;
    menuOpen = false;
    generating = true;
    const start = menuStart;
    const end = menuEnd;
    const before = script.slice(0, start);
    const after = script.slice(end);
    const path = desktop && lang === 'shell' ? 'automation.sh' : 'automation.js';
    try {
      const text = await generateCodeAtCursor(path, before, after);
      if (!text) return;
      script = before + text + after;
      menuStart = start + text.length;
      menuEnd = menuStart;
      await tick();
      restoreScriptSelection();
    } catch (error) {
      emitToast(error instanceof Error ? error.message : String(error), { variant: 'error' });
    } finally {
      generating = false;
    }
  }

  const scriptMenuItems = $derived<MenuItem[]>([
    {
      id: 'cut',
      label: $t('editor.cut'),
      disabled: menuStart === menuEnd,
      onclick: () => void cutScriptSelection(),
    },
    {
      id: 'copy',
      label: $t('editor.copy'),
      disabled: menuStart === menuEnd,
      onclick: () => void copyScriptSelection(),
    },
    {
      id: 'paste',
      label: $t('editor.paste'),
      onclick: () => void pasteScriptSelection(),
    },
    {
      id: 'select-all',
      label: $t('editor.selectAll'),
      onclick: selectAllScript,
    },
    { kind: 'sep', id: 'script-sep' },
    {
      id: 'open-chat',
      label: $t('settings.automation.openChat'),
      onclick: openScriptChat,
    },
    ...(canGenerateCode
      ? [
          {
            id: 'generate',
            label: generating ? $t('settings.automation.generating') : $t('settings.automation.generateCode'),
            disabled: generating,
            onclick: () => void generateScriptCode(),
          },
        ]
      : []),
  ]);

  function resetForm() {
    editId = null;
    editing = false;
    copyAfterId = null;
    draftKey = '';
    appliedRevision = 0;
    menuOpen = false;
    clearAutomationScriptBuffer();
    target = '';
    name = '';
    lang = desktop ? 'shell' : 'js';
    mode = 'inline';
    script = '';
    scriptPath = '';
    params = [];
    scope = 'off';
    extensionsText = '';
    showInEditor = false;
    button = false;
    error = '';
    status = '';
  }

  async function scrollForm() {
    await tick();
    formEl?.scrollIntoView({ block: 'nearest' });
  }

  function openCreate(prefillTarget = '') {
    resetForm();
    editing = true;
    draftKey = `draft:${createScriptId()}`;
    target = prefillTarget;
    void scrollForm();
  }

  function toggleCreate() {
    if (editing && editId === null && copyAfterId === null) {
      resetForm();
      return;
    }
    openCreate();
  }

  function openEdit(s: AutomationScript) {
    editing = true;
    editId = s.id;
    draftKey = '';
    appliedRevision = 0;
    copyAfterId = null;
    target = s.target;
    name = s.name;
    lang = desktop ? s.lang : 'js';
    mode = s.mode;
    script = s.script;
    scriptPath = s.scriptPath;
    params = s.params.map((p) => ({ ...p }));
    scope = s.scope;
    extensionsText = s.extensions.join(', ');
    showInEditor = s.showInEditor === true;
    button = s.button === true;
    error = '';
    status = '';
    void scrollForm();
  }

  function toggleEdit(s: AutomationScript) {
    if (editing && editId === s.id) {
      resetForm();
      return;
    }
    openEdit(s);
  }

  function uniqueCopyName(source: string): string {
    const base = source.trim().replace(/ \((?:копия|copy)(?: \d+)?\)$/i, '') || tr('settings.automation.copyFallback');
    const taken = new Set(scripts.map((s) => s.name));
    const first = tr('settings.copy.named', { base });
    if (!taken.has(first)) return first;
    let n = 2;
    while (taken.has(tr('settings.copy.namedN', { base, n }))) n += 1;
    return tr('settings.copy.namedN', { base, n });
  }

  async function openCopy(s: AutomationScript) {
    openEdit(s);
    editId = null;
    draftKey = `draft:${createScriptId()}`;
    copyAfterId = s.id;
    name = uniqueCopyName(s.name);
    await tick();
    formEl?.scrollIntoView({ block: 'nearest' });
    nameInput?.focus();
    nameInput?.select();
  }

  function draftScript(): AutomationScript | null {
    const projectKey = currentProjectKey();
    if (!projectKey) {
      error = tr('settings.common.openProjectFirst');
      return null;
    }
    const trimmedName = name.trim();
    if (!trimmedName) {
      error = tr('settings.automation.nameRequired');
      return null;
    }
    const effectiveLang: AutomationLang = desktop ? lang : 'js';
    if (mode === 'inline' && !script.trim()) {
      error = tr('settings.automation.scriptEmpty');
      return null;
    }
    if (mode === 'file') {
      const path = scriptPath.trim();
      if (!path) {
        error = tr('settings.automation.pathRequired');
        return null;
      }
      if (effectiveLang === 'js' && !/\.js$/i.test(path.replace(/\\/g, '/'))) {
        error = tr('settings.automation.jsFile');
        return null;
      }
    }
    const paramErr = validateParamsList(params);
    if (paramErr) {
      error = paramErr;
      return null;
    }
    const cleanParams = params
      .map((p) => ({ key: p.key.trim(), value: p.value }))
      .filter((p) => p.key);
    const extensions = scope === 'extensions' ? normalizeExtensions(extensionsText) : [];
    if (scope === 'extensions' && !extensions.length) {
      error = tr('settings.automation.extensionsRequired');
      return null;
    }
    return {
      id: editId ?? createScriptId(),
      target: normalizeRelPath(target),
      name: trimmedName,
      lang: effectiveLang,
      mode,
      script: mode === 'inline' ? script : '',
      scriptPath: mode === 'file' ? scriptPath.trim() : '',
      params: cleanParams,
      scope,
      extensions,
      showInEditor,
      button,
    };
  }

  async function persist(next: typeof $automationPrefs, report: 'script' | 'ai' = 'script') {
    const projectKey = currentProjectKey();
    if (!projectKey) {
      const message = tr('settings.common.openProjectFirst');
      if (report === 'ai') aiError = message;
      else error = message;
      return false;
    }
    await saveAutomationPrefs(projectKey, next);
    return true;
  }

  async function onToggle(on: boolean) {
    error = '';
    status = '';
    await persist({ ...$automationPrefs, enabled: on });
  }

  async function onUseMakefile(on: boolean) {
    error = '';
    status = '';
    await persist({ ...$automationPrefs, useMakefile: on });
  }

  async function onUseTaskfile(on: boolean) {
    error = '';
    status = '';
    await persist({ ...$automationPrefs, useTaskfile: on });
  }

  async function onSave() {
    error = '';
    status = '';
    const draft = draftScript();
    if (!draft) return;
    const list = [...$automationPrefs.scripts];
    const idx = list.findIndex((s) => s.id === draft.id);
    if (idx >= 0) list[idx] = draft;
    else list.push(draft);
    if (!(await persist({ ...$automationPrefs, scripts: list, enabled: true }))) return;
    if (draftKey && draftKey !== draft.id) {
      rebindAutomationScriptBuffer(draftKey, draft.id);
      rebindAutomationScriptFormKey(draftKey, draft.id);
    }
    resetForm();
    status = tr('settings.common.saved');
  }

  async function onDelete(id: string) {
    error = '';
    status = '';
    const list = $automationPrefs.scripts.filter((s) => s.id !== id);
    if (!(await persist({ ...$automationPrefs, scripts: list }))) return;
    if (editId === id) resetForm();
    else if (copyAfterId === id) copyAfterId = null;
    status = tr('settings.common.deleted');
  }

  function addParam() {
    params = [...params, { key: '', value: '' }];
  }

  function removeParam(index: number) {
    params = params.filter((_, i) => i !== index);
  }

  function onCheck() {
    error = '';
    status = '';
    const draft = draftScript();
    if (!draft) return;
    checkOpen = true;
  }

  async function onCheckConfirm(payload: { targetPath: string; params: Record<string, string> }) {
    const draft = draftScript();
    if (!draft) return;
    checkBusy = true;
    try {
      const outcome = await runAutomationScript({
        script: draft,
        projectDir: normalizeRelPath(payload.targetPath),
        params: payload.params,
      });
      if (outcome.kind === 'toast') {
        error = outcome.message;
      } else if (outcome.kind === 'terminal') {
        status = tr('settings.automation.sentTerminal');
      } else if (outcome.kind === 'console') {
        status = tr('settings.automation.sentConsole');
      } else {
        status = tr('settings.common.done');
      }
      checkOpen = false;
    } catch (err) {
      error = err instanceof Error ? err.message : String(err);
      checkOpen = false;
    } finally {
      checkBusy = false;
    }
  }

  const projectDirHint = $derived($t('settings.automation.dirHint'));

  function resetAiForm() {
    aiEditing = false;
    aiEditId = null;
    aiPrompt = '';
    aiRunImmediately = false;
    aiError = '';
  }

  async function scrollAiForm() {
    await tick();
    aiFormEl?.scrollIntoView({ block: 'nearest' });
  }

  function openAiCreate() {
    resetAiForm();
    aiStatus = '';
    aiEditing = true;
    void scrollAiForm();
  }

  function toggleAiCreate() {
    if (aiEditing && aiEditId === null) {
      resetAiForm();
      return;
    }
    openAiCreate();
  }

  function openAiEdit(action: AutomationAiAction) {
    aiEditing = true;
    aiEditId = action.id;
    aiPrompt = aiActionText(action);
    aiRunImmediately = action.runImmediately;
    aiError = '';
    aiStatus = '';
    void scrollAiForm();
  }

  function toggleAiEdit(action: AutomationAiAction) {
    if (aiEditing && aiEditId === action.id) {
      resetAiForm();
      return;
    }
    openAiEdit(action);
  }

  async function onAiSave() {
    aiError = '';
    aiStatus = '';
    const prompt = canonicalAiPrompt(aiEditId ?? '', aiPrompt);
    if (!prompt) {
      aiError = tr('settings.automation.ai.textRequired');
      return;
    }
    const draft: AutomationAiAction = {
      id: aiEditId ?? createAiActionId(),
      prompt,
      runImmediately: aiRunImmediately,
    };
    const list = [...aiActions];
    const idx = list.findIndex((action) => action.id === draft.id);
    if (idx >= 0) list[idx] = draft;
    else list.push(draft);
    if (!(await persist({ ...$automationPrefs, aiActions: list }, 'ai'))) return;
    resetAiForm();
    aiStatus = tr('settings.common.saved');
  }

  async function onAiDelete(id: string) {
    aiError = '';
    aiStatus = '';
    const list = aiActions.filter((action) => action.id !== id);
    if (!(await persist({ ...$automationPrefs, aiActions: list }, 'ai'))) return;
    if (aiEditId === id) resetAiForm();
    aiStatus = tr('settings.common.deleted');
  }
</script>

<section class="project-auto">
  <h3 class="project-auto-title">{$t('settings.project.section.automation')}</h3>
  <label class="check-row">
    <input
      type="checkbox"
      checked={enabled}
      onchange={(e) => void onToggle((e.currentTarget as HTMLInputElement).checked)}
    />
    <span>
      <span class="check-label">{$t('settings.project.section.automation')}</span>
      <span class="hint">{$t('settings.automation.enable.hint')}</span>
    </span>
  </label>

  {#if enabled && makefileName}
    <label class="check-row">
      <input
        type="checkbox"
        checked={$automationPrefs.useMakefile}
        onchange={(e) => void onUseMakefile((e.currentTarget as HTMLInputElement).checked)}
      />
      <span>
        <span class="check-label">{$t('settings.automation.makefile')}</span>
        <span class="hint">{$t('settings.automation.makefile.hint')}</span>
      </span>
    </label>
  {/if}

  {#if enabled && taskfileName}
    <label class="check-row">
      <input
        type="checkbox"
        checked={$automationPrefs.useTaskfile}
        onchange={(e) => void onUseTaskfile((e.currentTarget as HTMLInputElement).checked)}
      />
      <span>
        <span class="check-label">{$t('settings.automation.taskfile')}</span>
        <span class="hint">{$t('settings.automation.taskfile.hint')}</span>
      </span>
    </label>
  {/if}

  {#if enabled}
    <div class="auto-help">
      <p class="hint">
        JS: <code>currentDir</code>, <code>currentFile</code>, <code>currentSelectionText</code>,
        <code>currentCaretLineText</code>, <code>currentClass</code>, <code>currentMethod</code>,
        <code>files(path)</code>, <code>readFile</code>, <code>toast</code>, <code>openChat</code>. Shell:
        <code>$CURRENT_DIR</code>, <code>$CURRENT_FILE</code>, <code>$CURRENT_SELECTION_TEXT</code>,
        <code>$CURRENT_CARET_LINE_TEXT</code>, <code>$CURRENT_CLASS</code>,
        <code>$CURRENT_METHOD</code>. {$t('settings.automation.help.tail')}<code>return 1</code>.
      </p>
    </div>

    <div class="auto-body">
      {#snippet scriptForm()}
        <div class="auto-form" bind:this={formEl}>
          <label class="field">
            <span>{$t('settings.automation.target')}</span>
            <input
              type="text"
              bind:value={target}
              placeholder={$t('settings.automation.target.placeholder')}
              spellcheck="false"
              autocorrect="off"
              autocapitalize="off"
              autocomplete="off"
              writingsuggestions="false"
            />
          </label>
          <label class="field">
            <span>{$t('settings.common.name')}</span>
            <input
              type="text"
              bind:this={nameInput}
              bind:value={name}
              placeholder="Run phpunit tests"
              spellcheck="false"
              autocorrect="off"
              autocapitalize="off"
              autocomplete="off"
              writingsuggestions="false"
            />
          </label>

          {#if desktop}
            <SettingsSelect
              label={$t('settings.appearance.language')}
              value={lang}
              options={[
                { id: 'shell', label: 'Shell' },
                { id: 'js', label: 'JavaScript' },
              ]}
              onChange={(id: AutomationLang) => (lang = id)}
            />
          {/if}

          <SettingsSelect
            label={$t('settings.automation.source')}
            value={mode}
            options={[
              { id: 'inline', label: $t('settings.automation.source.inline') },
              { id: 'file', label: $t('settings.automation.source.file') },
            ]}
            onChange={(id: AutomationMode) => (mode = id)}
          />

          {#if mode === 'inline'}
            <label class="field">
              <span>{$t('settings.automation.script')}</span>
              <textarea
                bind:this={scriptArea}
                rows="8"
                bind:value={script}
                placeholder={desktop && lang === 'shell'
                  ? 'echo "$CURRENT_DIR" "$CURRENT_FILE" "$CURRENT_METHOD"'
                  : 'return { currentDir, currentFile, currentClass, currentMethod }'}
                spellcheck="false"
                autocorrect="off"
                autocapitalize="off"
                autocomplete="off"
                writingsuggestions="false"
                oncontextmenu={onScriptContextMenu}
              ></textarea>
              <span class="hint">
                {#if desktop && lang === 'shell'}
                  {$t('settings.automation.shell.hint')}
                {:else}
                  {$t('settings.automation.js.hint')}<code>1</code>{$t('settings.automation.js.hintEnd')}
                {/if}
              </span>
            </label>
          {:else}
            <label class="field">
              <span>{$t('settings.automation.scriptPath')}</span>
              <input
                type="text"
                bind:value={scriptPath}
                placeholder={desktop && lang === 'shell' ? 'scripts/run.sh' : 'scripts/run.js'}
                spellcheck="false"
                autocorrect="off"
                autocapitalize="off"
                autocomplete="off"
                writingsuggestions="false"
              />
              <span class="hint">{projectDirHint}</span>
            </label>
          {/if}

          <SettingsSelect
            label={$t('settings.automation.scope')}
            value={scope}
            options={scopeOptions}
            hint={$t('settings.automation.scope.hint')}
            onChange={(id: AutomationScope) => (scope = id)}
          />

          {#if scope === 'extensions'}
            <label class="field">
              <span>{$t('settings.automation.extensions')}</span>
              <input
                type="text"
                bind:value={extensionsText}
                placeholder="php, ts"
                spellcheck="false"
                autocorrect="off"
                autocapitalize="off"
                autocomplete="off"
                writingsuggestions="false"
              />
              <span class="hint">{$t('settings.automation.extensions.hint')}</span>
            </label>
          {/if}

          <label class="check-row">
            <input type="checkbox" bind:checked={showInEditor} />
            <span>
              <span class="check-label">{$t('settings.automation.inEditor')}</span>
              <span class="hint">{$t('settings.automation.inEditor.hint')}</span>
            </span>
          </label>

          <label class="check-row">
            <input type="checkbox" bind:checked={button} />
            <span>
              <span class="check-label">{$t('settings.automation.button')}</span>
              <span class="hint">{$t('settings.automation.button.hint')}</span>
            </span>
          </label>

          <div class="params">
            <div class="params-head">
              <span>{$t('settings.automation.params')}</span>
              <button class="btn btn-sm btn-ghost" type="button" onclick={addParam}>{$t('settings.common.add')}</button>
            </div>
            {#each params as p, i (i)}
              <div class="param-row">
                <input
                  type="text"
                  placeholder="FILTER"
                  value={p.key}
                  spellcheck="false"
                  autocorrect="off"
                  autocapitalize="off"
                  autocomplete="off"
                  writingsuggestions="false"
                  oninput={(e) => {
                    const next = [...params];
                    next[i] = { ...next[i], key: (e.currentTarget as HTMLInputElement).value };
                    params = next;
                  }}
                />
                <input
                  type="text"
                  placeholder={$t('settings.common.value')}
                  value={p.value}
                  spellcheck="false"
                  autocorrect="off"
                  autocapitalize="off"
                  autocomplete="off"
                  writingsuggestions="false"
                  oninput={(e) => {
                    const next = [...params];
                    next[i] = { ...next[i], value: (e.currentTarget as HTMLInputElement).value };
                    params = next;
                  }}
                />
                <button class="icon-btn danger" type="button" title={$t('settings.common.delete')} onclick={() => removeParam(i)}>
                  <Trash2 size={14} />
                </button>
              </div>
            {/each}
            <p class="hint">{$t('settings.automation.params.hint')}</p>
          </div>

          <div class="form-actions">
            <button class="btn btn-ghost" type="button" onclick={resetForm}>{$t('settings.common.cancel')}</button>
            <button class="btn btn-ghost" type="button" onclick={onCheck}>{$t('settings.common.check')}</button>
            <button class="btn" type="button" onclick={() => void onSave()}>{$t('settings.common.save')}</button>
          </div>
          {#if error}
            <p class="project-auto-error">{error}</p>
          {/if}
        </div>
      {/snippet}

      <div class="auto-toolbar">
        <button class="btn btn-sm" type="button" onclick={toggleCreate}>
          <Plus size={14} />
          {$t('settings.common.create')}
        </button>
      </div>

      {#if scripts.length || showCreateForm}
        <ul class="auto-list">
          {#if showCreateForm}
            <li class="auto-card draft">
              {@render scriptForm()}
            </li>
          {/if}
          {#each scripts as s (s.id)}
            <li class="auto-card" class:open={editing && editId === s.id}>
              <div class="auto-item">
                <button
                  class="auto-item-main"
                  type="button"
                  aria-expanded={editing && editId === s.id}
                  onclick={() => toggleEdit(s)}
                >
                  <span class="chevron" class:open={editing && editId === s.id} aria-hidden="true">
                    <ChevronRight size={14} />
                  </span>
                  <span class="auto-item-text">
                    <strong>{s.name}</strong>
                    <span class="hint">
                      {s.target || $t('settings.automation.root')} · {s.lang === 'shell' ? 'Shell' : 'JavaScript'}
                      {#if s.button}{$t('settings.automation.buttonMark')}{/if}
                    </span>
                  </span>
                </button>
                <div class="auto-item-actions">
                  <button class="icon-btn" type="button" title={$t('settings.common.copy')} onclick={() => void openCopy(s)}>
                    <Copy size={14} />
                  </button>
                  <button class="icon-btn" type="button" title={$t('settings.common.edit')} onclick={() => toggleEdit(s)}>
                    <Pencil size={14} />
                  </button>
                  <button class="icon-btn danger" type="button" title={$t('settings.common.delete')} onclick={() => void onDelete(s.id)}>
                    <Trash2 size={14} />
                  </button>
                </div>
              </div>
              {#if editing && editId === s.id}
                {@render scriptForm()}
              {/if}
            </li>
            {#if editing && editId === null && copyAfterId === s.id}
              <li class="auto-card draft">
                {@render scriptForm()}
              </li>
            {/if}
          {/each}
        </ul>
      {:else}
        <p class="hint">{$t('settings.automation.empty')}</p>
      {/if}
    </div>
  {/if}

  {#if error && !editing}
    <p class="project-auto-error">{error}</p>
  {/if}
  {#if status}
    <p class="hint">{status}</p>
  {/if}
</section>

<section class="project-auto ai-section">
  <h3 class="project-auto-title">{$t('settings.automation.ai')}</h3>
  <p class="hint ai-intro">{$t('settings.automation.ai.intro')}</p>

  {#snippet aiForm()}
    <div class="auto-form" bind:this={aiFormEl}>
      <label class="field">
        <span>{$t('settings.common.text')}</span>
        <input
          type="text"
          bind:value={aiPrompt}
          placeholder={$t('settings.automation.ai.placeholder')}
          spellcheck="false"
          autocorrect="off"
          autocapitalize="off"
          autocomplete="off"
          writingsuggestions="false"
        />
      </label>
      <label class="check-row">
        <input type="checkbox" bind:checked={aiRunImmediately} />
        <span>
          <span class="check-label">{$t('settings.automation.ai.runNow')}</span>
          <span class="hint">{$t('settings.automation.ai.runNow.hint')}</span>
        </span>
      </label>
      <div class="form-actions">
        <button class="btn btn-ghost" type="button" onclick={resetAiForm}>{$t('settings.common.cancel')}</button>
        <button class="btn" type="button" onclick={() => void onAiSave()}>{$t('settings.common.save')}</button>
      </div>
      {#if aiError}
        <p class="project-auto-error">{aiError}</p>
      {/if}
    </div>
  {/snippet}

  <div class="auto-toolbar">
    <button class="btn btn-sm" type="button" onclick={toggleAiCreate}>
      <Plus size={14} />
      {$t('settings.common.add')}
    </button>
  </div>

  {#if aiActions.length || showAiCreateForm}
    <ul class="auto-list">
      {#if showAiCreateForm}
        <li class="auto-card draft">
          {@render aiForm()}
        </li>
      {/if}
      {#each aiActions as action (action.id)}
        <li class="auto-card" class:open={aiEditing && aiEditId === action.id}>
          <div class="auto-item">
            <button
              class="auto-item-main"
              type="button"
              aria-expanded={aiEditing && aiEditId === action.id}
              onclick={() => toggleAiEdit(action)}
            >
              <span class="chevron" class:open={aiEditing && aiEditId === action.id} aria-hidden="true">
                <ChevronRight size={14} />
              </span>
              <span class="auto-item-text">
                <strong>{aiActionText(action)}</strong>
                {#if action.runImmediately}
                  <span class="hint">{$t('settings.automation.ai.runNow')}</span>
                {/if}
              </span>
            </button>
            <div class="auto-item-actions">
              <button class="icon-btn" type="button" title={$t('settings.common.edit')} onclick={() => toggleAiEdit(action)}>
                <Pencil size={14} />
              </button>
              <button class="icon-btn danger" type="button" title={$t('settings.common.delete')} onclick={() => void onAiDelete(action.id)}>
                <Trash2 size={14} />
              </button>
            </div>
          </div>
          {#if aiEditing && aiEditId === action.id}
            {@render aiForm()}
          {/if}
        </li>
      {/each}
    </ul>
  {:else}
    <p class="hint">{$t('settings.automation.ai.empty')}</p>
  {/if}

  {#if aiError && !aiEditing}
    <p class="project-auto-error">{aiError}</p>
  {/if}
  {#if aiStatus}
    <p class="hint">{aiStatus}</p>
  {/if}
</section>

<AutomationRunDialog
  open={checkOpen}
  title={$t('settings.automation.checkTitle')}
  askTarget={true}
  targetPath={target}
  params={params.filter((p) => p.key.trim())}
  busy={checkBusy}
  onClose={() => {
    checkOpen = false;
  }}
  onConfirm={(payload) => void onCheckConfirm(payload)}
/>

<ContextMenu
  open={menuOpen}
  x={menuX}
  y={menuY}
  items={scriptMenuItems}
  onClose={() => (menuOpen = false)}
/>

<style>
  .project-auto {
    margin-bottom: 0;
  }

  .ai-section {
    margin-top: 1.75rem;
  }

  .ai-intro {
    margin: 0 0 0.75rem;
  }

  .project-auto-title {
    margin: 0 0 0.5rem;
    font-size: 0.95rem;
  }

  .check-row {
    display: flex;
    gap: 0.65rem;
    align-items: flex-start;
    margin-bottom: 0.75rem;
  }

  .check-row input {
    margin-top: 0.2rem;
  }

  .check-label {
    display: block;
    font-weight: 500;
  }

  .hint {
    display: block;
    color: var(--fg-muted);
    font-size: 0.85rem;
    margin-top: 0.15rem;
  }

  .auto-help {
    margin: 0 0 0.75rem;
  }

  .auto-help code {
    font-size: 0.8em;
  }

  .auto-toolbar {
    margin-bottom: 0.75rem;
  }

  .auto-list {
    list-style: none;
    margin: 0 0 1rem;
    padding: 0;
    display: flex;
    flex-direction: column;
    gap: 0.4rem;
  }

  .auto-card {
    border: 1px solid var(--border);
    border-radius: 6px;
    overflow: hidden;
  }

  .auto-card:not(.open):hover > .auto-item {
    background: var(--bg-hover);
  }

  .auto-item {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 0.75rem;
    padding: 0.45rem 0.55rem;
  }

  .auto-card.open > .auto-item {
    background: var(--bg-hover);
  }

  .auto-item-main {
    display: flex;
    align-items: center;
    gap: 0.35rem;
    flex: 1;
    min-width: 0;
    margin: 0;
    padding: 0;
    border: none;
    background: transparent;
    color: inherit;
    font: inherit;
    text-align: left;
    cursor: pointer;
  }

  .chevron {
    display: inline-flex;
    flex-shrink: 0;
    color: var(--fg-muted);
    transition: transform 0.15s ease;
  }

  .chevron.open {
    transform: rotate(90deg);
  }

  .auto-item-text {
    display: flex;
    flex-direction: column;
    gap: 0.1rem;
    min-width: 0;
  }

  .auto-item-actions {
    display: flex;
    gap: 0.25rem;
    flex-shrink: 0;
  }

  .icon-btn {
    appearance: none;
    background: transparent;
    border: none;
    color: var(--fg-muted);
    cursor: pointer;
    padding: 0.25rem;
    border-radius: 4px;
  }

  .icon-btn:hover {
    color: var(--fg);
    background: var(--bg-elevated);
  }

  .icon-btn.danger:hover {
    color: var(--danger);
  }

  .auto-form {
    display: flex;
    flex-direction: column;
    gap: 0.75rem;
    padding: 0.75rem;
    border-top: 1px solid var(--border);
    background: var(--bg-elevated);
  }

  .auto-card.draft .auto-form {
    border-top: none;
  }

  .field {
    display: flex;
    flex-direction: column;
    gap: 0.35rem;
  }

  .field input,
  .field textarea,
  .param-row input {
    font: inherit;
    padding: 0.4rem 0.55rem;
    border-radius: 6px;
    border: 1px solid var(--border);
    background: var(--bg);
    color: var(--fg);
  }

  .field textarea {
    resize: vertical;
    font-family: var(--font-mono, ui-monospace, monospace);
    font-size: 0.85rem;
  }

  .params-head {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 0.5rem;
    margin-bottom: 0.4rem;
  }

  .param-row {
    display: grid;
    grid-template-columns: 1fr 1fr auto;
    gap: 0.4rem;
    margin-bottom: 0.4rem;
  }

  .form-actions {
    display: flex;
    justify-content: flex-end;
    gap: 0.5rem;
    flex-wrap: wrap;
  }

  .project-auto-error {
    color: var(--danger);
    font-size: 0.85rem;
  }

  .btn-sm {
    display: inline-flex;
    align-items: center;
    gap: 0.35rem;
  }
</style>
