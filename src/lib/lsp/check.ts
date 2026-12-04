/**
 * Self-check for a custom WebSocket server: connect, `initialize`, `shutdown`. Does not start
 * the server in any project; the dialog shows the result and the project tab enables it later.
 */

import { tr } from '../i18n';

export type LspCheckResult = { ok: true; serverName: string; version: string } | { ok: false; error: string };

const CHECK_TIMEOUT_MS = 5_000;
const CHECK_ROOT_URI = 'file:///i-coder-check';

type InitializeReply = {
  id?: unknown;
  result?: { serverInfo?: { name?: string; version?: string } };
  error?: { message?: string };
};

export function checkCustomServer(url: string): Promise<LspCheckResult> {
  return new Promise<LspCheckResult>((resolve) => {
    let socket: WebSocket;
    try {
      socket = new WebSocket(url);
    } catch (err) {
      resolve({ ok: false, error: err instanceof Error ? err.message : String(err) });
      return;
    }
    const ws = socket;
    let settled = false;
    const finish = (result: LspCheckResult) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      try {
        if (ws.readyState === WebSocket.OPEN) {
          ws.send(JSON.stringify({ jsonrpc: '2.0', id: 2, method: 'shutdown', params: null }));
          ws.send(JSON.stringify({ jsonrpc: '2.0', method: 'exit', params: null }));
        }
        ws.close(1000, 'self-check done');
      } catch {
        // Socket already gone.
      }
      resolve(result);
    };
    const timer = setTimeout(
      () => finish({ ok: false, error: tr('lib.lsp.initTimeout') }),
      CHECK_TIMEOUT_MS,
    );
    ws.onopen = () => {
      ws.send(
        JSON.stringify({
          jsonrpc: '2.0',
          id: 1,
          method: 'initialize',
          params: {
            processId: null,
            rootUri: CHECK_ROOT_URI,
            workspaceFolders: [{ uri: CHECK_ROOT_URI, name: 'check' }],
            capabilities: {},
            clientInfo: { name: 'i-coder' },
          },
        }),
      );
    };
    ws.onerror = () => finish({ ok: false, error: tr('lib.lsp.wsConnectFailed') });
    ws.onclose = (event: CloseEvent) => {
      finish({ ok: false, error: event.reason || tr('lib.lsp.closedBeforeReply') });
    };
    ws.onmessage = (event: MessageEvent) => {
      if (typeof event.data !== 'string') return;
      let msg: InitializeReply;
      try {
        msg = JSON.parse(event.data) as InitializeReply;
      } catch {
        finish({ ok: false, error: tr('lib.lsp.notJsonRpc') });
        return;
      }
      if (msg.id !== 1) return;
      if (msg.error) {
        finish({ ok: false, error: msg.error.message ?? tr('lib.lsp.initError') });
        return;
      }
      finish({
        ok: true,
        serverName: msg.result?.serverInfo?.name ?? tr('lib.lsp.serverName'),
        version: msg.result?.serverInfo?.version ?? '',
      });
    };
  });
}
