export class SubspaceConnectError extends Error {
  readonly code:
    | "invalid-pairing-code"
    | "pairing-expired"
    | "pairing-failed"
    | "subspace-unreachable"
    | "local-network-blocked";

  constructor(code: SubspaceConnectError["code"], message: string) {
    super(message);
    this.name = "SubspaceConnectError";
    this.code = code;
  }
}
