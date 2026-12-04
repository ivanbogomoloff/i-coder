<script lang="ts">
  import { Download, FolderOpen, Loader2, MoreHorizontal, Trash2, Users } from 'lucide-svelte';
  import Dialog from './Dialog.svelte';
  import {
    deleteCloudProject,
    listCloudProjects,
    listProjectMembers,
    removeProjectMember,
    type CloudProject,
    type ProjectMember,
  } from '../lib/cloud/api';
  import { t } from '../lib/i18n';
  import { reportToastError, type ToastHandler } from '../lib/toast';

  let {
    open = false,
    onClose,
    onOpen,
    onDownload,
    onToast,
  }: {
    open?: boolean;
    onClose: () => void;
    onOpen: (project: CloudProject) => void;
    onDownload: (project: CloudProject) => void;
    onToast: ToastHandler;
  } = $props();

  let loading = $state(false);
  let projects = $state<CloudProject[]>([]);
  let busyId = $state<string | null>(null);
  let expandedId = $state<string | null>(null);
  let members = $state<Record<string, ProjectMember[]>>({});
  let membersLoading = $state<string | null>(null);

  $effect(() => {
    if (!open) {
      expandedId = null;
      return;
    }
    void load();
  });

  function placeMenu(event: Event, projectId: string) {
    const toggle = event as ToggleEvent;
    if (toggle.newState !== 'open') return;
    const pop = event.currentTarget as HTMLElement;
    const btn = document.querySelector<HTMLElement>(`[data-menu-for="${CSS.escape(projectId)}"]`);
    if (!btn) return;
    const rect = btn.getBoundingClientRect();
    const width = pop.offsetWidth;
    const height = pop.offsetHeight;
    let top = rect.bottom + 4;
    let left = rect.right - width;
    if (top + height > window.innerHeight - 8) top = Math.max(8, rect.top - height - 4);
    if (left < 8) left = 8;
    pop.style.top = `${top}px`;
    pop.style.left = `${left}px`;
  }

  function runMenuAction(event: MouseEvent, fn: () => void) {
    event.preventDefault();
    event.stopPropagation();
    const pop = (event.currentTarget as HTMLElement).closest('[popover]');
    if (pop instanceof HTMLElement) pop.hidePopover();
    fn();
  }

  async function load() {
    loading = true;
    try {
      projects = await listCloudProjects();
    } catch (e) {
      reportToastError(onToast, e);
      projects = [];
    } finally {
      loading = false;
    }
  }

  async function toggleMembers(p: CloudProject) {
    if (expandedId === p.id) {
      expandedId = null;
      return;
    }
    expandedId = p.id;
    if (members[p.id]) return;
    membersLoading = p.id;
    try {
      const list = await listProjectMembers(p.id);
      members = { ...members, [p.id]: list };
    } catch (e) {
      reportToastError(onToast, e);
      expandedId = null;
    } finally {
      membersLoading = null;
    }
  }

  async function revoke(p: CloudProject, member: ProjectMember) {
    if (!confirm($t('shell.cloud.revokeConfirm', { name: member.display_name || member.user_id }))) return;
    busyId = member.user_id;
    try {
      await removeProjectMember(p.id, member.user_id);
      members = {
        ...members,
        [p.id]: (members[p.id] ?? []).filter((m) => m.user_id !== member.user_id),
      };
      onToast($t('shell.cloud.accessRevoked'));
    } catch (e) {
      reportToastError(onToast, e);
    } finally {
      busyId = null;
    }
  }

  async function remove(p: CloudProject) {
    if (!confirm($t('shell.cloud.deleteConfirm', { name: p.name }))) return;
    busyId = p.id;
    try {
      await deleteCloudProject(p.id);
      projects = projects.filter((x) => x.id !== p.id);
      onToast($t('shell.cloud.deleted'));
    } catch (e) {
      reportToastError(onToast, e);
    } finally {
      busyId = null;
    }
  }

  function formatSize(n: number): string {
    if (n < 1024) return $t('shell.units.bytes', { n });
    if (n < 1024 * 1024) return $t('shell.units.kb', { n: (n / 1024).toFixed(1) });
    return $t('shell.units.mb', { n: (n / (1024 * 1024)).toFixed(1) });
  }

  function projectMeta(p: CloudProject): string {
    const parts = [formatSize(p.size_bytes), p.updated_at.slice(0, 10)];
    if (p.updated_by_email) parts.push(p.updated_by_email);
    return parts.join(' · ');
  }
</script>

