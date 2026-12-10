// A call's SDP answer and its UDP as the tunnel carries them: which of the host's candidates the
// bridge reaches, and the answer rewritten to point the caller's peer connection at the bridge.

const IPV4_LITERAL = /^\d{1,3}(?:\.\d{1,3}){3}$/;

/** 4 or 6 for an IP literal, 0 for anything else: node:net's isIP, for clients that have none. */
function isIP(text: string): 0 | 4 | 6 {
  if (/^(?:25[0-5]|2[0-4]\d|1?\d?\d)(?:\.(?:25[0-5]|2[0-4]\d|1?\d?\d)){3}$/.test(text)) return 4;
  // The zone apart and the colons counted here: a lookahead for two colons is quadratic on a
  // long run of them.
  const pct = text.indexOf("%");
  const address = pct === -1 ? text : text.slice(0, pct);
  if (pct !== -1 && !/^[\w.~-]+$/.test(text.slice(pct + 1))) return 0;
  return /^[0-9a-fA-F:.]+$/.test(address) && address.split(":").length > 2 ? 6 : 0;
}

export interface HostUdpCandidate {
  readonly address: string;
  readonly port: number;
}

export function normalizeCandidateIp(raw: string): string {
  const bare = raw.startsWith("[") && raw.endsWith("]") ? raw.slice(1, -1) : raw;
  if (isIP(bare) !== 6) return bare;
  const pct = bare.indexOf("%");
  return pct >= 0 ? `${bare.slice(0, pct).toLowerCase()}${bare.slice(pct)}` : bare.toLowerCase();
}

export const DTLS_ALERT_CLOSE_DELAY_MS = 200;

/** A DTLS alert ends the call: the bridge closes shortly after one passes. */
export function isDtlsAlert(packet: Uint8Array): boolean {
  if (packet.length < 15 || packet[0] !== 21) return false;
  if (packet[3] === 0 && packet[4] === 0) {
    // Epoch-0 alerts are plaintext: [level, description]. Ignore warnings unless close_notify.
    return packet[13] === 2 || packet[14] === 0;
  }
  return true;
}

/** Extracts all UDP host candidates' addresses and ports from a bundled SmallWebRTC SDP answer. */
export function extractHostUdpCandidates(sdp: string): HostUdpCandidate[] {
  const out: HostUdpCandidate[] = [];
  for (const line of sdp.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed.startsWith("a=candidate:")) continue;
    const parts = trimmed.slice("a=candidate:".length).split(/\s+/);
    if (parts.length < 8) continue;
    const protocol = parts[2]?.toLowerCase();
    const rawAddress = parts[4];
    const port = Number(parts[5]);
    const type = parts[7]?.toLowerCase();
    if (protocol !== "udp" || type !== "host" || rawAddress === undefined) continue;
    const address = normalizeCandidateIp(rawAddress);
    if (isIP(address) !== 0 && Number.isInteger(port) && port >= 1 && port <= 65535) {
      out.push({ address, port });
    }
  }
  return out;
}

/** Picks the primary UDP host candidate from a SmallWebRTC SDP answer, preferring non-loopback IPv4. */
export function extractHostUdpCandidate(sdp: string): HostUdpCandidate | null {
  const candidates = extractHostUdpCandidates(sdp);
  return (
    candidates.find((c) => isIP(c.address) === 4 && !c.address.startsWith("127.")) ??
    candidates.find((c) => isIP(c.address) === 4) ??
    candidates[0] ??
    null
  );
}

/** Extracts the primary UDP host candidate's port from a bundled SmallWebRTC SDP answer. */
export function extractHostUdpPort(sdp: string): number | null {
  return extractHostUdpCandidate(sdp)?.port ?? null;
}

/**
 * Rewrites an SDP answer from a remote Eidolon host so SmallWebRTC flows through Subspace:
 * - In `"relay"` mode, replaces unreachable remote host/srflx candidates with the local UDP bridge.
 * - In `"direct"` mode, keeps LAN/Tailscale host candidates primary and adds the bridge as fallback.
 */
export function rewriteSdpAnswer(
  sdp: string,
  options: {
    readonly localPort: number;
    readonly mode: "direct" | "relay";
    readonly directHost?: string;
  },
): string {
  const eol = sdp.includes("\r\n") ? "\r\n" : "\n";
  const lines = sdp.split(/\r?\n/);
  // An answer sent while the host still gathers has no end-of-candidates, so the bridge's
  // candidate can come last: it goes before the final line break, as libwebrtc refuses a blank line.
  const ended = lines[lines.length - 1] === "";
  if (ended) lines.pop();
  const out: string[] = [];
  let inMedia = false;
  let injectedInSection = false;
  const candidateLine = `a=candidate:subspace 1 udp ${
    options.mode === "relay" ? 2130706431 : 2113929215
  } 127.0.0.1 ${options.localPort} typ host generation 0`;

  const injectIfNeeded = () => {
    if (inMedia && !injectedInSection) {
      out.push(candidateLine);
      injectedInSection = true;
    }
  };

  for (const line of lines) {
    const trimmed = line.trim();
    if (trimmed.startsWith("m=")) {
      injectIfNeeded();
      inMedia = true;
      injectedInSection = false;
      out.push(line);
      continue;
    }
    if (trimmed.startsWith("c=IN IP4 ") && options.mode === "relay") {
      out.push("c=IN IP4 127.0.0.1");
      continue;
    }
    if (trimmed.startsWith("a=candidate:")) {
      const parts = trimmed.slice("a=candidate:".length).split(/\s+/);
      const protocol = parts[2]?.toLowerCase();
      const addr = parts[4];
      const candType = parts[7]?.toLowerCase();
      if (options.mode === "relay") {
        // Relay mode routes all WebRTC UDP packets over the encrypted tunnel, avoiding NAT failures.
        injectIfNeeded();
        if (candType === "relay") out.push(line);
        continue;
      }
      if (
        protocol === "udp" &&
        candType === "host" &&
        addr === "127.0.0.1" &&
        options.directHost !== undefined &&
        IPV4_LITERAL.test(options.directHost)
      ) {
        parts[4] = options.directHost;
        out.push(`a=candidate:${parts.join(" ")}`);
        continue;
      }
      out.push(line);
      continue;
    }
    if (trimmed === "a=end-of-candidates") {
      injectIfNeeded();
      out.push(line);
      continue;
    }
    out.push(line);
  }
  injectIfNeeded();
  return ended ? `${out.join(eol)}${eol}` : out.join(eol);
}
