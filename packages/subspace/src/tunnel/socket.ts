// The standard WebSocket's subset that browsers, React Native, Node's global WebSocket and `ws`
// sockets all have, and a reader that owns its messages from the first one.

export interface TunnelSocket {
  binaryType: string;
  readonly readyState: number;
  send(data: string | Uint8Array<ArrayBuffer>): void;
  close(code?: number, reason?: string): void;
  /** `ws` only: drops the connection without the closing handshake. */
  terminate?(): void;
  addEventListener(type: string, listener: (event: any) => void): void;
  removeEventListener(type: string, listener: (event: any) => void): void;
}

export type TunnelSocketFactory = (url: string) => TunnelSocket;

export type SocketData = string | Uint8Array;

export interface SocketClose {
  readonly code: number;
  readonly reason: string;
  /** The `error` event that came before the close, when one did. */
  readonly error?: unknown;
}

export class SocketClosedError extends Error {
  readonly close: SocketClose;

  constructor(close: SocketClose) {
    super(close.reason || `WebSocket closed (${close.code})`);
    this.name = "SocketClosedError";
    this.close = close;
  }
}

export class SocketTimeoutError extends Error {
  constructor() {
    super("WebSocket timed out");
    this.name = "SocketTimeoutError";
  }
}

const OPEN = 1;
const QUEUE_FRAMES = 256;
const QUEUE_BYTES = 1024 * 1024;

function dataOf(event: { readonly data?: unknown }): SocketData | null {
  const data = event.data;
  if (typeof data === "string") return data;
  if (data instanceof ArrayBuffer) return new Uint8Array(data);
  if (ArrayBuffer.isView(data)) {
    return new Uint8Array(data.buffer as ArrayBuffer, data.byteOffset, data.byteLength);
  }
  return null;
}

export function isOpen(socket: TunnelSocket): boolean {
  return socket.readyState === OPEN;
}

export function dropSocket(socket: TunnelSocket, reason = "Closed"): void {
  try {
    if (socket.terminate !== undefined) socket.terminate();
    else socket.close(1000, reason.slice(0, 120));
  } catch {
    // Already closed.
  }
}

/**
 * Holds a socket's messages in order from its first one. A frame missed between the handshake's
 * steps would leave the session one sequence number behind, which nothing recovers from.
 */
export class SocketReader {
  readonly #socket: TunnelSocket;
  readonly #queue: SocketData[] = [];
  #queuedBytes = 0;
  #opened = false;
  #closed: SocketClose | null = null;
  #lastError: unknown;
  #waiter: { resolve(data: SocketData): void; reject(error: Error): void } | null = null;
  #openWaiter: { resolve(): void; reject(error: Error): void } | null = null;
  #sink: {
    onData(data: SocketData): void;
    onClose(close: SocketClose): void;
  } | null = null;

  constructor(socket: TunnelSocket) {
    this.#socket = socket;
    socket.binaryType = "arraybuffer";
    socket.addEventListener("open", this.#onOpen);
    socket.addEventListener("message", this.#onMessage);
    socket.addEventListener("error", this.#onError);
    socket.addEventListener("close", this.#onClose);
    if (isOpen(socket)) this.#opened = true;
  }

  get closed(): SocketClose | null {
    return this.#closed;
  }

  opened(timeoutMs: number): Promise<void> {
    if (this.#closed !== null) return Promise.reject(new SocketClosedError(this.#closed));
    if (this.#opened) return Promise.resolve();
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.#openWaiter = null;
        reject(new SocketTimeoutError());
      }, timeoutMs);
      this.#openWaiter = {
        resolve: () => {
          clearTimeout(timer);
          resolve();
        },
        reject: (error) => {
          clearTimeout(timer);
          reject(error);
        },
      };
    });
  }

  next(timeoutMs: number): Promise<SocketData> {
    const first = this.#queue.shift();
    if (first !== undefined) {
      this.#queuedBytes -= first.length;
      return Promise.resolve(first);
    }
    if (this.#closed !== null) return Promise.reject(new SocketClosedError(this.#closed));
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.#waiter = null;
        reject(new SocketTimeoutError());
      }, timeoutMs);
      this.#waiter = {
        resolve: (data) => {
          clearTimeout(timer);
          resolve(data);
        },
        reject: (error) => {
          clearTimeout(timer);
          reject(error);
        },
      };
    });
  }

  /** Hands the queued messages and every later one to `onData`, and the close to `onClose`. */
  attach(onData: (data: SocketData) => void, onClose: (close: SocketClose) => void): void {
    this.#sink = { onData, onClose };
    for (const data of this.#queue.splice(0)) onData(data);
    this.#queuedBytes = 0;
    if (this.#closed !== null) onClose(this.#closed);
  }

  /** Stops listening; the socket itself is left as it is. */
  release(): void {
    this.#socket.removeEventListener("open", this.#onOpen);
    this.#socket.removeEventListener("message", this.#onMessage);
    this.#socket.removeEventListener("error", this.#onError);
    this.#socket.removeEventListener("close", this.#onClose);
    this.#queue.length = 0;
    this.#queuedBytes = 0;
    this.#sink = null;
    this.#finish({ code: 1006, reason: "Released" });
  }

  #finish(close: SocketClose): void {
    if (this.#closed !== null) return;
    this.#closed = close;
    const error = new SocketClosedError(close);
    this.#openWaiter?.reject(error);
    this.#openWaiter = null;
    this.#waiter?.reject(error);
    this.#waiter = null;
    this.#sink?.onClose(close);
  }

  readonly #onOpen = (): void => {
    this.#opened = true;
    this.#openWaiter?.resolve();
    this.#openWaiter = null;
  };

  readonly #onMessage = (event: { readonly data?: unknown }): void => {
    if (this.#closed !== null) return;
    const data = dataOf(event);
    if (data === null) {
      this.#overflow("Unreadable frame");
      return;
    }
    if (this.#sink !== null) {
      this.#sink.onData(data);
      return;
    }
    if (this.#waiter !== null) {
      const waiter = this.#waiter;
      this.#waiter = null;
      waiter.resolve(data);
      return;
    }
    if (this.#queue.length >= QUEUE_FRAMES || this.#queuedBytes + data.length > QUEUE_BYTES) {
      this.#overflow("Frame buffer overflow");
      return;
    }
    this.#queue.push(data);
    this.#queuedBytes += data.length;
  };

  #overflow(reason: string): void {
    this.#queue.length = 0;
    this.#queuedBytes = 0;
    this.#finish({ code: 1008, reason });
    dropSocket(this.#socket, reason);
  }

  // React Native and `ws` both send `error` and then `close`; whichever comes last has the code.
  readonly #onError = (event: unknown): void => {
    this.#lastError = (event as { readonly error?: unknown } | null)?.error ?? event;
  };

  readonly #onClose = (event: { readonly code?: number; readonly reason?: string }): void => {
    this.#finish({
      code: typeof event?.code === "number" ? event.code : 1006,
      reason: typeof event?.reason === "string" ? event.reason : "",
      error: this.#lastError,
    });
  };
}
