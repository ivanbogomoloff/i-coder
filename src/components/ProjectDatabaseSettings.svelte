<script lang="ts">
  import { Copy, Pencil, Plus, Trash2 } from 'lucide-svelte';
  import { dbConfigOf, dbTest } from '../lib/db/api';
  import {
    copyConnectionName,
    dbConnections,
    defaultPort,
    saveDbConnections,
  } from '../lib/db/connections';
  import { dbTabId } from '../lib/db/tab';
  import type { DbConnection, DbEngine } from '../lib/db/types';
  import { closeFileTab } from '../lib/fs/editor';
  import { currentProjectKey } from '../lib/stores/project-history';
  import Dialog from './Dialog.svelte';
  import { t, tr } from '../lib/i18n';

  const projectKey = currentProjectKey();

  let editing = $state(false);
  let draftId = $state('');
  let name = $state('');
  let engine = $state<DbEngine>('postgresql');
  let host = $state('127.0.0.1');
  let port = $state('5432');
  let user = $state('');
  let password = $state('');
  let database = $state('');
  let ssl = $state(false);
  let portTouched = $state(false);
  let testing = $state(false);
  let status = $state('');
  let error = $state('');
  let deleteTarget = $state<DbConnection | null>(null);

  function fill(conn: DbConnection, touched: boolean) {
    editing = true;
    draftId = conn.id;
    name = conn.name;
    engine = conn.engine;
    host = conn.host;
    port = String(conn.port);
    user = conn.user;
    password = conn.password;
    database = conn.database;
    ssl = conn.ssl;
    portTouched = touched;
    error = '';
    status = '';
  }

  function startAdd() {
    fill(
      {
        id: crypto.randomUUID(),
        name: '',
        engine: 'postgresql',
        host: '127.0.0.1',
        port: defaultPort('postgresql'),
        user: '',
        password: '',
        database: '',
        ssl: false,
      },
      false,
    );
  }

  function onEngineChange(next: string) {
    const value: DbEngine = next === 'mariadb' ? 'mariadb' : 'postgresql';
    engine = value;
    if (!portTouched) port = String(defaultPort(value));
  }

  function draft(): DbConnection | null {
    const portNum = Number(port);
    if (!name.trim() || !host.trim() || !user.trim() || !database.trim()) {
      error = tr('settings.db.required');
      return null;
    }
    if (!Number.isInteger(portNum) || portNum < 1 || portNum > 65535) {
      error = tr('settings.db.portRange');
      return null;
    }
    return {
      id: draftId,
      name: name.trim(),
      engine,
      host: host.trim(),
      port: portNum,
      user: user.trim(),
      password,
      database: database.trim(),
      ssl,
    };
  }

  async function persist(list: DbConnection[]): Promise<boolean> {
    if (!projectKey) {
      error = tr('settings.common.openProjectFirst');
      return false;
    }
    await saveDbConnections(projectKey, list);
    return true;
  }

  async function onSave() {
    error = '';
    status = '';
    const next = draft();
    if (!next) return;
    const list = [...$dbConnections];
    const idx = list.findIndex((item) => item.id === next.id);
    if (idx >= 0) list[idx] = next;
    else list.push(next);
    if (!(await persist(list))) return;
    status = tr('settings.common.saved');
    editing = false;
  }

  async function onTest() {
    error = '';
    status = '';
    const next = draft();
    if (!next) return;
    testing = true;
    try {
      await dbTest(dbConfigOf(next));
      status = tr('settings.db.connected');
    } catch (err) {
      error = err instanceof Error ? err.message : String(err);
    } finally {
      testing = false;
    }
  }

  async function onCopy(conn: DbConnection) {
    error = '';
    status = '';
    const copy: DbConnection = {
      ...conn,
      id: crypto.randomUUID(),
      name: copyConnectionName(conn.name, $dbConnections.map((item) => item.name)),
    };
    if (!(await persist([...$dbConnections, copy]))) return;
    if (!editing) fill(copy, true);
    status = tr('settings.common.copied');
  }

  async function confirmDelete() {
    const target = deleteTarget;
    deleteTarget = null;
    if (!target) return;
    error = '';
    status = '';
    closeFileTab(dbTabId(target.id));
    if (!(await persist($dbConnections.filter((item) => item.id !== target.id)))) return;
    if (draftId === target.id) editing = false;
    status = tr('settings.common.deleted');
  }
</script>

