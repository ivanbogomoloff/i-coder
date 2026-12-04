<script lang="ts">
  import { get } from 'svelte/store';
  import { untrack } from 'svelte';
  import { ChevronRight, ChevronDown, Folder, Settings } from 'lucide-svelte';
  import { t } from '../lib/i18n';
  import { fsStore } from '../lib/fs/store';
  import { shouldIgnorePath } from '../lib/llm/context-filter';
  import { currentProjectKey } from '../lib/stores/project-history';
  import { embeddingPrefs, type DirIndexRule } from '../lib/embedding/prefs';
  import { dirState, excludeGlobsFor, withDirRule, type DirSource } from '../lib/embedding/indexable';
  import { updateProjectIndexDirs } from '../lib/embedding/service';

  /** Child folders by parent path (`''` is the root). Loaded when a folder is first expanded. */
  let childrenByDir = $state<Record<string, string[] | undefined>>({});
  /** Folder rows expanded to show subfolders. Separate from the file tree's expansion. */
  let expanded = $state<Record<string, boolean>>({});
  /** Folder rows whose settings panel (gear) is open. */
  let settingsOpen = $state<Record<string, boolean>>({});
  let drafts = $state<Record<string, string>>({});
  let error = $state('');

  const rules = $derived($embeddingPrefs.dirs ?? {});

  function sourceLabel(source: DirSource): string {
    if (source === 'user') return get(t)('lib.embedding.folder.source.user');
    if (source === 'preset') return get(t)('lib.embedding.folder.source.preset');
    return get(t)('lib.embedding.folder.source.default');
  }

  function childName(path: string): string {
    return path.slice(path.lastIndexOf('/') + 1);
  }

  async function loadDir(dir: string): Promise<void> {
    const fs = get(fsStore);
    if (!fs) return;
    try {
      const items = await fs.listChildNames(dir);
      childrenByDir[dir] = items
        .filter((item) => item.kind === 'directory')
        .map((item) => (dir ? `${dir}/${item.name}` : item.name))
        .filter((path) => !shouldIgnorePath(path, true, fs.gitignore))
        .sort((a, b) => a.localeCompare(b));
    } catch (err) {
      error = err instanceof Error ? err.message : String(err);
    }
  }

  // A new workspace starts with an empty tree: root is loaded, the rest on demand.
  $effect(() => {
    if (!$fsStore) return;
    untrack(() => {
      childrenByDir = {};
      expanded = {};
      settingsOpen = {};
      void loadDir('');
    });
  });

  async function toggle(path: string): Promise<void> {
    expanded[path] = !expanded[path];
    if (expanded[path] && childrenByDir[path] === undefined) await loadDir(path);
  }

  async function patchRule(path: string, patch: Partial<DirIndexRule>): Promise<void> {
    const projectKey = currentProjectKey();
    if (!projectKey) return;
    error = '';
    const next = withDirRule(get(embeddingPrefs).dirs ?? {}, path, patch);
    try {
      await updateProjectIndexDirs(projectKey, next);
    } catch (err) {
      error = err instanceof Error ? err.message : String(err);
    }
  }

  function setInclude(path: string, value: boolean | undefined): void {
    void patchRule(path, { include: value });
  }

  function addGlob(path: string): void {
    const glob = (drafts[path] ?? '').trim();
    drafts[path] = '';
    if (!glob) return;
    const current = rules[path]?.excludeGlobs ?? [];
    if (current.includes(glob)) return;
    void patchRule(path, { excludeGlobs: [...current, glob] });
  }

  function removeGlob(path: string, glob: string): void {
    const current = rules[path]?.excludeGlobs ?? [];
    void patchRule(path, { excludeGlobs: current.filter((g) => g !== glob) });
  }

  function sourceText(path: string, source: DirSource): string {
    if (source === 'user' && rules[path]?.include === undefined) return get(t)('lib.embedding.folder.fromParent');
    return sourceLabel(source);
  }
</script>

