// Bridge to the native host (WebView2 window.chrome.webview).
// - request(): sends a command, resolves with the response. A response only
//   means "accepted"; state changes arrive as events.
// - on(): subscribes to engine events.
// No other channel to native code exists: the host only accepts the
// commands listed in protocol.json.

import {
  COMMANDS,
  PROTOCOL_VERSION,
  type Command,
  type ErrorCode,
  type EventMessage,
  type EventName,
  type EventPayloads,
  type ResponseMessage,
} from './types';

interface WebViewLike {
  postMessage(message: string): void;
  /** WebView2: sends File objects along, so the host can read their paths. */
  postMessageWithAdditionalObjects?(message: string, objects: ArrayLike<File>): void;
  addEventListener(type: 'message', listener: (e: { data: unknown }) => void): void;
  removeEventListener(type: 'message', listener: (e: { data: unknown }) => void): void;
}

declare global {
  interface Window {
    chrome?: { webview?: WebViewLike };
  }
}

export class BridgeError extends Error {
  readonly code: ErrorCode;
  constructor(code: ErrorCode, message: string) {
    super(message);
    this.code = code;
  }
}

type Listener<E extends EventName> = (data: EventPayloads[E], seq: number) => void;

interface Pending {
  resolve: (v: unknown) => void;
  reject: (e: BridgeError) => void;
  timer: ReturnType<typeof setTimeout>;
}

export function isResponse(m: unknown): m is ResponseMessage {
  return typeof m === 'object' && m !== null && (m as ResponseMessage).type === 'res' && typeof (m as ResponseMessage).id === 'number';
}

export function isEvent(m: unknown): m is EventMessage {
  return typeof m === 'object' && m !== null && (m as EventMessage).type === 'evt' && typeof (m as EventMessage).event === 'string';
}

export class Bridge {
  private nextId = 1;
  private readonly pending = new Map<number, Pending>();
  private readonly listeners = new Map<EventName, Set<Listener<EventName>>>();
  private readonly webview: WebViewLike | undefined;
  lastSeq = 0;

  // null = explicitly no host (tests); undefined = use the WebView2 object if present.
  constructor(webview?: WebViewLike | null) {
    this.webview = webview === undefined ? (typeof window === 'undefined' ? undefined : window.chrome?.webview) : (webview ?? undefined);
    this.webview?.addEventListener('message', this.onMessage);
  }

  get connected(): boolean {
    return this.webview !== undefined;
  }

  request<T = unknown>(cmd: Command, params: Record<string, unknown> = {}, timeoutMs = 5000, files?: ArrayLike<File>): Promise<T> {
    if (!this.webview) return Promise.reject(new BridgeError('no_host', 'native host not available'));
    if (!COMMANDS.includes(cmd)) return Promise.reject(new BridgeError('unknown_command', cmd));
    const id = this.nextId++;
    const message = { v: PROTOCOL_VERSION, type: 'req', id, cmd, params };
    return new Promise<T>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new BridgeError('timeout', `${cmd}: no response in ${timeoutMs} ms`));
      }, timeoutMs);
      this.pending.set(id, { resolve: resolve as (v: unknown) => void, reject, timer });
      if (files && this.webview?.postMessageWithAdditionalObjects) this.webview.postMessageWithAdditionalObjects(JSON.stringify(message), files);
      else this.webview?.postMessage(JSON.stringify(message));
    });
  }

  on<E extends EventName>(event: E, listener: Listener<E>): () => void {
    let set = this.listeners.get(event);
    if (!set) {
      set = new Set();
      this.listeners.set(event, set);
    }
    set.add(listener as Listener<EventName>);
    return () => set?.delete(listener as Listener<EventName>);
  }

  /** Feeds one message (exported for tests). */
  readonly onMessage = (e: { data: unknown }): void => {
    const m = e.data;
    if (isResponse(m)) {
      const p = this.pending.get(m.id);
      if (!p) return;
      this.pending.delete(m.id);
      clearTimeout(p.timer);
      if (m.ok) p.resolve(m.result ?? {});
      else p.reject(new BridgeError(m.error?.code ?? 'internal', m.error?.message ?? 'error'));
      return;
    }
    if (isEvent(m)) {
      if (m.seq <= this.lastSeq && m.seq !== 0) return; // duplicate or reordered
      this.lastSeq = m.seq;
      this.listeners.get(m.event)?.forEach((l) => l(m.data as never, m.seq));
    }
  };

  dispose(): void {
    this.webview?.removeEventListener('message', this.onMessage);
    this.pending.forEach((p) => clearTimeout(p.timer));
    this.pending.clear();
  }
}
