import { isDesktop } from '../platform/detect';
import {
  clickDom,
  pressKey,
  queryDom,
  snapshotDom,
  typeDom,
  waitForDom,
} from './dom-driver';
import {
  automationGet,
  automationSave,
  chatCopyHistory,
  chatMessages,
  chatNew,
  chatSend,
  chatSetMode,
  chatSetModel,
  chatSetRequest,
  chatWaitIdle,
  createProject,
  editorContextMenu,
  editorInsert,
  editorSelect,
  editorSelection,
  fileClose,
  fileCreate,
  fileOpen,
  fileRead,
  fileSave,
  getIdeState,
  modelsDelete,
  modelsList,
  modelsUpsert,
  openProject,
  setPanel,
  settingsOpen,
} from './ide-driver';
import {
  sshConnectionsDelete,
  sshConnectionsList,
  sshConnectionsUpsert,
  sshHostTrust,
  sshMockReadFs,
  sshMockSeedFs,
  sshRemoteCreate,
  sshRemoteDelete,
  sshSidebar,
  sshTree,
} from './ssh-driver';
import { fsReady, workspaceBusy } from '../fs/store';
import { sessionRunOf, activeSessionId } from '../stores/chat-sessions';
import { get } from 'svelte/store';

type RequestPayload = {
  id: string;
  method: string;
  params?: unknown;
};

let started = false;
let unlisten: (() => void) | null = null;

async function waitIde(condition: string, timeoutMs: number) {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    if (condition === 'ideReady' && get(fsReady)) return true;
    if (condition === 'projectOpen' && get(fsReady)) return true;
    if (condition === 'notBusy' && !get(workspaceBusy)) return true;
    if (condition === 'chatIdle' && sessionRunOf(activeSessionId()).status === 'idle') return true;
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  throw new Error(`условие ${condition} не выполнилось`);
}

export async function dispatchIdeMcp(method: string, params: unknown): Promise<unknown> {
  const p = params && typeof params === 'object' ? (params as Record<string, unknown>) : {};
  switch (method) {
    case 'ide_get_state':
      return getIdeState();
    case 'ide_create_project':
      return createProject(params);
    case 'ide_open_project':
      return openProject(params);
    case 'ide_set_panel':
      return setPanel(params);
    case 'ide_settings_open':
      return settingsOpen(params);
    case 'ide_ssh_connections_list':
      return sshConnectionsList();
    case 'ide_ssh_connections_upsert':
      return sshConnectionsUpsert(params);
    case 'ide_ssh_connections_delete':
      return sshConnectionsDelete(params);
    case 'ide_ssh_sidebar':
      return sshSidebar(params);
    case 'ide_ssh_tree':
      return sshTree();
    case 'ide_ssh_host_trust':
      return sshHostTrust(params);
    case 'ide_ssh_remote_create':
      return sshRemoteCreate(params);
    case 'ide_ssh_remote_delete':
      return sshRemoteDelete(params);
    case 'ide_ssh_mock_seed':
      return sshMockSeedFs(params);
    case 'ide_ssh_mock_read':
      return sshMockReadFs(params);
    case 'ide_models_list':
      return modelsList();
    case 'ide_models_upsert':
      return modelsUpsert(params);
    case 'ide_models_delete':
      return modelsDelete(params);
    case 'ide_automation_get':
      return automationGet();
    case 'ide_automation_save':
      return automationSave(params);
    case 'ide_file_create':
      return fileCreate(params);
    case 'ide_file_open':
      return fileOpen(params);
    case 'ide_file_save':
      return fileSave(params);
    case 'ide_file_read':
      return fileRead(params);
    case 'ide_file_close':
      return fileClose(params);
    case 'ide_editor_insert':
      return editorInsert(params);
    case 'ide_editor_select':
      return editorSelect(params);
    case 'ide_editor_selection':
      return editorSelection();
    case 'ide_editor_context_menu':
      return editorContextMenu(params);
    case 'ide_chat_new':
      return chatNew();
    case 'ide_chat_set_mode':
      return chatSetMode(params);
    case 'ide_chat_set_model':
      return chatSetModel(params);
    case 'ide_chat_set_request':
      return chatSetRequest(params);
    case 'ide_chat_send':
      return chatSend(params);
    case 'ide_chat_messages':
      return chatMessages(params);
    case 'ide_chat_copy_history':
      return chatCopyHistory(params);
    case 'ide_chat_wait_idle':
      return chatWaitIdle(params);
    case 'ui_snapshot':
      return snapshotDom({
        rootSelector: typeof p.rootSelector === 'string' ? p.rootSelector : undefined,
        limit: typeof p.limit === 'number' ? p.limit : undefined,
      });
    case 'ui_query':
      return queryDom({
        selector: typeof p.selector === 'string' ? p.selector : undefined,
        text: typeof p.text === 'string' ? p.text : undefined,
        role: typeof p.role === 'string' ? p.role : undefined,
        label: typeof p.label === 'string' ? p.label : undefined,
        placeholder: typeof p.placeholder === 'string' ? p.placeholder : undefined,
      });
    case 'ui_click':
      return clickDom({
        ref: typeof p.ref === 'string' ? p.ref : undefined,
        selector: typeof p.selector === 'string' ? p.selector : undefined,
        text: typeof p.text === 'string' ? p.text : undefined,
        button: typeof p.button === 'string' ? p.button : undefined,
        double: p.double === true,
      });
    case 'ui_type':
      await typeDom({
        ref: typeof p.ref === 'string' ? p.ref : undefined,
        selector: typeof p.selector === 'string' ? p.selector : undefined,
        text: typeof p.text === 'string' ? p.text : '',
        clear: p.clear !== false,
      });
      return { ok: true };
    case 'ui_press_key':
      pressKey(typeof p.key === 'string' ? p.key : '');
      return { ok: true };
    case 'ui_wait_for':
      if (typeof p.condition === 'string' && p.condition) {
        await waitIde(p.condition, typeof p.timeoutMs === 'number' ? p.timeoutMs : 10_000);
        return { ok: true };
      }
      await waitForDom({
        selector: typeof p.selector === 'string' ? p.selector : undefined,
        text: typeof p.text === 'string' ? p.text : undefined,
        state: typeof p.state === 'string' ? p.state : undefined,
        timeoutMs: typeof p.timeoutMs === 'number' ? p.timeoutMs : undefined,
      });
      return { ok: true };
    default:
      throw new Error(`неизвестный метод ${method}`);
  }
}

export async function initIdeMcp(): Promise<void> {
  if (!isDesktop() || started) return;
  started = true;
  const { listen } = await import('@tauri-apps/api/event');
  const { invoke } = await import('@tauri-apps/api/core');
  unlisten = await listen<RequestPayload>('ide-mcp:request', (event) => {
    const req = event.payload;
    void (async () => {
      try {
        const result = await dispatchIdeMcp(req.method, req.params ?? {});
        await invoke('ide_mcp_respond', { id: req.id, ok: true, result });
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        await invoke('ide_mcp_respond', { id: req.id, ok: false, error: message });
      }
    })();
  });
  window.addEventListener('pagehide', () => {
    void invoke('ide_mcp_ready', { ready: false });
  });
  await invoke('ide_mcp_ready', { ready: true });
}

if (import.meta.hot) {
  import.meta.hot.dispose(() => {
    started = false;
    unlisten?.();
    unlisten = null;
  });
}