<div class="wrap">
  <p class="hint">{$t('lib.embedding.folder.hint')}</p>
  {#if !$fsStore}
    <p class="hint">{$t('lib.embedding.folder.openProject')}</p>
  {:else}
    {#snippet branch(dir: string, depth: number)}
      <ul class="tree" style:--d={depth}>
        {#each childrenByDir[dir] ?? [] as path (path)}
          {@const state = dirState(path, rules)}
          {@const own = rules[path]}
          <li>
            <div class="row" class:off={!state.on} data-path={path}>
              <button
                class="chev"
                type="button"
                aria-label={expanded[path] ? $t('lib.embedding.folder.collapse') : $t('lib.embedding.folder.expand')}
                onclick={() => void toggle(path)}
              >
                {#if expanded[path]}
                  <ChevronDown size={14} />
                {:else}
                  <ChevronRight size={14} />
                {/if}
              </button>
              <span class="node-icon" aria-hidden="true">
                <Folder size={15} strokeWidth={2} />
              </span>
              <button class="name" type="button" onclick={() => void toggle(path)}>{childName(path)}</button>
              <button
                class="gear"
                class:has-rule={own !== undefined}
                class:active={settingsOpen[path]}
                type="button"
                title={$t('lib.embedding.folder.settings')}
                aria-label={$t('lib.embedding.folder.settings')}
                aria-expanded={!!settingsOpen[path]}
                onclick={() => (settingsOpen[path] = !settingsOpen[path])}
              >
                <Settings size={14} />
              </button>
              <input
                class="check"
                type="checkbox"
                checked={state.on}
                title={$t('lib.embedding.folder.indexFolder')}
                aria-label={$t('lib.embedding.folder.indexFolder')}
                onchange={(e) => setInclude(path, e.currentTarget.checked)}
              />
            </div>
            {#if settingsOpen[path]}
              <div class="settings">
                <div class="src-line">
                  <span class="src">{sourceText(path, state.source)}</span>
                  {#if own?.include !== undefined}
                    <button class="reset" type="button" onclick={() => setInclude(path, undefined)}>{$t('lib.embedding.folder.reset')}</button>
                  {/if}
                </div>
                <div class="formats">
                  <span class="lbl">{$t('lib.embedding.folder.allFormatsExcept')}</span>
                  {#each excludeGlobsFor(path, rules) as item (item.from + ' ' + item.glob)}
                    {#if item.from === path}
                      <button class="chip" type="button" title={$t('lib.embedding.folder.remove')} onclick={() => removeGlob(path, item.glob)}>
                        {item.glob} ×
                      </button>
                    {:else}
                      <span class="chip inherited" title={$t('lib.embedding.folder.inherited', { path: item.from || '/' })}>{item.glob}</span>
                    {/if}
                  {/each}
                  <input
                    class="glob"
                    placeholder="*.json"
                    bind:value={drafts[path]}
                    spellcheck="false"
                    autocorrect="off"
                    autocapitalize="off"
                    autocomplete="off"
                    writingsuggestions="false"
                    onkeydown={(e) => {
                      if (e.key === 'Enter') {
                        e.preventDefault();
                        addGlob(path);
                      }
                    }}
                  />
                </div>
              </div>
            {/if}
            {#if expanded[path]}
              {@render branch(path, depth + 1)}
            {/if}
          </li>
        {/each}
      </ul>
    {/snippet}
    {@render branch('', 0)}
    {#if !(childrenByDir[''] ?? []).length}
      <p class="hint">{$t('lib.embedding.folder.empty')}</p>
    {/if}
  {/if}
  {#if error}<p class="err">{error}</p>{/if}
</div>

<style>
  .wrap {
    margin-top: 0.5rem;
  }
  .hint { color: var(--muted); font-size: 0.85rem; }
  .err { color: var(--danger, #c44); }

  .tree {
    list-style: none;
    margin: 0;
    padding: 0;
  }
  .tree li {
    min-width: 0;
  }

  .row {
    width: 100%;
    min-width: 0;
    display: flex;
    align-items: center;
    gap: 4px;
    color: var(--fg);
    padding: 0.28rem 8px 0.28rem calc(8px + var(--d, 0) * 18px);
    border-radius: 6px;
  }
  .row:hover {
    background: var(--bg-hover);
  }
  .row.off .name {
    color: var(--fg-muted);
  }

  .chev {
    width: 14px;
    min-width: 14px;
    height: 14px;
    flex: 0 0 14px;
    display: inline-flex;
    align-items: center;
    justify-content: center;
    border: none;
    background: none;
    color: var(--fg);
    padding: 0;
    cursor: pointer;
  }
  .chev :global(svg) {
    display: block;
    width: 14px;
    height: 14px;
    flex-shrink: 0;
  }

  .node-icon {
    width: 15px;
    height: 15px;
    flex: 0 0 15px;
    display: inline-flex;
    align-items: center;
    justify-content: center;
    color: var(--fg);
  }
  .node-icon :global(svg) {
    display: block;
    width: 15px;
    height: 15px;
    flex-shrink: 0;
    stroke-width: 2;
  }

  .name {
    flex: 1;
    min-width: 0;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
    border: none;
    background: none;
    color: inherit;
    padding: 0;
    text-align: left;
    font-family: var(--tree-font, var(--font-sans));
    font-size: var(--tree-font-size, 0.85rem);
    cursor: pointer;
  }

  .gear {
    position: relative;
    display: inline-flex;
    align-items: center;
    justify-content: center;
    flex-shrink: 0;
    width: 20px;
    height: 20px;
    border: none;
    border-radius: 4px;
    background: none;
    color: var(--fg-muted);
    padding: 0;
    cursor: pointer;
    opacity: 0.45;
  }
  .row:hover .gear,
  .gear.active,
  .gear.has-rule {
    opacity: 1;
  }
  .gear:hover,
  .gear.active {
    background: var(--bg-hover);
    color: var(--fg);
  }
  .gear.has-rule::after {
    content: '';
    position: absolute;
    top: 2px;
    right: 2px;
    width: 4px;
    height: 4px;
    border-radius: 50%;
    background: var(--accent);
  }

  .check {
    flex-shrink: 0;
    margin: 0;
    cursor: pointer;
    accent-color: var(--accent);
  }

  .settings {
    padding: 0.2rem 8px 0.4rem calc(8px + var(--d, 0) * 18px + 22px);
    display: flex;
    flex-direction: column;
    gap: 0.3rem;
  }
  .src-line {
    display: flex;
    align-items: center;
    gap: 0.5rem;
  }
  .src { color: var(--muted); font-size: 0.8rem; }
  .reset {
    border: none;
    background: none;
    color: var(--muted);
    text-decoration: underline;
    cursor: pointer;
    font-size: 0.8rem;
    padding: 0;
  }
  .formats {
    display: flex;
    gap: 0.35rem;
    align-items: center;
    flex-wrap: wrap;
  }
  .lbl { color: var(--muted); font-size: 0.8rem; }
  .chip {
    border: 1px solid var(--border);
    border-radius: 4px;
    padding: 0.05rem 0.35rem;
    font-size: 0.8rem;
    background: none;
    color: var(--fg);
    cursor: pointer;
  }
  .chip.inherited {
    cursor: default;
    color: var(--muted);
    border-style: dashed;
  }
  .glob {
    border: 1px solid var(--border);
    border-radius: 4px;
    padding: 0.1rem 0.35rem;
    font-size: 0.8rem;
    background: none;
    color: var(--fg);
    width: 7rem;
  }
</style>
