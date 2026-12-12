<script lang="ts">
  import { createPopover, createSlider, createTooltip, melt } from '@melt-ui/svelte';
  import { Check, CircleHelp, Settings } from 'lucide-svelte';
  import { untrack } from 'svelte';
  import { get, writable } from 'svelte/store';
  import { modelRequest } from '../lib/stores/app';
  import { chatSessions, readSessionRequest, writeSessionRequest } from '../lib/stores/chat-sessions';
  import type { ModelRequestSettings } from '../lib/types';
  import { thinkingSupported } from '../lib/llm/icoder-stream';
  import type { ModelRequestPresetId } from '../lib/types';
  import {
    MODEL_REQUEST_PRESET_OPTIONS,
    currentModelRequest,
    normalizeTemperature,
    selectModelRequestPreset,
    withActiveValues,
  } from '../lib/llm/model-request';
  import { t } from '../lib/i18n';

  let {
    placement = 'left-start',
    sessionId = '',
    value = undefined,
    onChange,
    strategy = 'absolute',
  }: {
    placement?: 'left-start' | 'bottom-start' | 'top-start';
    sessionId?: string;
    /** Local draft. With `onChange` and no session, edits never touch the shared chat request. */
    value?: ModelRequestSettings | null;
    onChange?: (next: ModelRequestSettings) => void;
    strategy?: 'absolute' | 'fixed';
  } = $props();

  const detached = $derived(!!onChange && !sessionId);
  const request = $derived.by(() => {
    if (detached && value) return value;
    if (sessionId) return $chatSessions.find((session) => session.id === sessionId)?.request ?? $modelRequest;
    return $modelRequest;
  });
  const current = $derived(currentModelRequest(request));
  const thinkingLocked = $derived($thinkingSupported === false);

  const {
    elements: { trigger, content },
    states: { open },
  } = createPopover({
    preventScroll: false,
    portal: 'body',
    positioning: {
      placement: untrack(() => placement),
      strategy: untrack(() => strategy),
      gutter: 8,
      flip: { fallbackPlacements: ['top-end', 'top-start'] },
    },
  });

  const sliderValue = writable([
    currentModelRequest(
      untrack(() => (detached && value ? value : sessionId ? readSessionRequest(sessionId) : get(modelRequest))),
    ).temperature,
  ]);

  function liveRequest(): ModelRequestSettings {
    if (detached && value) return value;
    return sessionId ? readSessionRequest(sessionId) : get(modelRequest);
  }

  function commitRequest(next: ModelRequestSettings) {
    if (detached && onChange) {
      onChange(next);
      return;
    }
    if (sessionId) writeSessionRequest(sessionId, next);
    else modelRequest.set(next);
  }

  const {
    elements: { root: sliderRoot, range: sliderRange, thumbs: sliderThumbs },
  } = createSlider({
    value: sliderValue,
    min: 0,
    max: 1,
    step: 0.1,
    onValueChange: ({ next }) => {
      const temperature = normalizeTemperature(next[0] ?? 0);
      const currentValues = currentModelRequest(liveRequest());
      commit({ thinking: currentValues.thinking, temperature });
      return [temperature];
    },
  });

  const thinkingTip = createTooltip({
    positioning: { placement: 'top' },
    openDelay: 200,
    closeDelay: 80,
    group: 'model-request-help',
  });
  const temperatureTip = createTooltip({
    positioning: { placement: 'top' },
    openDelay: 200,
    closeDelay: 80,
    group: 'model-request-help',
  });

  const {
    elements: { trigger: thinkingHelpTrigger, content: thinkingHelpContent },
    states: { open: thinkingHelpOpen },
  } = thinkingTip;
  const {
    elements: { trigger: temperatureHelpTrigger, content: temperatureHelpContent },
    states: { open: temperatureHelpOpen },
  } = temperatureTip;

  function commit(next: { thinking: boolean; temperature: number }) {
    const resolved = withActiveValues(liveRequest(), next);
    const before = currentModelRequest(liveRequest());
    const after = currentModelRequest(resolved);
    if (before.thinking === after.thinking && before.temperature === after.temperature) return;
    commitRequest(resolved);
  }

  function applyPreset(id: ModelRequestPresetId) {
    const currentSettings = liveRequest();
    if (currentSettings.preset === id) return;
    commitRequest(selectModelRequestPreset(currentSettings, id));
  }

  function onThinking(event: Event) {
    const thinking = (event.currentTarget as HTMLInputElement).checked;
    commit({
      thinking,
      temperature: currentModelRequest(liveRequest()).temperature,
    });
  }

  $effect(() => {
    const temperature = current.temperature;
    if (get(sliderValue)[0] !== temperature) sliderValue.set([temperature]);
  });
</script>

<button
  type="button"
  class="settings-btn"
  use:melt={$trigger}
  aria-label={$t('settings.request.label')}
  title={$t('settings.request.label')}
>
  <Settings size={14} />
</button>

