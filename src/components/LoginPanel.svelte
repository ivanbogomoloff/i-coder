<script lang="ts">
  import { onDestroy } from 'svelte';
  import { Mail } from 'lucide-svelte';
  import {
    AuthApiError,
    authVkUrl,
    authYandexUrl,
    requestEmailCode,
    verifyEmailCode,
  } from '../lib/auth/api';
  import {
    invalidDomainMessage,
    isAllowedEmailDomain,
    looksLikeEmail,
    normalizeEmail,
  } from '../lib/auth/email-domains';
  import { t } from '../lib/i18n';
  import { refreshAuth, markHadSession } from '../lib/stores/auth';
  import { fetchOfferVersion, markPendingOfferAccept } from '../lib/terms/offer';
  import yandexOauthBtn from '../assets/auth/oauth-ya.svg';
  import vkOauthIcon from '../assets/auth/oauth-vk-icon.svg';

  type Props = {
    next?: string;
    lead?: string;
    onSuccess?: () => void;
  };

  let {
    next = '/',
    lead,
    onSuccess,
  }: Props = $props();

  const leadText = $derived(lead === undefined ? $t('shell.login.leadDefault') : lead);

  type Step = 'email' | 'code';

  let step = $state<Step>('email');
  let emailOpen = $state(false);
  let email = $state('');
  let code = $state('');
  let error = $state('');
  let busy = $state(false);
  let remainingSec = $state(0);
  let acceptedAccount = $state(false);
  let timerId: ReturnType<typeof setInterval> | null = null;

  const consentsOk = $derived(acceptedAccount);

  onDestroy(() => clearTimer());

  function clearTimer() {
    if (timerId != null) {
      clearInterval(timerId);
      timerId = null;
    }
  }

  function startTimer(seconds: number) {
    clearTimer();
    remainingSec = seconds;
    timerId = setInterval(() => {
      remainingSec = Math.max(0, remainingSec - 1);
      if (remainingSec <= 0) clearTimer();
    }, 1000);
  }

  async function rememberOfferAccept() {
    try {
      const version = await fetchOfferVersion();
      markPendingOfferAccept(version);
    } catch {
      /* modal will ask again after login */
    }
  }

  async function startYandex() {
    if (!consentsOk) return;
    await rememberOfferAccept();
    markHadSession();
    window.location.href = authYandexUrl(next);
  }

  async function startVk() {
    if (!consentsOk) return;
    await rememberOfferAccept();
    markHadSession();
    window.location.href = authVkUrl(next);
  }

  function openEmail() {
    emailOpen = true;
    error = '';
  }

  function mapError(e: unknown): string {
    if (e instanceof AuthApiError) {
      if (e.code === 'invalid_domain') return invalidDomainMessage();
      if (e.code === 'rate_limit_exceeded') {
        return e.retryAfterSec > 0
          ? $t('shell.login.rateLimitWait', { seconds: e.retryAfterSec })
          : $t('shell.login.rateLimitLater');
      }
      if (e.code === 'invalid_code') return $t('shell.login.invalidCode');
      return e.message || $t('shell.login.error');
    }
    return e instanceof Error ? e.message : $t('shell.login.error');
  }

  async function submitEmail() {
    if (busy || !consentsOk) return;
    error = '';
    const normalized = normalizeEmail(email);
    if (!looksLikeEmail(normalized)) {
      error = $t('shell.login.invalidEmail');
      return;
    }
    if (!isAllowedEmailDomain(normalized)) {
      error = invalidDomainMessage();
      return;
    }
    busy = true;
    try {
      await rememberOfferAccept();
      const res = await requestEmailCode(normalized);
      email = normalized;
      code = '';
      step = 'code';
      emailOpen = true;
      startTimer(res.expiresIn);
    } catch (e) {
      error = mapError(e);
    } finally {
      busy = false;
    }
  }

  async function submitCode() {
    if (busy || !consentsOk) return;
    error = '';
    const digits = code.replace(/\D/g, '');
    if (digits.length !== 6) {
      error = $t('shell.login.codeLength');
      return;
    }
    busy = true;
    try {
      await verifyEmailCode(email, digits);
      await refreshAuth();
      onSuccess?.();
    } catch (e) {
      error = mapError(e);
    } finally {
      busy = false;
    }
  }

  async function resendCode() {
    if (busy || remainingSec > 0) return;
    error = '';
    busy = true;
    try {
      const res = await requestEmailCode(email);
      startTimer(res.expiresIn);
    } catch (e) {
      error = mapError(e);
    } finally {
      busy = false;
    }
  }

  function backToEmail() {
    clearTimer();
    step = 'email';
    emailOpen = true;
    code = '';
    error = '';
  }

  function onCodeInput(ev: Event) {
    const el = ev.currentTarget as HTMLInputElement;
    const digits = el.value.replace(/\D/g, '').slice(0, 6);
    code = digits;
    el.value = digits;
  }

  function onCodePaste(ev: ClipboardEvent) {
    const text = ev.clipboardData?.getData('text') ?? '';
    const digits = text.replace(/\D/g, '').slice(0, 6);
    if (digits) {
      ev.preventDefault();
      code = digits;
    }
  }

  function formatRemain(sec: number): string {
    const m = Math.floor(sec / 60);
    const s = sec % 60;
    return `${m}:${s.toString().padStart(2, '0')}`;
  }
