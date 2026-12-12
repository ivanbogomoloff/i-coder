<script lang="ts">
  import { Send, Square } from 'lucide-svelte';
  import { onMount } from 'svelte';
  import { get } from 'svelte/store';
  import { retryAfterError, runAgent, stopSession } from '../lib/agent/loop';
  import { openBrowserTab } from '../lib/browser/tab';
  import { isDesktop } from '../lib/platform/detect';
  import { t } from '../lib/i18n';
  import { emitToast } from '../lib/toast';
  import {
    discardReviewCard,
    ensureReviewSession,
    reviewAnchorLabel,
    reviewFocus,
    reviewState,
    setReviewCardHeight,
    setReviewCardRequest,
    setReviewCardText,
  } from '../lib/git/review-threads';
  import { activeModelId, chatMode, models } from '../lib/stores/app';
  import {
    chatSessions,
    readSessionMode,
    readSessionModel,
    sessionRuns,
    writeSessionMode,
    writeSessionModel,
  } from '../lib/stores/chat-sessions';
  import { terminalApprovals } from '../lib/terminal/approvals';
  import type { ChatMode } from '../lib/types';
  import ChatTranscript from './ChatTranscript.svelte';
  import ModelRequestSettings from './ModelRequestSettings.svelte';
  import PillSelect from './PillSelect.svelte';
  import TerminalApprovalCard from './TerminalApprovalCard.svelte';

  let { itemId }: { itemId: string } = $props();

  let root = $state<HTMLDivElement | null>(null);
  let input = $state<HTMLDivElement | null>(null);
  let text = $state('');
  let mode = $state<ChatMode>(get(chatMode));
  let modelId = $state<string | null>(get(activeModelId));
  let localError = $state('');
  let confirmText = $state<string | null>(null);
  let confirmResolve: ((ok: boolean) => void) | null = null;

  const card = $derived($reviewState.cards.find((item) => item.id === itemId) ?? null);
  const session = $derived(
    card?.sessionId ? ($chatSessions.find((item) => item.id === card.sessionId) ?? null) : null,
  );
  const run = $derived(
    card?.sessionId
      ? ($sessionRuns[card.sessionId] ?? { status: 'idle' as const, streaming: '', phase: null, toolLine: null })
      : { status: 'idle' as const, streaming: '', phase: null, toolLine: null },
  );
  const busy = $derived(run.status !== 'idle');
  const anchorLabel = $derived(card ? reviewAnchorLabel(card.path, card.line, card.endLine) : '');
  const approvals = $derived(
    card?.sessionId ? $terminalApprovals.filter((item) => item.chatSessionId === card.sessionId) : [],
  );
  const modeOptions = $derived([
    ...(isDesktop() ? [{ id: 'general' as const, label: $t('chat.mode.agent') }] : []),
    { id: 'agent' as const, label: isDesktop() ? $t('chat.mode.agentCode') : $t('chat.mode.agent') },
    ...(isDesktop()
      ? [
          { id: 'terminal' as const, label: $t('chat.mode.agentTerminal') },
          { id: 'browser' as const, label: $t('chat.mode.agentBrowser') },
        ]
      : []),
    { id: 'plan' as const, label: $t('chat.mode.plan') },
    { id: 'ask' as const, label: $t('chat.mode.ask') },
  ]);

  onMount(() => {
    const current = get(reviewState).cards.find((item) => item.id === itemId);
    text = current?.text ?? '';
    if (input) input.textContent = text;
    if (current?.sessionId) {
      mode = readSessionMode(current.sessionId);
      modelId = readSessionModel(current.sessionId);
    }
  });

  $effect(() => {
    const focus = $reviewFocus;
    const field = input;
    if (!focus || focus.id !== itemId || !field) return;
    field.focus({ preventScroll: true });
    field.scrollIntoView({ block: 'nearest', inline: 'nearest' });
  });

  $effect(() => {
    const el = root;
    const id = itemId;
    if (!el) return;
    const publish = () => {
      const host = el.closest('.cm-review-host');
      const box = host instanceof HTMLElement ? host : el;
      setReviewCardHeight(id, box.offsetHeight);
    };
    publish();
    const observer = new ResizeObserver(publish);
    observer.observe(el);
    return () => {
      observer.disconnect();
      setReviewCardHeight(id, 0);
    };
  });

  function confirmDangerous(message: string): Promise<boolean> {
    confirmText = message;
    return new Promise((resolve) => {
      confirmResolve = resolve;
    });
  }

  function answerConfirm(ok: boolean) {
    confirmText = null;
    const resolve = confirmResolve;
    confirmResolve = null;
    resolve?.(ok);
  }

  function selectMode(id: string) {
    if (
      id !== 'agent' &&
      id !== 'plan' &&
      id !== 'ask' &&
      id !== 'general' &&
      id !== 'terminal' &&
      id !== 'browser'
    ) {
      return;
    }
    if ((id === 'general' || id === 'terminal' || id === 'browser') && !isDesktop()) return;
    mode = id;
    const sessionId = card?.sessionId;
    if (sessionId) writeSessionMode(sessionId, id);
    if (id === 'browser' && sessionId) ensureBrowser(sessionId);
  }

  function selectModel(id: string) {
    modelId = id || null;
    const sessionId = card?.sessionId;
    if (sessionId) writeSessionModel(sessionId, modelId);
  }

  function ensureBrowser(sessionId: string) {
    openBrowserTab(sessionId);
    if (!isDesktop()) return;
    void import('@tauri-apps/api/core').then(({ invoke }) => {
      void invoke('browser_ensure_session', { session: sessionId }).catch(() => {});
    });
  }

  function syncText() {
    text = (input?.innerText ?? '').replace(/\n$/, '');
    setReviewCardText(itemId, text);
  }

  function onPaste(event: ClipboardEvent) {
    event.preventDefault();
    const value = event.clipboardData?.getData('text/plain') ?? '';
    const selection = window.getSelection();
    if (!selection?.rangeCount) return;
    selection.deleteFromDocument();
    const node = document.createTextNode(value);
    selection.getRangeAt(0).insertNode(node);
    selection.collapse(node, node.length);
    syncText();
  }

  function onKeydown(event: KeyboardEvent) {
    if (event.key !== 'Enter' || event.shiftKey) return;
    event.preventDefault();
    void send();
  }

  async function retry(errorId: string) {
    const sessionId = card?.sessionId;
    if (!sessionId || busy) return;
    await retryAfterError(
      errorId,
      {
        confirmDangerous,
        openFile: () => {},
        onError: (message) => {
          localError = message;
        },
      },
      sessionId,
    );
  }

  async function send() {
    const value = text.trim();
    if (!value || busy || !card) return;
    localError = '';
    const sessionId = ensureReviewSession(itemId);
    if (!sessionId) return;
    writeSessionMode(sessionId, mode);
    writeSessionModel(sessionId, modelId);
    if (mode === 'browser') ensureBrowser(sessionId);
    text = '';
    if (input) input.textContent = '';
    setReviewCardText(itemId, '');
    await runAgent(
      value,
      {
        confirmDangerous,
        openFile: () => {},
        onError: (message) => {
          localError = message;
        },
      },
      [],
      undefined,
      sessionId,
    );
  }

  function stop() {
    const sessionId = card?.sessionId;
    if (sessionId) stopSession(sessionId);
  }

