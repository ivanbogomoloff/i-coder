<script lang="ts">
  import { onDestroy, tick } from 'svelte';
  import { Braces, ClipboardPaste, Copy, Crosshair, GitBranch, MoreHorizontal, Pencil, Play, Redo2, Search, Send, Sparkles, TextSelect, Trash2, Undo2 } from 'lucide-svelte';
  import { EditorView, drawSelection, keymap, lineNumbers, highlightActiveLine, tooltips } from '@codemirror/view';
  import { Compartment, EditorState } from '@codemirror/state';
  import { defaultKeymap, deleteCharBackward, history, historyKeymap, indentLess, indentMore, redo, redoDepth, selectAll, undo, undoDepth } from '@codemirror/commands';
  import { get } from 'svelte/store';
  import { acceptCompletion, closeBrackets, closeBracketsKeymap, completionKeymap, nextSnippetField, prevSnippetField } from '@codemirror/autocomplete';
  import { bracketMatching, codeFolding, foldGutter, foldKeymap } from '@codemirror/language';
  import { closeSearchPanel, openSearchPanel, searchKeymap } from '@codemirror/search';
  import { openFiles, updateFileContent, saveEditorFile, openVizSelTab } from '../lib/fs/editor';
  import { dispatchExternalDocument } from '../lib/editor/external-doc';
  import { clampCaret, rememberCaret, type CaretPlace } from '../lib/editor/caret-memory';
  import { formatJsonCommand, isJsonPath } from '../lib/editor/format-json';
  import { jsonDuplicateKeyLintExtensions } from '../lib/editor/json-duplicate-keys';
  import { joinLinesCommand } from '../lib/editor/join-lines';
  import { indentFoldService } from '../lib/editor/fold';
  import { indentConfig, insertNewlineKeepingIndent, normalizeIndentType, normalizeTabSize } from '../lib/editor/indent';
  import { multiCaret } from '../lib/editor/multi-caret';
  import { parseGotoLineQuery } from '../lib/editor/goto-line';
  import { expandLiveTemplate } from '../lib/editor/live-templates';
  import { findWidget } from '../lib/editor/find-widget';
  import { layoutIndependentKeymap } from '../lib/editor/layout-independent-keymap';
  import { physicalMod, physicalModHandlers } from '../lib/editor/physical-mod';
  import { langFor } from '../lib/editor/languages';
