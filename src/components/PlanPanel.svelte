<script lang="ts" module>
  import { EditorView as PlanEditorView } from '@codemirror/view';

  /** Стабильная тема: один StyleModule на все монтирования исходника плана. */
  const planSourceTheme = PlanEditorView.theme({
    '&': {
      height: '100%',
      background: 'transparent',
      display: 'flex',
      flexDirection: 'column',
    },
    '.cm-scroller': {
      flex: '1 1 auto',
      minHeight: '0',
      overflow: 'auto',
      fontFamily: 'var(--editor-font, var(--font-mono))',
      fontSize: 'var(--editor-font-size, 13.5px)',
      lineHeight: 'var(--editor-line-height, 21px)',
    },
    '&.cm-focused': { outline: 'none' },
  });
</script>

<script lang="ts">
  import { markdown } from '@codemirror/lang-markdown';
  import { defaultKeymap, history, historyKeymap } from '@codemirror/commands';
  import { Compartment, EditorState } from '@codemirror/state';
  import { drawSelection, EditorView, keymap, lineNumbers } from '@codemirror/view';
  import { layoutIndependentKeymap } from '../lib/editor/layout-independent-keymap';
  import { untrack } from 'svelte';
  import {
    cancelPlan,
    replacePlanMarkdown,
    togglePlanTask,
    isPlanFullyCompleted,
  } from '../lib/stores/plan';
  import { planMarkdownForView } from '../lib/agent/plan-checklist';
  import { models, ui } from '../lib/stores/app';
  import { MODEL_REQUEST_PRESET_OPTIONS } from '../lib/llm/model-request';
  import { chatSessions, sessionRuns, writeSessionModel } from '../lib/stores/chat-sessions';
  import { stopSession, runPlanExecution, continuePlanExecution } from '../lib/agent/loop';
  import { renderMarkdown } from '../lib/markdown';
  import { reuseRenderedHtml } from '../lib/markdown-cache';
  import { enhanceExistingFilePaths } from '../lib/chat/file-citations';
  import { renderMermaidIn } from '../lib/plan/mermaid';
  import { isLightEditorTheme, normalizeEditorTheme, themeExtension } from '../lib/editor/themes';
  import { openFileAtLine } from '../lib/editor/reveal';
  import { getWorkspace } from '../lib/fs/store';
  import ModelRequestSettings from './ModelRequestSettings.svelte';
  import MermaidZoomOverlay from './MermaidZoomOverlay.svelte';
  import { appendMention } from '../lib/stores/composer';
  import { planChatMention, planLinesMention, planWholeMention } from '../lib/plan/mention';
  import ContextMenu, { type MenuItem } from './ContextMenu.svelte';
  import { Check, Copy, Eye, Send } from 'lucide-svelte';
  import { reportToastError, type ToastHandler } from '../lib/toast';
  import { t } from '../lib/i18n';

  let {
    sessionId,
    onConfirm,
    onOpenFile,
    onToast,
  }: {
    sessionId: string;
    onConfirm: (msg: string) => Promise<boolean>;
    onOpenFile: (path: string) => void;
    onToast: ToastHandler;
  } = $props();

  const session = $derived($chatSessions.find((item) => item.id === sessionId) ?? null);
  const plan = $derived(session?.plan ?? null);
  const sessionModelId = $derived(session?.modelId ?? null);
  const sessionRequest = $derived(session?.request ?? null);
  const tasks = $derived(plan?.tasks ?? []);
  let overviewEl: HTMLDivElement | undefined = $state();
  let sourceHost = $state<HTMLDivElement | null>(null);
  let sourceMode = $state(false);
  /** Хост редактора остаётся в DOM после первого включения исходника. */
  let sourceMounted = $state(false);
  // Превью не пересобирается, пока открыт исходник: derived в этой ветке не читает markdown.
  let previewHtml = '';
  let previewMarkdown: string | null = null;
  function previewHtmlFor(markdown: string): string {
    if (markdown === previewMarkdown) return previewHtml;
    previewMarkdown = markdown;
    previewHtml = markdown.trim() ? renderMarkdown(planMarkdownForView(markdown)) : '';
    return previewHtml;
  }
  const nextPlanHtml = $derived(sourceMode ? previewHtml : previewHtmlFor(plan?.markdown ?? ''));
  let paintedPlanHtml = $state('');
  const planHtml = $derived(reuseRenderedHtml(paintedPlanHtml, nextPlanHtml));
  $effect.pre(() => {
    paintedPlanHtml = planHtml;
  });
  let menuOpen = $state(false);
  let menuX = $state(0);
  let menuY = $state(0);
  let pickedText = '';
  let pickedFrom = 0;
  let pickedTo = 0;
  let pickedSource = false;
  const editorBox: {
    view: EditorView | null;
    editable: Compartment | null;
    theme: Compartment | null;
    locked: boolean;
    sessionId: string;
    appliedLock: boolean | null;
    appliedTheme: string | null;
    appliedDoc: string | null;
    setApplying: (value: boolean) => void;
  } = {
    view: null,
    editable: null,
    theme: null,
    locked: false,
    sessionId: '',
    appliedLock: null,
    appliedTheme: null,
    appliedDoc: null,
    setApplying: () => {},
  };
  const lightTheme = $derived(isLightEditorTheme(normalizeEditorTheme($ui.editorTheme)));

  const tokKeyword = $derived(lightTheme ? '#cf222e' : '#ff7b72');
  const tokString = $derived(lightTheme ? '#0a3069' : '#a5d6ff');
  const tokComment = $derived(lightTheme ? '#6e7781' : '#8b949e');
  const tokNumber = $derived(lightTheme ? '#0550ae' : '#79c0ff');
  const tokFunction = $derived(lightTheme ? '#8250df' : '#d2a8ff');
  const tokType = $derived(lightTheme ? '#953800' : '#ffa657');
  const tokTag = $derived(lightTheme ? '#116329' : '#7ee787');

  $effect(() => {
    if (!overviewEl) return;
    void planHtml;
    const handle = renderMermaidIn(overviewEl, !lightTheme);
    return () => handle.cancel();
  });

  function flashCopyButton(btn: HTMLButtonElement, label: string) {
    const prev = btn.textContent;
    btn.textContent = label;
    btn.disabled = true;
    window.setTimeout(() => {
      btn.textContent = prev;
      btn.disabled = false;
    }, 1200);
  }

  async function copyCodeBlock(btn: HTMLButtonElement) {
    const block = btn.closest('.md-code');
    const code = block?.querySelector('pre > code')?.textContent ?? '';
    try {
      await navigator.clipboard.writeText(code);
      flashCopyButton(btn, $t('chat.plan.copied'));
    } catch {
      flashCopyButton(btn, $t('chat.role.error'));
    }
  }

  $effect(() => {
    const host = overviewEl;
    if (!host) return;
    void planHtml;
    const open = onOpenFile;
    const onClick = (e: MouseEvent) => {
      const el = (e.target as HTMLElement | null)?.closest?.('.file-cite');
      if (!(el instanceof HTMLElement)) return;
      const path = el.dataset.path;
      if (!path) return;
      e.preventDefault();
      const start = Number(el.dataset.start);
      const end = Number(el.dataset.end);
      openFileAtLine(
        path,
        open,
        Number.isFinite(start) ? start : undefined,
        Number.isFinite(end) ? end : undefined,
      );
    };
    host.addEventListener('click', onClick);
    const disposePaths = enhanceExistingFilePaths(host, async (path) => {
      const fs = getWorkspace();
      if (!fs) return false;
      try {
        return await fs.exists(path);
      } catch {
        return false;
      }
    });
    return () => {
      host.removeEventListener('click', onClick);
      disposePaths();
    };
  });
  const executing = $derived(plan?.status === 'executing');
  const agentBusy = $derived(($sessionRuns[sessionId]?.status ?? 'idle') !== 'idle');
  const paused = $derived(executing && !agentBusy);
  const sourceLocked = $derived(plan?.status === 'drafting' || (executing && agentBusy));
  const isCompleted = $derived(isPlanFullyCompleted(plan));
  const canExecute = $derived(
    !!plan && plan.status === 'ready' && tasks.some((t) => !t.completed) && !executing,
  );
  const canCopy = $derived(!!plan?.markdown.trim());

  $effect(() => {
    const host = overviewEl;
    if (!host) return;
    void planHtml;
    const boxes = [...host.querySelectorAll<HTMLInputElement>('input[type="checkbox"]')].filter(
      (box) => !box.closest('pre, code'),
    );
    const locked = executing || isCompleted;
    boxes.forEach((box, index) => {
      const task = tasks[index];
      box.disabled = locked || !task;
      box.indeterminate = task?.progress === 'in_progress';
      if (task) box.dataset.taskId = task.id;
      else delete box.dataset.taskId;
    });
    const onChange = (event: Event) => {
      const box = event.target;
      if (!(box instanceof HTMLInputElement) || box.type !== 'checkbox') return;
      const id = box.dataset.taskId;
      if (!id || box.disabled) return;
      togglePlanTask(id, sessionId);
    };
    const onClick = (event: MouseEvent) => {
      const target = event.target;
      if (!(target instanceof Element)) return;
      const copyBtn = target.closest<HTMLButtonElement>('[data-md-code-copy]');
      if (!copyBtn || !host.contains(copyBtn)) return;
      event.preventDefault();
      void copyCodeBlock(copyBtn);
    };
    host.addEventListener('change', onChange);
    host.addEventListener('click', onClick);
    return () => {
      host.removeEventListener('change', onChange);
      host.removeEventListener('click', onClick);
    };
  });

  const presetMark = $derived(
    MODEL_REQUEST_PRESET_OPTIONS.find((opt) => opt.id === sessionRequest?.preset) ??
      MODEL_REQUEST_PRESET_OPTIONS[1],
  );

  async function copyPlan() {
    if (!plan?.markdown.trim()) {
      onToast($t('chat.plan.emptyToast'));
      return;
    }
    try {
      await navigator.clipboard.writeText(plan.markdown);
      onToast($t('chat.plan.copiedToast'));
    } catch (e) {
      reportToastError(onToast, e);
    }
  }

  async function onCancel() {
    if (executing) {
      const ok = await onConfirm($t('chat.plan.cancelConfirm'));
      if (!ok) return;
      stopSession(sessionId);
    }
    cancelPlan(sessionId);
  }

  async function onExecute() {
    if (!plan || !canExecute) return;
    try {
      await runPlanExecution(plan.markdown, {
        confirmDangerous: onConfirm,
        openFile: onOpenFile,
        onError: onToast,
      }, sessionId);
    } catch {
      /* errors via hooks */
    }
  }

  function lineRangeFromSelection(state: EditorState, from: number, to: number) {
    let startLine = state.doc.lineAt(from).number;
    let endLine = state.doc.lineAt(Math.max(from, to - (to > from ? 1 : 0))).number;
    if (endLine < startLine) endLine = startLine;
    return { startLine, endLine };
  }

  function selectionInside(root: HTMLElement | undefined): string {
    const sel = window.getSelection();
    if (!sel || sel.isCollapsed || !root || sel.rangeCount === 0) return '';
    const range = sel.getRangeAt(0);
    if (!root.contains(range.commonAncestorContainer)) return '';
    return sel.toString();
  }

  function onBodyContextMenu(event: MouseEvent) {
    event.preventDefault();
    event.stopPropagation();
    const view = editorBox.view;
    if (sourceMode && view) {
      const sel = view.state.selection.main;
      pickedSource = true;
      pickedFrom = sel.from;
      pickedTo = sel.to;
      pickedText = '';
    } else {
      pickedSource = false;
      pickedText = selectionInside(overviewEl);
    }
    menuX = event.clientX;
    menuY = event.clientY;
    menuOpen = true;
  }

  function addToChat() {
    menuOpen = false;
    const markdown = plan?.markdown ?? '';
    if (!markdown.trim()) return;
    if (pickedSource && editorBox.view && pickedFrom !== pickedTo) {
      const { startLine, endLine } = lineRangeFromSelection(editorBox.view.state, pickedFrom, pickedTo);
      appendMention(planLinesMention(startLine, endLine));
      return;
    }
    if (!pickedSource && pickedText.trim()) {
      appendMention(planChatMention(markdown, pickedText));
      return;
    }
    appendMention(planWholeMention());
  }

  const menuItems = $derived.by((): MenuItem[] => [
    {
      id: 'add-chat',
      label: $t('chat.plan.addToChat'),
      icon: Send,
      disabled: !plan?.markdown.trim(),
      onclick: addToChat,
    },
  ]);

  $effect(() => {
    editorBox.sessionId = sessionId;
    editorBox.locked = sourceLocked;
  });

  function toggleSource() {
    sourceMode = !sourceMode;
    if (sourceMode) sourceMounted = true;
  }

  // Исходник собирается в простое, чтобы первый клик только переключил видимость.
  $effect(() => {
    if (sourceMounted) return;
    const markdown = plan?.markdown ?? '';
    if (!markdown.trim() || plan?.status === 'drafting') return;
    const win = window;
    if (typeof win.requestIdleCallback === 'function') {
      const id = win.requestIdleCallback(() => {
        sourceMounted = true;
      });
      return () => win.cancelIdleCallback(id);
    }
    const id = win.setTimeout(() => {
      sourceMounted = true;
    }, 0);
    return () => win.clearTimeout(id);
  });

  // Редактор создаётся один раз. Выключение исходника его не уничтожает.
  $effect(() => {
    if (!sourceMounted) return;
    const parent = sourceHost;
    if (!parent) return;
    const editableComp = new Compartment();
    const themeComp = new Compartment();
    editorBox.editable = editableComp;
    editorBox.theme = themeComp;
    let applying = false;
    editorBox.setApplying = (value) => {
      applying = value;
    };
    const locked = untrack(() => sourceLocked);
    const themeId = untrack(() => normalizeEditorTheme($ui.editorTheme));
    const doc = untrack(() => plan?.markdown ?? '');
    editorBox.appliedLock = locked;
    editorBox.appliedTheme = themeId;
    editorBox.appliedDoc = doc;
    const view = new EditorView({
      parent,
      state: EditorState.create({
        doc,
        extensions: [
          lineNumbers(),
          drawSelection(),
          history(),
          layoutIndependentKeymap(),
          keymap.of([...defaultKeymap, ...historyKeymap]),
          markdown(),
          editableComp.of(EditorView.editable.of(!locked)),
          themeComp.of(themeExtension(themeId)),
          planSourceTheme,
          EditorView.updateListener.of((update) => {
            if (!update.docChanged || applying || editorBox.locked) return;
            const next = update.state.doc.toString();
            editorBox.appliedDoc = next;
            replacePlanMarkdown(next, editorBox.sessionId);
          }),
        ],
      }),
    });
    editorBox.view = view;
    return () => {
      editorBox.view = null;
      editorBox.editable = null;
      editorBox.theme = null;
      editorBox.appliedLock = null;
      editorBox.appliedTheme = null;
      editorBox.appliedDoc = null;
      view.destroy();
    };
  });

  $effect(() => {
    if (sourceMode) return;
    untrack(() => editorBox.view?.contentDOM.blur());
  });

  $effect(() => {
    if (!sourceMode) return;
    const parent = sourceHost;
    const view = editorBox.view;
    if (!parent || !view || !editorBox.editable || !editorBox.theme) return;
    const md = plan?.markdown ?? '';
    const locked = sourceLocked;
    const themeId = normalizeEditorTheme($ui.editorTheme);
    editorBox.locked = locked;
    const effects = [];
    if (editorBox.appliedLock !== locked) {
      effects.push(editorBox.editable.reconfigure(EditorView.editable.of(!locked)));
      editorBox.appliedLock = locked;
    }
    if (editorBox.appliedTheme !== themeId) {
      effects.push(editorBox.theme.reconfigure(themeExtension(themeId)));
      editorBox.appliedTheme = themeId;
    }
    if (effects.length) view.dispatch({ effects });
    if (editorBox.appliedDoc !== md) {
      editorBox.setApplying(true);
      view.dispatch({ changes: { from: 0, to: view.state.doc.length, insert: md } });
      editorBox.appliedDoc = md;
      editorBox.setApplying(false);
    }
  });

  async function onContinue() {
    if (!plan || !paused) return;
    try {
      await continuePlanExecution({
        confirmDangerous: onConfirm,
        openFile: onOpenFile,
        onError: onToast,
      }, sessionId);
    } catch {
      /* errors via hooks */
    }
  }
