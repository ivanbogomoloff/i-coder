<script lang="ts">
  import { Copy, Pencil, Plus, Trash2 } from 'lucide-svelte';
  import {
    copySshConnectionName,
    defaultSshPort,
    saveSshConnections,
    sshConnections,
  } from '../lib/ssh/connections';
  import { testSshConnection } from '../lib/ssh/session';
  import { sshClose } from '../lib/ssh/api';
  import { forgetRemoteSession } from '../lib/ssh/remote-fs';
  import { remoteTabId } from '../lib/ssh/tab';
  import type { SshAuth, SshConnection, SshProtocol } from '../lib/ssh/types';
  import { closeFileTab, openFiles } from '../lib/fs/editor';
  import { currentProjectKey } from '../lib/stores/project-history';
  import { get } from 'svelte/store';
  import Dialog from './Dialog.svelte';
  import { t, tr } from '../lib/i18n';

  const projectKey = currentProjectKey();

  let editing = $state(false);
  let draftId = $state('');
  let name = $state('');
  let protocol = $state<SshProtocol>('sftp');
  let host = $state('127.0.0.1');
  let port = $state(String(defaultSshPort()));
  let user = $state('');
  let auth = $state<SshAuth>('password');
  let password = $state('');
  let keyPath = $state('');
  let passphrase = $state('');
  let remoteRoot = $state('/');
  let mappingEnabled = $state(false);
  let localRoot = $state('');
  let testing = $state(false);
  let status = $state('');
  let error = $state('');
  let deleteTarget = $state<SshConnection | null>(null);

  function fill(conn: SshConnection) {
    editing = true;
    draftId = conn.id;
    name = conn.name;
    protocol = conn.protocol;
    host = conn.host;
    port = String(conn.port);
    user = conn.user;
    auth = conn.auth;
    password = conn.password;
    keyPath = conn.keyPath;
    passphrase = conn.passphrase;
    remoteRoot = conn.remoteRoot;
    mappingEnabled = conn.mappingEnabled;
    localRoot = conn.localRoot;
    error = '';
    status = '';
  }

  function startAdd() {
    fill({
      id: crypto.randomUUID(),
      name: '',
      protocol: 'sftp',
      host: '127.0.0.1',
      port: defaultSshPort(),
      user: '',
      auth: 'password',
      password: '',
      keyPath: '',
      passphrase: '',
      remoteRoot: '/',
      mappingEnabled: false,
      localRoot: '',
    });
  }

  function draft(): SshConnection | null {
    const portNum = Number(port);
    if (!name.trim() || !host.trim() || !user.trim() || !remoteRoot.trim()) {
      error = tr('settings.ssh.required');
      return null;
    }
    if (auth === 'key' && !keyPath.trim()) {
      error = tr('settings.ssh.keyRequired');
      return null;
    }
    if (!Number.isInteger(portNum) || portNum < 1 || portNum > 65535) {
      error = tr('settings.ssh.portRange');
      return null;
    }
    return {
      id: draftId,
      name: name.trim(),
      protocol,
      host: host.trim(),
      port: portNum,
      user: user.trim(),
      auth,
      password,
      keyPath: keyPath.trim(),
      passphrase,
      remoteRoot: remoteRoot.trim(),
      mappingEnabled,
      localRoot: localRoot.trim(),
    };
  }

  async function persist(list: SshConnection[]): Promise<boolean> {
    if (!projectKey) {
      error = tr('settings.common.openProjectFirst');
      return false;
    }
    await saveSshConnections(projectKey, list);
    return true;
  }

  async function onSave() {
    error = '';
    status = '';
    const next = draft();
    if (!next) return;
    const list = [...$sshConnections];
    const idx = list.findIndex((item) => item.id === next.id);
    if (idx >= 0) list[idx] = next;
    else list.push(next);
    if (!(await persist(list))) return;
    forgetRemoteSession(next.id);
    void sshClose(next.id).catch(() => undefined);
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
      await testSshConnection(next);
      status = tr('settings.ssh.connected');
    } catch (err) {
      error = err instanceof Error ? err.message : String(err);
    } finally {
      testing = false;
    }
  }

  async function onCopy(conn: SshConnection) {
    error = '';
    status = '';
    const copy: SshConnection = {
      ...conn,
      id: crypto.randomUUID(),
      name: copySshConnectionName(conn.name, $sshConnections.map((item) => item.name)),
    };
    if (!(await persist([...$sshConnections, copy]))) return;
    if (!editing) fill(copy);
    status = tr('settings.common.copied');
  }

  async function chooseKey() {
    const { open } = await import('@tauri-apps/plugin-dialog');
    const picked = await open({ multiple: false, directory: false });
    if (typeof picked === 'string' && picked) keyPath = picked;
  }

  function closeRemoteTabs(connectionId: string) {
    for (const file of get(openFiles)) {
      if (file.path.startsWith(`__remote__:${connectionId}:`)) closeFileTab(file.path);
    }
    closeFileTab(remoteTabId(connectionId, '_'));
  }

  async function confirmDelete() {
    const target = deleteTarget;
    deleteTarget = null;
    if (!target) return;
    error = '';
    status = '';
    closeRemoteTabs(target.id);
    forgetRemoteSession(target.id);
    void sshClose(target.id).catch(() => undefined);
    if (!(await persist($sshConnections.filter((item) => item.id !== target.id)))) return;
    if (draftId === target.id) editing = false;
    status = tr('settings.common.deleted');
  }
</script>

