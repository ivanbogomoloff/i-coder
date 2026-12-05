<script lang="ts">
  import { ChevronDown, ChevronRight } from 'lucide-svelte';
  import { onDestroy } from 'svelte';
  import { get } from 'svelte/store';
  import { openFileTab, openFiles } from '../lib/fs/editor';
  import { getWorkspace } from '../lib/fs/store';
  import {
    closeLspReferences,
    lspReferences,
    openLspLocation,
    type LspLocation,
    type LspReferencesState,
  } from '../lib/lsp/definition';
  import { REFERENCES_TAB } from '../lib/lsp/references-id';
  import {
    filterReferences,
    groupReferencesByDir,
    parseExcludePatterns,
    referenceKey,
  } from '../lib/lsp/reference-groups';
  import { referencePreviewLines, type ReferencePreviewLine } from '../lib/lsp/reference-preview';
  import { ui } from '../lib/stores/app';
import { t } from '../lib/i18n';

  let previews = $state<Record<string, ReferencePreviewLine[] | null>>({});
  let excludeInput = $state('');
  let collapsedDirs = $state<Record<string, boolean>>({});

  const refs = $derived($lspReferences);
  const excludePatterns = $derived(parseExcludePatterns(excludeInput));
  const visibleItems = $derived(refs ? filterReferences(refs.items, excludePatterns) : []);
  const groups = $derived(groupReferencesByDir(visibleItems));
  const title = $derived.by(() => {
    if (!refs) return $t('editor.refs.title');
    const total = refs.items.length;
    if (excludePatterns.length) {
      return $t('editor.refs.titleFiltered', { visible: visibleItems.length, total });
    }
    return $t('editor.refs.titleCount', { count: visibleItems.length });
  });

  function fileLabel(item: LspLocation): string {
    const slash = item.path.lastIndexOf('/');
    const name = slash >= 0 ? item.path.slice(slash + 1) : item.path;
    return `${name}:${item.line}:${item.column + 1}`;
  }

  function dirLabel(dir: string): string {
    return dir === '.' ? '/' : dir;
  }

  function toggleDir(dir: string) {
    collapsedDirs = { ...collapsedDirs, [dir]: !collapsedDirs[dir] };
  }

  async function textForPath(path: string, state: LspReferencesState): Promise<string | null> {
    try {
      if (path === state.from) return state.fromText;
      const open = get(openFiles).find((file) => file.path === path);
      if (open) return open.content;
      const fs = getWorkspace();
      if (!fs) return null;
      return await fs.readFile(path);
    } catch {
      return null;
    }
  }

  $effect(() => {
    const current = refs;
    let cancelled = false;
    excludeInput = '';
    collapsedDirs = {};
    if (!current) {
      previews = {};
      return;
    }
    previews = {};
    const paths = [...new Set(current.items.map((item) => item.path))];
    void Promise.all(paths.map(async (path) => [path, await textForPath(path, current)] as const)).then((entries) => {
      if (cancelled) return;
      const loaded: Record<string, string | null> = {};
      for (const [path, text] of entries) loaded[path] = text;
      const next: Record<string, ReferencePreviewLine[] | null> = {};
      for (const item of current.items) {
        const text = loaded[item.path];
        next[referenceKey(item)] = text == null ? null : referencePreviewLines(text, item.line, item.endLine);
      }
      previews = next;
    });
    return () => {
      cancelled = true;
    };
  });

  onDestroy(() => {
    const state = get(ui);
    const open = state.openTabs.includes(REFERENCES_TAB) || !!state.split?.tabs.includes(REFERENCES_TAB);
    if (!open) closeLspReferences();
  });

  async function open(item: LspLocation) {
    const current = refs;
    if (!current) return;
    await openLspLocation(current.from, item);
    // The references tab is showing, so focus the file even when the hit is in it.
    if (item.path === current.from) await openFileTab(item.path);
  }
</script>