</script>

{#if !plan}
  <div class="empty">{$t('chat.plan.none')}</div>
{:else}
  <div class="plan-panel">
    <MermaidZoomOverlay root={overviewEl} />
    <header class="toolbar">
      <div class="request-tools">
        <span class="preset-mark" title={presetMark.title} aria-label={presetMark.title}
          >{presetMark.icon}</span
        >
        <ModelRequestSettings placement="bottom-start" {sessionId} />
      </div>
      <select
        class="model-select"
        aria-label={$t('chat.model.label')}
        value={sessionModelId ?? ''}
        disabled={executing}
        onchange={(e) => {
          const v = (e.currentTarget as HTMLSelectElement).value;
          writeSessionModel(sessionId, v || null);
        }}
      >
        <option value="">{$t('chat.model.none')}</option>
        {#each $models as m (m.id)}
          <option value={m.id}>{m.name}</option>
        {/each}
      </select>
      <div class="actions">
        <button
          class="icon"
          class:on={sourceMode}
          type="button"
          title={sourceMode ? $t('chat.plan.preview') : $t('chat.plan.source')}
          aria-label={sourceMode ? $t('chat.plan.preview') : $t('chat.plan.source')}
          aria-pressed={sourceMode}
          onclick={toggleSource}
        >
          <Eye size={14} />
        </button>
        <button
          class="icon"
          type="button"
          title={$t('chat.plan.copy')}
          disabled={!canCopy}
          onclick={() => void copyPlan()}
        >
          <Copy size={14} />
        </button>
        {#if !isCompleted && paused}
          <button class="btn btn-sm" type="button" onclick={() => void onContinue()}>
            {$t('chat.plan.continue')}
          </button>
        {:else if !isCompleted}
          <button
            class="btn btn-sm"
            type="button"
            disabled={!canExecute}
            onclick={() => void onExecute()}
          >
            {$t('chat.plan.execute')}
          </button>
        {/if}
        <button
          class="btn btn-sm"
          class:btn-ghost={!isCompleted}
          class:btn-done={isCompleted}
          type="button"
          onclick={() => void onCancel()}
        >
          {#if isCompleted}
            <Check size={14} />
            {$t('chat.plan.done')}
          {:else}
            {$t('chat.plan.cancel')}
          {/if}
        </button>
      </div>
    </header>

    {#if executing && agentBusy}
      <div class="exec-banner" role="status">{$t('chat.plan.executing')}</div>
    {:else if paused}
      <div class="exec-banner paused" role="status">{$t('chat.plan.paused')}</div>
    {/if}

    <div class="body" role="region" aria-label={$t('chat.plan.text')} oncontextmenu={onBodyContextMenu}>
      <!-- Не display:none: иначе сбрасывается прокрутка и сносится mermaid. -->
      <div class="layer" class:off={sourceMode} aria-hidden={sourceMode} inert={sourceMode}>
        {#if plan.status === 'drafting' && !plan.markdown.trim()}
          <p class="hint">{$t('chat.plan.drafting')}</p>
        {:else if !plan.markdown.trim()}
          <p class="hint">{$t('chat.plan.noText')}</p>
        {:else}
          <div
            class="plan-overview markdown-body"
            bind:this={overviewEl}
            style:--tok-keyword={tokKeyword}
            style:--tok-string={tokString}
            style:--tok-comment={tokComment}
            style:--tok-number={tokNumber}
            style:--tok-function={tokFunction}
            style:--tok-type={tokType}
            style:--tok-tag={tokTag}
          >{@html planHtml}</div>
        {/if}
      </div>
      {#if sourceMounted}
        <div
          class="layer source-layer"
          class:off={!sourceMode}
          aria-hidden={!sourceMode}
          inert={!sourceMode}
          bind:this={sourceHost}
        ></div>
      {/if}
    </div>
    <ContextMenu open={menuOpen} x={menuX} y={menuY} items={menuItems} onClose={() => (menuOpen = false)} />
  </div>
{/if}

<style>
  .empty {
    display: grid;
    place-items: center;
    height: 100%;
    color: var(--fg-muted);
    font-size: 0.95rem;
  }

  .plan-panel {
    position: relative;
    height: 100%;
    min-height: 0;
    display: flex;
    flex-direction: column;
  }

  .toolbar {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 0.5rem;
    padding: 0.55rem 0.75rem;
    border-bottom: 1px solid var(--border);
    background: var(--bg-elevated);
  }

  .request-tools {
    display: inline-flex;
    align-items: center;
    gap: 0.25rem;
    min-width: 0;
  }

  .preset-mark {
    flex-shrink: 0;
    font-size: 0.95rem;
    line-height: 1;
  }

  .model-select {
    min-width: 10rem;
    max-width: 16rem;
    background-color: var(--bg);
    background-image: var(--select-chevron);
    background-repeat: no-repeat;
    background-position: right 0.45rem center;
    background-size: 14px 14px;
    color: var(--fg);
    border: 1px solid var(--border);
    border-radius: 8px;
    padding: 0.35rem 1.6rem 0.35rem 0.5rem;
    font-size: 0.8rem;
  }

  .actions {
    display: flex;
    gap: 0.35rem;
    margin-left: auto;
    align-items: center;
  }

  .icon {
    border: 0;
    background: transparent;
    color: var(--fg-muted);
    display: inline-flex;
    padding: 0.2rem;
    cursor: pointer;
  }

  .icon:disabled {
    opacity: 0.4;
    cursor: not-allowed;
  }

  .icon:not(:disabled):hover {
    color: var(--fg);
  }

  .icon.on {
    color: var(--accent);
  }

  .btn-done {
    display: inline-flex;
    align-items: center;
    gap: 0.35rem;
    color: var(--success);
    border-color: color-mix(in srgb, var(--success) 35%, var(--border));
    background: color-mix(in srgb, var(--success) 10%, var(--bg));
  }

  .btn-done:hover {
    background: color-mix(in srgb, var(--success) 16%, var(--bg));
  }

  .body {
    position: relative;
    flex: 1;
    min-height: 0;
    overflow: hidden;
    background: var(--bg);
  }

  .layer {
    position: absolute;
    inset: 0;
    overflow: auto;
    contain: strict;
  }

  .layer:not(.off) {
    z-index: 1;
  }

  .layer.off {
    visibility: hidden;
    pointer-events: none;
  }

  .source-layer {
    display: flex;
    flex-direction: column;
    overflow: hidden;
  }

  .source-layer :global(.cm-editor) {
    flex: 1;
    min-height: 0;
    height: 100%;
  }

  .source-layer :global(.cm-scroller) {
    flex: 1;
    min-height: 0;
    overflow: auto;
  }

  .plan-overview {
    user-select: text;
    -webkit-user-select: text;
    width: 100%;
    max-width: 64rem;
    margin: 0 auto;
    padding: 1rem clamp(1rem, 3vw, 2rem) 0;
    box-sizing: border-box;
    color: var(--fg);
    font-family: var(--editor-font, var(--font-mono));
    font-size: var(--editor-font-size, 13.5px);
    line-height: 1.55;
  }

  .plan-overview :global(h1),
  .plan-overview :global(h2),
  .plan-overview :global(h3),
  .plan-overview :global(h4) {
    margin: 0 0 0.55rem;
    font-size: 1.1em;
    line-height: 1.35;
    font-weight: 650;
    color: var(--fg);
  }

  .plan-overview :global(p),
  .plan-overview :global(ul),
  .plan-overview :global(ol) {
    margin: 0 0 0.75rem;
  }

  .plan-overview :global(pre),
  .plan-overview :global(code) {
    font-family: var(--editor-font, var(--font-mono));
  }

  .plan-overview :global(pre) {
    margin: 0 0 0.85rem;
    padding: 0.75rem;
    overflow: auto;
    border: 1px solid var(--border);
    border-radius: 8px;
    background: color-mix(in srgb, var(--fg) 4%, var(--bg));
  }

  .plan-overview :global(li > input[type='checkbox']) {
    margin-right: 0.4rem;
    accent-color: var(--accent);
  }

  .plan-overview :global(pre code span.tok-keyword) {
    color: var(--tok-keyword);
  }

  .plan-overview :global(pre code span.tok-string),
  .plan-overview :global(pre code span.tok-string2) {
    color: var(--tok-string);
  }

  .plan-overview :global(pre code span.tok-comment) {
    color: var(--tok-comment);
    font-style: italic;
  }

  .plan-overview :global(pre code span.tok-number) {
    color: var(--tok-number);
  }

  .plan-overview :global(pre code span.tok-typeName),
  .plan-overview :global(pre code span.tok-className) {
    color: var(--tok-type);
  }

  .plan-overview :global(pre code span.tok-function) {
    color: var(--tok-function);
  }

  .plan-overview :global(pre code span.tok-tag) {
    color: var(--tok-tag);
  }

  .plan-overview :global(.md-code) {
    position: relative;
    margin-bottom: 0.85rem;
  }

  .plan-overview :global(.md-code-copy) {
    position: absolute;
    top: 0.45rem;
    right: 0.45rem;
    z-index: 1;
    padding: 0.15rem 0.45rem;
    border: 1px solid var(--border);
    border-radius: 6px;
    background: var(--bg);
    color: var(--fg);
    font-size: 0.75rem;
    opacity: 0;
  }

  .plan-overview :global(.md-code:hover .md-code-copy),
  .plan-overview :global(.md-code:focus-within .md-code-copy) {
    opacity: 1;
  }

  .plan-overview :global(.md-code > pre) {
    margin-bottom: 0;
  }

  .plan-overview :global(.md-mermaid) {
    margin-bottom: 0.85rem;
  }

  .plan-overview :global(pre.mermaid) {
    margin-bottom: 0;
    background: transparent;
  }

  .plan-overview :global(pre.mermaid svg) {
    display: block;
    max-width: 100%;
    height: auto;
  }

  .plan-overview :global(:not(pre) > code) {
    font-family: var(--editor-font, var(--font-mono));
    font-size: 0.85em;
    padding: 0.1rem 0.35rem;
    border-radius: 4px;
    background: var(--bg-elevated);
    border: 1px solid var(--border);
  }

  .body :global(button.file-cite) {
    display: inline-flex;
    align-items: center;
    max-width: 100%;
    vertical-align: baseline;
    margin: 0 0.1rem;
    padding: 0.05rem 0.4rem;
    border-radius: 6px;
    border: 1px solid var(--border);
    background: var(--accent-muted);
    color: var(--fg);
    font-family: var(--font-mono);
    font-size: 0.75rem;
    line-height: 1.4;
    cursor: pointer;
    user-select: none;
    white-space: nowrap;
  }

  .body :global(button.file-cite:hover) {
    border-color: var(--accent);
  }

  .hint {
    margin: 0;
    padding: 1rem clamp(1rem, 3vw, 2rem) 0;
    color: var(--fg-muted);
    font-size: 0.875rem;
  }

  .exec-banner {
    padding: 0.45rem 0.75rem;
    border-bottom: 1px solid var(--border);
    background: var(--accent-muted);
    color: var(--fg);
    font-size: 0.8rem;
    text-align: center;
  }

  .exec-banner.paused {
    background: color-mix(in srgb, var(--warning) 14%, var(--bg));
    color: var(--warning);
  }
</style>
