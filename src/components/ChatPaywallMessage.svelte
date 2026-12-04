<script lang="ts">
  import { openSettingsTab } from '../lib/fs/editor';
  import { intlLocale, locale, t } from '../lib/i18n';
  import ProductPaywallActions from './ProductPaywallActions.svelte';

  let {
    content,
    createdAt,
    traceId = '',
  }: {
    content: string;
    createdAt?: number;
    traceId?: string;
  } = $props();

  function pad2(n: number): string {
    return n < 10 ? `0${n}` : String(n);
  }

  function formatMsgTime(ts: number | undefined): string | null {
    if (ts == null || !Number.isFinite(ts)) return null;
    const d = new Date(ts);
    if (Number.isNaN(d.getTime())) return null;
    const now = new Date();
    const sameDay =
      d.getFullYear() === now.getFullYear() &&
      d.getMonth() === now.getMonth() &&
      d.getDate() === now.getDate();
    const hm = `${pad2(d.getHours())}:${pad2(d.getMinutes())}`;
    if (sameDay) return hm;
    return `${pad2(d.getDate())}.${pad2(d.getMonth() + 1)} ${hm}`;
  }

  function formatMsgTimeTitle(ts: number | undefined): string {
    if (ts == null || !Number.isFinite(ts)) return '';
    const d = new Date(ts);
    if (Number.isNaN(d.getTime())) return '';
    return d.toLocaleString(intlLocale($locale));
  }

  const timeLabel = $derived(formatMsgTime(createdAt));
</script>

<div class="msg paywall" role="alert">
  <div class="role">{$t('chat.role.error')}</div>
  <div class="error-code">{$t('chat.error.code', { id: traceId.trim() || '—' })}</div>
  <div class="body">🤖 {content}</div>
  <div class="actions">
    <ProductPaywallActions />
    <button class="btn btn-ghost action-btn" type="button" onclick={() => openSettingsTab('models')}>
      {$t('chat.paywall.free')}
    </button>
    <p class="hint">
      {$t('chat.paywall.hint')}
    </p>
  </div>
  {#if timeLabel}
    <div class="msg-meta">
      <span title={formatMsgTimeTitle(createdAt)}>{timeLabel}</span>
    </div>
  {/if}
</div>

<style>
  .msg {
    padding: 0.65rem 0.75rem;
    border-radius: 0;
    background: var(--bg-elevated, var(--bg));
    border: 0;
    border-bottom: 1px solid var(--border);
    position: relative;
  }

  .role {
    font-size: 0.7rem;
    text-transform: uppercase;
    letter-spacing: 0.06em;
    color: var(--danger, var(--fg-muted));
    margin-bottom: 0.3rem;
  }

  .error-code {
    margin-bottom: 0.35rem;
    font-size: 0.78rem;
    line-height: 1.4;
    color: var(--fg-muted);
    word-break: break-all;
  }

  .body {
    white-space: pre-wrap;
    color: var(--fg);
    font-size: 0.88rem;
    line-height: 1.45;
  }

  .actions {
    display: flex;
    flex-direction: column;
    gap: 0.55rem;
    margin-top: 0.65rem;
  }

  .action-btn {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    gap: 0.45rem;
    width: 100%;
    font-size: 0.85rem;
  }

  .hint {
    margin: 0.05rem 0 0;
    font-size: 0.7rem;
    line-height: 1.35;
    color: var(--fg-muted);
  }

  .msg-meta {
    display: flex;
    align-items: center;
    justify-content: flex-end;
    gap: 0.35rem;
    margin-top: 0.4rem;
    font-size: 0.7rem;
    color: var(--fg-muted);
    font-variant-numeric: tabular-nums;
  }
</style>
