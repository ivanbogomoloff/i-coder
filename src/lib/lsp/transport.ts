import type { Transport } from '@codemirror/lsp-client';

/**
 * One contract for web (WebSocket) and desktop (Tauri stdio). Messages are single JSON-RPC
 * objects without `Content-Length` framing; framing exists only inside Rust for stdio.
 */
export interface LspTransport {
  start(): Promise<void>;
  send(json: string): void;
  onMessage(cb: (json: string) => void): void;
  /** Process terminated or socket closed. */
  onClose(cb: (reason: string) => void): void;
  stop(): Promise<void>;
}

const CONNECT_TIMEOUT_MS = 8_000;

/** Custom `wss://` server. Each WebSocket text frame is one JSON-RPC message. */
export class WebSocketTransport implements LspTransport {
  private socket: WebSocket | null = null;
  private messageCbs: Array<(json: string) => void> = [];
  private closeCbs: Array<(reason: string) => void> = [];
  private closed = false;

  constructor(private readonly url: string) {}

  start(): Promise<void> {
    return new Promise<void>((resolve, reject) => {
      let socket: WebSocket;
      try {
        socket = new WebSocket(this.url);
      } catch (err) {
        reject(err instanceof Error ? err : new Error(String(err)));
        return;
      }
      this.socket = socket;
      const timer = setTimeout(() => {
        reject(new Error('Сервер не ответил за 8 секунд'));
        socket.close();
      }, CONNECT_TIMEOUT_MS);
      socket.onopen = () => {
        clearTimeout(timer);
        resolve();
      };
      socket.onerror = () => {
        clearTimeout(timer);
        reject(new Error('Не удалось подключиться по WebSocket'));
      };
      socket.onmessage = (event: MessageEvent) => {
        if (typeof event.data !== 'string') return;
        for (const cb of this.messageCbs) cb(event.data);
      };
      socket.onclose = (event: CloseEvent) => {
        clearTimeout(timer);
        this.finish(event.reason || `WebSocket закрыт (код ${event.code})`);
      };
    });
  }

  send(json: string): void {
    if (!this.socket || this.socket.readyState !== WebSocket.OPEN) {
      throw new Error('LSP-сервер не подключён');
    }
    this.socket.send(json);
  }

  onMessage(cb: (json: string) => void): void {
    this.messageCbs.push(cb);
  }

  onClose(cb: (reason: string) => void): void {
    this.closeCbs.push(cb);
  }

  async stop(): Promise<void> {
    const socket = this.socket;
    this.socket = null;
    if (socket && socket.readyState <= WebSocket.OPEN) socket.close(1000, 'client stop');
    this.finish('stopped');
  }

  private finish(reason: string) {
    if (this.closed) return;
    this.closed = true;
    for (const cb of this.closeCbs) cb(reason);
  }
}

type StdioMessage = { id: string; body: string };
type StdioExit = { id: string; code: number | null };

/**
 * Desktop: a process started by Rust (`lsp_start`). Rust parses `Content-Length` on stdout and emits
 * `lsp-message` events with one JSON body each; `lsp_send` writes framed bytes to stdin.
 */
export class TauriStdioTransport implements LspTransport {
  private id: string | null = null;
  private unlisteners: Array<() => void> = [];
  private messageCbs: Array<(json: string) => void> = [];
  private closeCbs: Array<(reason: string) => void> = [];
  private closed = false;

  constructor(
    private readonly lang: string,
    private readonly root: string,
  ) {}

  async start(): Promise<void> {
    const { listen } = await import('@tauri-apps/api/event');
    const { lspStart } = await import('./tauri');
    const id = await lspStart(this.lang, this.root);
    this.id = id;
    this.unlisteners.push(
      await listen<StdioMessage>('lsp-message', (event) => {
        if (event.payload.id !== this.id) return;
        for (const cb of this.messageCbs) cb(event.payload.body);
      }),
    );
    this.unlisteners.push(
      await listen<StdioExit>('lsp-exit', (event) => {
        if (event.payload.id !== this.id) return;
        const code = event.payload.code;
        this.finish(code == null ? 'Процесс LSP завершён' : `Процесс LSP завершился с кодом ${code}`);
      }),
    );
  }

  send(json: string): void {
    if (!this.id || this.closed) throw new Error('LSP-процесс не запущен');
    const id = this.id;
    void import('./tauri').then(({ lspSend }) =>
      lspSend(id, json).catch((err: unknown) => {
        this.finish(err instanceof Error ? err.message : String(err));
      }),
    );
  }

  onMessage(cb: (json: string) => void): void {
    this.messageCbs.push(cb);
  }

  onClose(cb: (reason: string) => void): void {
    this.closeCbs.push(cb);
  }

  async stop(): Promise<void> {
    const id = this.id;
    this.id = null;
    for (const un of this.unlisteners.splice(0)) un();
    if (id) {
      const { lspStop } = await import('./tauri');
      await lspStop(id).catch(() => undefined);
    }
    this.finish('stopped');
  }

  private finish(reason: string) {
    if (this.closed) return;
    this.closed = true;
    for (const cb of this.closeCbs) cb(reason);
  }
}

/** Adapt an `LspTransport` to the `Transport` shape expected by `@codemirror/lsp-client`. */
export function toClientTransport(transport: LspTransport): Transport {
  const handlers = new Set<(value: string) => void>();
  transport.onMessage((json) => {
    for (const handler of handlers) handler(json);
  });
  return {
    send: (message: string) => transport.send(message),
    subscribe: (handler) => {
      handlers.add(handler);
    },
    unsubscribe: (handler) => {
      handlers.delete(handler);
    },
  };
}
