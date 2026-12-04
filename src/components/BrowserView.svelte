<script lang="ts">
  import { onDestroy, onMount, untrack } from 'svelte';
  import { get } from 'svelte/store';
  import { ArrowLeft, RotateCw } from 'lucide-svelte';
  import { stopSession } from '../lib/agent/loop';
  import { browserEpoch, browserUrls, setBrowserUrl } from '../lib/browser/tab';
  import { isDesktop } from '../lib/platform/detect';
  import { ui } from '../lib/stores/app';
  import { chatSessions, sessionRuns } from '../lib/stores/chat-sessions';
  import { t } from '../lib/i18n';

  let { active, sessionId }: { active: boolean; sessionId: string } = $props();

  let host = $state<HTMLDivElement | null>(null);
  let draft = $state('');
  let editing = $state(false);
  let showing = $state(false);
  let picture = $state<HTMLCanvasElement | null>(null);
  let painting = false;
  let pending: ArrayBuffer | null = null;
  let statusError = $state('');
  let progress = $state<{ received: number; total: number; message: string } | null>(null);
  let marks = $state<{ id: number; x: number; y: number }[]>([]);
  let viewW = $state(1);
  let viewH = $state(1);

  const locked = $derived(
    $chatSessions.find((session) => session.id === sessionId)?.mode === 'browser' &&
      ($sessionRuns[sessionId]?.status ?? 'idle') === 'running',
  );

  $effect(() => {
    const url = $browserUrls[sessionId] ?? '';
    if (!editing) draft = url;
  });

  const specialKeys = new Set([
    'Enter',
    'Tab',
    'Escape',
    'Backspace',
    'ArrowUp',
    'ArrowDown',
    'ArrowLeft',
    'ArrowRight',
  ]);

  async function call(command: string, args?: Record<string, unknown>) {
    if (!isDesktop() || !sessionId) return;
    const { invoke } = await import('@tauri-apps/api/core');
    await invoke(command, { session: sessionId, ...args });
  }

  async function drawPending(canvas: HTMLCanvasElement) {
    if (painting) return;
    painting = true;
    try {
      while (pending) {
        const bytes = pending;
        pending = null;
        const bitmap = await createImageBitmap(new Blob([bytes], { type: 'image/jpeg' }));
        if (canvas.width !== bitmap.width || canvas.height !== bitmap.height) {
          canvas.width = bitmap.width;
          canvas.height = bitmap.height;
        }
        canvas.getContext('2d')?.drawImage(bitmap, 0, 0);
        bitmap.close();
        showing = true;
      }
    } catch {
      /* следующий кадр */
    } finally {
      painting = false;
      if (pending) void drawPending(canvas);
    }
  }

  function stagePoint(event: { clientX: number; clientY: number; currentTarget: EventTarget | null }) {
    const node = event.currentTarget instanceof HTMLElement ? event.currentTarget : host;
    if (!node) return null;
    const rect = node.getBoundingClientRect();
    if (rect.width < 2 || rect.height < 2) return null;
    return {
      x: ((event.clientX - rect.left) / rect.width) * viewW,
      y: ((event.clientY - rect.top) / rect.height) * viewH,
    };
  }

  async function pushPreview() {
    if (!isDesktop()) return;
    const shown = active && get(ui).editorVisible && !!host;
    const width = host?.clientWidth ?? 0;
    const height = host?.clientHeight ?? 0;
    if (shown && width >= 2 && height >= 2) {
      viewW = width;
      viewH = height;
    }
    try {
      await call('browser_set_preview', {
        active: shown,
        width,
        height,
        scale: window.devicePixelRatio || 1,
      });
    } catch {
      /* браузер ещё запускается */
    }
  }

  function onPointer(event: MouseEvent) {
    if (locked) return;
    const point = stagePoint(event);
    if (!point || !isDesktop()) return;
    host?.focus();
    void call('browser_pointer', { ...point, action: 'click' }).catch(() => {});
  }

  function onKey(event: KeyboardEvent) {
    if (locked || !isDesktop() || event.metaKey || event.ctrlKey || event.altKey || event.isComposing) return;
    if (specialKeys.has(event.key)) {
      event.preventDefault();
      void call('browser_key', { key: event.key }).catch(() => {});
      return;
    }
    if (event.key.length === 1) {
      event.preventDefault();
      void call('browser_insert', { text: event.key }).catch(() => {});
    }
  }

  onMount(() => {
    if (!isDesktop()) return;
    let dead = false;
    const stops: Array<() => void> = [];
    void (async () => {
      const { listen } = await import('@tauri-apps/api/event');
      if (dead) return;
      stops.push(
        await listen<{ url?: string; session?: string }>('browser-location', (event) => {
          const url = event.payload?.url;
          const session = event.payload?.session;
          if (!session || !url || !url.startsWith('http')) return;
          setBrowserUrl(session, url);
        }),
      );
      stops.push(
        await listen<{
          session?: string;
          width?: number;
          height?: number;
          elements?: { id: number; x: number; y: number }[];
        }>('browser-marks', (event) => {
          if (event.payload?.session !== sessionId) return;
          viewW = event.payload?.width || viewW;
          viewH = event.payload?.height || viewH;
          marks = event.payload?.elements ?? [];
        }),
      );
      stops.push(
        await listen<{ phase?: string; received?: number; total?: number; message?: string }>(
          'browser-install',
          (event) => {
            const phase = event.payload?.phase;
            if (phase === 'ready') {
              progress = null;
              statusError = '';
              return;
            }
            if (phase === 'error') {
              progress = null;
              statusError = event.payload?.message || $t('modules.browser.openFailed');
              return;
            }
            progress = {
              received: event.payload?.received ?? 0,
              total: event.payload?.total ?? 0,
              message: event.payload?.message || $t('modules.browser.downloading'),
            };
          },
        ),
      );
    })();
    return () => {
      dead = true;
      for (const stop of stops) stop();
    };
  });

  $effect(() => {
    const canvas = picture;
    if (!canvas || !isDesktop()) return;
    let dead = false;
    const hold: { channel?: { onmessage: ((data: ArrayBuffer) => void) | null } } = {};
    void (async () => {
      const { Channel, invoke } = await import('@tauri-apps/api/core');
      if (dead) return;
      const channel = new Channel<ArrayBuffer>();
      hold.channel = channel;
      channel.onmessage = (data) => {
        if (dead) return;
        pending = data;
        void drawPending(canvas);
      };
      try {
        await invoke('browser_watch_frames', { onData: channel });
      } catch (error) {
        if (dead) return;
        statusError = error instanceof Error ? error.message : $t('modules.browser.stream');
      }
    })();
    return () => {
      dead = true;
      if (hold.channel) hold.channel.onmessage = null;
      hold.channel = undefined;
    };
  });

  $effect(() => {
    const node = host;
    active;
    $ui.editorVisible;
    $browserEpoch;
    sessionId;
    if (!node || !isDesktop()) return;
    const wheel = (event: WheelEvent) => {
      if (!isDesktop() || locked) return;
      const point = stagePoint(event);
      if (!point) return;
      event.preventDefault();
      void call('browser_wheel', { ...point, dy: event.deltaY }).catch(() => {});
    };
    node.addEventListener('wheel', wheel, { passive: false });
    const ro = new ResizeObserver(() => {
      void pushPreview();
    });
    ro.observe(node);
    void pushPreview();
    return () => {
      node.removeEventListener('wheel', wheel);
      ro.disconnect();
    };
  });

  $effect(() => {
    const id = sessionId;
    untrack(() => {
      showing = false;
      marks = [];
      pending = null;
      picture?.getContext('2d')?.clearRect(0, 0, picture.width, picture.height);
    });
    void id;
  });

  onDestroy(() => {
    const id = sessionId;
    if (!isDesktop() || !id) return;
    void import('@tauri-apps/api/core').then(({ invoke }) => {
      void invoke('browser_set_preview', { session: id, active: false, width: 0, height: 0 });
    });
  });

  function normalize(raw: string): string {
    const trimmed = raw.trim();
    if (!trimmed) return '';
    if (/^https?:\/\//i.test(trimmed)) return trimmed;
    return `https://${trimmed}`;
  }

  async function submit(event: SubmitEvent) {
    event.preventDefault();
    const url = normalize(draft);
    if (!url || !isDesktop() || !sessionId || locked) return;
    editing = false;
    setBrowserUrl(sessionId, url);
    draft = url;
    statusError = '';
    try {
      await call('browser_open', { url });
      const { noteBrowserOpened } = await import('../lib/browser/tab');
      noteBrowserOpened();
    } catch (error) {
      statusError = error instanceof Error ? error.message : $t('modules.browser.pageFailed');
    }
  }

  async function back() {
    if (locked) return;
    try {
      await call('browser_back');
    } catch (error) {
      statusError = error instanceof Error ? error.message : $t('modules.browser.backFailed');
    }
  }

  async function reload() {
    if (locked) return;
    try {
      await call('browser_reload');
    } catch (error) {
      statusError = error instanceof Error ? error.message : $t('modules.browser.reloadFailed');
    }
  }
</script>

<div class="browser">
  <form class="bar" onsubmit={submit}>
    <button class="icon" type="button" aria-label={$t('modules.browser.back')} title={$t('modules.browser.back')} disabled={locked} onclick={() => void back()}>
      <ArrowLeft size={14} />
    </button>
    <button class="icon" type="button" aria-label={$t('modules.common.refresh')} title={$t('modules.common.refresh')} disabled={locked} onclick={() => void reload()}>
      <RotateCw size={14} />
    </button>
    <input
      bind:value={draft}
      spellcheck="false"
      placeholder="https://"
      aria-label={$t('modules.browser.address')}
      disabled={locked}
      onfocus={() => (editing = true)}
      onblur={() => (editing = false)}
    />
  </form>
  <div
    class="host"
    bind:this={host}
    tabindex="0"
    onclick={onPointer}
    onkeydown={onKey}
    role="application"
    aria-label={$t('modules.browser.page')}
  >
    {#if isDesktop()}
      <canvas bind:this={picture}></canvas>
      {#each marks as mark (mark.id)}
        <span class="mark" style:left="{(mark.x / viewW) * 100}%" style:top="{(mark.y / viewH) * 100}%">{mark.id}</span>
      {/each}
    {/if}
    {#if progress}
      <div class="banner">
        <p>{progress.message}</p>
        {#if progress.total > 0}
          <progress max={progress.total} value={progress.received}></progress>
        {/if}
      </div>
    {:else if statusError && !showing}
      <p class="hint overlay">{statusError}</p>
    {:else if !isDesktop()}
      <p class="hint">{$t('modules.browser.desktopOnly')}</p>
    {:else if !showing && !draft}
      <p class="hint overlay">{$t('modules.browser.empty')}</p>
    {:else if !showing}
      <p class="hint overlay">{$t('modules.browser.opening')}</p>
    {/if}
    {#if locked}
      <div class="takeover" onclick={(event) => event.stopPropagation()}>
        <div class="takeover-card">
          <p>{$t('modules.browser.agentWorking')}</p>
          <button type="button" onclick={() => stopSession(sessionId)}>{$t('modules.browser.takeover')}</button>
        </div>
      </div>
    {/if}
  </div>
</div>

<style>
  .browser {
    height: 100%;
    min-height: 0;
    display: grid;
    grid-template-rows: auto minmax(0, 1fr);
    overflow: hidden;
    background: var(--bg);
  }

  .bar {
    display: flex;
    gap: 6px;
    align-items: center;
    flex-shrink: 0;
    padding: 6px 8px;
    border-bottom: 1px solid var(--border);
    background: var(--bg);
  }

  button {
    border: 1px solid var(--border);
    background: transparent;
    color: var(--fg);
    border-radius: 6px;
    padding: 4px 8px;
    font: inherit;
    cursor: pointer;
  }

  button.icon {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    width: 28px;
    height: 28px;
    padding: 0;
  }

  button:disabled,
  input:disabled {
    opacity: 0.45;
    cursor: default;
  }

  input {
    flex: 1;
    min-width: 0;
    border: 1px solid var(--border);
    background: var(--bg);
    color: var(--fg);
    border-radius: 6px;
    padding: 4px 8px;
    font: inherit;
  }

  .host {
    min-height: 0;
    min-width: 0;
    overflow: hidden;
    position: relative;
    outline: none;
    background: #fff;
  }

  canvas {
    display: block;
    width: 100%;
    height: 100%;
    user-select: none;
  }

  .mark {
    position: absolute;
    transform: translate(-10%, -90%);
    min-width: 1.1rem;
    padding: 0 4px;
    border-radius: 999px;
    background: #e8a317;
    color: #1a1a1a;
    font: 600 11px/1.4 ui-sans-serif, system-ui, sans-serif;
    pointer-events: none;
  }

  .banner {
    position: absolute;
    inset: 0;
    display: grid;
    align-content: center;
    justify-items: center;
    gap: 10px;
    padding: 16px;
    background: var(--bg);
  }

  progress {
    width: min(280px, 80%);
  }

  .hint {
    margin: 0;
    padding: 16px;
    color: var(--muted, var(--fg));
    opacity: 0.75;
  }

  .overlay {
    position: absolute;
    inset: 0;
    pointer-events: none;
    background: var(--bg);
  }

  .takeover {
    position: absolute;
    inset: 0;
    z-index: 2;
    display: grid;
    place-items: center;
    background: rgba(0, 0, 0, 0.28);
  }

  .takeover-card {
    display: grid;
    justify-items: center;
    gap: 10px;
    padding: 16px 18px;
    border: 1px solid var(--border);
    border-radius: 10px;
    background: var(--bg);
    color: var(--fg);
  }

  .takeover-card p {
    margin: 0;
  }
</style>
