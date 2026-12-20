<script lang="ts">
  import { onDestroy } from 'svelte';
  import { get } from 'svelte/store';
  import {
    EditorView,
    keymap,
    lineNumbers,
    highlightActiveLine,
    drawSelection,
  } from '@codemirror/view';
  import { Compartment, EditorState } from '@codemirror/state';
  import { defaultKeymap, history, historyKeymap, indentLess, indentMore } from '@codemirror/commands';
  import { acceptCompletion, closeBrackets, closeBracketsKeymap } from '@codemirror/autocomplete';
  import { findNext, findPrevious, openSearchPanel, searchKeymap } from '@codemirror/search';
  import { bracketMatching, codeFolding, foldGutter, foldKeymap } from '@codemirror/language';
  import { json } from '@codemirror/lang-json';
  import { CircleCheck, CircleX, Loader2, PanelLeftClose, PanelLeftOpen, Trash2 } from 'lucide-svelte';
  import { openFiles, updateFileContent, saveEditorFile, openFileTab } from '../lib/fs/editor';
  import { dispatchExternalDocument } from '../lib/editor/external-doc';
  import { themeExtension, normalizeEditorTheme } from '../lib/editor/themes';
  import { autocompleteTheme } from '../lib/editor/autocomplete-theme';
  import { indentConfig, normalizeIndentType, normalizeTabSize } from '../lib/editor/indent';
  import { multiCaret } from '../lib/editor/multi-caret';
  import { findWidget } from '../lib/editor/find-widget';
  import { layoutIndependentKeymap } from '../lib/editor/layout-independent-keymap';
  import { physicalModHandlers } from '../lib/editor/physical-mod';
  import { indentFoldService } from '../lib/editor/fold';
  import {
    AI_COMPLETE_UNCONFIGURED,
    abortAiGeneration,
    aiAutocompleteExtensions,
    aiGenerateOffer,
    applyAiAutocompleteMode,
    cancelAiGeneration,
    configuredAutocompleteModel,
    resetAiCompleteErrorToast,
    selectAiGenerateOffer,
  } from '../lib/editor/ai-complete';
  import { aiCompleteEnabled, aiCompleteKey, setAiCompleteEnabled } from '../lib/editor/ai-complete-session';
  import { editorPrefs } from '../lib/editor/editor-prefs';
  import { ui } from '../lib/stores/app';
  import { requestOpenChat } from '../lib/stores/chat-sessions';
  import { appendMention } from '../lib/stores/composer';
  import { currentProjectKey } from '../lib/stores/project-history';
  import { emitToast, reportToastError, type ToastHandler } from '../lib/toast';
  import type { EditorPaneId } from '../lib/types';
  import {
    parseHttpFile,
    requestAtLine,
    runVisibleHttpBlock,
    buildResolved,
    toCurl,
    toFetch,
    loadHttpEnvironments,
    ensureEnvFile,
    loadSelectedEnvName,
    saveSelectedEnvName,
    loadProxyOverride,
    saveProxyOverride,
    getFileVars,
    clearFileVars,
    watchFileVars,
    httpFileVars,
    httpRunHistory,
    httpHistoryCollapsed,
    httpHistoryWidth,
    clampHttpHistoryWidth,
    HTTP_HISTORY_WIDTH_MIN,
    HTTP_HISTORY_WIDTH_MAX,
    watchRunHistory,
    setActiveRunResult,
    clearRunHistory,
    formatScriptResult,
    scriptErrorFromTests,
    type HttpRequestBlock,
    type HttpRunResult,
  } from '../lib/http-client';
  import { httpLanguage } from '../lib/http-client/language';
  import { httpRequestGutter } from '../lib/http-client/gutter';
  import {
    httpCompletionExtensions,
    httpCompletionSource,
    httpMissingVarExtensions,
    httpVarJumpExtensions,
  } from '../lib/http-client/http-complete';
  import { httpJsonBodyLintExtensions } from '../lib/http-client/json-body-lint';
  import { splitEnv } from '../lib/http-client/substitute';
  import {
    countResponseMatches,
    firstResponseMatch,
    responseSearchExtension,
    setResponseSearch,
  } from '../lib/http-client/response-search';
  import {
    httpChatMention,
    jsonTargetAt,
    responseMenuEntries,
    type JsonHit,
  } from '../lib/http-client/response-menu';
  import { formatJsonRange, resolveHttpJsonFormatRange } from '../lib/editor/format-json';
  import { joinLinesCommand } from '../lib/editor/join-lines';
  import { isDesktop } from '../lib/platform/detect';
  import { isAuthenticated } from '../lib/stores/auth';
  import { defaultWebHttpProxy, effectiveHttpProxy } from '../lib/http-client/web-proxy';
  import ContextMenu, { type MenuItem } from './ContextMenu.svelte';
  import HttpRequestNavBar from './HttpRequestNavBar.svelte';
  import { t } from '../lib/i18n';

  const joinLinesHint =
    typeof navigator !== 'undefined' && /Mac|iPhone|iPad|iPod/.test(navigator.platform)
      ? '⇧⌘J'
      : 'Ctrl+Shift+J';

  let {
    pane,
    path,
    onToast,
    onConfirm,
  }: {
    pane: EditorPaneId;
    path: string;
    onToast?: ToastHandler;
    onConfirm?: (msg: string) => Promise<boolean>;
  } = $props();

  let host = $state<HTMLDivElement | null>(null);
  let responseHost = $state<HTMLDivElement | null>(null);
  let searchInput = $state<HTMLInputElement | null>(null);
  let view: EditorView | null = null;
  let responseView: EditorView | null = null;
  let currentPath: string | null = null;
  let applyingExternal = false;
  const themeCompartment = new Compartment();
  const indentCompartment = new Compartment();
  const responseThemeCompartment = new Compartment();
  const responseLangCompartment = new Compartment();
  /** True when this tab's AI autocomplete was on, so turning it off can cancel a request. */
  let aiWasOn = false;
  let menuOpen = $state(false);
  let menuX = $state(0);
  let menuY = $state(0);
  let selStart = 0;
  let selEnd = 0;
  let respMenuOpen = $state(false);
  let respMenuX = $state(0);
  let respMenuY = $state(0);
  let respAsJson = $state(false);
  let respDoc = $state('');
  let respSel = $state('');
  let respHit = $state<JsonHit | null>(null);

  let blocks = $state<HttpRequestBlock[]>([]);
  let cursorLine = $state(0);
  let envNames = $state<string[]>([]);
  let envByName = $state<Record<string, Record<string, string>>>({});
  let selectedEnv = $state<string | null>(null);
  let proxyOverride = $state('');
  let running = $state(false);
  let runningAll = $state(false);
  let stopAll = false;
  let responseHeight = $state(260);
  let responseTab = $state<'request' | 'pretty' | 'raw' | 'html' | 'headers' | 'script'>('pretty');
  let varsOpen = $state(false);
  let searchQuery = $state('');
  let matchCount = $state(0);

  let dragging = false;
  let dragStartY = 0;
  let dragStartHeight = 0;
  let historyDragging = false;
  let historyDragStartX = 0;
  let historyDragStartWidth = 0;

  const runHistory = $derived(
    $httpRunHistory && $httpRunHistory.filePath === path ? $httpRunHistory.items : [],
  );
  const activeResultId = $derived(
    $httpRunHistory && $httpRunHistory.filePath === path ? $httpRunHistory.activeId : null,
  );
  const activeResult = $derived(
    runHistory.find((h) => h.id === activeResultId) ?? runHistory[0] ?? null,
  );
  /** Sandboxed HTML preview payload for the Html response tab. */
  const htmlPreview = $derived.by((): { kind: 'empty' } | { kind: 'html'; srcdoc: string } | { kind: 'message'; text: string } => {
    const r = activeResult;
    if (!r || r.pending) return { kind: 'empty' };
    if (r.bodyText) return { kind: 'html', srcdoc: r.bodyText };
    if (r.error) return { kind: 'message', text: r.error };
    return { kind: 'message', text: $t('modules.http.noBody') };
  });
  const historyCollapsed = $derived($httpHistoryCollapsed);
  const fileVarEntries = $derived(
    $httpFileVars && $httpFileVars.filePath === path
      ? Object.entries($httpFileVars.vars)
      : Object.entries(getFileVars(currentProjectKey() ?? 'default', path)),
  );

  function toast(msg: string) {
    onToast?.(msg);
  }

  function projectKey(): string {
    return currentProjectKey() ?? 'default';
  }

  function refreshBlocks(doc?: string) {
    const text = doc ?? view?.state.doc.toString() ?? '';
    blocks = parseHttpFile(text);
  }

  async function reloadEnvs() {
    try {
      const { names, byName } = await loadHttpEnvironments(path);
      envNames = names;
      envByName = byName;
      const saved = loadSelectedEnvName(projectKey());
      if (saved && names.includes(saved)) selectedEnv = saved;
      else if (selectedEnv && names.includes(selectedEnv)) {
        /* keep */
      } else selectedEnv = names[0] ?? null;
    } catch (e) {
      if (onToast) reportToastError(onToast, e);
    }
  }

  function currentEnv(): { env: Record<string, string>; envProxy: string | null } {
    const raw = selectedEnv ? (envByName[selectedEnv] ?? {}) : {};
    const { proxy } = splitEnv(raw);
    return { env: raw, envProxy: proxy };
  }

  async function runBlock(block: HttpRequestBlock) {
    const { env, envProxy } = currentEnv();
    const result = await runVisibleHttpBlock({
      projectKey: projectKey(),
      httpFilePath: path,
      block,
      env,
      envProxy,
      proxyOverride: proxyOverride.trim() || null,
    });
    const active = get(httpRunHistory);
    const stillActive = !active || active.filePath !== path || active.activeId === result.id;
    if (stillActive) {
      if (result.scriptError || result.logs.length) responseTab = 'script';
      else if (result.error) responseTab = 'raw';
      else responseTab = 'pretty';
    }
    watchFileVars(projectKey(), path);
    return result;
  }

  async function runAtLine(startLine: number) {
    if (running || runningAll) return;
    refreshBlocks();
    const block = blocks.find((b) => b.startLine === startLine) ?? requestAtLine(blocks, startLine);
    if (!block) {
      toast($t('modules.http.noRequestAtCursor'));
      return;
    }
    running = true;
    try {
      await runBlock(block);
    } finally {
      running = false;
    }
  }

  function runCurrent() {
    if (!view) return;
    const line = view.state.doc.lineAt(view.state.selection.main.head).number - 1;
    void runAtLine(line);
  }

  async function runAll() {
    if (running || runningAll) return;
    refreshBlocks();
    if (!blocks.length) {
      toast($t('modules.http.noRequestsInFile'));
      return;
    }
    runningAll = true;
    stopAll = false;
    try {
      for (const block of blocks) {
        if (stopAll) break;
        running = true;
        try {
          await runBlock(block);
        } finally {
          running = false;
        }
      }
    } finally {
      runningAll = false;
      stopAll = false;
    }
  }

  function stopRunAll() {
    stopAll = true;
  }

  function copyText(text: string, ok: string) {
    void navigator.clipboard.writeText(text).then(
      () => toast(ok),
      () => toast($t('modules.http.copyFailed')),
    );
  }

  function exportAtLine(startLine: number, kind: 'curl' | 'fetch') {
    refreshBlocks();
    const block = blocks.find((b) => b.startLine === startLine) ?? requestAtLine(blocks, startLine);
    if (!block) {
      toast($t('modules.http.noRequest'));
      return;
    }
    const { env, envProxy } = currentEnv();
    const resolved = buildResolved({
      block,
      env,
      envProxy,
      proxyOverride,
      runtimeVars: getFileVars(projectKey(), path),
    });
    if (resolved.unresolved.length) {
      toast($t('modules.http.missingVars', { names: resolved.unresolved.join(', ') }));
      return;
    }
    const text = kind === 'curl' ? toCurl(resolved) : toFetch(resolved);
    copyText(text, $t('modules.common.copied'));
  }

  function onEnvChange(name: string) {
    selectedEnv = name || null;
    saveSelectedEnvName(projectKey(), selectedEnv);
  }

  function onProxyInput(value: string) {
    const { envProxy } = currentEnv();
    const auto = effectiveHttpProxy(null, envProxy) || '';
    if (value.trim() === auto) {
      proxyOverride = '';
      saveProxyOverride(projectKey(), '');
      return;
    }
    proxyOverride = value;
    saveProxyOverride(projectKey(), value);
  }

  async function openEnvFile() {
    try {
      const p = await ensureEnvFile();
      await openFileTab(p);
      await reloadEnvs();
    } catch (e) {
      if (onToast) reportToastError(onToast, e);
    }
  }

  function resetVars() {
    clearFileVars(projectKey(), path);
    watchFileVars(projectKey(), path);
    toast($t('modules.http.varsReset'));
  }

  function isJsonBody(text: string): boolean {
    try {
      JSON.parse(text);
      return true;
    } catch {
      return false;
    }
  }

  function prettyBody(text: string): string {
    try {
      return JSON.stringify(JSON.parse(text), null, 2);
    } catch {
      return text;
    }
  }

  function httpCatalog() {
    const { env } = currentEnv();
    return {
      env: splitEnv(env).values,
      runtimeVars: getFileVars(projectKey(), currentPath ?? path),
    };
  }

  function varJumpContext() {
    return {
      httpPath: currentPath ?? path,
      envName: selectedEnv,
      toast: (message: string) => (onToast ?? emitToast)(message),
    };
  }

  function responseDocFor(result: HttpRunResult | null, tab: typeof responseTab): {
    text: string;
    asJson: boolean;
  } {
    if (!result) return { text: '', asJson: false };
    if (result.pending) return { text: '', asJson: false };
    if (tab === 'request') return { text: result.requestText || '—', asJson: false };
    if (tab === 'script') {
      return {
        text: formatScriptResult(result.tests, result.scriptError, result.logs),
        asJson: false,
      };
    }
    if (tab === 'headers') {
      const text =
        Object.entries(result.headers)
          .map(([k, v]) => `${k}: ${v}`)
          .join('\n') || '—';
      return { text, asJson: false };
    }
    if (result.error && tab !== 'raw') {
      return { text: result.error, asJson: false };
    }
    const raw = result.bodyText || result.error || '';
    if (tab === 'pretty') {
      if (isJsonBody(raw)) return { text: prettyBody(raw), asJson: true };
      return { text: raw || $t('modules.http.notJson'), asJson: false };
    }
    return { text: raw, asJson: isJsonBody(raw) };
  }

  function applySearch(query: string) {
    searchQuery = query;
    if (!responseView) {
      matchCount = 0;
      return;
    }
    responseView.dispatch({ effects: setResponseSearch.of(query) });
    matchCount = countResponseMatches(responseView.state.doc, query);
    const first = firstResponseMatch(responseView.state.doc, query);
    if (first) {
      responseView.dispatch({
        effects: EditorView.scrollIntoView(first.from, { y: 'center' }),
      });
    }
  }

  function focusResponseSearch() {
    searchInput?.focus();
    searchInput?.select();
  }

  function syncResponseEditor() {
    if (!responseHost || responseTab === 'html') return;
    const { text, asJson } = responseDocFor(activeResult, responseTab);
    const themeId = normalizeEditorTheme($ui.editorTheme);
    // Only language toggles; folding stays mounted so gutters keep working.
    const langExt = asJson ? json() : [];
    if (!responseView) {
      responseView = new EditorView({
        parent: responseHost,
        state: EditorState.create({
          doc: text,
          extensions: [
            EditorState.readOnly.of(true),
            EditorView.editable.of(true),
            lineNumbers(),
            foldGutter(),
            codeFolding(),
            indentFoldService(),
            drawSelection(),
            highlightActiveLine(),
            bracketMatching(),
            responseSearchExtension(),
            responseThemeCompartment.of(themeExtension(themeId)),
            responseLangCompartment.of(langExt),
            physicalModHandlers({
              onKeyF: () => {
                focusResponseSearch();
                return true;
              },
            }),
            layoutIndependentKeymap(),
            keymap.of([
              {
                key: 'Mod-f',
                run: () => {
                  focusResponseSearch();
                  return true;
                },
              },
              ...foldKeymap,
            ]),
            EditorView.domEventHandlers({
              contextmenu: (event, editor) => onResponseContextMenu(event, editor),
            }),
            EditorView.theme({
              '&': { height: '100%' },
              '.cm-scroller': { overflow: 'auto' },
              '.cm-foldGutter .cm-gutterElement': {
                padding: '0 4px',
                cursor: 'pointer',
              },
            }),
          ],
        }),
      });
    } else {
      const cur = responseView.state.doc.toString();
      const effects = [
        responseLangCompartment.reconfigure(langExt),
        responseThemeCompartment.reconfigure(themeExtension(themeId)),
      ];
      if (cur !== text) {
        responseView.dispatch({
          changes: { from: 0, to: responseView.state.doc.length, insert: text },
          effects,
        });
      } else {
        responseView.dispatch({ effects });
      }
    }
    if (searchQuery) {
      responseView.dispatch({ effects: setResponseSearch.of(searchQuery) });
      matchCount = countResponseMatches(responseView.state.doc, searchQuery);
    }
  }

  function scrollToRequest(startLine: number) {
    if (!view) return;
    const line = view.state.doc.line(Math.min(startLine + 1, view.state.doc.lines));
    view.dispatch({
      selection: { anchor: line.from },
      effects: EditorView.scrollIntoView(line.from, { y: 'center' }),
    });
    view.focus();
  }

  const navIndex = $derived.by(() => {
    if (blocks.length < 2) return 0;
    const current = requestAtLine(blocks, cursorLine);
    const idx = current ? blocks.findIndex((b) => b.startLine === current.startLine) : 0;
    return idx < 0 ? 0 : idx;
  });

  function gotoRequest(dir: 'next' | 'prev') {
    if (blocks.length < 2) return;
    const next =
      dir === 'next' ? (navIndex + 1) % blocks.length : (navIndex - 1 + blocks.length) % blocks.length;
    scrollToRequest(blocks[next].startLine);
  }

  function selectHistoryItem(item: HttpRunResult) {
    setActiveRunResult(path, item.id);
    scrollToRequest(item.startLine);
  }

  async function clearHistory() {
    if (!runHistory.length) return;
    const ok = onConfirm
      ? await onConfirm($t('modules.http.clearHistoryConfirm'))
      : confirm($t('modules.http.clearHistoryConfirm'));
    if (!ok) return;
    clearRunHistory(path);
  }

  function statusLabel(item: HttpRunResult): string {
    if (item.status != null) return String(item.status);
    return '—';
  }

  function historyTests(item: HttpRunResult): { ok: boolean; label: string } | null {
    if (item.pending) return null;
    if (item.tests.length > 0) {
      const passed = item.tests.filter((test) => test.ok).length;
      const fromTests = scriptErrorFromTests(item.tests);
      const extraError = !!item.scriptError && item.scriptError !== fromTests;
      return {
        ok: passed === item.tests.length && !extraError,
        label: $t('modules.http.tests', { passed, total: item.tests.length }),
      };
    }
    if (item.scriptError) {
      const first = item.scriptError.split('\n')[0] ?? item.scriptError;
      return { ok: false, label: $t('modules.http.scriptPrefix', { error: first }) };
    }
    return null;
  }

  function historyTitle(item: HttpRunResult): string {
    if (item.name) return item.name;
    try {
      const u = new URL(item.url);
      return u.pathname + u.search;
    } catch {
      return item.url;
    }
  }

  const aiOn = $derived(!!path && $aiCompleteEnabled.has(aiCompleteKey(pane, path)));

  function toggleAiComplete() {
    if (aiOn) {
      setAiCompleteEnabled(pane, path, false);
      return;
    }
    if (!configuredAutocompleteModel()) {
      (onToast ?? emitToast)(AI_COMPLETE_UNCONFIGURED);
      return;
    }
    resetAiCompleteErrorToast();
    setAiCompleteEnabled(pane, path, true);
  }

  function onResponseContextMenu(event: MouseEvent, editor: EditorView): boolean {
    if (responseTab !== 'pretty') return false;
    event.preventDefault();
    event.stopPropagation();
    menuOpen = false;
    const sel = editor.state.selection.main;
    const coords = editor.posAtCoords({ x: event.clientX, y: event.clientY });
    const pos = coords ?? sel.head;
    respAsJson = responseDocFor(activeResult, 'pretty').asJson;
    respDoc = editor.state.doc.toString();
    respSel = sel.empty ? '' : editor.state.sliceDoc(sel.from, sel.to);
    respHit = respAsJson ? jsonTargetAt(editor.state, pos) : null;
    respMenuX = event.clientX;
    respMenuY = event.clientY;
    respMenuOpen = true;
    return true;
  }

  async function copyResponseText(text: string) {
    respMenuOpen = false;
    try {
      await navigator.clipboard.writeText(text);
      onToast?.($t('modules.common.copied'));
    } catch (e) {
      if (onToast) reportToastError(onToast, e);
    }
  }

  function addResponseToChat(text: string) {
    respMenuOpen = false;
    appendMention(httpChatMention(text));
  }

  const respMenuItems = $derived.by((): MenuItem[] =>
    responseMenuEntries({
      asJson: respAsJson,
      docText: respDoc,
      selection: respSel,
      hit: respHit,
    }).map((entry) => ({
      id: entry.id,
      label: entry.label,
      disabled: entry.disabled,
      onclick: () => {
        if (entry.text == null) return;
        if (entry.id === 'add-chat') addResponseToChat(entry.text);
        else void copyResponseText(entry.text);
      },
    })),
  );

  function onContextMenu(event: MouseEvent, editor: EditorView) {
    event.preventDefault();
    respMenuOpen = false;
    refreshBlocks(editor.state.doc.toString());
    const sel = editor.state.selection.main;
    selStart = sel.from;
    selEnd = sel.to;
    menuX = event.clientX;
    menuY = event.clientY;
    menuOpen = true;
  }

  async function copyEditorText() {
    menuOpen = false;
    if (!view) return;
    const from = Math.min(selStart, selEnd);
    const to = Math.max(selStart, selEnd);
    const text =
      from === to ? view.state.doc.lineAt(from).text : view.state.sliceDoc(from, to);
    try {
      await navigator.clipboard.writeText(text);
      onToast?.($t('modules.common.copied'));
    } catch (e) {
      if (onToast) reportToastError(onToast, e);
    }
  }

  function openInChat() {
    menuOpen = false;
    if (!view) return;
    refreshBlocks();
    const caret = view.state.doc.lineAt(view.state.selection.main.head).number - 1;
    const block = requestAtLine(blocks, caret);
    const title = path.split('/').pop() || path;
    requestOpenChat('', title, {
      httpClient: { path, line: block ? block.startLine + 1 : null },
    });
  }

  function lineRangeFromSelection(state: EditorState, from: number, to: number) {
    let startLine = state.doc.lineAt(from).number;
    let endLine = state.doc.lineAt(Math.max(from, to - (to > from ? 1 : 0))).number;
    if (endLine < startLine) endLine = startLine;
    return { startLine, endLine };
  }

  function addToChat() {
    menuOpen = false;
    if (!view || !path) return;
    const from = Math.min(selStart, selEnd);
    const to = Math.max(selStart, selEnd);
    if (from !== to) {
      const { startLine, endLine } = lineRangeFromSelection(view.state, from, to);
      appendMention({ path, startLine, endLine });
      return;
    }
    appendMention(path);
  }

  function formatHttpJson() {
    menuOpen = false;
    if (!view) return;
    refreshBlocks();
    const range = resolveHttpJsonFormatRange(view, blocks);
    if (!range) {
      toast($t('modules.http.invalidJson'));
      return;
    }
    if (!formatJsonRange(view, range.from, range.to)) {
      toast($t('modules.http.invalidJson'));
    }
  }

  function joinLines() {
    menuOpen = false;
    if (!view) return;
    joinLinesCommand(view);
  }

  const menuItems = $derived.by((): MenuItem[] => {
    const items: MenuItem[] = [
      { id: 'copy', label: $t('modules.common.copy'), onclick: () => void copyEditorText() },
      { id: 'open-chat', label: $t('modules.http.openInChat'), onclick: openInChat },
      { id: 'add-chat', label: $t('modules.common.addToChat'), onclick: addToChat },
    ];
    if (view && resolveHttpJsonFormatRange(view, blocks) != null) {
      items.push({ id: 'format-json', label: $t('modules.http.format'), onclick: formatHttpJson });
    }
    items.push(
      {
        id: 'join-lines',
        label: $t('modules.http.joinLines'),
        hint: joinLinesHint,
        onclick: joinLines,
      },
      { kind: 'sep', id: 'sep-ai' },
      {
        kind: 'submenu',
        id: 'ai',
        label: $t('modules.http.ai'),
        items: [
          {
            id: 'ai-complete',
            label: $t(aiOn ? 'modules.http.aiOff' : 'modules.http.aiOnAction'),
            onclick: toggleAiComplete,
          },
        ],
      },
    );
    return items;
  });

  function destroyEditor(editor: EditorView | null) {
    if (!editor) return;
    abortAiGeneration(editor);
    editor.destroy();
  }

  function mountEditor(filePath: string, content: string) {
    destroyEditor(view);
    view = null;
    currentPath = filePath;
    aiWasOn = get(aiCompleteEnabled).has(aiCompleteKey(pane, filePath));
    refreshBlocks(content);
    const themeId = normalizeEditorTheme($ui.editorTheme);
    const handlers = {
      onRun: (line: number) => void runAtLine(line),
      onCurl: (line: number) => exportAtLine(line, 'curl'),
      onFetch: (line: number) => exportAtLine(line, 'fetch'),
    };
    const httpSource = httpCompletionSource(httpCatalog);
    const generateOffer = aiGenerateOffer(filePath, pane);
    const varJump = httpVarJumpExtensions(varJumpContext);
    view = new EditorView({
      parent: host!,
      state: EditorState.create({
        doc: content,
        extensions: [
          lineNumbers(),
          highlightActiveLine(),
          drawSelection(),
          multiCaret,
          history(),
          findWidget(),
          themeCompartment.of(themeExtension(themeId)),
          indentCompartment.of(
            indentConfig(normalizeIndentType(get(editorPrefs).indentType), normalizeTabSize(get(editorPrefs).tabSize)),
          ),
          autocompleteTheme,
          httpLanguage(),
          ...httpJsonBodyLintExtensions(),
          closeBrackets(),
          bracketMatching(),
          httpCompletionExtensions(httpCatalog),
          httpMissingVarExtensions(httpCatalog),
          varJump,
          aiAutocompleteExtensions(filePath, pane),
          EditorState.languageData.of(() => [
            { autocomplete: httpSource },
            { autocomplete: generateOffer },
          ]),
          httpRequestGutter(() => blocks, handlers),
          physicalModHandlers({
            onKeyF: openSearchPanel,
            onKeyG: findNext,
            onShiftKeyG: findPrevious,
          }),
          layoutIndependentKeymap(),
          keymap.of([
            {
              key: 'Mod-Enter',
              run: () => {
                runCurrent();
                return true;
              },
            },
            {
              key: 'Shift-Enter',
              run: () => {
                runCurrent();
                return true;
              },
            },
            {
              key: 'Mod-s',
              run: () => {
                void saveEditorFile(filePath);
                return true;
              },
            },
            {
              key: 'Mod-Shift-j',
              run: (editor) => joinLinesCommand(editor),
            },
            ...closeBracketsKeymap,
            ...searchKeymap,
            {
              key: 'Tab',
              run: (target) =>
                acceptCompletion(target) || selectAiGenerateOffer(target) || indentMore(target),
              shift: indentLess,
            },
            ...defaultKeymap,
            ...historyKeymap,
          ]),
          EditorView.domEventHandlers({
            contextmenu: (event, editor) => {
              onContextMenu(event, editor);
              return true;
            },
          }),
          EditorView.updateListener.of((u) => {
            if (u.docChanged || u.selectionSet) {
              cursorLine = u.state.doc.lineAt(u.state.selection.main.head).number - 1;
            }
            if (!u.docChanged) return;
            refreshBlocks(u.state.doc.toString());
            if (!applyingExternal && currentPath) {
              updateFileContent(currentPath, u.state.doc.toString());
            }
          }),
        ],
      }),
    });
  }

  function applyExternalContent(content: string) {
    if (!view) return;
    applyingExternal = true;
    try {
      if (dispatchExternalDocument(view, content)) refreshBlocks(content);
    } finally {
      applyingExternal = false;
    }
  }

  $effect(() => {
    const el = host;
    const filePath = path;
    const file = $openFiles.find((f) => f.path === filePath);
    if (!el) return;
    if (!file) {
      destroyEditor(view);
      view = null;
      currentPath = null;
      return;
    }
    if (currentPath !== file.path) {
      try {
        mountEditor(file.path, file.content);
      } catch (err) {
        console.error('http-client mountEditor', err);
        return;
      }
      watchFileVars(projectKey(), file.path);
      watchRunHistory(file.path);
      void reloadEnvs();
      proxyOverride = loadProxyOverride(projectKey());
    } else {
      applyExternalContent(file.content);
    }
  });

  $effect(() => {
    const themeId = normalizeEditorTheme($ui.editorTheme);
    if (!view) return;
    view.dispatch({ effects: themeCompartment.reconfigure(themeExtension(themeId)) });
  });

  $effect(() => {
    const ext = indentConfig(normalizeIndentType($editorPrefs.indentType), normalizeTabSize($editorPrefs.tabSize));
    if (!view) return;
    view.dispatch({ effects: indentCompartment.reconfigure(ext) });
  });

  $effect(() => {
    selectedEnv;
    envByName;
    fileVarEntries;
    view?.dispatch({});
  });

  $effect(() => {
    const filePath = path;
    const on = !!(filePath && $aiCompleteEnabled.has(aiCompleteKey(pane, filePath)));
    if (!view || !filePath || currentPath !== filePath) return;
    if (aiWasOn && !on) cancelAiGeneration(view);
    if (aiWasOn !== on) applyAiAutocompleteMode(view, on);
    aiWasOn = on;
  });

  $effect(() => {
    // Depend on active result + tab + host
    void activeResult;
    void responseTab;
    void responseHost;
    void $ui.editorTheme;
    queueMicrotask(() => syncResponseEditor());
  });

  onDestroy(() => {
    destroyEditor(view);
    view = null;
    responseView?.destroy();
    responseView = null;
  });

  function onHandleDown(e: PointerEvent) {
    dragging = true;
    dragStartY = e.clientY;
    dragStartHeight = responseHeight;
    (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
  }
  function onHandleMove(e: PointerEvent) {
    if (!dragging) return;
    responseHeight = Math.min(600, Math.max(140, dragStartHeight + (dragStartY - e.clientY)));
  }
  function onHandleUp(e: PointerEvent) {
    if (!dragging) return;
    dragging = false;
    const t = e.currentTarget as HTMLElement;
    if (t.hasPointerCapture(e.pointerId)) t.releasePointerCapture(e.pointerId);
  }

  function onHistoryWidthDown(e: PointerEvent) {
    if (e.button !== 0 && e.pointerType === 'mouse') return;
    historyDragging = true;
    historyDragStartX = e.clientX;
    historyDragStartWidth = get(httpHistoryWidth);
    (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
  }
  function onHistoryWidthMove(e: PointerEvent) {
    if (!historyDragging) return;
    httpHistoryWidth.set(clampHttpHistoryWidth(historyDragStartWidth + (e.clientX - historyDragStartX)));
  }
  function onHistoryWidthUp(e: PointerEvent) {
    if (!historyDragging) return;
    historyDragging = false;
    const t = e.currentTarget as HTMLElement;
    if (t.hasPointerCapture(e.pointerId)) t.releasePointerCapture(e.pointerId);
  }
  function onHistoryWidthKey(e: KeyboardEvent) {
    const step = e.shiftKey ? 40 : 10;
    if (e.key === 'ArrowRight') {
      e.preventDefault();
      httpHistoryWidth.update((width) => clampHttpHistoryWidth(width + step));
    } else if (e.key === 'ArrowLeft') {
      e.preventDefault();
      httpHistoryWidth.update((width) => clampHttpHistoryWidth(width - step));
    }
  }

  const envProxyHint = $derived(selectedEnv ? envByName[selectedEnv]?.proxy?.trim() || '' : '');
  /** Shown in the Proxy field: saved override, else env/web default (not persisted until edited). */
  const proxyFieldValue = $derived(
    proxyOverride.trim() ||
      effectiveHttpProxy(null, envProxyHint || null) ||
      '',
  );
  const proxyPlaceholder = $derived(
    !isDesktop() && $isAuthenticated ? defaultWebHttpProxy() || '/http-client' : 'http://host:port',
  );
</script>

<div class="http-client">
  <div class="http-toolbar">
    <HttpRequestNavBar
      {blocks}
      index={navIndex}
      onPrev={() => gotoRequest('prev')}
      onNext={() => gotoRequest('next')}
      onSelect={(line) => scrollToRequest(line)}
      {envNames}
      {selectedEnv}
      onEnvChange={onEnvChange}
      onOpenEnvs={() => void openEnvFile()}
      {fileVarEntries}
      {varsOpen}
      onToggleVars={() => (varsOpen = !varsOpen)}
      onResetVars={resetVars}
      onCopyVarValue={(value) => copyText(value, $t('modules.http.valueCopied'))}
      showProxy={true}
      proxyOverride={proxyFieldValue}
      proxyPlaceholder={proxyPlaceholder}
      onProxyInput={onProxyInput}
      {running}
      {runningAll}
      onRun={runCurrent}
      onRunAll={() => void runAll()}
      onStop={stopRunAll}
    />
    {#if aiOn}
      <div class="ai-complete-badge">
        <span>{$t('modules.http.aiBadge')}</span>
        <button
          type="button"
          class="ai-complete-close"
          aria-label={$t('modules.http.aiOff')}
          onmousedown={(e) => e.preventDefault()}
          onclick={() => setAiCompleteEnabled(pane, path, false)}
        >
          ×
        </button>
      </div>
    {/if}
  </div>
  <div class="editor-host" bind:this={host}></div>

  <div
    class="resize-handle"
    role="slider"
    aria-orientation="vertical"
    aria-label={$t('modules.http.responseHeight')}
    aria-valuenow={responseHeight}
    tabindex="0"
    onpointerdown={onHandleDown}
    onpointermove={onHandleMove}
    onpointerup={onHandleUp}
    onpointercancel={onHandleUp}
  ></div>

  <section class="response" style:height="{responseHeight}px" aria-label={$t('modules.http.response')}>
    <div
      class="response-split"
      class:collapsed={historyCollapsed}
      style:--http-history-width="{$httpHistoryWidth}px"
    >
      <aside class="history" aria-label={$t('modules.http.requestHistory')}>
        <div class="history-head">
          {#if !historyCollapsed}
            <span class="history-title">{$t('modules.common.history')}</span>
            <div class="history-actions">
              <button
                type="button"
                class="icon-btn"
                title={$t('modules.http.clearHistory')}
                aria-label={$t('modules.http.clearHistory')}
                disabled={!runHistory.length}
                onclick={() => void clearHistory()}
              >
                <Trash2 size={13} />
              </button>
              <button
                type="button"
                class="icon-btn"
                title={$t('modules.http.hideHistory')}
                aria-label={$t('modules.http.hideHistory')}
                onclick={() => httpHistoryCollapsed.set(true)}
              >
                <PanelLeftClose size={14} />
              </button>
            </div>
          {:else}
            <button
              type="button"
              class="icon-btn"
              title={$t('modules.http.showHistory')}
              aria-label={$t('modules.http.showHistory')}
              onclick={() => httpHistoryCollapsed.set(false)}
            >
              <PanelLeftOpen size={14} />
            </button>
          {/if}
        </div>
        {#if !historyCollapsed}
          <ul class="history-list">
            {#each runHistory as item (item.id)}
              {@const tests = historyTests(item)}
              <li>
                <button
                  type="button"
                  class="history-item"
                  class:active={item.id === activeResultId}
                  class:pending={item.pending}
                  class:err={!item.pending && (!!item.error || (item.status != null && item.status >= 400))}
                  onclick={() => selectHistoryItem(item)}
                >
                  <span class="hist-code">
                    {#if item.pending}
                      <Loader2 class="http-spin" size={12} />
                    {:else}
                      {statusLabel(item)}
                    {/if}
                  </span>
                  <span class="hist-method">{item.method}</span>
                  <span class="hist-name" title={item.url}>{historyTitle(item)}</span>
                  {#if tests}
                    <span
                      class="hist-tests"
                      class:fail={!tests.ok}
                      title={tests.label}
                      aria-label={tests.label}
                    >
                      {#if tests.ok}
                        <CircleCheck size={12} />
                      {:else}
                        <CircleX size={12} />
                      {/if}
                    </span>
                  {:else}
                    <span class="hist-tests" aria-hidden="true"></span>
                  {/if}
                </button>
              </li>
            {:else}
              <li class="muted pad">{$t('modules.http.emptyHistory')}</li>
            {/each}
          </ul>
        {/if}
      </aside>

      {#if !historyCollapsed}
        <div
          class="history-resize"
          role="separator"
          aria-orientation="vertical"
          aria-label={$t('modules.http.historyWidth')}
          aria-valuemin={HTTP_HISTORY_WIDTH_MIN}
          aria-valuemax={HTTP_HISTORY_WIDTH_MAX}
          aria-valuenow={$httpHistoryWidth}
          tabindex="0"
          onpointerdown={onHistoryWidthDown}
          onpointermove={onHistoryWidthMove}
          onpointerup={onHistoryWidthUp}
          onpointercancel={onHistoryWidthUp}
          onkeydown={onHistoryWidthKey}
        ></div>
      {/if}

      <div class="response-main">
        <div class="resp-toolbar">
          {#if activeResult?.pending}
            <span class="status">{$t('modules.common.loading')}</span>
            <span class="meta">{activeResult.method} {activeResult.url}</span>
          {:else if activeResult}
            <span
              class="status"
              class:err={!!activeResult.error ||
                (activeResult.status != null && activeResult.status >= 400)}
            >
              {#if activeResult.error}
                {$t('modules.http.statusError')}
              {:else}
                {activeResult.status} {activeResult.statusText}
              {/if}
            </span>
            <span class="meta">{activeResult.method} {activeResult.url}</span>
            <span class="meta">{activeResult.durationMs} ms · {activeResult.sizeBytes} B</span>
          {:else}
            <span class="muted">{$t('modules.http.responsePending')}</span>
          {/if}
          <div class="resp-tools">
            {#if responseTab !== 'html'}
              <div class="search-row">
                <input
                  bind:this={searchInput}
                  class="search-input"
                  type="search"
                  placeholder={$t('modules.http.search')}
                  value={searchQuery}
                  spellcheck="false"
                  autocorrect="off"
                  autocapitalize="off"
                  autocomplete="off"
                  writingsuggestions="false"
                  oninput={(e) => applySearch((e.currentTarget as HTMLInputElement).value)}
                />
                {#if searchQuery}
                  <span class="match-count">{matchCount}</span>
                {/if}
              </div>
            {/if}
            <div class="tabs">
              <button
                type="button"
                class:on={responseTab === 'request'}
                onclick={() => (responseTab = 'request')}>{$t('modules.http.tabRequest')}</button
              >
              <button
                type="button"
                class:on={responseTab === 'pretty'}
                onclick={() => (responseTab = 'pretty')}>{$t('modules.http.tabPretty')}</button
              >
              <button type="button" class:on={responseTab === 'raw'} onclick={() => (responseTab = 'raw')}
                >{$t('modules.http.tabRaw')}</button
              >
              <button
                type="button"
                class:on={responseTab === 'html'}
                onclick={() => (responseTab = 'html')}>{$t('modules.http.tabHtml')}</button
              >
              <button
                type="button"
                class:on={responseTab === 'headers'}
                onclick={() => (responseTab = 'headers')}>{$t('modules.http.tabHeaders')}</button
              >
              <button
                type="button"
                class:on={responseTab === 'script'}
                onclick={() => (responseTab = 'script')}>{$t('modules.http.tabScript')}</button
              >
            </div>
          </div>
        </div>
        <div class="resp-body">
          <div class="resp-editor" class:hidden={responseTab === 'html'} bind:this={responseHost}></div>
          {#if responseTab === 'html'}
            {#if htmlPreview.kind === 'html'}
              <iframe
                class="resp-html"
                title={$t('modules.http.htmlTitle')}
                sandbox=""
                referrerpolicy="no-referrer"
                srcdoc={htmlPreview.srcdoc}
              ></iframe>
            {:else if htmlPreview.kind === 'message'}
              <div class="resp-html-msg">{htmlPreview.text}</div>
            {:else}
              <div class="resp-html-msg muted">{$t('modules.http.responsePending')}</div>
            {/if}
          {/if}
          {#if activeResult?.pending}
            <div class="resp-loading" aria-live="polite">
              <Loader2 class="http-spin" size={22} />
              <span>{$t('modules.common.loading')}</span>
            </div>
          {/if}
        </div>
      </div>
    </div>
  </section>
</div>

<ContextMenu
  open={menuOpen}
  x={menuX}
  y={menuY}
  items={menuItems}
  onClose={() => (menuOpen = false)}
/>
<ContextMenu
  open={respMenuOpen}
  x={respMenuX}
  y={respMenuY}
  items={respMenuItems}
  onClose={() => (respMenuOpen = false)}
/>

<style>
  .http-client {
    display: flex;
    flex-direction: column;
    min-height: 0;
    height: 100%;
    background: var(--bg);
  }
  .editor-host {
    position: relative;
    flex: 1 1 auto;
    min-height: 0;
    overflow: hidden;
  }
  .editor-host :global(.cm-editor) {
    height: 100%;
  }
  .http-toolbar {
    display: flex;
    flex: 0 0 auto;
    flex-wrap: nowrap;
    align-items: center;
    gap: 0.4rem;
    min-width: 0;
    padding: 0.3rem 0.5rem;
    border-bottom: 1px solid var(--border);
    background: var(--bg);
  }
  .ai-complete-badge {
    display: flex;
    flex: 0 0 auto;
    align-items: center;
    gap: 0.35rem;
    margin-left: auto;
    padding: 0.15rem 0.25rem 0.15rem 0.5rem;
    border: 1px solid var(--border);
    border-radius: 6px;
    background: var(--bg-elevated);
    color: var(--fg);
    font-size: 0.72rem;
    line-height: 1.2;
    white-space: nowrap;
  }
  .ai-complete-close {
    border: 0;
    border-radius: 6px;
    background: transparent;
    color: var(--fg-muted);
    font: inherit;
    font-size: 1rem;
    line-height: 1;
    padding: 0.1rem 0.35rem;
    cursor: pointer;
  }
  .ai-complete-close:hover {
    color: var(--fg);
  }
  :global(.cm-ai-spinner) {
    display: inline-block;
    width: 0.85em;
    height: 0.85em;
    margin-right: 0.45em;
    border: 2px solid currentColor;
    border-right-color: transparent;
    border-radius: 50%;
    vertical-align: -0.12em;
    flex-shrink: 0;
    animation: cm-ai-spin 0.7s linear infinite;
  }
  @keyframes -global-cm-ai-spin {
    to {
      transform: rotate(360deg);
    }
  }
  .resize-handle {
    flex: 0 0 4px;
    cursor: row-resize;
    background: transparent;
  }
  .resize-handle:hover,
  .resize-handle:focus-visible {
    background: var(--border);
  }
  .response {
    flex: 0 0 auto;
    display: flex;
    flex-direction: column;
    min-height: 0;
    border-top: 1px solid var(--border);
    background: var(--bg-elevated, var(--bg));
  }
  .response-split {
    flex: 1;
    min-height: 0;
    display: grid;
    grid-template-columns: var(--http-history-width, 11rem) 5px minmax(0, 1fr);
  }
  .response-split.collapsed {
    grid-template-columns: 2rem minmax(0, 1fr);
  }
  .history-resize {
    cursor: col-resize;
    background: transparent;
  }
  .history-resize:hover,
  .history-resize:focus-visible {
    background: var(--border);
  }
  .history {
    display: flex;
    flex-direction: column;
    min-width: 0;
    min-height: 0;
    border-right: 1px solid var(--border);
    background: var(--bg);
  }
  .history-head {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 0.25rem;
    padding: 0.25rem 0.35rem;
    border-bottom: 1px solid var(--border);
    flex: 0 0 auto;
  }
  .history-title {
    font-size: 0.7rem;
    color: var(--fg-muted);
    font-weight: 600;
  }
  .history-actions {
    display: inline-flex;
    align-items: center;
    gap: 0.1rem;
    margin-left: auto;
  }
  .icon-btn {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    border: 0;
    background: transparent;
    color: var(--fg-muted);
    padding: 0.2rem;
    border-radius: 4px;
    cursor: pointer;
  }
  .icon-btn:hover:not(:disabled) {
    color: var(--fg);
    background: var(--accent-muted, rgba(127, 127, 127, 0.15));
  }
  .icon-btn:disabled {
    opacity: 0.35;
    cursor: default;
  }
  .history-list {
    list-style: none;
    margin: 0;
    padding: 0.2rem;
    overflow: auto;
    flex: 1;
    min-height: 0;
  }
  .history-item {
    display: grid;
    grid-template-columns: 2.2rem 2.6rem minmax(0, 1fr) 0.9rem;
    gap: 0.2rem;
    width: 100%;
    align-items: center;
    border: 0;
    background: transparent;
    color: var(--fg);
    text-align: left;
    font: inherit;
    font-size: 0.68rem;
    padding: 0.28rem 0.3rem;
    border-radius: 4px;
    cursor: pointer;
  }
  .history-item:hover {
    background: var(--accent-muted, rgba(127, 127, 127, 0.12));
  }
  .history-item.active {
    background: var(--accent-muted, rgba(127, 127, 127, 0.22));
  }
  .hist-code {
    display: inline-flex;
    align-items: center;
    font-weight: 700;
    font-variant-numeric: tabular-nums;
    color: var(--ok, #2a7);
    flex-shrink: 0;
  }
  .history-item.pending .hist-code {
    color: var(--fg-muted);
  }
  .history-item.err .hist-code {
    color: var(--danger, #c44);
  }
  .hist-method {
    color: var(--fg-muted);
    flex-shrink: 0;
  }
  .hist-name {
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .hist-tests {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    color: var(--ok, #2a7);
  }
  .hist-tests.fail {
    color: var(--danger, #c44);
  }
  .pad {
    padding: 0.4rem;
  }
  .response-main {
    display: flex;
    flex-direction: column;
    min-width: 0;
    min-height: 0;
  }
  .resp-toolbar {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 0.4rem;
    padding: 0.3rem 0.5rem;
    border-bottom: 1px solid var(--border);
    font-size: 0.75rem;
    flex: 0 0 auto;
  }
  .status {
    font-weight: 600;
    color: var(--ok, #2a7);
  }
  .status.err {
    color: var(--danger, #c44);
  }
  .meta {
    color: var(--fg-muted);
    max-width: 28%;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .resp-tools {
    display: inline-flex;
    align-items: center;
    gap: 0.4rem;
    margin-left: auto;
  }
  .search-row {
    display: inline-flex;
    align-items: center;
    gap: 0.3rem;
  }
  .search-input {
    font: inherit;
    font-size: 0.72rem;
    width: 8rem;
    color: var(--fg);
    background: var(--bg);
    border: 1px solid var(--border);
    border-radius: 4px;
    padding: 0.15rem 0.35rem;
  }
  .match-count {
    font-size: 0.7rem;
    color: var(--fg-muted);
    min-width: 1.2rem;
  }
  .tabs {
    display: inline-flex;
    gap: 2px;
  }
  .tabs button {
    font: inherit;
    font-size: 0.7rem;
    border: 0;
    background: transparent;
    color: var(--fg-muted);
    padding: 0.15rem 0.4rem;
    border-radius: 3px;
    cursor: pointer;
  }
  .tabs button.on {
    background: var(--accent-muted, rgba(127, 127, 127, 0.2));
    color: var(--fg);
  }
  .resp-body {
    position: relative;
    flex: 1;
    min-height: 0;
    display: flex;
    flex-direction: column;
  }
  .resp-editor {
    flex: 1;
    min-height: 0;
    overflow: hidden;
  }
  .resp-editor.hidden {
    display: none;
  }
  .resp-html {
    flex: 1;
    width: 100%;
    height: 100%;
    min-height: 0;
    border: 0;
    background: #fff;
  }
  .resp-html-msg {
    flex: 1;
    min-height: 0;
    overflow: auto;
    padding: 0.75rem 1rem;
    font-size: 0.8rem;
    white-space: pre-wrap;
    color: var(--fg);
  }
  .resp-loading {
    position: absolute;
    inset: 0;
    z-index: 2;
    display: flex;
    flex-direction: column;
    align-items: center;
    justify-content: center;
    gap: 0.45rem;
    color: var(--fg-muted);
    background: color-mix(in srgb, var(--bg) 78%, transparent);
    pointer-events: none;
    font-size: 0.8rem;
  }
  :global(.http-spin) {
    animation: http-spin 0.8s linear infinite;
  }
  @keyframes http-spin {
    to {
      transform: rotate(360deg);
    }
  }
  .resp-editor :global(.cm-editor) {
    height: 100%;
  }
  .muted {
    color: var(--fg-muted);
    font-size: 0.75rem;
  }
</style>
