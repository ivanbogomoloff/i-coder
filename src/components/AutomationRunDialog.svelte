<script lang="ts">
  import Dialog from './Dialog.svelte';
  import type { AutomationParam } from '../lib/automation/prefs';
  import { t } from '../lib/i18n';

  let {
    open = false,
    title = '',
    askTarget = false,
    targetPath = '',
    params = [],
    busy = false,
    onClose,
    onConfirm,
  }: {
    open?: boolean;
    title?: string;
    /** When true, show a path field for «Проверить». */
    askTarget?: boolean;
    targetPath?: string;
    params?: AutomationParam[];
    busy?: boolean;
    onClose: () => void;
    onConfirm: (payload: { targetPath: string; params: Record<string, string> }) => void;
  } = $props();

  let draftTarget = $state('');
  let draftParams = $state<Record<string, string>>({});

  $effect(() => {
    if (!open) return;
    draftTarget = targetPath;
    const next: Record<string, string> = {};
    for (const p of params) next[p.key] = p.value;
    draftParams = next;
  });

  function submit() {
    if (busy) return;
    onConfirm({ targetPath: draftTarget.trim(), params: { ...draftParams } });
  }
</script>

<Dialog {open} title={title || $t('modules.automation.runTitle')} onClose={onClose}>
  <div class="run-form">
    {#if askTarget}
      <label class="field">
        <span>{$t('modules.automation.target')}</span>
        <input
          type="text"
          bind:value={draftTarget}
          placeholder={$t('modules.automation.targetPlaceholder')}
          spellcheck="false"
          autocorrect="off"
          autocapitalize="off"
          autocomplete="off"
          writingsuggestions="false"
        />
        <span class="hint">{$t('modules.automation.targetHint')}</span>
      </label>
    {/if}
    {#each params as p (p.key)}
      <label class="field">
        <span>{p.key}</span>
        <input
          type="text"
          value={draftParams[p.key] ?? ''}
          spellcheck="false"
          autocorrect="off"
          autocapitalize="off"
          autocomplete="off"
          writingsuggestions="false"
          oninput={(e) => {
            draftParams = { ...draftParams, [p.key]: (e.currentTarget as HTMLInputElement).value };
          }}
        />
      </label>
    {/each}
    {#if !askTarget && params.length === 0}
      <p class="hint">{$t('modules.automation.confirm')}</p>
    {/if}
    <div class="actions">
      <button class="btn btn-ghost" type="button" disabled={busy} onclick={onClose}>{$t('modules.common.cancel')}</button>
      <button class="btn" type="button" disabled={busy || (askTarget && !draftTarget.trim())} onclick={submit}>
        {$t(busy ? 'modules.automation.starting' : 'modules.common.run')}
      </button>
    </div>
  </div>
</Dialog>

<style>
  .run-form {
    display: flex;
    flex-direction: column;
    gap: 0.75rem;
    min-width: min(28rem, 80vw);
  }

  .field {
    display: flex;
    flex-direction: column;
    gap: 0.35rem;
  }

  .field input {
    font: inherit;
    padding: 0.4rem 0.55rem;
    border-radius: 6px;
    border: 1px solid var(--border);
    background: var(--bg);
    color: var(--fg);
  }

  .hint {
    color: var(--fg-muted);
    font-size: 0.85rem;
    margin: 0;
  }

  .actions {
    display: flex;
    justify-content: flex-end;
    gap: 0.5rem;
    margin-top: 0.25rem;
  }
</style>
