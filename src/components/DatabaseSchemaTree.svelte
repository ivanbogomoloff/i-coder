<script lang="ts">
  import { ChevronDown, ChevronRight, Database, Filter, RefreshCw, Table2, X } from 'lucide-svelte';
  import { tick } from 'svelte';
  import { filterSchemaDatabases } from '../lib/db/schema-filter';
  import type { DbSchemaPanel, DbSchemaTable } from '../lib/db/schema-panel';
  import { t } from '../lib/i18n';

  let { panel }: { panel: DbSchemaPanel } = $props();

  let schemaFilterEl = $state<HTMLInputElement | null>(null);

  const schemaQuery = $derived(panel.schemaFilter.trim());
  const visibleDatabases = $derived(filterSchemaDatabases(panel.tree?.databases ?? [], schemaQuery));

  function tableKey(item: DbSchemaTable): string {
    return `${item.database}\0${item.schema}\0${item.table}`;
  }

  function dbExpandedKey(name: string): string {
    return `db\0${name}`;
  }

  function schemaExpandedKey(database: string, schema: string): string {
    return `schema\0${database}\0${schema}`;
  }

  function groupExpandedKey(database: string, schema: string, group: 'tables' | 'views'): string {
    return `group\0${database}\0${schema}\0${group}`;
  }

  $effect(() => {
    if (panel.schemaFilterOpen) void tick().then(() => schemaFilterEl?.focus());
  });
</script>

<div
  class="schema-panel"
  oncontextmenu={(e) => {
    if (e.defaultPrevented) return;
    panel.openSchemaBgMenu(e);
  }}