</script>

{#if leadText}
  <p class="login-lead">{leadText}</p>
{/if}

<div class="login-actions">
  <button
    class="btn-yandex"
    type="button"
    disabled={!consentsOk}
    aria-label={$t('shell.login.yandex')}
    onclick={() => void startYandex()}
  >
    <img src={yandexOauthBtn} alt="" width="228" height="44" />
  </button>
  <div class="login-divider" role="separator">{$t('shell.login.or')}</div>
  <button
    class="btn-vk"
    type="button"
    disabled={!consentsOk}
    aria-label={$t('shell.login.vk')}
    onclick={() => void startVk()}
  >
    <img class="btn-vk-icon" src={vkOauthIcon} alt="" width="24" height="24" />
    {$t('shell.login.vk')}
  </button>
</div>

<div class="consents">
  <label class="consent">
    <input type="checkbox" bind:checked={acceptedAccount} />
    <span class="consent-text">
      {$t('shell.consent.accept')}
      <a href="/offer/" target="_blank" rel="noopener noreferrer" class="consent-doc">{$t('shell.consent.offer')}</a>
      {$t('shell.consent.personal')}
      <a href="/personal-data/" target="_blank" rel="noopener noreferrer" class="consent-doc">{$t('shell.consent.policy')}</a>.
    </span>
  </label>
</div>

{#if step === 'email'}
  {#if emailOpen}
    <form class="email-form" onsubmit={(e) => { e.preventDefault(); void submitEmail(); }}>
      <label class="field">
        <span class="field-label">{$t('shell.login.email')}</span>
        <input
          class="field-input"
          type="email"
          name="email"
          autocomplete="email"
          placeholder="name@mail.ru"
          bind:value={email}
          disabled={busy}
        />
      </label>
      {#if error}
        <p class="login-error" role="alert">{error}</p>
      {/if}
      <button class="btn" type="submit" disabled={busy || !consentsOk}>
        <Mail size={16} class="login-icon" />
        {busy ? $t('shell.login.sending') : $t('shell.login.submit')}
      </button>
    </form>
  {/if}
{:else}
  <div class="code-step">
    <p class="code-lead">
      {$t('shell.login.codeSentBefore')}<b>{email}</b>{$t('shell.login.codeSentAfter')}
    </p>
    <form class="email-form" onsubmit={(e) => { e.preventDefault(); void submitCode(); }}>
      <label class="field">
        <span class="field-label">{$t('shell.login.codeLabel')}</span>
        <input
          class="field-input code-input"
          type="text"
          name="code"
          inputmode="numeric"
          autocomplete="one-time-code"
          spellcheck="false"
          autocorrect="off"
          autocapitalize="off"
          writingsuggestions="false"
          maxlength="6"
          placeholder="••••••"
          value={code}
          oninput={onCodeInput}
          onpaste={onCodePaste}
          disabled={busy}
        />
      </label>
      {#if remainingSec > 0}
        <p class="code-timer">{$t('shell.login.codeValid', { time: formatRemain(remainingSec) })}</p>
      {:else}
        <p class="code-timer expired">{$t('shell.login.codeExpired')}</p>
      {/if}
      {#if error}
        <p class="login-error" role="alert">{error}</p>
      {/if}
      <button class="btn" type="submit" disabled={busy || !consentsOk}>
        {busy ? $t('shell.login.checking') : $t('shell.login.confirm')}
      </button>
    </form>
    <div class="code-extra">
      <button class="linkish" type="button" disabled={busy || remainingSec > 0} onclick={() => void resendCode()}>
        {$t('shell.login.resend')}
      </button>
      <button class="linkish" type="button" disabled={busy} onclick={backToEmail}>
        {$t('shell.login.otherEmail')}
      </button>
    </div>
  </div>
{/if}

<style>
  .login-lead {
    margin: 0 0 1rem;
    color: var(--fg-muted);
    line-height: 1.45;
  }

  .email-form {
    display: flex;
    flex-direction: column;
    align-items: center;
    gap: 0.65rem;
  }

  .email-form .field {
    width: 100%;
  }

  .email-form .login-error,
  .email-form .code-timer {
    align-self: stretch;
  }

  .field {
    display: flex;
    flex-direction: column;
    gap: 0.3rem;
  }

  .field-label {
    font-size: 0.8rem;
    color: var(--fg-muted);
  }

  .field-input {
    width: 100%;
    box-sizing: border-box;
    padding: 0.55rem 0.7rem;
    border: 1px solid var(--border);
    border-radius: 8px;
    background: var(--bg-elevated, var(--bg));
    color: var(--fg);
    font: inherit;
  }

  .field-input:focus {
    outline: 2px solid color-mix(in srgb, var(--accent) 45%, transparent);
    outline-offset: 1px;
  }

  .code-input {
    letter-spacing: 0.35em;
    font-variant-numeric: tabular-nums;
    font-size: 1.15rem;
    text-align: center;
  }

  .login-error {
    margin: 0;
    color: var(--danger, #c44);
    font-size: 0.88rem;
    line-height: 1.35;
  }

  .code-step {
    margin-top: 0;
  }

  .code-lead {
    margin: 0 0 0.75rem;
    font-weight: 500;
    line-height: 1.45;
    word-break: break-word;
  }

  .code-lead :global(b) {
    font-weight: 700;
    word-break: break-all;
  }

  .code-timer {
    margin: 0;
    font-size: 0.85rem;
    color: var(--fg-muted);
  }

  .code-timer.expired {
    color: var(--danger, #c44);
  }

  .code-extra {
    display: flex;
    gap: 1rem;
    margin-top: 0.5rem;
  }

  .linkish {
    background: none;
    border: none;
    padding: 0;
    color: var(--accent);
    font: inherit;
    font-size: 0.85rem;
    cursor: pointer;
  }

  .linkish:disabled {
    opacity: 0.45;
    cursor: default;
  }

  .login-divider {
    display: flex;
    align-items: center;
    gap: 0.75rem;
    margin: 0.35rem 0;
    width: 100%;
    box-sizing: border-box;
    color: var(--fg-muted);
    font-size: 0.8rem;
  }

  .login-divider::before,
  .login-divider::after {
    content: '';
    flex: 1;
    height: 1px;
    background: var(--border);
  }

  .login-actions {
    display: flex;
    flex-direction: column;
    align-items: stretch;
    width: max-content;
    max-width: 100%;
    margin-inline: auto;
    gap: 0.5rem;
  }

  .login-actions .btn {
    width: 100%;
    box-sizing: border-box;
  }

  .login-actions .btn:disabled,
  .btn-yandex:disabled,
  .btn-vk:disabled {
    opacity: 0.45;
    cursor: default;
  }

  .btn-yandex {
    appearance: none;
    display: block;
    margin: 0;
    padding: 0;
    border: none;
    background: transparent;
    cursor: pointer;
    line-height: 0;
    border-radius: 22px;
    overflow: hidden;
  }

  .btn-yandex img {
    display: block;
    width: 228px;
    max-width: 100%;
    height: auto;
  }

  .btn-vk {
    appearance: none;
    display: inline-flex;
    align-items: center;
    justify-content: center;
    gap: 0.5rem;
    width: 228px;
    max-width: 100%;
    height: 44px;
    margin: 0;
    padding: 0 1rem;
    border: none;
    border-radius: 22px;
    background: #0077ff;
    color: #fff;
    font: inherit;
    font-size: 0.95rem;
    font-weight: 600;
    cursor: pointer;
    box-sizing: border-box;
  }

  .btn-vk-icon {
    width: 24px;
    height: 24px;
    flex-shrink: 0;
  }

  .consents {
    display: flex;
    flex-direction: column;
    gap: 0.55rem;
    margin: 0.85rem 0 0;
  }

  .consent {
    display: flex;
    align-items: flex-start;
    gap: 0.55rem;
    margin: 0;
    cursor: pointer;
    text-align: left;
  }

  .consent input {
    margin-top: 0.2rem;
    flex-shrink: 0;
  }

  .consent-text {
    font-size: 0.8rem;
    line-height: 1.4;
    color: var(--fg-muted);
  }

  .consent-text :global(.consent-doc) {
    font-size: inherit;
    color: var(--accent, #2563eb);
  }

  .consent-text a.consent-doc {
    text-decoration: underline;
  }

  .login-icon {
    width: 16px;
    height: 16px;
    object-fit: contain;
    flex-shrink: 0;
  }
</style>