<section class="db-settings">
  <div class="db-head">
    <h3>{$t('settings.project.section.databases')}</h3>
    <button class="btn btn-sm" type="button" disabled={!projectKey} onclick={startAdd}>
      <Plus size={14} /> {$t('settings.common.add')}
    </button>
  </div>

  {#if !projectKey}
    <p class="hint">{$t('settings.db.open')}</p>
  {:else if $dbConnections.length === 0}
    <p class="hint">{$t('settings.db.empty')}</p>
  {:else}
    <ul class="db-list">
      {#each $dbConnections as conn (conn.id)}
        <li>
          <div>
            <span class="db-name">{conn.name}</span>
            <span class="hint">{conn.engine} · {conn.user}@{conn.host}:{conn.port}/{conn.database}</span>
          </div>
          <div class="db-actions">
            <button class="icon-btn" type="button" title={$t('settings.common.edit')} aria-label={$t('settings.common.edit')} onclick={() => fill(conn, true)}>
              <Pencil size={14} />
            </button>
            <button class="icon-btn" type="button" title={$t('settings.common.copy')} aria-label={$t('settings.common.copy')} onclick={() => void onCopy(conn)}>
              <Copy size={14} />
            </button>
            <button class="icon-btn danger" type="button" title={$t('settings.common.delete')} aria-label={$t('settings.common.delete')} onclick={() => (deleteTarget = conn)}>
              <Trash2 size={14} />
            </button>
          </div>
        </li>
      {/each}
    </ul>
  {/if}

  {#if editing}
    <div class="db-form">
      <label class="field">
        <span>{$t('settings.common.nameShort')}</span>
        <input bind:value={name} spellcheck="false" autocomplete="off" />
      </label>
      <label class="field">
        <span>{$t('settings.db.engine')}</span>
        <select value={engine} onchange={(e) => onEngineChange((e.currentTarget as HTMLSelectElement).value)}>
          <option value="postgresql">postgresql</option>
          <option value="mariadb">mariadb</option>
        </select>
      </label>
      <div class="db-row">
        <label class="field grow">
          <span>{$t('settings.db.host')}</span>
          <input bind:value={host} spellcheck="false" autocomplete="off" />
        </label>
        <label class="field port">
          <span>{$t('settings.db.port')}</span>
          <input
            bind:value={port}
            inputmode="numeric"
            spellcheck="false"
            autocomplete="off"
            oninput={() => (portTouched = true)}
          />
        </label>
      </div>
      <label class="field">
        <span>{$t('settings.db.user')}</span>
        <input bind:value={user} spellcheck="false" autocomplete="off" />
      </label>
      <label class="field">
        <span>{$t('settings.db.password')}</span>
        <input type="password" bind:value={password} autocomplete="off" />
      </label>
      <label class="field">
        <span>{$t('settings.db.database')}</span>
        <input bind:value={database} spellcheck="false" autocomplete="off" />
      </label>
      <label class="check-row">
        <input type="checkbox" bind:checked={ssl} />
        <span>SSL</span>
      </label>
      <div class="db-form-actions">
        <button class="btn btn-sm btn-ghost" type="button" disabled={testing} onclick={() => void onTest()}>{$t('settings.common.check')}</button>
        <button class="btn btn-sm" type="button" onclick={() => void onSave()}>{$t('settings.common.save')}</button>
        <button class="btn btn-sm btn-ghost" type="button" onclick={() => (editing = false)}>{$t('settings.common.cancel')}</button>
      </div>
    </div>
  {/if}

  {#if status}<p class="hint">{status}</p>{/if}
  {#if error}<p class="db-error">{error}</p>{/if}
</section>

<Dialog open={deleteTarget != null} title={$t('settings.db.deleteTitle')} onClose={() => (deleteTarget = null)}>
  <p>{$t('settings.db.deleteBody', { name: deleteTarget?.name ?? '' })}</p>
  <div class="dialog-actions">
    <button class="btn btn-ghost" type="button" onclick={() => (deleteTarget = null)}>{$t('settings.common.cancel')}</button>
    <button class="btn btn-danger" type="button" onclick={() => void confirmDelete()}>{$t('settings.common.delete')}</button>
  </div>
</Dialog>

<style>
  .db-settings h3 {
    margin: 0;
    font-size: 0.95rem;
  }

  .db-head {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 0.75rem;
    margin-bottom: 0.75rem;
  }

  .hint {
    color: var(--fg-muted);
    font-size: 0.8rem;
  }

  .db-list {
    list-style: none;
    margin: 0 0 1rem;
    padding: 0;
    display: flex;
    flex-direction: column;
    gap: 0.4rem;
  }

  .db-list li {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 0.75rem;
    padding: 0.45rem 0.55rem;
    border: 1px solid var(--border);
    border-radius: 8px;
    min-width: 0;
  }

  .db-list li > div:first-child {
    min-width: 0;
  }

  .db-name {
    display: block;
    font-weight: 550;
  }

  .db-actions {
    display: flex;
    gap: 0.2rem;
    flex-shrink: 0;
  }

  .icon-btn {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    width: 28px;
    height: 28px;
    padding: 0;
    border: none;
    border-radius: 6px;
    background: transparent;
    color: var(--fg-muted);
    cursor: pointer;
  }

  .icon-btn:hover {
    background: var(--bg-hover);
    color: var(--fg);
  }

  .icon-btn.danger:hover {
    color: var(--danger);
  }

  .db-form {
    margin-top: 0.5rem;
  }

  .db-row {
    display: flex;
    flex-wrap: wrap;
    gap: 0.75rem;
  }

  .grow {
    flex: 1 1 10rem;
    min-width: 0;
  }

  .port {
    width: 7rem;
    max-width: 100%;
  }

  .check-row {
    display: flex;
    align-items: center;
    gap: 0.45rem;
    margin-bottom: 0.9rem;
  }

  .db-form-actions {
    display: flex;
    flex-wrap: wrap;
    gap: 0.45rem;
  }

  .db-error {
    color: var(--danger);
    font-size: 0.85rem;
  }

  .dialog-actions {
    display: flex;
    justify-content: flex-end;
    gap: 0.5rem;
    margin-top: 1rem;
  }
</style>