>
  <header>
    <span class="schema-title">
      <span>{$t('modules.db.schema')}</span>
      <button
        class="tool"
        class:on={panel.schemaFilterOpen}
        type="button"
        title={panel.schemaFilterOpen ? $t('modules.db.hideFilter') : $t('modules.common.filter')}
        aria-label={panel.schemaFilterOpen ? $t('modules.db.hideFilter') : $t('modules.common.filter')}
        aria-pressed={panel.schemaFilterOpen}
        onclick={() => panel.toggleSchemaFilter()}
      >
        <Filter size={14} />
      </button>
    </span>
    <span class="head-tools">
      <button
        class="tool"
        type="button"
        title={$t('modules.db.refreshSchema')}
        aria-label={$t('modules.db.refreshSchema')}
        disabled={panel.treeBusy}
        onclick={() => panel.refreshTree()}
      >
        <RefreshCw size={14} />
      </button>
    </span>
  </header>
  {#if panel.schemaFilterOpen}
    <div class="schema-filter">
      <Filter size={14} aria-hidden="true" />
      <input
        bind:this={schemaFilterEl}
        type="search"
        placeholder={$t('modules.common.filter')}
        aria-label={$t('modules.db.schemaFilter')}
        autocomplete="off"
        spellcheck="false"
        value={panel.schemaFilter}
        oninput={(e) => panel.setSchemaFilter((e.currentTarget as HTMLInputElement).value)}
      />
      {#if panel.schemaFilter}
        <button
          class="tool"
          type="button"
          title={$t('modules.common.clear')}
          aria-label={$t('modules.db.clearFilter')}
          onclick={() => panel.setSchemaFilter('')}
        >
          <X size={14} />
        </button>
      {/if}
    </div>
  {/if}
  {#if panel.treeError}<p class="err">{panel.treeError}</p>{/if}
  {#if panel.treeBusy && !panel.tree}<p class="hint">{$t('modules.db.walkingSchema')}</p>{/if}
  {#if panel.tree?.truncated}<p class="hint">{$t('modules.db.first50')}</p>{/if}
  <div class="tree">
    {#each visibleDatabases as db (db.name)}
      {@const dbKey = dbExpandedKey(db.name)}
      {@const dbOpen = !!schemaQuery || !!panel.expanded[dbKey]}
      <button
        class="node db"
        type="button"
        aria-expanded={dbOpen}
        onclick={() => panel.toggleExpanded(dbKey)}
        oncontextmenu={(e) => panel.openDatabaseMenu(e, db.name)}
      >
        {#if dbOpen}
          <ChevronDown size={14} />
        {:else}
          <ChevronRight size={14} />
        {/if}
        <Database size={14} />
        <span>{db.name}</span>
      </button>
      {#if db.error}<p class="err nest">{db.error}</p>{/if}
      {#if dbOpen}
        {#each db.schemas as schema, schemaIndex (`${db.name}:${schema.name}:${schemaIndex}`)}
          {@const schemaKey = schemaExpandedKey(db.name, schema.name)}
          {@const schemaOpenNode = !!schemaQuery || !!panel.expanded[schemaKey]}
          {#if schema.name}
            <button
              class="node schema-name"
              type="button"
              aria-expanded={schemaOpenNode}
              onclick={() => panel.toggleExpanded(schemaKey)}
              oncontextmenu={(e) => panel.openSchemaMenu(e, db.name, schema.name)}
            >
              {#if schemaOpenNode}
                <ChevronDown size={14} />
              {:else}
                <ChevronRight size={14} />
              {/if}
              <span>{panel.schemaLabel(db, schema.name)}</span>
            </button>
          {/if}
          {#if !schema.name || schemaOpenNode}
            {#if schema.name}
              {#if schema.tables.length}
                {@const tablesKey = groupExpandedKey(db.name, schema.name, 'tables')}
                {@const tablesOpen = !!schemaQuery || !!panel.expanded[tablesKey]}
                <button
                  class="node group-name"
                  type="button"
                  aria-expanded={tablesOpen}
                  onclick={() => panel.toggleExpanded(tablesKey)}
                >
                  {#if tablesOpen}
                    <ChevronDown size={14} />
                  {:else}
                    <ChevronRight size={14} />
                  {/if}
                  <span>{$t('modules.db.tables')}</span>
                </button>
                {#if tablesOpen}
                  {#each schema.tables as table (table)}
                    {@const item = { database: db.name, schema: schema.name, table, relation: 'table' as const }}
                    <button
                      class="node table deeper"
                      class:active={panel.activeKey === tableKey(item)}
                      type="button"
                      onclick={() => panel.selectTable(item)}
                      oncontextmenu={(e) => panel.openTableMenu(e, item)}
                    >
                      <Table2 size={14} />
                      <span>{table}</span>
                    </button>
                  {/each}
                {/if}
              {/if}
              {#if schema.views.length}
                {@const viewsKey = groupExpandedKey(db.name, schema.name, 'views')}
                {@const viewsOpen = !!schemaQuery || !!panel.expanded[viewsKey]}
                <button
                  class="node group-name"
                  type="button"
                  aria-expanded={viewsOpen}
                  onclick={() => panel.toggleExpanded(viewsKey)}
                >
                  {#if viewsOpen}
                    <ChevronDown size={14} />
                  {:else}
                    <ChevronRight size={14} />
                  {/if}
                  <span>{$t('modules.db.views')}</span>
                </button>
                {#if viewsOpen}
                  {#each schema.views as view (view)}
                    {@const item = { database: db.name, schema: schema.name, table: view, relation: 'view' as const }}
                    <button
                      class="node table deeper"
                      class:active={panel.activeKey === tableKey(item)}
                      type="button"
                      onclick={() => panel.selectTable(item)}
                      oncontextmenu={(e) => panel.openTableMenu(e, item)}
                    >
                      <Table2 size={14} />
                      <span>{view}</span>
                    </button>
                  {/each}
                {/if}
              {/if}
            {:else}
              {#each schema.tables as table (table)}
                {@const item = { database: db.name, schema: schema.name, table, relation: 'table' as const }}
                <button
                  class="node table"
                  class:active={panel.activeKey === tableKey(item)}
                  type="button"
                  onclick={() => panel.selectTable(item)}
                  oncontextmenu={(e) => panel.openTableMenu(e, item)}
                >
                  <Table2 size={14} />
                  <span>{table}</span>
                </button>
              {/each}
            {/if}
          {/if}
        {/each}
      {/if}
    {/each}
  </div>
</div>

<style>
  .schema-panel {
    display: flex;
    flex-direction: column;
    min-height: 0;
    flex: 1;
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

  .head-tools {
    display: flex;
    align-items: center;
    gap: 0.1rem;
  }

  .schema-title {
    display: flex;
    align-items: center;
    gap: 0.15rem;
    min-width: 0;
  }

  .tool {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    width: 24px;
    height: 24px;
    padding: 0;
    border: none;
    border-radius: 4px;
    background: transparent;
    color: var(--fg-muted);
    cursor: pointer;
  }

  .tool:hover:not(:disabled) {
    background: var(--bg-hover);
    color: var(--fg);
  }

  .tool:disabled {
    opacity: 0.4;
    cursor: default;
  }

  .tool.on {
    color: var(--fg);
    background: var(--bg-elevated);
  }

  .schema-filter {
    display: flex;
    align-items: center;
    gap: 0.35rem;
    margin: 0.35rem 0.4rem 0;
    padding: 0 0.35rem;
    border: 1px solid var(--border);
    border-radius: 6px;
    background: var(--bg);
  }

  .schema-filter:focus-within {
    border-color: var(--accent-hover, var(--accent));
  }

  .schema-filter > :global(svg) {
    flex-shrink: 0;
    color: var(--fg-muted);
  }

  .schema-filter input {
    flex: 1;
    min-width: 0;
    padding: 0.28rem 0;
    border: none;
    outline: none;
    background: transparent;
    color: var(--fg);
    font: inherit;
    font-size: 0.8rem;
    text-transform: none;
    letter-spacing: normal;
  }

  .schema-filter input::-webkit-search-cancel-button {
    display: none;
  }

  .err {
    margin: 0.35rem 0.5rem;
    color: var(--danger);
    font-size: 0.8rem;
  }

  .hint {
    margin: 0.45rem 0.55rem;
    color: var(--fg-muted);
    font-size: 0.72rem;
  }

  .tree {
    overflow: auto;
    padding: 0.25rem 0;
    min-height: 0;
    flex: 1;
  }

  .node {
    display: flex;
    align-items: center;
    gap: 0.25rem;
    width: 100%;
    border: none;
    background: transparent;
    color: var(--fg);
    text-align: left;
    padding: 0.18rem 0.55rem;
    cursor: pointer;
    font: inherit;
    font-size: 0.8rem;
  }

  .node:hover {
    background: var(--bg-hover);
  }

  .node :global(svg) {
    flex: none;
  }

  .schema-name,
  .node.table {
    padding-left: 1.3rem;
  }

  .node.group-name {
    padding-left: 2rem;
  }

  .node.table.deeper {
    padding-left: 2.7rem;
  }

  .node.db {
    font-weight: 550;
  }

  .node.table.active {
    background: var(--accent-muted);
  }

  .err.nest {
    margin-left: 1rem;
  }
</style>
