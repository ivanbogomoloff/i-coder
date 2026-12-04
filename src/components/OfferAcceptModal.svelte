<script lang="ts">
  import { onMount } from 'svelte';
  import { createDialog, melt } from '@melt-ui/svelte';
  import { t } from '../lib/i18n';
  import { topLayer } from '../lib/ui/top-layer';
  import { authState, acceptCurrentOffer } from '../lib/stores/auth';
  import { fetchOfferVersion, needsOfferAccept } from '../lib/terms/offer';

  let offerVersion = $state('');
  let versionReady = $state(false);
  let acceptedOffer = $state(false);
  let busy = $state(false);
  let error = $state('');
  let loadError = $state(false);

  const mustAccept = $derived(
    $authState.status === 'authenticated' &&
      versionReady &&
      (loadError ||
        needsOfferAccept(
          $authState.user?.acceptedOfferVersion,
          offerVersion,
        )),
  );

  const canSubmit = $derived(acceptedOffer && !busy && !loadError);

  const {
    elements: { overlay, content, title: titleEl, portalled },
    states: { open: openState },
  } = createDialog({
    forceVisible: true,
    escapeBehavior: 'ignore',
    closeOnOutsideClick: false,
    preventScroll: true,
    role: 'alertdialog',
  });

  $effect(() => {
    openState.set(mustAccept);
  });

  onMount(() => {
    void (async () => {
      try {
        offerVersion = await fetchOfferVersion();
      } catch {
        loadError = true;
      } finally {
        versionReady = true;
      }
    })();
  });

  async function onAccept() {
    if (!canSubmit) return;
    busy = true;
    error = '';
    try {
      await acceptCurrentOffer();
    } catch {
      error = $t('shell.offer.saveError');
    } finally {
      busy = false;
    }
  }
</script>

{#if mustAccept}
  <div class="modal-root" popover="manual" use:melt={$portalled} use:topLayer>
    <div class="overlay" use:melt={$overlay}></div>
    <div class="dialog" use:melt={$content} role="alertdialog" aria-modal="true" aria-labelledby="offer-accept-title">
      <h2 id="offer-accept-title" use:melt={$titleEl}>{$t('shell.offer.title')}</h2>
      <p class="lead">
        {$t('shell.offer.leadBefore')}
        <a href="/offer/" target="_blank" rel="noopener noreferrer" class="doc-link">{$t('shell.offer.leadLink')}</a>
        {$t('shell.offer.leadAfter')}
      </p>
      {#if loadError}
        <p class="err" role="alert">{$t('shell.offer.loadError')}</p>
      {/if}
      <label class="consent">
        <input type="checkbox" bind:checked={acceptedOffer} disabled={busy} />
        <span>
          {$t('shell.consent.accept')}
          <a href="/offer/" target="_blank" rel="noopener noreferrer" class="doc-link">{$t('shell.consent.offer')}</a>
          {$t('shell.consent.personal')}
          <a href="/personal-data/" target="_blank" rel="noopener noreferrer" class="doc-link">{$t('shell.consent.policy')}</a>.
        </span>
      </label>
      {#if error}
        <p class="err" role="alert">{error}</p>
      {/if}
      <div class="actions">
        <button class="btn" type="button" disabled={!canSubmit} onclick={() => void onAccept()}>
          {busy ? $t('shell.offer.saving') : $t('shell.offer.accept')}
        </button>
      </div>
    </div>
  </div>
{/if}

<style>
  .overlay {
    position: fixed;
    inset: 0;
    background: var(--overlay-bg, rgba(0, 0, 0, 0.55));
    z-index: 1200;
  }

  .dialog {
    position: relative;
    z-index: 1201;
    width: min(28rem, calc(100vw - 2rem));
    max-height: min(90vh, 36rem);
    min-height: 0;
    overflow: auto;
    padding: 1.25rem 1.35rem 1.35rem;
    border-radius: 12px;
    border: 1px solid var(--border);
    background: var(--bg-elevated, var(--bg));
    color: var(--fg);
    box-shadow: var(--shadow, 0 16px 48px rgba(0, 0, 0, 0.35));
  }

  h2 {
    margin: 0 0 0.5rem;
    font-size: 1.15rem;
    font-weight: 650;
  }

  .lead {
    margin: 0 0 1rem;
    font-size: 0.9rem;
    line-height: 1.45;
    color: var(--fg-muted);
  }

  .lead .doc-link,
  .consent .doc-link,
  .consent a {
    color: var(--accent);
  }

  .consent {
    display: flex;
    align-items: flex-start;
    gap: 0.55rem;
    margin: 0 0 0.75rem;
    font-size: 0.88rem;
    line-height: 1.4;
    cursor: pointer;
  }

  .consent input {
    margin-top: 0.2rem;
    flex-shrink: 0;
  }

  .err {
    margin: 0 0 0.75rem;
    color: var(--danger, #f07178);
    font-size: 0.88rem;
  }

  .actions {
    display: flex;
    justify-content: flex-end;
    margin-top: 0.5rem;
  }

  .btn {
    appearance: none;
    border: none;
    border-radius: 8px;
    padding: 0.55rem 1rem;
    font: inherit;
    font-weight: 600;
    cursor: pointer;
    background: var(--accent);
    color: var(--btn-fg, #fff);
  }

  .btn:disabled {
    opacity: 0.55;
    cursor: not-allowed;
  }
</style>
