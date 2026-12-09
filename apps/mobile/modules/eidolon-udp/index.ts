import { type EventSubscription, type NativeModule, requireOptionalNativeModule } from "expo";

declare class EidolonUdpModule extends NativeModule<{
  datagram: (event: { id: number; data: Uint8Array }) => void;
}> {
  open(): Promise<{ id: number; port: number }>;
  send(id: number, data: Uint8Array): void;
  close(id: number): void;
}

/** Null in Expo Go and in native builds made before the module existed. */
const native = requireOptionalNativeModule<EidolonUdpModule>("EidolonUdp");

export interface UdpSocket {
  /** The loopback port it is bound to. */
  readonly port: number;
  /**
   * Sends to whoever last sent this socket a datagram (the peer connection); dropped until someone
   * has.
   */
  send(data: Uint8Array): void;
  /** Each datagram that arrives, in order. One listener; a second call replaces the first. */
  onDatagram(listener: (data: Uint8Array) => void): void;
  close(): void;
}

/** Binds a UDP socket on 127.0.0.1 at a port the OS picks. */
export async function openUdpSocket(): Promise<UdpSocket> {
  if (native === null) throw new Error("This build has no EidolonUdp native module");
  const { id, port } = await native.open();
  let listener: ((data: Uint8Array) => void) | null = null;
  let subscription: EventSubscription | null = native.addListener("datagram", (event) => {
    if (event.id === id) listener?.(event.data);
  });
  return {
    port,
    send(data) {
      if (subscription !== null) native.send(id, data);
    },
    onDatagram(next) {
      listener = next;
    },
    close() {
      if (subscription === null) return;
      subscription.remove();
      subscription = null;
      listener = null;
      native.close(id);
    },
  };
}
