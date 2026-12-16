<script lang="ts">
  import { Database } from 'lucide-svelte';
  import { dbConnections } from '../lib/db/connections';
  import { dbSchemaPanels } from '../lib/db/schema-panel';
  import { dbTabId } from '../lib/db/tab';
  import { showTab } from '../lib/fs/editor';
  import { t } from '../lib/i18n';
  import DatabaseSchemaTree from './DatabaseSchemaTree.svelte';

  let { activeConnectionId }: { activeConnectionId: string | null } = $props();

  const panel = $derived(activeConnectionId ? ($dbSchemaPanels[activeConnectionId] ?? null) : null);
</script>

<div class="db-sidebar">
  <div class="servers">
    <header>{$t('shell.nav.databases')}</header>
    <ul>
      {#each $dbConnections as conn (conn.id)}
        <li>
          <button
            type="button"
            class:active={conn.id === activeConnectionId}
            onclick={() => showTab(dbTabId(conn.id))}
          >
            <Database size={14} />
            <span class="name">{conn.name}</span>
            <span class="meta">{conn.engine}</span>
          </button>
        </li>
      {/each}
    </ul>
  </div>
  {#if panel}
    <DatabaseSchemaTree {panel} />
  {:else}
    <p class="hint">{$t('modules.db.pickServer')}</p>
  {/if}
</div>

<style>
  .db-sidebar {
    display: flex;
    flex-direction: column;
    height: 100%;
    min-height: 0;
  }

  .servers {
    flex: none;
    border-bottom: 1px solid var(--border);
  }

  header {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 0.4rem;
    padding: 0.35rem 0.5rem;
    border-bottom: 1px solid var(--border);
    font-size: 0.75rem;
    color: var(--fg-muted);
    text-transform: uppercase;
    letter-spacing: 0.04em;
  }

  ul {
    list-style: none;
    margin: 0;
    padding: 0.25rem;
    max-height: 9rem;
    overflow: auto;
  }

  li > button {
    display: flex;
    align-items: center;
    gap: 0.35rem;
    width: 100%;
    border: none;
    background: transparent;
    color: var(--fg);
    text-align: left;
    border-radius: 6px;
    padding: 0.3rem 0.4rem;
    cursor: pointer;
    font: inherit;
    font-size: 0.8rem;
  }

  li > button:hover {
    background: var(--bg-hover);
  }

  li > button.active {
    background: var(--accent-muted);
  }

  li > button :global(svg) {
    flex: none;
    color: var(--fg-muted);
  }

  .name {
    flex: 1;
    min-width: 0;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }

  .meta {
    flex: none;
    color: var(--fg-muted);
    font-size: 0.7rem;
    text-transform: lowercase;
  }

  .hint {
    margin: 0.45rem 0.55rem;
    color: var(--fg-muted);
    font-size: 0.72rem;
  }
</style>