import { frameworkPrefs } from '../lib/php/prefs';
  import { isPhpPath } from '../lib/php/navigate';
  import { noteCaret } from '../lib/editor/jump-history';
  import { autocompleteTheme } from '../lib/editor/autocomplete-theme';
  import { themeExtension, normalizeEditorTheme } from '../lib/editor/themes';
  import { workspaceWordCompletion } from '../lib/editor/word-index';
  import { t } from '../lib/i18n';
  import { ui } from '../lib/stores/app';
  import { editorReveal } from '../lib/editor/reveal';
  import { openSearchWithPrompt } from '../lib/search/project-search';
  import { hasGitStore, openGitHistory, openGitLineHistory, revertFile } from '../lib/git/repo';
  import { editorPrefs } from '../lib/editor/editor-prefs';
  import { gitGutterExtension } from '../lib/editor/git-gutter';
  import { openWorktreeDiff } from '../lib/git/diff-tab';
  import { appendMention } from '../lib/stores/composer';
  import { treeSitterCompletionFor } from '../lib/treesitter/completion-source';
  import {
    caretLocationAt,
    jumpIndexAt,
    syncTreeSitterDocument,
    treeSitterExtension,
    wordRangeAt,
  } from '../lib/treesitter/jump-extension';
  import {
    commitRename,
    defaultRenameScope,
    inspectRename,
    prepareLspRename,
    referenceOffsets,
    renameFieldState,
    renameScopeLabel,
    renameScopesFor,
    type RenameOffer,
    type RenameScope,
  } from '../lib/editor/rename';
  import { lspReferencesAt } from '../lib/lsp/definition';
  import { supportsTreeSitter } from '../lib/treesitter/service';
  import { emitToast, reportToastError, type ToastHandler } from '../lib/toast';
  import type { EditorPaneId } from '../lib/types';
  import {
    AI_COMPLETE_UNCONFIGURED,
    abortAiGeneration,
    aiAutocompleteExtensions,
    aiGenerateOffer,
    applyAiAutocompleteMode,
    cancelAiGeneration,
    selectAiGenerateOffer,
    configuredAutocompleteModel,
    resetAiCompleteErrorToast,
  } from '../lib/editor/ai-complete';
  import { aiCompleteEnabled, aiCompleteKey, setAiCompleteEnabled } from '../lib/editor/ai-complete-session';
  import { fsStore } from '../lib/fs/store';
  import { toAbsolutePath, workspaceRootOf } from '../lib/fs/preview';
  import { isDesktop } from '../lib/platform/detect';
  import { connectionUploadLeaves } from '../lib/ssh/menu';
  import { lspExtensionsFor, lspRevision, hasLspSession, isLspActiveFor } from '../lib/lsp/session';
  import { formatViaLsp, formattingAvailable } from '../lib/lsp/format';
  import { removeUnusedPhpImports } from '../lib/lsp/php-imports';
  import { goToDefinition, findReferences } from '../lib/lsp/definition';
  import { serverCompletionSource } from '../lib/lsp/completion';
  import { laravelCompletionSource } from '../lib/lsp/laravel';
  import { clearActiveEditorView, setActiveEditorView } from '../lib/editor/active-view';
  import {
    aiActionText,
    automationPrefs,
    requestAutomationRun,
    scriptsForEditor,
    type AutomationAiAction,
  } from '../lib/automation/prefs';
  import { buildEditorContext, snapshotEditorView } from '../lib/automation/editor-context';
  import ContextMenu, { type MenuItem, type MenuLeaf } from './ContextMenu.svelte';
  import ConflictNavBar from './ConflictNavBar.svelte';
  import { conflictFiles, conflictMode } from '../lib/git/merge/conflict-store';
  import { resolveAllConflicts, type ConflictAction } from '../lib/git/merge/conflict-parse';
  import { buildConflictResolveUserMessage } from '../lib/git/merge/conflict-resolve-prompt';
  import { requestOpenChat } from '../lib/stores/chat-sessions';
  import {
    gotoConflict,
    mergeConflictExtension,
    type ConflictNavInfo,
  } from '../lib/merge/conflict-extension';

  let {
    pane,
    path,
    places,
    onToast,
    onConfirm,
    onRevealInTree,
  }: {
    pane: EditorPaneId;
    /** File path this editor instance shows; null = empty. */
    path: string | null;
    /** Per-pane caret memory. Survives closing and reopening the file. Scroll does not. */
    places: Map<string, CaretPlace>;
    onToast?: ToastHandler;
    onConfirm?: (msg: string) => Promise<boolean>;
    onRevealInTree?: (path: string) => void;
  } = $props();

  let host: HTMLDivElement;
  let view: EditorView | null = null;
  let currentPath: string | null = null;
  let applyingExternal = false;
  let appliedRevealToken = 0;
  const themeCompartment = new Compartment();
  const phrasesCompartment = new Compartment();
  const indentCompartment = new Compartment();
  /** Language mode. Rebuilt when a framework integration toggles Twig or Blade. */
  const langCompartment = new Compartment();
  /** LSP client, document sync and diagnostics for the open file. Empty when no server runs for it. */
  const lspCompartment = new Compartment();
  /** Дубли ключей JSON. Пусто, если файл не .json или диагностику уже даёт LSP. */
  const jsonLintCompartment = new Compartment();
  /** Разрешение конфликтов: расширение только в режиме «Разрешить конфликты». */
  const conflictCompartment = new Compartment();
  /** Git-метки в gutter. Пусто, если git нет или подсветка выключена в проекте. */
  const gitGutterCompartment = new Compartment();
  /** Совпадает с тем, что сейчас в gitGutterCompartment, чтобы не пересобирать расширение зря. */
  let appliedGitGutter = false;
  /** True when this tab's AI autocomplete was on, so turning it off can cancel a request. */
  let aiWasOn = false;
  let conflictInfo = $state<ConflictNavInfo>({ total: 0, index: 0 });
  const showConflictNav = $derived($conflictMode && !!path && $conflictFiles.includes(path));

  function conflictExtension() {
    return mergeConflictExtension((info) => {
      conflictInfo = info;
    });
  }

  function gitGutterFor(filePath: string) {
    const on = get(hasGitStore) && get(editorPrefs).gitGutter && !filePath.startsWith('__remote__:');
    appliedGitGutter = on;
    return on ? gitGutterExtension(filePath) : [];
  }
  /** Revision the LSP compartment was last configured for; a newer one reconfigures this editor. */
  let appliedLspRevision = -1;
  const editorSearchKeymap = searchKeymap.filter((binding) => binding.key !== 'Mod-g');
  const gotoLineHint =
    typeof navigator !== 'undefined' && /Mac|iPhone|iPad|iPod/.test(navigator.platform)
      ? '⌘G'
      : 'Ctrl+G';
  const joinLinesHint =
    typeof navigator !== 'undefined' && /Mac|iPhone|iPad|iPod/.test(navigator.platform)
      ? '⇧⌘J'
      : 'Ctrl+Shift+J';
  const selectAllHint =
    typeof navigator !== 'undefined' && /Mac|iPhone|iPad|iPod/.test(navigator.platform)
      ? '⌘A'
      : 'Ctrl+A';
  const undoHint =
    typeof navigator !== 'undefined' && /Mac|iPhone|iPad|iPod/.test(navigator.platform)
      ? '⌘Z'
      : 'Ctrl+Z';
  const redoHint =
    typeof navigator !== 'undefined' && /Mac|iPhone|iPad|iPod/.test(navigator.platform)
      ? '⌘⇧Z'
      : 'Ctrl+Y';

  let canUndo = $state(false);
  let canRedo = $state(false);

  let menuOpen = $state(false);
  let menuX = $state(0);
  let menuY = $state(0);
  let menuAnchor = $state<HTMLElement | null>(null);
  let selStart = $state(0);
  let selEnd = $state(0);
  let menuIndex = $state(0);
  let menuLine = $state(1);
  let gotoOpen = $state(false);
  let gotoQuery = $state('');
  let gotoMaxLine = $state(1);
  let gotoOriginLine = $state(1);
  let gotoInput = $state<HTMLInputElement | null>(null);
  let gotoForm = $state<HTMLDivElement | null>(null);
  let gotoSaved: { anchor: number; head: number } | null = null;
  let renameOpen = $state(false);
  let renameQuery = $state('');
  let renameScope = $state<RenameScope>('visibility');
  let renameInput = $state<HTMLInputElement | null>(null);
  let renameOffer = $state<RenameOffer | null>(null);
  let renameIndex = 0;
  let renameToken = 0;
  let renameGate = $state<'pending' | 'ok' | 'no'>('pending');
  let renameProbe: { path: string; index: number; promise: Promise<RenameOffer> } | null = null;
  let toastHandler: ToastHandler | undefined;

  const renameState = $derived(
    renameOffer && renameOffer.action !== 'refuse' ? renameFieldState(renameQuery, renameOffer.name) : 'empty',
  );
  const renameInvalid = $derived(renameState === 'invalid');
  const renameScopes = $derived(renameOffer?.action === 'ready' ? renameScopesFor(renameOffer) : []);

  const gotoTarget = $derived(parseGotoLineQuery(gotoQuery, gotoOriginLine, gotoMaxLine));
  $effect(() => {
    toastHandler = onToast;
  });

  function lineRangeFromSelection(state: EditorState, from: number, to: number) {
    let startLine = state.doc.lineAt(from).number;
    let endLine = state.doc.lineAt(Math.max(from, to - (to > from ? 1 : 0))).number;
    if (endLine < startLine) endLine = startLine;
    return { startLine, endLine };
  }

  function captureLiveSelection() {
    const editor = view;
    if (!editor) return;
    const sel = editor.state.selection.main;
    selStart = sel.from;
    selEnd = sel.to;
    const head = sel.head;
    menuIndex = jumpIndexAt(editor.state, head) ?? head;
    menuLine = editor.state.doc.lineAt(head).number;
  }

  function onContextMenu(e: MouseEvent, v: EditorView) {
    e.preventDefault();
    menuAnchor = null;
    const { from, to } = v.state.selection.main;
    selStart = from;
    selEnd = to;
    const pos = v.posAtCoords({ x: e.clientX, y: e.clientY });
    menuIndex = (pos != null ? jumpIndexAt(v.state, pos) : null) ?? pos ?? from;
    menuLine = v.state.doc.lineAt(pos ?? from).number;
    menuX = e.clientX;
    menuY = e.clientY;
    menuOpen = true;
    const filePath = currentPath;
    if (filePath && supportsTreeSitter(filePath)) enqueueRenameProbe(filePath, menuIndex);
    else renameGate = 'ok';
  }

  function enqueueRenameProbe(filePath: string, index: number) {
    const promise = inspectRename(filePath, index);
    renameProbe = { path: filePath, index, promise };
    renameGate = 'pending';
    void promise.then((offer) => {
      if (renameProbe?.promise !== promise) return;
      renameGate = offer.action === 'refuse' ? 'no' : 'ok';
    });
  }

  function closeRenameQuietly() {
    renameToken += 1;
    renameOpen = false;
    renameOffer = null;
  }

  function closeRename(focusEditor = true) {
    closeRenameQuietly();
    if (focusEditor) view?.focus();
  }

  async function openRename(index: number) {
    menuOpen = false;
    const filePath = currentPath;
    const editor = view;
    if (!filePath || !editor) return;
    if (!supportsTreeSitter(filePath) && !(isDesktop() && isLspActiveFor(filePath))) {
      toastHandler?.($t('editor.rename.nothing'));
      return;
    }
    const token = ++renameToken;
    const pending =
      renameProbe && renameProbe.path === filePath && renameProbe.index === index
        ? renameProbe.promise
        : inspectRename(filePath, index);
    let offer = await pending;
    if (token !== renameToken || currentPath !== filePath || !view) return;
    if (offer.action === 'refuse') {
      toastHandler?.(offer.message);
      return;
    }
    if (offer.needsPrepare) {
      const prepared = await prepareLspRename(filePath, editor, index);
      if (token !== renameToken || currentPath !== filePath) return;
      if (prepared.status === 'refuse') {
        toastHandler?.($t('editor.rename.nothing'));
        return;
      }
      if (prepared.status === 'ok') {
        offer = { ...offer, name: prepared.name };
      } else if (!offer.name) {
        const word = wordRangeAt(editor.state, index);
        const fallback = word ? editor.state.sliceDoc(word.from, word.to) : '';
        if (!fallback) {
          toastHandler?.($t('editor.rename.nothing'));
          return;
        }
        offer = { ...offer, name: fallback };
      }
    }
    let scope: RenameScope = 'visibility';
    if (offer.lsp) {
      let refs: { path: string; line: number; column: number }[] | null = null;
      try {
        refs = await lspReferencesAt(filePath, editor, index);
      } catch {
        refs = null;
      }
      if (token !== renameToken || currentPath !== filePath || !view) return;
      const offsets = refs?.length ? referenceOffsets(refs, filePath, editor.state.doc.toString()) : [];
      scope = defaultRenameScope(offsets, filePath, offer.scope);
      const allowed = renameScopesFor(offer);
      if (!allowed.includes(scope)) scope = allowed[0] ?? 'visibility';
    }
    if (gotoOpen) cancelGoto(false);
    renameOffer = offer;
    renameIndex = index;
    renameQuery = offer.name;
    renameScope = scope;
    renameOpen = true;
    await tick();
    if (token !== renameToken) return;
    renameInput?.focus();
    renameInput?.select();
  }

  function onRenameKeydown(event: KeyboardEvent) {
    if (event.key !== 'Escape') return;
    event.preventDefault();
    event.stopPropagation();
    closeRename();
  }

  async function commitRenameForm(event: SubmitEvent) {
    event.preventDefault();
    const filePath = currentPath;
    const editor = view;
    const offer = renameOffer;
    if (!filePath || !editor || !offer || renameState !== 'ok') return;
    const typed = renameQuery;
    const index = renameIndex;
    const scope = renameScope;
    closeRename(false);
    const ok = await commitRename(filePath, editor, index, offer, typed, scope, toastHandler);
    if (ok) editor.focus();
  }

  function gotoDefinition() {
    const filePath = currentPath;
    const editor = view;
    const index = menuIndex;
    menuOpen = false;
    if (!filePath || !editor) return;
    const from = caretLocationAt(filePath, editor.state, index);
    noteCaret(from);
    void goToDefinition(filePath, editor, index, index, toastHandler, from);
  }

  function findReferencesAtMenu() {
    const filePath = currentPath;
    const editor = view;
    const index = menuIndex;
    menuOpen = false;
    if (!filePath || !editor) return;
    const from = caretLocationAt(filePath, editor.state, index);
    noteCaret(from);
    void findReferences(filePath, editor, index, toastHandler, from);
  }

  function addSelectionToChat() {
    if (!currentPath || !view) {
      menuOpen = false;
      return;
    }
    const { startLine, endLine } = lineRangeFromSelection(view.state, selStart, selEnd);
    appendMention({ path: currentPath, startLine, endLine });
    menuOpen = false;
  }

  function findSelection() {
    const selected = view?.state.sliceDoc(selStart, selEnd).trim() ?? '';
    menuOpen = false;
    if (!selected) return;
    openSearchWithPrompt(selected, true);
  }

  function closeGotoQuietly() {
    gotoOpen = false;
    gotoSaved = null;
  }

  function restoreGotoCaret() {
    const editor = view;
    const saved = gotoSaved;
    if (!editor || !saved) return;
    const max = editor.state.doc.length;
    const anchor = Math.min(saved.anchor, max);
    const head = Math.min(saved.head, max);
    const current = editor.state.selection.main;
    if (current.anchor === anchor && current.head === head) return;
    editor.dispatch({
      selection: { anchor, head },
      effects: EditorView.scrollIntoView(head, { y: 'center' }),
    });
  }

  function applyGotoQuery(): boolean {
    const editor = view;
    if (!editor) return false;
    gotoMaxLine = editor.state.doc.lines;
    const target = parseGotoLineQuery(gotoQuery, gotoOriginLine, gotoMaxLine);
    if (!target) {
      restoreGotoCaret();
      return false;
    }
    const docLine = editor.state.doc.line(target.line);
    const column = Math.max(0, target.column - 1);
    const pos = Math.min(docLine.to, docLine.from + column);
    const current = editor.state.selection.main;
    if (current.empty && current.head === pos) return true;
    editor.dispatch({
      selection: { anchor: pos, head: pos },
      effects: EditorView.scrollIntoView(pos, { y: 'center' }),
    });
    return true;
  }

  async function openGotoLine() {
    const editor = view;
    if (!editor || !currentPath) return;
    if (gotoOpen) {
      await tick();
      gotoInput?.focus();
      gotoInput?.select();
      return;
    }
    closeSearchPanel(editor);
    const selection = editor.state.selection.main;
    gotoSaved = { anchor: selection.anchor, head: selection.head };
    gotoOriginLine = editor.state.doc.lineAt(selection.head).number;
    gotoMaxLine = editor.state.doc.lines;
    gotoQuery = String(gotoOriginLine);
    gotoOpen = true;
    menuOpen = false;
    await tick();
    gotoInput?.focus();
    gotoInput?.select();
  }

  function commitGoto(event: SubmitEvent) {
    event.preventDefault();
    if (!applyGotoQuery()) return;
    gotoOpen = false;
    gotoSaved = null;
    view?.focus();
  }

  function cancelGoto(focusEditor = true) {
    restoreGotoCaret();
    gotoOpen = false;
    gotoSaved = null;
    if (focusEditor) view?.focus();
  }

  function onGotoKeydown(event: KeyboardEvent) {
    if (event.key !== 'Escape') return;
    event.preventDefault();
    event.stopPropagation();
    cancelGoto();
  }

  function onGotoInput(event: Event) {
    const input = event.currentTarget;
    if (!(input instanceof HTMLInputElement)) return;
    gotoQuery = input.value;
    applyGotoQuery();
  }

  function isGotoShortcut(event: KeyboardEvent) {
    if (event.defaultPrevented) return false;
    const hit = physicalMod(event);
    return hit?.key === 'KeyG' && !hit.shift;
  }

  function formatJson() {
    if (view) formatJsonCommand(view);
    menuOpen = false;
  }

  async function formatAtMenu() {
    menuOpen = false;
    const filePath = currentPath;
    const editor = view;
    if (!filePath || !editor) return;
    const result = await formatViaLsp(filePath, editor, { from: selStart, to: selEnd });
    if (currentPath !== filePath) return;
    if (result.status === 'unsupported') toastHandler?.($t('editor.formatUnavailable'));
    else if (result.status === 'error') toastHandler?.(result.message);
  }

  async function removeUnusedImportsAtMenu() {
    menuOpen = false;
    const filePath = currentPath;
    const editor = view;
    if (!filePath || !editor) return;
    const result = await removeUnusedPhpImports(filePath, editor);
    if (currentPath !== filePath) return;
    if (result.status === 'applied') toastHandler?.($t('editor.removedImports', { count: result.removed }));
    else if (result.status === 'empty') toastHandler?.($t('editor.noUnusedImports'));
    else if (result.status === 'error') toastHandler?.(result.message);
  }

  function joinLines() {
    if (view) joinLinesCommand(view);
    menuOpen = false;
  }

  function selectAllText() {
    if (view) selectAll(view);
    menuOpen = false;
  }

  function addFileToChat() {
    if (!path) return;
    appendMention(path);
  }

  async function onCopyFilePath() {
    if (!path) return;
    try {
      await navigator.clipboard.writeText(path);
      onToast?.($t('editor.pathCopied'));
    } catch (e) {
      if (onToast) reportToastError(onToast, e);
    }
  }

  async function onCopyFullPath() {
    const root = isDesktop() ? workspaceRootOf(get(fsStore)) : null;
    if (!path || !root) return;
    try {
      await navigator.clipboard.writeText(toAbsolutePath(root, path));
      onToast?.($t('editor.fullPathCopied'));
    } catch (e) {
      if (onToast) reportToastError(onToast, e);
    }
  }

  async function onCopyFileName() {
    if (!path) return;
    const name = path.split('/').pop() || path;
    try {
      await navigator.clipboard.writeText(name);
      onToast?.($t('editor.fileNameCopied'));
    } catch (e) {
      if (onToast) reportToastError(onToast, e);
    }
  }

  async function copyEditorText() {
    if (!view) return;
    const from = Math.min(selStart, selEnd);
    const to = Math.max(selStart, selEnd);
    const text = from === to ? view.state.doc.lineAt(from).text : view.state.sliceDoc(from, to);
    try {
      await navigator.clipboard.writeText(text);
      onToast?.($t('editor.copied'));
    } catch (e) {
      if (onToast) reportToastError(onToast, e);
    }
  }

  function copyFromBar() {
    captureLiveSelection();
    void copyEditorText();
  }

  function pasteFromBar() {
    captureLiveSelection();
    void pasteFromClipboard();
  }

  function deleteFromBar() {
    captureLiveSelection();
    if (view) deleteCharBackward(view);
  }

  function undoEdit() {
    if (view) undo(view);
  }

  function redoEdit() {
    if (view) redo(view);
  }

  function undoFromMenu() {
    undoEdit();
    menuOpen = false;
  }

  function redoFromMenu() {
    redoEdit();
    menuOpen = false;
  }

  function toggleMobileMenu(e: MouseEvent) {
    const button = e.currentTarget;
    if (!(button instanceof HTMLElement)) return;
    if (menuOpen) {
      menuOpen = false;
      menuAnchor = null;
      return;
    }
    captureLiveSelection();
    const rect = button.getBoundingClientRect();
    menuX = rect.left;
    menuY = rect.bottom + 4;
    menuAnchor = button;
    menuOpen = true;
    const filePath = currentPath;
    if (filePath && supportsTreeSitter(filePath)) enqueueRenameProbe(filePath, menuIndex);
    else renameGate = 'ok';
  }

  async function pasteFromClipboard() {
    if (!view) return;
    try {
      const text = await navigator.clipboard.readText();
      const docLength = view.state.doc.length;
      const from = Math.min(selStart, selEnd, docLength);
      const to = Math.min(Math.max(selStart, selEnd), docLength);
      view.dispatch({
        changes: { from, to, insert: text },
        selection: { anchor: from + text.length },
        userEvent: 'input.paste',
        scrollIntoView: true,
      });
      view.focus();
    } catch (e) {
      if (onToast) reportToastError(onToast, e);
    }
  }

  function onRevealFile() {
    if (!path) return;
    onRevealInTree?.(path);
  }

  function onGitHistory() {
    if (!path) return;
    openGitHistory(path);
  }

  function onGitLineHistory() {
    if (!path) return;
    openGitLineHistory(path, menuLine);
  }

  async function onGitRevert() {
    if (!path) return;
    const name = path.split('/').pop() ?? path;
    const ok = await onConfirm?.($t('editor.git.revertConfirm', { name }));
    if (!ok) return;
    try {
      await revertFile(path);
      onToast?.($t('editor.git.reverted'));
    } catch (e) {
      if (onToast) reportToastError(onToast, e);
    }
  }

  async function onGitDiff() {
    if (!path) return;
    try {
      await openWorktreeDiff(path);
    } catch (e) {
      if (onToast) reportToastError(onToast, e);
    }
  }

  const aiOn = $derived(!!path && $aiCompleteEnabled.has(aiCompleteKey(pane, path)));

  function toggleAiComplete() {
    if (!path) return;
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

  function openAiAction(action: AutomationAiAction) {
    menuOpen = false;
    const filePath = currentPath;
    const editor = view;
    if (!filePath || !editor) return;
    const { startLine, endLine } = lineRangeFromSelection(editor.state, selStart, selEnd);
    const prompt = aiActionText(action);
    requestOpenChat(prompt, prompt, {
      mentions: [{ path: filePath, startLine, endLine }],
      ...(action.runImmediately ? { send: true } : {}),
    });
  }

  const menuItems = $derived.by((): MenuItem[] => {
    const items: MenuItem[] = [
      {
        id: 'add-chat',
        label: $t('editor.addToChat'),
        icon: Send,
        onclick: selStart !== selEnd ? addSelectionToChat : addFileToChat,
      },
    ];
    if (path) {
      const aiItems: MenuLeaf[] = [
        {
          id: 'ai-complete',
          label: aiOn ? $t('editor.aiCompleteOff') : $t('editor.aiCompleteEnable'),
          onclick: toggleAiComplete,
        },
      ];
      for (const action of $automationPrefs.aiActions ?? []) {
        aiItems.push({
          id: `ai-action-${action.id}`,
          label: aiActionText(action),
          onclick: () => openAiAction(action),
        });
      }
      items.push({ kind: 'submenu', id: 'ai', label: $t('editor.ai'), icon: Sparkles, items: aiItems });
    }
    if (path && $automationPrefs.enabled) {
      const autoScripts = scriptsForEditor($automationPrefs, path);
      if (autoScripts.length) {
        const autoItems: MenuLeaf[] = autoScripts.map((s) => ({
          id: `auto-run-${s.id}`,
          label: $t('editor.runScript', { name: s.name }),
          onclick: () => void onAutomationRun(s.id),
        }));
        items.push({
          kind: 'submenu',
          id: 'automation',
          label: $t('editor.automation'),
          icon: Play,
          items: autoItems,
        });
      }
    }
    // Reading `$lspRevision` re-evaluates the menu when a language server starts or stops.
    const lspOn = $lspRevision >= 0 && isLspActiveFor(path);
    const searchItems: MenuLeaf[] = [];
    if (lspOn) {
      searchItems.push({
        id: 'find-refs',
        label: $t('editor.findRefs'),
        hint: 'Shift+F12',
        onclick: findReferencesAtMenu,
      });
    }
    if (selStart !== selEnd) {
      searchItems.push({
        id: 'find-selection',
        label: $t('editor.find'),
        onclick: findSelection,
      });
    }
    searchItems.push({
      id: 'goto-line',
      label: $t('editor.gotoLine'),
      hint: gotoLineHint,
      onclick: () => {
        void openGotoLine();
      },
    });
    if (supportsTreeSitter(path) || lspOn) {
      searchItems.push({
        id: 'goto-def',
        label: $t('editor.gotoDef'),
        hint: 'F12',
        onclick: gotoDefinition,
      });
    }
    items.push({ kind: 'submenu', id: 'search', label: $t('editor.search'), icon: Search, items: searchItems });
    const operationItems: MenuLeaf[] = [
      { id: 'paste', label: $t('editor.paste'), onclick: () => void pasteFromClipboard() },
    ];
    if (supportsTreeSitter(path) || (isDesktop() && lspOn)) {
      operationItems.push({
        id: 'rename',
        label: $t('editor.rename'),
        hint: 'F2',
        disabled: supportsTreeSitter(path) && renameGate === 'no',
        onclick: () => void openRename(menuIndex),
      });
    }
    operationItems.push(
      {
        id: 'join-lines',
        label: $t('editor.joinLines'),
        hint: joinLinesHint,
        onclick: joinLines,
      },
      {
        id: 'select-all',
        label: $t('editor.selectAll'),
        hint: selectAllHint,
        onclick: selectAllText,
      },
    );
    if (isJsonPath(path)) {
      operationItems.push({
        id: 'format-json',
        label: $t('editor.autoformat'),
        onclick: formatJson,
      });
    }
    operationItems.push(
      {
        id: 'undo',
        label: $t('editor.undo'),
        hint: undoHint,
        disabled: !canUndo,
        onclick: undoFromMenu,
      },
      {
        id: 'redo',
        label: $t('editor.redo'),
        hint: redoHint,
        disabled: !canRedo,
        onclick: redoFromMenu,
      },
    );
    items.push({ kind: 'submenu', id: 'operations', label: $t('editor.actions'), icon: Pencil, items: operationItems });
    const copyItems: MenuLeaf[] = [
      { id: 'copy', label: $t('editor.copy'), onclick: () => void copyEditorText() },
      { id: 'copy-path', label: $t('editor.copyPath'), onclick: () => void onCopyFilePath() },
    ];
    if (isDesktop() && workspaceRootOf($fsStore)) {
      copyItems.push({
        id: 'copy-full-path',
        label: $t('editor.copyFullPath'),
        onclick: () => void onCopyFullPath(),
      });
    }
    copyItems.push({
      id: 'copy-filename',
      label: $t('editor.copyFileName'),
      onclick: () => void onCopyFileName(),
    });
    items.push({ kind: 'submenu', id: 'copy-menu', label: $t('editor.copyMenu'), icon: Copy, items: copyItems });
    if (isDesktop() && path && !path.startsWith('__remote__:')) {
      const uploadItems = connectionUploadLeaves(
        path,
        (message) => onToast?.(message),
        (err) => {
          if (onToast) reportToastError(onToast, err);
        },
      );
      if (uploadItems.length) {
        items.push({
          kind: 'submenu',
          id: 'connections',
          label: $t('editor.connections'),
          items: uploadItems,
        });
      }
    }
    const refactorItems: MenuLeaf[] = [];
    if (path && formattingAvailable(path)) {
      refactorItems.push({
        id: 'lsp-format',
        label: $t('editor.format'),
        onclick: () => {
          void formatAtMenu();
        },
      });
    }
    if (path && isPhpPath(path) && hasLspSession('php')) {
      refactorItems.push({
        id: 'php-remove-unused-imports',
        label: $t('editor.removeUnusedImports'),
        onclick: () => {
          void removeUnusedImportsAtMenu();
        },
      });
    }
    if (refactorItems.length) {
      items.push({ kind: 'submenu', id: 'refactor', label: $t('editor.refactor'), icon: Braces, items: refactorItems });
    }
    items.push({ kind: 'sep', id: 'sep-file' });
    items.push({ id: 'reveal', label: $t('editor.reveal'), icon: Crosshair, onclick: onRevealFile });
    if (path && selStart !== selEnd && supportsTreeSitter(path)) {
      items.push({ kind: 'sep', id: 'sep-viz' });
      items.push({
        id: 'visualize',
        label: $t('editor.visualize'),
        onclick: () => {
          void openVizSelTab(path, selStart, selEnd);
        },
      });
    }
    if ($hasGitStore && path) {
      items.push(
        { kind: 'sep', id: 'sep-git' },
        {
          kind: 'submenu',
          id: 'git',
          label: $t('editor.git'),
          icon: GitBranch,
          items: [
            { id: 'git-history', label: $t('editor.git.history'), onclick: onGitHistory },
            { id: 'git-line-history', label: $t('editor.git.lineHistory'), onclick: onGitLineHistory },
            { id: 'git-revert', label: $t('editor.git.revert'), onclick: () => void onGitRevert() },
            { id: 'git-diff', label: $t('editor.diff'), onclick: () => void onGitDiff() },
          ],
        },
      );
    }
    return items;
  });

  function acceptAllInEditor(action: Extract<ConflictAction, 'current' | 'incoming'>) {
    if (!view) return;
    const doc = view.state.doc;
    const insert = resolveAllConflicts(doc.toString(), action);
    if (insert === doc.toString()) return;
    view.dispatch({
      changes: { from: 0, to: doc.length, insert },
      userEvent: 'input.conflict',
    });
  }

  async function onAutomationRun(scriptId: string) {
    menuOpen = false;
    if (!path || !view) return;
    const script = scriptsForEditor(get(automationPrefs), path).find((s) => s.id === scriptId);
    if (!script) return;
    const base = snapshotEditorView(view);
    const editorContext = await buildEditorContext(path);
    requestAutomationRun({
      script,
      path,
      kind: 'file',
      editorContext: {
        ...editorContext,
        currentSelectionText: base.currentSelectionText || editorContext.currentSelectionText,
        currentCaretLineText: base.currentCaretLineText || editorContext.currentCaretLineText,
        caretIndex: base.caretIndex,
      },
    });
  }

  function rememberCurrentCaret() {
    if (!view || !currentPath) return;
    const sel = view.state.selection.main;
    rememberCaret(places, currentPath, {
      anchor: sel.anchor,
      head: sel.head,
      scrollTop: 0,
      scrollLeft: 0,
    });
  }

  /** Put the caret back without moving the viewport. Typing still scrolls to it. */
  function restoreCaret(filePath: string) {
    const saved = places.get(filePath);
    const editor = view;
    if (!saved || !editor || currentPath !== filePath) return;
    const place = clampCaret(saved, editor.state.doc.length);
    const current = editor.state.selection.main;
    if (current.anchor === place.anchor && current.head === place.head) return;
    editor.dispatch({
      selection: { anchor: place.anchor, head: place.head },
      scrollIntoView: false,
    });
  }

  /** Подсветка дублей ключей в .json, пока JSON LSP не подключён к файлу. */
  function jsonKeyLintFor(filePath: string | null | undefined) {
    if (!isJsonPath(filePath) || isLspActiveFor(filePath)) return [];
    return jsonDuplicateKeyLintExtensions();
  }

  function dropEditor(editor: EditorView) {
    abortAiGeneration(editor);
    clearActiveEditorView(editor);
    editor.destroy();
  }

  function searchPhrases() {
    return EditorState.phrases.of({
      Find: $t('editor.find'),
      Replace: $t('editor.replace'),
      next: $t('editor.find.next'),
      previous: $t('editor.find.previous'),
      all: $t('editor.find.allPhrase'),
      'match case': $t('editor.find.caseShort'),
      regexp: $t('editor.find.regexpShort'),
      'by word': $t('editor.find.byWord'),
      replace: $t('editor.find.replaceVerb'),
      'replace all': $t('editor.find.replaceAllVerb'),
      close: $t('editor.closeLower'),
    });
  }

  function mountEditor(filePath: string, content: string, restorePlace = true) {
    closeGotoQuietly();
    closeRenameQuietly();
    if (view) dropEditor(view);
    currentPath = filePath;
    canUndo = false;
    canRedo = false;
    aiWasOn = get(aiCompleteEnabled).has(aiCompleteKey(pane, filePath));
    const themeId = normalizeEditorTheme($ui.editorTheme);
    const completeFromTree = treeSitterCompletionFor(filePath);
    // The completion source identity must stay stable; a new function on every
    // language-data read keeps the query pending and the list never updates.
    const generateOffer = aiGenerateOffer(filePath, pane);
    const saved = restorePlace ? places.get(filePath) : undefined;
    const place = saved ? clampCaret(saved, content.length) : undefined;
    view = new EditorView({
      parent: host,
      state: EditorState.create({
        doc: content,
        ...(place ? { selection: { anchor: place.anchor, head: place.head } } : {}),
        extensions: [
          gitGutterCompartment.of(gitGutterFor(filePath)),
          lineNumbers(),
          foldGutter(),
          highlightActiveLine(),
          drawSelection(),
          multiCaret,
          history(),
          findWidget(),
          phrasesCompartment.of(searchPhrases()),
          themeCompartment.of(themeExtension(themeId)),
          indentCompartment.of(
            indentConfig(normalizeIndentType(get(editorPrefs).indentType), normalizeTabSize(get(editorPrefs).tabSize)),
          ),
          autocompleteTheme,
          // Flip tooltips against the editor box, not the window. The terminal
          // row sits below the editor, so the window still looks like free space.
          tooltips({
            tooltipSpace(view) {
              const rect = view.scrollDOM.getBoundingClientRect();
              const root = view.dom.ownerDocument.documentElement;
              return {
                top: Math.max(0, rect.top),
                left: Math.max(0, rect.left),
                bottom: Math.min(root.clientHeight, rect.bottom),
                right: Math.min(root.clientWidth, rect.right),
              };
            },
          }),
          langCompartment.of(langFor(filePath)),
          codeFolding(),
          indentFoldService(),
          closeBrackets(),
          bracketMatching(),
          ...aiAutocompleteExtensions(filePath, pane),
          lspCompartment.of(filePath.startsWith('__remote__:') ? [] : lspExtensionsFor(filePath)),
          jsonLintCompartment.of(jsonKeyLintFor(filePath)),
          conflictCompartment.of(get(conflictMode) ? conflictExtension() : []),
          EditorState.languageData.of(() => [
            { autocomplete: generateOffer },
            { autocomplete: workspaceWordCompletion },
            // Returns null when no server is attached to this view, so tree-sitter answers instead.
            { autocomplete: laravelCompletionSource },
            { autocomplete: serverCompletionSource },
            { autocomplete: completeFromTree },
          ]),
          treeSitterExtension(filePath, () => toastHandler),
          physicalModHandlers({
            onKeyF: openSearchPanel,
            onKeyG: () => {
              void openGotoLine();
              return true;
            },
          }),
          layoutIndependentKeymap(),
          keymap.of([
            {
              key: 'Enter',
              run: insertNewlineKeepingIndent,
              shift: insertNewlineKeepingIndent,
            },
            ...closeBracketsKeymap,
            {
              key: 'Mod-g',
              scope: 'editor search-panel',
              preventDefault: true,
              run: () => {
                void openGotoLine();
                return true;
              },
            },
            ...editorSearchKeymap,
            ...completionKeymap,
            {
              key: 'Tab',
              run: (view) =>
                acceptCompletion(view) ||
                selectAiGenerateOffer(view) ||
                nextSnippetField(view) ||
                expandLiveTemplate(view, filePath, get(ui).liveTemplates) ||
                indentMore(view),
              shift: (view) => prevSnippetField(view) || indentLess(view),
            },
            ...foldKeymap,
            ...defaultKeymap,
            ...historyKeymap,
            {
              key: 'F2',
              run: (editor) => {
                const index = jumpIndexAt(editor.state, editor.state.selection.main.head);
                if (index == null) {
                  toastHandler?.($t('editor.rename.nothing'));
                  return true;
                }
                void openRename(index);
                return true;
              },
            },
            {
              key: 'Mod-s',
              run: () => {
                if (currentPath) void saveEditorFile(currentPath);
                return true;
              },
            },
            {
              key: 'Mod-Shift-j',
              run: (editor) => joinLinesCommand(editor),
            },
          ]),
          EditorView.domEventHandlers({
            contextmenu: (e, v) => {
              if (window.matchMedia('(max-width: 960px)').matches) {
                e.preventDefault();
                return true;
              }
              onContextMenu(e, v);
              return true;
            },
          }),
          EditorView.updateListener.of((u) => {
            canUndo = undoDepth(u.state) > 0;
            canRedo = redoDepth(u.state) > 0;
            if (u.view.hasFocus && currentPath) {
              setActiveEditorView(currentPath, u.view);
              if (u.selectionSet || u.focusChanged || u.docChanged) {
                const head = u.state.selection.main.head;
                const line = u.state.doc.lineAt(head);
                noteCaret({ path: currentPath, line: line.number, column: head - line.from });
              }
            }
            if (u.docChanged && currentPath && !applyingExternal) {
              updateFileContent(currentPath, u.state.doc.toString());
            }
          }),
        ],
      }),
    });
    setActiveEditorView(filePath, view);
    appliedLspRevision = get(lspRevision);
    syncTreeSitterDocument(filePath, content);
  }

  $effect(() => {
    const phrases = searchPhrases();
    if (!view) return;
    view.dispatch({ effects: phrasesCompartment.reconfigure(phrases) });
  });

  // Git-метки: есть репозиторий и в настройках проекта включена подсветка.
  $effect(() => {
    const on = $hasGitStore && $editorPrefs.gitGutter;
    const filePath = currentPath;
    if (!view || !filePath || on === appliedGitGutter) return;
    appliedGitGutter = on;
    view.dispatch({
      effects: gitGutterCompartment.reconfigure(on ? gitGutterExtension(filePath) : []),
    });
  });

  // Вход в режим конфликтов и выход из него: включаем или снимаем расширение в открытом редакторе.
  $effect(() => {
    const on = $conflictMode;
    if (!view) return;
    view.dispatch({ effects: conflictCompartment.reconfigure(on ? conflictExtension() : []) });
  });

  function gotoConflictFromBar(dir: 'next' | 'prev') {
    if (view) gotoConflict(view, dir);
  }

  function addConflictsToChat() {
    if (!path) return;
    const content = view?.state.doc.toString() ?? '';
    const prompt = buildConflictResolveUserMessage(path, content);
    if (!prompt) {
      onToast?.($t('editor.conflict.none'));
      return;
    }
    requestOpenChat(prompt, $t('editor.conflict.chatTitle', { path }), { conflictResolve: true });
  }

  // A server started, stopped or restarted: reattach LSP for the open file (didOpen / didClose follow).
  $effect(() => {
    const revision = $lspRevision;
    if (!view || revision === appliedLspRevision) return;
    appliedLspRevision = revision;
    view.dispatch({
      effects: [
        lspCompartment.reconfigure(lspExtensionsFor(currentPath)),
        jsonLintCompartment.reconfigure(jsonKeyLintFor(currentPath)),
      ],
    });
  });

  // Symfony/Laravel toggles switch Twig and Blade highlighting on the open file.
  $effect(() => {
    const prefs = $frameworkPrefs;
    const editor = view;
    const filePath = currentPath;
    if (!editor || !filePath) return;
    editor.dispatch({ effects: langCompartment.reconfigure(langFor(filePath, prefs)) });
  });

  /**
   * Apply external content without resetting the whole doc when possible:
   * find common prefix/suffix and replace the middle so the sibling pane's
   * cursor survives. Marked as remote so it does not enter this view's undo.
   */
  function applyExternalContent(content: string) {
    if (!view) return;
    applyingExternal = true;
    try {
      dispatchExternalDocument(view, content);
    } finally {
      applyingExternal = false;
    }
  }

  /** True when `pos` is already inside the editor viewport, so a reveal must not move scroll. */
  function caretInView(editor: EditorView, pos: number): boolean {
    const coords = editor.coordsAtPos(pos);
    if (!coords) return false;
    const rect = editor.scrollDOM.getBoundingClientRect();
    if (rect.height <= 0 || rect.width <= 0) return false;
    const top = Math.min(coords.top, coords.bottom);
    const bottom = Math.max(coords.top, coords.bottom);
    return bottom > rect.top && top < rect.bottom;
  }

  function revealRequestedLine(
    filePath: string,
    line: number,
    endLine?: number,
    column?: number,
    endColumn?: number,
    preserveVisible = false,
  ) {
    const editor = view;
    if (!editor || currentPath !== filePath) return;
    const doc = editor.state.doc;
    const startBounded = Math.min(Math.max(1, line), doc.lines);
    const endBounded = Math.min(Math.max(startBounded, endLine ?? startBounded), doc.lines);
    const startLine = doc.line(startBounded);
    const endLineObj = doc.line(endBounded);
    let from = startLine.from;
    let to = endBounded > startBounded ? endLineObj.to : from;
    if (column != null) {
      from = Math.min(startLine.to, startLine.from + Math.max(0, column));
      if (endColumn != null) {
        to = Math.min(endLineObj.to, endLineObj.from + Math.max(0, endColumn));
        if (to < from) to = from;
      } else {
        to = from;
      }
    }
    const keepScroll = preserveVisible && caretInView(editor, from);
    editor.dispatch({
      selection: { anchor: from, head: to },
      ...(keepScroll ? {} : { effects: EditorView.scrollIntoView(from, { y: 'center' }) }),
    });
    editor.focus();
  }

  $effect(() => {
    const filePath = path;
    const reveal = $editorReveal;
    const file = filePath ? $openFiles.find((f) => f.path === filePath) : undefined;
    if (!host) return;
    if (!file) {
      rememberCurrentCaret();
      closeGotoQuietly();
      closeRenameQuietly();
      aiWasOn = false;
      if (view) dropEditor(view);
      view = null;
      currentPath = null;
      return;
    }
    if (currentPath !== file.path) {
      const willReveal = !!reveal && reveal.path === file.path && reveal.token !== appliedRevealToken;
      rememberCurrentCaret();
      mountEditor(file.path, file.content, !willReveal);
      if (!willReveal) restoreCaret(file.path);
    } else {
      applyExternalContent(file.content);
    }
    if (!reveal || reveal.path !== file.path || reveal.token === appliedRevealToken) return;
    appliedRevealToken = reveal.token;
    const token = reveal.token;
    const line = reveal.line;
    const endLine = reveal.endLine;
    const column = reveal.column;
    const endColumn = reveal.endColumn;
    const preserveVisible = reveal.preserveVisible === true;
    requestAnimationFrame(() => {
      requestAnimationFrame(() => {
        if (token !== appliedRevealToken) return;
        revealRequestedLine(file.path, line, endLine, column, endColumn, preserveVisible);
      });
    });
  });

  $effect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (!isGotoShortcut(event) || !view) return;
      const pane = host?.closest('.pane');
      const active = document.activeElement;
      if (!pane || !(active instanceof Node) || !pane.contains(active)) return;
      event.preventDefault();
      void openGotoLine();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  });

  $effect(() => {
    if (!gotoOpen) return;
    const form = gotoForm;
    if (!form) return;
    const onPointer = (event: PointerEvent) => {
      if (event.target instanceof Node && form.contains(event.target)) return;
      cancelGoto(false);
    };
    const timer = window.setTimeout(() => {
      window.addEventListener('pointerdown', onPointer, true);
    }, 0);
    return () => {
      window.clearTimeout(timer);
      window.removeEventListener('pointerdown', onPointer, true);
    };
  });

  $effect(() => {
    const themeId = normalizeEditorTheme($ui.editorTheme);
    if (!view) return;
    view.dispatch({
      effects: themeCompartment.reconfigure(themeExtension(themeId)),
    });
  });

  $effect(() => {
    const ext = indentConfig(normalizeIndentType($editorPrefs.indentType), normalizeTabSize($editorPrefs.tabSize));
    if (!view) return;
    view.dispatch({
      effects: indentCompartment.reconfigure(ext),
    });
  });

  $effect(() => {
    const filePath = path;
    const on = !!(filePath && $aiCompleteEnabled.has(aiCompleteKey(pane, filePath)));
    if (!view || !filePath || currentPath !== filePath) return;
    if (aiWasOn && !on) cancelAiGeneration(view);
    if (aiWasOn !== on) applyAiAutocompleteMode(view, on);
    aiWasOn = on;
  });

  onDestroy(() => {
    rememberCurrentCaret();
    if (view) dropEditor(view);
  });