<section class="db-settings">
  <div class="db-head">
    <h3>{$t('settings.project.section.connections')}</h3>
    <button class="btn btn-sm" type="button" disabled={!projectKey} onclick={startAdd}>
      <Plus size={14} /> {$t('settings.common.add')}
    </button>
  </div>

  {#if !projectKey}
    <p class="hint">{$t('settings.ssh.open')}</p>
  {:else if $sshConnections.length === 0}
    <p class="hint">{$t('settings.ssh.empty')}</p>
  {:else}
    <ul class="db-list">
      {#each $sshConnections as conn (conn.id)}
        <li>
          <div>
            <span class="db-name">{conn.name}</span>
            <span class="hint">{conn.protocol} · {conn.user}@{conn.host}:{conn.port} · {conn.remoteRoot}</span>
          </div>
          <div class="db-actions">
            <button class="icon-btn" type="button" title={$t('settings.common.edit')} aria-label={$t('settings.common.edit')} onclick={() => fill(conn)}>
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
        <span>{$t('settings.ssh.protocol')}</span>
        <select bind:value={protocol}>
          <option value="sftp">sftp</option>
          <option value="ssh">ssh</option>
        </select>
      </label>
      <div class="db-row">
        <label class="field grow">
          <span>{$t('settings.ssh.host')}</span>
          <input bind:value={host} spellcheck="false" autocomplete="off" />
        </label>
        <label class="field port">
          <span>{$t('settings.ssh.port')}</span>
          <input bind:value={port} inputmode="numeric" spellcheck="false" autocomplete="off" />
        </label>
      </div>
      <label class="field">
        <span>{$t('settings.ssh.user')}</span>
        <input bind:value={user} spellcheck="false" autocomplete="off" />
      </label>
      <label class="field">
        <span>{$t('settings.ssh.auth')}</span>
        <select bind:value={auth}>
          <option value="password">{$t('settings.ssh.authPassword')}</option>
          <option value="key">{$t('settings.ssh.authKey')}</option>
        </select>
      </label>
      {#if auth === 'password'}
        <label class="field">
          <span>{$t('settings.ssh.password')}</span>
          <input type="password" bind:value={password} autocomplete="off" />
        </label>
      {:else}
        <label class="field">
          <span>{$t('settings.ssh.keyPath')}</span>
          <div class="db-row">
            <input class="grow" bind:value={keyPath} spellcheck="false" autocomplete="off" />
            <button class="btn btn-sm btn-ghost" type="button" onclick={() => void chooseKey()}>{$t('settings.ssh.chooseKey')}</button>
          </div>
        </label>
        <label class="field">
          <span>{$t('settings.ssh.passphrase')}</span>
          <input type="password" bind:value={passphrase} autocomplete="off" />
        </label>
      {/if}
      <label class="field">
        <span>{$t('settings.ssh.remoteRoot')}</span>
        <input bind:value={remoteRoot} spellcheck="false" autocomplete="off" />
      </label>
      <label class="check-row">
        <input type="checkbox" bind:checked={mappingEnabled} />
        <span>{$t('settings.ssh.mapping')}</span>
      </label>
      {#if mappingEnabled}
        <label class="field">
          <span>{$t('settings.ssh.localRoot')}</span>
          <input bind:value={localRoot} spellcheck="false" autocomplete="off" />
        </label>
        <p class="hint">{$t('settings.ssh.localRootHint')}</p>
      {/if}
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

<Dialog open={deleteTarget != null} title={$t('settings.ssh.deleteTitle')} onClose={() => (deleteTarget = null)}>
  <p>{$t('settings.ssh.deleteBody', { name: deleteTarget?.name ?? '' })}</p>
  <div class="dialog-actions">
    <button class="btn btn-ghost" type="button" onclick={() => (deleteTarget = null)}>{$t('settings.common.cancel')}</button>
    <button class="btn btn-danger" type="button" onclick={() => void confirmDelete()}>{$t('settings.common.delete')}</button>
  </div>
</Dialog>

<style>
  .db-settings h3 { margin: 0; font-size: 0.95rem; }
  .db-head { display: flex; align-items: center; justify-content: space-between; gap: 0.75rem; margin-bottom: 0.75rem; }
  .hint { color: var(--fg-muted); font-size: 0.8rem; }
  .db-list { list-style: none; margin: 0 0 1rem; padding: 0; display: flex; flex-direction: column; gap: 0.4rem; }
  .db-list li { display: flex; align-items: center; justify-content: space-between; gap: 0.75rem; padding: 0.45rem 0.55rem; border: 1px solid var(--border); border-radius: 8px; min-width: 0; }
  .db-list li > div:first-child { min-width: 0; }
  .db-name { display: block; font-weight: 550; }
  .db-actions { display: flex; gap: 0.2rem; flex-shrink: 0; }
  .icon-btn { display: inline-flex; align-items: center; justify-content: center; width: 28px; height: 28px; padding: 0; border: none; border-radius: 6px; background: transparent; color: var(--fg-muted); cursor: pointer; }
  .icon-btn:hover { background: var(--bg-hover); color: var(--fg); }
  .icon-btn.danger:hover { color: var(--danger); }
  .db-form { margin-top: 0.5rem; }
  .db-row { display: flex; flex-wrap: wrap; gap: 0.75rem; }
  .grow { flex: 1 1 10rem; min-width: 0; }
  .port { width: 7rem; max-width: 100%; }
  .check-row { display: flex; align-items: center; gap: 0.45rem; margin-bottom: 0.9rem; }
  .db-form-actions { display: flex; flex-wrap: wrap; gap: 0.45rem; }
  .db-error { color: var(--danger); font-size: 0.85rem; }
  .dialog-actions { display: flex; justify-content: flex-end; gap: 0.5rem; margin-top: 1rem; }
</style>