<div class="refs">
  <p class="refs-title">{title}</p>
  <label class="refs-exclude">
    <input
      type="text"
      placeholder="Exclude: vendor/**, *.test.php"
      aria-label={$t('editor.refs.exclude')}
      bind:value={excludeInput}
      spellcheck="false"
      autocomplete="off"
    />
  </label>
  {#if !refs || groups.length === 0}
    <p class="refs-empty">{refs ? $t('editor.refs.emptyFiltered') : $t('editor.refs.empty')}</p>
  {:else}
    <div class="refs-list">
      {#each groups as group (group.dir)}
        <section class="refs-group">
          <button
            class="refs-dir"
            type="button"
            aria-expanded={!collapsedDirs[group.dir]}
            onclick={() => toggleDir(group.dir)}
          >
            <span class="refs-chev" aria-hidden="true">
              {#if collapsedDirs[group.dir]}
                <ChevronRight size={14} />
              {:else}
                <ChevronDown size={14} />
              {/if}
            </span>
            <span class="refs-dir-path">{dirLabel(group.dir)}</span>
            <span class="refs-dir-count">{group.items.length}</span>
          </button>
          {#if !collapsedDirs[group.dir]}
            <ul class="refs-group-list">
              {#each group.items as item, i (`${referenceKey(item)}:${i}`)}
                {@const preview = previews[referenceKey(item)]}
                <li class="refs-card">
                  <button class="refs-item" type="button" onclick={() => void open(item)}>
                    <span class="refs-path">{fileLabel(item)}</span>
                  </button>
                  {#if preview?.length}
                    <button class="refs-snippet-open" type="button" onclick={() => void open(item)}>
                      <span class="refs-snippet">
                        {#each preview as row (row.line)}
                          <span class="snippet-line" class:match={row.hit}>
                            <span class="snippet-no">{row.line}</span>
                            <span class="snippet-text">{row.text}</span>
                          </span>
                        {/each}
                      </span>
                    </button>
                  {/if}
                </li>
              {/each}
            </ul>
          {/if}
        </section>
      {/each}
    </div>
  {/if}
</div>

<style>
  .refs {
    display: flex;
    flex-direction: column;
    height: 100%;
    min-height: 0;
    box-sizing: border-box;
    padding: 0.75rem 0.9rem 0.7rem;
  }

  .refs-title {
    margin: 0 0 0.65rem;
    font-size: 0.85rem;
  }

  .refs-exclude {
    display: block;
    margin: 0 0 0.65rem;
  }

  .refs-exclude input {
    width: 100%;
    box-sizing: border-box;
    font: inherit;
    font-family: var(--font-mono, ui-monospace, monospace);
    font-size: 0.8rem;
    color: var(--fg);
    background: var(--bg);
    border: 1px solid var(--border);
    border-radius: 6px;
    padding: 0.4rem 0.6rem;
  }

  .refs-empty {
    margin: 0.15rem 0 0;
    color: var(--fg-muted);
    font-size: 0.85rem;
  }

  .refs-list {
    margin: 0;
    padding: 0;
    flex: 1;
    min-height: 0;
    overflow: auto;
    display: flex;
    flex-direction: column;
    gap: 0.55rem;
    min-width: 0;
  }

  .refs-group {
    min-width: 0;
  }

  .refs-dir {
    appearance: none;
    display: flex;
    align-items: center;
    gap: 0.35rem;
    width: 100%;
    padding: 0.2rem 0.25rem;
    border: none;
    border-radius: 4px;
    background: transparent;
    color: var(--fg-muted);
    cursor: pointer;
    font: inherit;
    font-family: var(--font-mono, ui-monospace, monospace);
    font-size: 0.78rem;
    text-align: left;
  }

  .refs-dir:hover {
    color: var(--fg);
    background: var(--bg-elevated);
  }

  .refs-chev {
    display: inline-flex;
    flex-shrink: 0;
  }

  .refs-dir-path {
    word-break: break-all;
  }

  .refs-dir-count {
    margin-left: auto;
    flex-shrink: 0;
    opacity: 0.75;
    font-variant-numeric: tabular-nums;
  }

  .refs-group-list {
    list-style: none;
    margin: 0.15rem 0 0;
    padding: 0 0 0 1.05rem;
    display: flex;
    flex-direction: column;
    gap: 0.35rem;
    min-width: 0;
  }

  .refs-card {
    display: flex;
    flex-direction: column;
    align-items: flex-start;
    width: 100%;
    min-width: 0;
  }

  .refs-item {
    appearance: none;
    width: 100%;
    max-width: 100%;
    min-width: 0;
    text-align: left;
    background: transparent;
    border: 1px solid transparent;
    border-radius: 6px;
    color: var(--fg);
    cursor: pointer;
    font: inherit;
    font-size: 0.85rem;
    padding: 0.4rem 0.6rem;
  }

  .refs-item:hover {
    border-color: var(--border);
    background: var(--bg-elevated);
  }

  .refs-path {
    font-family: var(--font-mono, ui-monospace, monospace);
    word-break: break-all;
  }

  .refs-snippet-open {
    appearance: none;
    display: block;
    width: 100%;
    max-width: 100%;
    min-width: 0;
    margin: 0;
    padding: 0.15rem 0.6rem 0.35rem;
    text-align: left;
    background: transparent;
    border: 1px solid transparent;
    border-radius: 6px;
    color: inherit;
    cursor: pointer;
    font: inherit;
  }

  .refs-snippet-open:hover {
    border-color: var(--border);
    background: var(--bg-elevated);
  }

  .refs-snippet {
    display: block;
    width: 100%;
    max-width: 100%;
    font-family: var(--editor-font, var(--font-mono));
    font-size: var(--editor-font-size, 13.5px);
    line-height: var(--editor-line-height, 21px);
    color: var(--fg-muted);
    overflow-x: auto;
  }

  .snippet-line {
    display: flex;
    gap: 0.45rem;
    width: max-content;
    min-width: 100%;
    border-radius: 3px;
    white-space: pre;
  }

  .snippet-line.match {
    background: var(--accent-muted, rgba(127, 127, 127, 0.16));
    color: var(--fg);
  }

  .snippet-no {
    flex-shrink: 0;
    width: 2.4rem;
    text-align: right;
    opacity: 0.75;
  }

  .snippet-text {
    white-space: pre;
  }
</style>
