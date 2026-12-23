import type { PortLike } from "@/features/companion/page-port";

/** One end of a port: what this side posted, and the other side's messages and close by hand. */
export function fakePort() {
  const posted: unknown[] = [];
  const closers: (() => void)[] = [];
  let closed = false;
  const port: PortLike = {
    onmessage: null,
    postMessage: (message) => posted.push(message),
    close: () => {
      closed = true;
    },
    addEventListener: (_type, listener) => closers.push(listener),
  };
  return {
    port,
    posted,
    get closed() {
      return closed;
    },
    deliver: (data: unknown) => port.onmessage?.({ data } as MessageEvent),
    /** The other end went. */
    end: () => {
      for (const listener of closers) listener();
    },
  };
}
