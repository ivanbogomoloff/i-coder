<script lang="ts">
  import { tick } from 'svelte';
  import { get } from 'svelte/store';
  import {
    consoleLinesByTab,
    evalConsoleInput,
    getConsoleEnv,
    getConsoleEnvKeys,
    type ConsoleLine,
  } from '../lib/terminal/console';
  import {
    consoleCompletions,
    needsPathListing,
    type ConsoleCompletion,
  } from '../lib/terminal/console-complete';
  import { getWorkspace } from '../lib/fs/store';
  import { hasGitStore } from '../lib/git/repo';
  import { resolveConsolePath } from '../lib/terminal/console-commands';
  import { getConsoleScope } from '../lib/terminal/console';
  import { t } from '../lib/i18n';

  let {
    tabId,
  }: {
    tabId: string;
  } = $props();

  let input = $state('');
  let busy = $state(false);
  let scrollEl = $state<HTMLDivElement | null>(null);
  let inputEl = $state<HTMLInputElement | null>(null);
  let cursor = $state(0);
  let completions = $state<ConsoleCompletion[]>([]);
  let selected = $state(0);
  let pathEntries = $state<string[] | null>(null);
  let pathListDir = $state<string | null>(null);

  const lines = $derived<ConsoleLine[]>($consoleLinesByTab[tabId] ?? []);
  const open = $derived(completions.length > 0);

  $effect(() => {
    void lines;
    void tick().then(() => {
      if (scrollEl) scrollEl.scrollTop = scrollEl.scrollHeight;
    });
  });

  async function refreshCompletions(nextInput: string, nextCursor: number) {
    const pathCtx = needsPathListing(nextInput, nextCursor);
    let entries = pathEntries;
    if (pathCtx) {
      const fs = getWorkspace();
      const scope = getConsoleScope(tabId);
      const listDir = pathCtx.listDir
        ? resolveConsolePath(scope.currentDir, pathCtx.listDir)
        : scope.currentDir;
      if (!fs) {
        entries = [];
      } else if (pathListDir !== listDir || entries == null) {
        try {
          const children = await fs.listChildNames(listDir);
          entries = children.map((c) => (c.kind === 'directory' ? `${c.name}/` : c.name));
          pathListDir = listDir;
          pathEntries = entries;
        } catch {
          entries = [];
          pathListDir = listDir;
          pathEntries = entries;
        }
      }
    } else {
      pathEntries = null;
      pathListDir = null;
      entries = null;
    }

    completions = consoleCompletions({
      value: nextInput,
      cursor: nextCursor,
      envKeys: getConsoleEnvKeys(tabId),
      env: getConsoleEnv(tabId),
      hasGit: get(hasGitStore),
      pathEntries: entries ?? undefined,
    });
    selected = 0;
  }

  function syncCursor() {
    cursor = inputEl?.selectionStart ?? input.length;
  }

  async function onInput(e: Event) {
    const el = e.currentTarget as HTMLInputElement;
    input = el.value;
    cursor = el.selectionStart ?? input.length;
    await refreshCompletions(input, cursor);
  }

  function applyCompletion(item: ConsoleCompletion) {
    input = `${input.slice(0, item.from)}${item.insert}${input.slice(item.to)}`;
    const nextCursor = item.from + item.insert.length;
    completions = [];
    pathEntries = null;
    pathListDir = null;
    void tick().then(() => {
      if (inputEl) {
        inputEl.focus();
        inputEl.setSelectionRange(nextCursor, nextCursor);
        cursor = nextCursor;
      }
    });
  }

  async function submit() {
    const source = input;
    if (busy || !source.trim()) return;
    busy = true;
    input = '';
    completions = [];
    pathEntries = null;
    pathListDir = null;
    try {
      await evalConsoleInput(tabId, source);
    } finally {
      busy = false;
      void tick().then(() => inputEl?.focus());
    }
  }

  function onKey(e: KeyboardEvent) {
    if (open) {
      if (e.key === 'ArrowDown') {
        e.preventDefault();
        selected = (selected + 1) % completions.length;
        return;
      }
      if (e.key === 'ArrowUp') {
        e.preventDefault();
        selected = (selected - 1 + completions.length) % completions.length;
        return;
      }
      if (e.key === 'Tab') {
        e.preventDefault();
        const item = completions[selected];
        if (item) applyCompletion(item);
        return;
      }
      if (e.key === 'Escape') {
        e.preventDefault();
        completions = [];
        return;
      }
    }
    if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault();
      void submit();
    }
  }