</script>

<div class="editor-wrap" class:has-conflict-nav={showConflictNav}>
  <div class="mobile-actions" role="toolbar" aria-label={$t('editor.editorActions')}>
    <button
      class="mobile-action"
      type="button"
      title={$t('editor.undo')}
      aria-label={$t('editor.undo')}
      disabled={!path || !canUndo}
      onmousedown={(e) => e.preventDefault()}
      onclick={undoEdit}
    >
      <Undo2 size={16} />
    </button>
    <button
      class="mobile-action"
      type="button"
      title={$t('editor.redo')}
      aria-label={$t('editor.redo')}
      disabled={!path || !canRedo}
      onmousedown={(e) => e.preventDefault()}
      onclick={redoEdit}
    >
      <Redo2 size={16} />
    </button>
    <button
      class="mobile-action"
      type="button"
      title={$t('editor.copy')}
      aria-label={$t('editor.copy')}
      disabled={!path}
      onmousedown={(e) => e.preventDefault()}
      onclick={copyFromBar}
    >
      <Copy size={16} />
    </button>
    <button
      class="mobile-action"
      type="button"
      title={$t('editor.paste')}
      aria-label={$t('editor.paste')}
      disabled={!path}
      onmousedown={(e) => e.preventDefault()}
      onclick={pasteFromBar}
    >
      <ClipboardPaste size={16} />
    </button>
    <button
      class="mobile-action"
      type="button"
      title={$t('editor.delete')}
      aria-label={$t('editor.delete')}
      disabled={!path}
      onmousedown={(e) => e.preventDefault()}
      onclick={deleteFromBar}
    >
      <Trash2 size={16} />
    </button>
    <button
      class="mobile-action"
      type="button"
      title={$t('editor.selectAllAll')}
      aria-label={$t('editor.selectAllAll')}
      disabled={!path}
      onmousedown={(e) => e.preventDefault()}
      onclick={selectAllText}
    >
      <TextSelect size={16} />
    </button>
    <button
      class="mobile-action more"
      type="button"
      title={$t('editor.more')}
      aria-label={$t('editor.more')}
      aria-haspopup="menu"
      aria-expanded={menuOpen}
      disabled={!path}
      onmousedown={(e) => e.preventDefault()}
      onclick={toggleMobileMenu}
    >
      <MoreHorizontal size={16} />
    </button>
  </div>
  {#if showConflictNav}
    <ConflictNavBar
      info={conflictInfo}
      onPrev={() => gotoConflictFromBar('prev')}
      onNext={() => gotoConflictFromBar('next')}
      onChat={addConflictsToChat}
      onAcceptCurrent={() => acceptAllInEditor('current')}
      onAcceptIncoming={() => acceptAllInEditor('incoming')}
    />
  {/if}
  <div class="editor-host" bind:this={host}></div>
  {#if path && aiOn}
    <div class="ai-complete-badge">
      <span>{$t('editor.aiCompleteOn')}</span>
      <button
        type="button"
        class="ai-complete-close"
        aria-label={$t('editor.aiCompleteOff')}
        onmousedown={(e) => e.preventDefault()}
        onclick={() => setAiCompleteEnabled(pane, path, false)}
      >
        ×
      </button>
    </div>
  {/if}
  {#if !path}
    <div class="empty">{$t('editor.pickFile')}</div>
  {/if}
  {#if gotoOpen}
    <div class="goto-line" bind:this={gotoForm} role="dialog" aria-label={$t('editor.goto.title')}>
      <form onsubmit={commitGoto}>
        <label>
          {$t('editor.goto.line')}
          <input
            bind:this={gotoInput}
            bind:value={gotoQuery}
            type="text"
            inputmode="text"
            autocomplete="off"
            spellcheck="false"
            autocorrect="off"
            autocapitalize="off"
            writingsuggestions="false"
            aria-label={$t('editor.goto.lineNumber')}
            aria-invalid={gotoQuery.trim() !== '' && !gotoTarget}
            placeholder={$t('editor.goto.placeholder')}
            oninput={onGotoInput}
            onkeydown={onGotoKeydown}
          />
        </label>
        <span class="goto-hint" class:invalid={gotoQuery.trim() !== '' && !gotoTarget}>
          {#if gotoQuery.trim() && !gotoTarget}
            {$t('editor.goto.invalid')}
          {:else}
            {$t('editor.goto.hint', { max: gotoMaxLine })}
          {/if}
        </span>
        <button class="goto-go" type="submit">{$t('editor.goto.go')}</button>
        <button class="goto-close" type="button" aria-label={$t('editor.closeLower')} onclick={() => cancelGoto()}>×</button>
      </form>
    </div>
  {/if}
  {#if renameOpen}
    <div class="goto-line rename-line" role="dialog" aria-label={$t('editor.rename.title')}>
      <form onsubmit={commitRenameForm}>
        <label>
          {$t('editor.name')}
          <input
            bind:this={renameInput}
            bind:value={renameQuery}
            type="text"
            autocomplete="off"
            spellcheck="false"
            autocorrect="off"
            autocapitalize="off"
            writingsuggestions="false"
            aria-label={$t('editor.rename.newName')}
            aria-invalid={renameInvalid}
            onkeydown={onRenameKeydown}
          />
        </label>
        <span class="goto-hint" class:invalid={renameInvalid}>
          {#if renameInvalid}
            {$t('editor.rename.invalid')}
          {:else if renameScopes.length > 1}
            <select
              class="rename-scope"
              value={renameScope}
              aria-label={$t('editor.rename.scopeLabel')}
              onkeydown={onRenameKeydown}
              onchange={(e) => {
                const next = (e.currentTarget as HTMLSelectElement).value;
                if (next === 'visibility' || next === 'file' || next === 'project') renameScope = next;
              }}
            >
              {#each renameScopes as id (id)}
                <option value={id}>{renameScopeLabel(id)}</option>
              {/each}
            </select>
          {:else}
            {$t('editor.rename.scope.visibility')}
          {/if}
        </span>
        <button class="goto-go" type="submit">{$t('editor.rename')}</button>
        <button class="goto-close" type="button" aria-label={$t('editor.closeLower')} onclick={() => closeRename()}>×</button>
      </form>
    </div>
  {/if}
</div>

<ContextMenu
  open={menuOpen}
  x={menuX}
  y={menuY}
  items={menuItems}
  anchor={menuAnchor}
  onClose={() => {
    menuOpen = false;
    menuAnchor = null;
  }}
/>

<style>
  .editor-wrap {
    height: 100%;
    position: relative;
    overflow: hidden;
    display: flex;
    flex-direction: column;
  }

  .editor-host {
    flex: 1;
    min-height: 0;
  }

  .editor-wrap :global(.cm-editor) {
    height: 100%;
  }

  .mobile-actions {
    display: none;
  }

  .mobile-action {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    width: 2rem;
    height: 2rem;
    padding: 0;
    border: 0;
    border-radius: 6px;
    background: transparent;
    color: var(--fg);
    cursor: pointer;
  }

  .mobile-action.more {
    margin-left: auto;
  }

  .mobile-action:hover:not(:disabled),
  .mobile-action:focus-visible {
    background: var(--bg-hover);
  }

  .mobile-action:disabled {
    opacity: 0.4;
    cursor: default;
  }

  @media (max-width: 960px) {
    .mobile-actions {
      display: flex;
      flex-shrink: 0;
      align-items: center;
      gap: 0.15rem;
      padding: 0.15rem 0.35rem;
      border-bottom: 1px solid var(--border);
      background: var(--bg-elevated);
    }
  }

  .goto-line {
    position: absolute;
    z-index: 30;
    top: 0.75rem;
    inset-inline: 0;
    width: fit-content;
    margin-inline: auto;
    display: flex;
    align-items: center;
    gap: 0.5rem;
    max-width: calc(100% - 1.5rem);
    padding: 0.4rem 0.45rem 0.4rem 0.7rem;
    border: 1px solid var(--border);
    border-radius: 8px;
    background: var(--bg-elevated);
    color: var(--fg);
    box-shadow: var(--shadow);
    font-size: 0.8rem;
  }

  @media (max-width: 960px) {
    .goto-line {
      top: 2.75rem;
    }
  }

  .goto-line form {
    display: flex;
    align-items: center;
    gap: 0.5rem;
    min-width: 0;
  }

  .goto-line label {
    display: flex;
    align-items: center;
    gap: 0.4rem;
    white-space: nowrap;
  }

  .goto-line input {
    width: 8.5rem;
    border: 1px solid var(--border);
    border-radius: 6px;
    background: var(--bg);
    color: var(--fg);
    font: inherit;
    font-family: var(--editor-font, var(--font-mono));
    padding: 0.2rem 0.45rem;
  }

  .rename-line input {
    width: 12rem;
  }

  .rename-scope {
    max-width: 12rem;
    border: 1px solid var(--border);
    border-radius: 6px;
    background: var(--bg);
    color: var(--fg);
    font: inherit;
    padding: 0.2rem 0.35rem;
  }

  .rename-scope:focus {
    outline: 2px solid color-mix(in srgb, var(--accent) 55%, transparent);
    border-color: var(--accent);
  }

  .goto-line input:focus {
    outline: 2px solid color-mix(in srgb, var(--accent) 55%, transparent);
    border-color: var(--accent);
  }

  .goto-line input[aria-invalid='true'] {
    border-color: var(--danger);
  }

  .goto-hint {
    color: var(--fg-muted);
    white-space: nowrap;
  }

  .goto-hint.invalid {
    color: var(--danger);
  }

  .goto-go,
  .goto-close {
    border: 0;
    border-radius: 6px;
    font: inherit;
    cursor: pointer;
  }

  .goto-go {
    background: var(--accent);
    color: var(--btn-fg);
    padding: 0.22rem 0.55rem;
  }

  .goto-close {
    background: transparent;
    color: var(--fg-muted);
    padding: 0.1rem 0.35rem;
    font-size: 1rem;
    line-height: 1;
  }

  .ai-complete-badge {
    /* overlay in the editor corner */
    position: absolute;
    z-index: 30;
    top: 0.5rem;
    right: 0.75rem;
    display: flex;
    align-items: center;
    gap: 0.35rem;
    max-width: calc(100% - 1.5rem);
    padding: 0.25rem 0.3rem 0.25rem 0.6rem;
    border: 1px solid var(--border);
    border-radius: 8px;
    background: var(--bg-elevated);
    color: var(--fg);
    box-shadow: var(--shadow);
    font-size: 0.75rem;
    line-height: 1.2;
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

  .empty {
    position: absolute;
    inset: 0;
    display: grid;
    place-items: center;
    color: var(--fg-muted);
    font-size: 0.95rem;
  }
</style>