</script>

<div class="review-card" bind:this={root}>
  {#if card}
    <div class="review-head">
      <button type="button" class="btn btn-ghost btn-sm review-discard" onclick={() => discardReviewCard(itemId)}>
        {$t('shell.review.discard')}
      </button>
      <span class="review-anchor" title={card.path}>
        {anchorLabel}
        <span class="review-side">{card.side === 'old' ? $t('shell.review.sideOld') : $t('shell.review.sideNew')}</span>
      </span>
    </div>
    {#if session}
      <div class="review-log">
        <ChatTranscript
          messages={session.messages}
          streaming={run.streaming}
          busy={busy}
          mode={mode}
          phase={run.phase}
          toolLine={run.toolLine}
          interactive={false}
          onOpenFile={() => {}}
          onToast={emitToast}
          onRetry={(id) => void retry(id)}
        />
      </div>
    {/if}
    <div class="review-compose">
      {#each approvals as approval (approval.id)}
        <TerminalApprovalCard {approval} />
      {/each}
      {#if confirmText}
        <div class="review-confirm" role="alertdialog">
          <p>{confirmText}</p>
          <div class="review-confirm-actions">
            <button type="button" class="btn btn-ghost btn-sm" onclick={() => answerConfirm(false)}>{$t('shell.action.cancel')}</button>
            <button type="button" class="btn btn-sm" onclick={() => answerConfirm(true)}>{$t('shell.action.confirm')}</button>
          </div>
        </div>
      {/if}
      {#if localError}
        <div class="review-error">{localError}</div>
      {/if}
      <div
        bind:this={input}
        class="editor"
        contenteditable="true"
        role="textbox"
        tabindex="0"
        aria-multiline="true"
        spellcheck="false"
        aria-label={$t('shell.review.placeholder')}
        data-placeholder={$t('shell.review.placeholder')}
        data-privacy-hint={$t('chat.input.privacy')}
        oninput={syncText}
        onkeydown={onKeydown}
        onpaste={onPaste}
      ></div>
      <div class="send-row">
        <PillSelect ariaLabel={$t('chat.mode.label')} options={modeOptions} value={mode} menuStrategy="fixed" onSelect={selectMode} />
        <PillSelect
          ariaLabel={$t('chat.model.label')}
          menuStrategy="fixed"
          value={modelId ?? ''}
          options={[
            { id: '', label: $t('chat.model.none') },
            ...$models.map((item) => ({ id: item.id, label: item.name })),
          ]}
          onSelect={selectModel}
        />
        {#if card.sessionId}
          <ModelRequestSettings sessionId={card.sessionId} placement="top-start" strategy="fixed" />
        {:else}
          <ModelRequestSettings
            value={card.request}
            onChange={(next) => setReviewCardRequest(itemId, next)}
            placement="top-start"
            strategy="fixed"
          />
        {/if}
        {#if busy}
          <button class="btn btn-ghost btn-sm send-btn" type="button" onclick={stop} aria-label={$t('chat.send.stop')}>
            <Square size={14} />
          </button>
        {:else}
          <button
            class="btn btn-sm send-btn"
            type="button"
            onclick={() => void send()}
            disabled={!text.trim()}
            aria-label={$t('chat.send.submit')}
          >
            <Send size={14} />
          </button>
        {/if}
      </div>
    </div>
  {/if}
</div>

<style>
  .review-card {
    margin: 0.35rem 0.5rem 0.55rem;
    border: 1px solid var(--border);
    border-radius: 8px;
    background: var(--bg);
    color: var(--fg);
    overflow: hidden;
  }

  .review-head {
    display: flex;
    align-items: center;
    gap: 0.4rem;
    padding: 0.45rem 0.55rem;
  }

  .review-anchor {
    min-width: 0;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
    color: var(--fg-muted);
    font-family: var(--font-mono, ui-monospace, monospace);
    font-size: 0.72rem;
  }

  .review-side {
    margin-left: 0.35rem;
  }

  .review-discard {
    flex-shrink: 0;
  }

  .review-log {
    max-height: 22rem;
    overflow-x: hidden;
    overflow-y: auto;
    border-top: 1px solid var(--border);
    background: var(--bg);
  }

  .review-compose {
    border-top: 1px solid var(--border);
    padding: 0.65rem;
    display: flex;
    flex-direction: column;
    gap: 0.45rem;
  }

  .editor {
    width: 100%;
    min-height: 4.5rem;
    max-height: 9rem;
    overflow-y: auto;
    box-sizing: border-box;
    background: var(--bg);
    border: 1px solid var(--border);
    border-radius: 10px;
    padding: 0.6rem 0.7rem;
    outline: none;
    font-family: var(--chat-font, var(--font-sans, system-ui, sans-serif));
    font-size: var(--chat-font-size, 0.9rem);
    line-height: 1.45;
    white-space: pre-wrap;
    word-break: break-word;
  }

  .editor:focus {
    border-color: var(--accent);
  }

  .editor:empty::before {
    content: attr(data-placeholder);
    display: block;
    color: var(--fg-muted);
    pointer-events: none;
  }

  .editor:empty::after {
    content: attr(data-privacy-hint);
    display: block;
    margin-top: 0.35rem;
    font-size: 0.75rem;
    line-height: 1.35;
    color: color-mix(in srgb, var(--fg-muted) 75%, transparent);
    white-space: normal;
    pointer-events: none;
  }

  .send-row {
    display: flex;
    align-items: center;
    gap: 0.5rem;
  }

  .send-btn {
    margin-left: auto;
    gap: 0;
    padding: 0;
    width: 2rem;
    height: 2rem;
    min-width: 2rem;
    min-height: 2rem;
    border-radius: 999px;
  }

  .review-error {
    color: color-mix(in srgb, var(--danger) 70%, var(--fg));
    white-space: pre-wrap;
    font-size: 0.88rem;
    line-height: 1.45;
  }

  .review-confirm {
    padding: 0.4rem 0.5rem;
    border: 1px solid var(--warning, #d97706);
    border-radius: 8px;
  }

  .review-confirm p {
    margin: 0 0 0.35rem;
  }

  .review-confirm-actions {
    display: flex;
    justify-content: flex-end;
    gap: 0.35rem;
  }
</style>