<Dialog {open} wide title={$t('shell.cloud.title')} onClose={onClose}>
  {#if loading}
    <p class="muted"><Loader2 class="spin" size={16} /> {$t('shell.loading')}</p>
  {:else if !projects.length}
    <p class="muted">{$t('shell.cloud.empty')}</p>
  {:else}
    <div class="table-wrap">
      <table>
        <tbody>
          {#each projects as p (p.id)}
            {@const meta = projectMeta(p)}
            <tr>
              <td class="project">
                <div class="name" title={p.name}>{p.name}</div>
                <div class="meta" title={meta}>{meta}</div>
              </td>
              <td class="actions">
                <button
                  class="menu-btn"
                  type="button"
                  title={$t('shell.cloud.actions')}
                  aria-label={$t('shell.cloud.actions')}
                  data-menu-for={p.id}
                  popovertarget={`pmenu-${p.id}`}
                  popovertargetaction="toggle"
                  disabled={busyId === p.id}
                >
                  <MoreHorizontal size={16} />
                </button>
                <div
                  id={`pmenu-${p.id}`}
                  class="menu"
                  popover="auto"
                  ontoggle={(event) => placeMenu(event, p.id)}
                >
                  <button type="button" onclick={(event) => runMenuAction(event, () => onOpen(p))}>
                    <FolderOpen size={13} /> {$t('shell.action.open')}
                  </button>
                  <button type="button" onclick={(event) => runMenuAction(event, () => onDownload(p))}>
                    <Download size={13} /> {$t('shell.action.download')}
                  </button>
                  <button type="button" onclick={(event) => runMenuAction(event, () => void toggleMembers(p))}>
                    <Users size={13} /> {$t('shell.cloud.members')}
                  </button>
                  {#if p.is_owner !== false}
                    <button type="button" class="danger" onclick={(event) => runMenuAction(event, () => void remove(p))}>
                      <Trash2 size={13} /> {$t('shell.action.delete')}
                    </button>
                  {/if}
                </div>
              </td>
            </tr>
            {#if expandedId === p.id}
              <tr class="members-row">
                <td colspan="2">
                  {#if membersLoading === p.id}
                    <p class="muted"><Loader2 class="spin" size={14} /> {$t('shell.cloud.membersLoading')}</p>
                  {:else}
                    <ul class="member-list">
                      {#each members[p.id] ?? [] as m (m.user_id)}
                        <li class="member">
                          <span>
                            {m.display_name || m.user_id}
                            {#if m.is_owner}<span class="badge">{$t('shell.cloud.owner')}</span>{/if}
                          </span>
                          {#if p.is_owner !== false && !m.is_owner}
                            <button
                              class="revoke-btn"
                              type="button"
                              disabled={busyId === m.user_id}
                              onclick={() => void revoke(p, m)}
                            >
                              {$t('shell.action.delete')}
                            </button>
                          {/if}
                        </li>
                      {/each}
                    </ul>
                  {/if}
                </td>
              </tr>
            {/if}
          {/each}
        </tbody>
      </table>
    </div>
  {/if}
</Dialog>

<style>
  .muted {
    color: var(--fg-muted);
    display: flex;
    align-items: center;
    gap: 0.4rem;
    margin: 0;
  }
  .table-wrap {
    max-height: min(60vh, 480px);
    overflow: auto;
  }
  table {
    width: 100%;
    border-collapse: collapse;
    table-layout: fixed;
  }
  td {
    padding: 0.55rem 0.6rem;
    border-bottom: 1px solid var(--border, rgba(127, 127, 127, 0.2));
    vertical-align: middle;
  }
  .project {
    min-width: 0;
    overflow: hidden;
  }
  .name {
    font-weight: 600;
    overflow-wrap: break-word;
  }
  .meta {
    margin-top: 0.15rem;
    overflow: hidden;
    font-size: 0.75rem;
    font-weight: 400;
    line-height: 1.3;
    color: var(--fg-muted);
    white-space: nowrap;
    text-overflow: ellipsis;
  }
  .actions {
    width: 2.5rem;
    padding-left: 0.2rem;
    padding-right: 0.35rem;
    text-align: right;
  }
  .menu-btn {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    width: 1.75rem;
    height: 1.75rem;
    padding: 0;
    border: none;
    border-radius: 6px;
    background: transparent;
    color: var(--fg);
    cursor: pointer;
  }
  .menu-btn:hover {
    background: var(--bg-hover, rgba(127, 127, 127, 0.15));
  }
  .menu-btn:disabled {
    opacity: 0.5;
    cursor: not-allowed;
  }
  .menu {
    position: fixed;
    inset: unset;
    width: max-content;
    height: max-content;
    margin: 0;
    min-width: 9.5rem;
    padding: 0.2rem;
    border: 1px solid var(--border);
    border-radius: 8px;
    background: var(--bg-elevated);
    color: var(--fg);
    box-shadow: 0 8px 24px rgba(0, 0, 0, 0.35);
  }
  .menu button {
    display: flex;
    align-items: center;
    gap: 0.4rem;
    width: 100%;
    margin: 0;
    padding: 0.28rem 0.4rem;
    border: none;
    border-radius: 5px;
    background: transparent;
    color: var(--fg);
    font: inherit;
    font-size: 0.78rem;
    line-height: 1.2;
    text-align: left;
    cursor: pointer;
  }
  .menu button:hover {
    background: var(--bg-hover, rgba(127, 127, 127, 0.15));
  }
  .menu button.danger {
    color: var(--danger, #e5484d);
  }
  .members-row td {
    background: color-mix(in srgb, var(--fg) 4%, transparent);
    padding-top: 0.45rem;
    padding-bottom: 0.55rem;
  }
  .member-list {
    list-style: none;
    margin: 0;
    padding: 0;
    display: flex;
    flex-direction: column;
    gap: 0.25rem;
  }
  .member {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 0.5rem;
    font-size: 0.85rem;
  }
  .revoke-btn {
    padding: 0.1rem 0.4rem;
    border: 1px solid var(--border);
    border-radius: 6px;
    background: transparent;
    color: var(--fg);
    font: inherit;
    font-size: 0.72rem;
    line-height: 1.2;
    cursor: pointer;
  }
  .revoke-btn:hover {
    background: var(--bg-hover, rgba(127, 127, 127, 0.15));
  }
  .revoke-btn:disabled {
    opacity: 0.5;
    cursor: not-allowed;
  }
  .badge {
    margin-left: 0.35rem;
    font-size: 0.7rem;
    text-transform: uppercase;
    letter-spacing: 0.03em;
    color: var(--fg-muted);
  }
  :global(.spin) {
    animation: spin 1s linear infinite;
  }
  @keyframes spin {
    to {
      transform: rotate(360deg);
    }
  }
</style>