</script>

<div class="console" aria-label={$t('modules.console.aria')}>
  <div class="log" bind:this={scrollEl}>
    {#each lines as line (line.id)}
      <div class="line" class:log={line.kind === 'log'} class:info={line.kind === 'info'} class:warn={line.kind === 'warn'} class:error={line.kind === 'error'} class:input={line.kind === 'input'} class:result={line.kind === 'result'} class:system={line.kind === 'system'}>
        {#if line.kind === 'input'}
          <span class="prompt">&gt;</span>
        {/if}
        <pre class="text">{line.text}</pre>
      </div>
    {/each}
  </div>
  <div class="input-wrap">
    {#if open}
      <ul class="suggest" role="listbox" aria-label={$t('modules.console.suggest')}>
        {#each completions as item, i (item.label + item.from)}
          <li>
            <button
              type="button"
              class="suggest-item"
              class:active={i === selected}
              role="option"
              aria-selected={i === selected}
              onmousedown={(e) => {
                e.preventDefault();
                applyCompletion(item);
              }}
            >
              {item.label}
            </button>
          </li>
        {/each}
      </ul>
    {/if}
    <div class="input-row">
      <span class="prompt" aria-hidden="true">&gt;</span>
      <input
        type="text"
        class="input"
        bind:this={inputEl}
        bind:value={input}
        disabled={busy}
        placeholder={$t('modules.console.placeholder')}
        onkeydown={onKey}
        oninput={(e) => void onInput(e)}
        onclick={syncCursor}
        onkeyup={syncCursor}
        spellcheck="false"
        autocorrect="off"
        autocapitalize="off"
        autocomplete="off"
        writingsuggestions="false"
      />
    </div>
  </div>
</div>

<style>
  .console {
    display: flex;
    flex-direction: column;
    height: 100%;
    min-height: 0;
    font-family: 'Cascadia Code', 'Fira Code', Menlo, Consolas, monospace;
    font-size: 12px;
  }

  .log {
    flex: 1;
    min-height: 0;
    overflow: auto;
    padding: 6px 10px;
  }

  .line {
    display: flex;
    gap: 0.4rem;
    align-items: flex-start;
    margin: 0 0 2px;
  }

  .text {
    margin: 0;
    white-space: pre-wrap;
    word-break: break-word;
    font: inherit;
  }

  .prompt {
    color: var(--fg-muted);
    flex-shrink: 0;
    user-select: none;
  }

  .line.system {
    color: var(--fg-muted);
  }
  .line.warn {
    color: var(--warning, #b45309);
  }
  .line.error {
    color: var(--danger);
  }
  .line.result {
    color: var(--fg);
  }
  .line.input .text {
    color: var(--fg);
  }

  .input-wrap {
    position: relative;
    border-top: 1px solid var(--border);
  }

  .suggest {
    position: absolute;
    left: 10px;
    right: 10px;
    bottom: 100%;
    margin: 0 0 4px;
    padding: 4px 0;
    list-style: none;
    max-height: 160px;
    overflow: auto;
    background: var(--bg-elevated, var(--bg));
    border: 1px solid var(--border);
    border-radius: 6px;
    box-shadow: 0 4px 16px rgba(0, 0, 0, 0.18);
    z-index: 5;
  }

  .suggest-item {
    display: block;
    width: 100%;
    text-align: left;
    border: none;
    background: transparent;
    color: inherit;
    font: inherit;
    padding: 4px 10px;
    cursor: pointer;
  }

  .suggest-item.active,
  .suggest-item:hover {
    background: var(--bg-hover, rgba(127, 127, 127, 0.15));
  }

  .input-row {
    display: flex;
    align-items: center;
    gap: 0.4rem;
    padding: 4px 10px 8px;
  }

  .input {
    flex: 1;
    min-width: 0;
    border: none;
    background: transparent;
    color: inherit;
    font: inherit;
    outline: none;
    padding: 2px 0;
  }
</style>