{#if $open}
  <div class="request-popover" use:melt={$content}>
    <div class="presets" role="listbox" aria-label={$t('settings.request.preset')}>
      {#each MODEL_REQUEST_PRESET_OPTIONS as opt (opt.id)}
        <button
          type="button"
          class="preset"
          class:selected={request.preset === opt.id}
          role="option"
          aria-selected={request.preset === opt.id}
          onclick={() => applyPreset(opt.id)}
        >
          <span>{opt.icon} {$t(`settings.request.preset.${opt.id}`)}</span>
          {#if request.preset === opt.id}
            <Check size={14} aria-hidden="true" />
          {/if}
        </button>
      {/each}
    </div>

    <div class="request-field">
      <label class="check">
        <input
          type="checkbox"
          checked={current.thinking}
          disabled={thinkingLocked}
          onchange={onThinking}
        />
        <span>{$t('settings.request.thinking')}</span>
      </label>
      <button
        type="button"
        class="help"
        use:melt={$thinkingHelpTrigger}
        aria-label={$t('settings.request.thinking.helpLabel')}
      >
        <CircleHelp size={14} />
      </button>
      {#if $thinkingHelpOpen}
        <div class="tip" use:melt={$thinkingHelpContent}>{$t('settings.request.thinking.help')}</div>
      {/if}
    </div>

    <div class="request-field">
      <span class="request-label">{$t('settings.request.creativity')}</span>
      <span class="temp-value">{current.temperature.toFixed(1)}</span>
      <button
        type="button"
        class="help"
        use:melt={$temperatureHelpTrigger}
        aria-label={$t('settings.request.creativity.helpLabel')}
      >
        <CircleHelp size={14} />
      </button>
      {#if $temperatureHelpOpen}
        <div class="tip" use:melt={$temperatureHelpContent}>{$t('settings.request.creativity.help')}</div>
      {/if}
    </div>
    <div class="slider" use:melt={$sliderRoot}>
      <span class="slider-range" use:melt={$sliderRange}></span>
      <span class="slider-thumb" use:melt={$sliderThumbs[0]}></span>
    </div>
  </div>
{/if}

<style>
  .settings-btn {
    display: inline-flex;
    flex-shrink: 0;
    align-items: center;
    justify-content: center;
    padding: 0.2rem;
    border: 0;
    border-radius: 6px;
    background: transparent;
    color: var(--fg-muted);
    cursor: pointer;
  }

  .settings-btn:hover,
  .settings-btn[data-state='open'] {
    color: var(--fg);
    background: var(--accent-muted);
  }

  .request-popover {
    z-index: 80;
    display: flex;
    flex-direction: column;
    gap: 0.55rem;
    width: 15.5rem;
    padding: 0.45rem;
    border: 1px solid var(--border);
    border-radius: 8px;
    background: var(--bg-elevated, var(--bg));
    box-shadow: var(--shadow);
    outline: none;
  }

  .presets {
    display: flex;
    flex-direction: column;
    gap: 0.15rem;
  }

  .preset {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 0.5rem;
    width: 100%;
    padding: 0.4rem 0.5rem;
    border: 0;
    border-radius: 6px;
    background: transparent;
    color: var(--fg);
    cursor: pointer;
    font-size: 0.8rem;
    text-align: left;
  }

  .preset:hover,
  .preset.selected {
    background: var(--accent-muted);
  }

  .request-field {
    display: flex;
    flex-direction: row;
    align-items: center;
    gap: 0.35rem;
    min-width: 0;
    font-size: 0.8rem;
    color: var(--fg);
  }

  .check {
    display: inline-flex;
    align-items: center;
    gap: 0.4rem;
    cursor: pointer;
  }

  .check:has(input:disabled) {
    color: var(--fg-muted);
    cursor: not-allowed;
  }

  .request-label {
    color: var(--fg);
  }

  .temp-value {
    color: var(--fg-muted);
    font-variant-numeric: tabular-nums;
  }

  .help {
    display: inline-flex;
    flex-shrink: 0;
    margin-left: auto;
    padding: 0;
    border: 0;
    background: transparent;
    color: var(--fg-muted);
    cursor: help;
  }

  .check + .help {
    margin-left: auto;
  }

  .help:hover,
  .help[data-state='open'] {
    color: var(--fg);
  }

  .tip {
    z-index: 90;
    max-width: 14rem;
    padding: 0.45rem 0.55rem;
    border: 1px solid var(--border);
    border-radius: 8px;
    background: var(--bg-elevated, var(--bg));
    color: var(--fg);
    box-shadow: var(--shadow);
    font-size: 0.75rem;
    line-height: 1.4;
  }

  .slider {
    position: relative;
    display: flex;
    align-items: center;
    height: 1.25rem;
    touch-action: none;
  }

  .slider::before {
    content: '';
    position: absolute;
    left: 0;
    right: 0;
    height: 4px;
    border-radius: 999px;
    background: var(--border);
  }

  .slider-range {
    top: 50%;
    height: 4px;
    margin-top: -2px;
    border-radius: 999px;
    background: var(--accent);
  }

  .slider-thumb {
    top: calc(50% - 7px);
    width: 14px;
    height: 14px;
    border-radius: 999px;
    background: var(--fg);
    outline: none;
  }

  .slider-thumb:focus-visible {
    box-shadow: 0 0 0 2px var(--accent-muted);
  }
</style>
