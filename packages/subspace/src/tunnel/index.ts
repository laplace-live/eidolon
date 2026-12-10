// A Subspace client's tunnel on the standard WebSocket, with no `node:*` import: what a phone, a
// browser and a computer's `SubspaceClient` pair and talk to a remote Eidolon with.
export {
  TunnelClient,
  type TunnelClientOptions,
  type TunnelClientState,
  type TunnelRequest,
} from "./client.ts";
export {
  type DialOptions,
  type PairedDevice,
  pairDevice,
  type Tunnel,
  type TunnelServer,
  type TunnelTarget,
} from "./dial.ts";
export { SubspaceConnectError } from "./errors.ts";
export {
  DTLS_ALERT_CLOSE_DELAY_MS,
  extractHostUdpCandidate,
  type HostUdpCandidate,
  isDtlsAlert,
  rewriteSdpAnswer,
} from "./sdp.ts";
export type { SocketClose, TunnelSocket, TunnelSocketFactory } from "./socket.ts";
