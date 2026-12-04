<script lang="ts">
  import { respondTerminalApproval, type PendingTerminalApproval } from '../lib/terminal/approvals';
  import { t } from '../lib/i18n';

  let { approval }: { approval: PendingTerminalApproval } = $props();

  let busy = $state(false);

  async function answer(approved: boolean) {
    if (busy) return;
    busy = true;
    await respondTerminalApproval(approval.id, approved);
  }
</script>

<div class="approval" role="alertdialog" aria-label={$t('modules.terminal.approvalLabel')}>
  <div class="title">{$t('modules.terminal.approvalTitle')}</div>
  <pre class="command">{approval.command}</pre>
  {#if approval.reasons.length}
    <ul class="reasons">
      {#each approval.reasons as reason}
        <li>{reason}</li>
      {/each}
    </ul>
  {/if}
  <div class="actions">
    <button type="button" class="deny" disabled={busy} onclick={() => answer(false)}>{$t('modules.terminal.deny')}</button>
    <button type="button" class="allow" disabled={busy} onclick={() => answer(true)}>{$t('modules.terminal.allow')}</button>
  </div>
</div>

<style>
  .approval {
    border: 1px solid var(--warning, #d97706);
    border-radius: 8px;
    padding: 10px 12px;
    margin-bottom: 8px;
    background: var(--bg-elevated, rgba(217, 119, 6, 0.08));
    font-size: 13px;
  }
  .title {
    font-weight: 600;
    margin-bottom: 6px;
  }
  .command {
    margin: 0 0 6px;
    padding: 6px 8px;
    border-radius: 6px;
    background: var(--bg-code, rgba(0, 0, 0, 0.2));
    font-family: var(--font-mono, Menlo, Consolas, monospace);
    font-size: 12px;
    white-space: pre-wrap;
    word-break: break-all;
  }
  .reasons {
    margin: 0 0 8px;
    padding-left: 18px;
    opacity: 0.85;
  }
  .actions {
    display: flex;
    justify-content: flex-end;
    gap: 8px;
  }
  button {
    padding: 4px 12px;
    border-radius: 6px;
    border: 1px solid var(--border, rgba(127, 127, 127, 0.4));
    background: transparent;
    color: inherit;
    cursor: pointer;
  }
  button:disabled {
    opacity: 0.5;
    cursor: default;
  }
  .allow {
    background: var(--accent, #2563eb);
    border-color: transparent;
    color: #fff;
  }
</style>
