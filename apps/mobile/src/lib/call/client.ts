// One voice call: a native peer connection whose signalling goes through the Subspace tunnel, as
// the web app's does through its page's fetch (packages/webrtc/src/signalling.ts answers both). Where
// the phone can't reach the host's UDP ports, the call's packets ride the tunnel too.
import { extractHostUdpCandidate, isDtlsAlert, rewriteSdpAnswer } from "@eidolon/subspace/tunnel";
import {
  type MediaStream,
  mediaDevices,
  RTCPeerConnection,
  RTCSessionDescription,
} from "react-native-webrtc";
import { send } from "@/lib/api";
import { tunnel } from "~/lib/subspace/hosts";
import { openUdpSocket } from "../../../modules/eidolon-udp";

export interface CallRequestData {
  readonly chatId?: string;
  readonly persona?: string;
  readonly group?: boolean;
  readonly audioQuality: "best" | "medium" | "low" | "lowest";
  /** Asks for her loudness beside her audio: a native track can't be measured from JavaScript. */
  readonly mouthLevels: true;
}

export interface CallHandlers {
  /** An RTVI message from the bot, by its type. */
  onMessage(type: string, data: unknown): void;
  /** The call is over: the bot hung up (`byBot`), or the connection went away. */
  onClosed(reason: { readonly byBot: boolean; readonly detail: string }): void;
}

export interface CallBridge {
  readonly mode: "direct" | "relay";
  /** The host's address the tunnel dials directly, which stands for its loopback in the answer. */
  readonly directHost?: string;
}

const PING_MS = 1000;
const GATHER_MS = 1200;
const TRICKLE_MS = 200;
/** The RTVI version the web client speaks; the bot takes any 2.x. */
const RTVI_VERSION = "2.4.0";

function newId(): string {
  return globalThis.crypto.randomUUID().slice(0, 8);
}

interface Candidate {
  readonly candidate: string;
  readonly sdp_mid: string | null;
  readonly sdp_mline_index: number | null;
}

export class CallClient {
  readonly #handlers: CallHandlers;
  #pc: RTCPeerConnection | null = null;
  #channel: ReturnType<RTCPeerConnection["createDataChannel"]> | null = null;
  #mic: MediaStream | null = null;
  #pcId: string | null = null;
  #ping: ReturnType<typeof setInterval> | null = null;
  #trickle: ReturnType<typeof setTimeout> | null = null;
  #candidates: Candidate[] = [];
  #closeBridge: (() => void) | null = null;
  #closed = false;
  #botLeft = false;

  constructor(handlers: CallHandlers) {
    this.#handlers = handlers;
  }

  /** Opens the microphone: the system asks the owner the first time. */
  async openMic(): Promise<void> {
    this.#mic = await mediaDevices.getUserMedia({ audio: true, video: false });
  }

  async connect(requestData: CallRequestData, bridge: CallBridge): Promise<void> {
    const mic = this.#mic;
    if (mic === null) throw new Error("The microphone isn't open");
    const ice = (await (await send("GET /api/ice-servers")).json()) as {
      iceServers?: { urls: string | string[]; username?: string; credential?: string }[];
    };
    if (this.#closed) return;
    const pc = new RTCPeerConnection({ iceServers: ice.iceServers ?? [] });
    this.#pc = pc;
    for (const track of mic.getAudioTracks()) pc.addTrack(track, mic);
    const channel = pc.createDataChannel("chat", { ordered: true });
    this.#channel = channel;
    channel.addEventListener("open", () => this.#opened());
    channel.addEventListener("message", (event) => this.#received(event.data));
    pc.addEventListener("icecandidate", (event) => {
      const found = event.candidate;
      this.#candidates.push({
        candidate: found?.candidate ?? "",
        sdp_mid: found?.sdpMid ?? null,
        sdp_mline_index: found?.sdpMLineIndex ?? null,
      });
      if (this.#pcId !== null) this.#scheduleTrickle();
    });
    pc.addEventListener("connectionstatechange", () => {
      const state = pc.connectionState;
      if (state === "failed" || state === "closed") this.#end(`connection ${state}`);
      if (__DEV__ && state === "connected") void this.#logRoute(pc);
    });

    const offer = await pc.createOffer({});
    await pc.setLocalDescription(offer);
    await this.#gathered(pc);
    if (this.#closed) return;
    const local = pc.localDescription;
    const response = await send("POST /api/offer", {
      body: { sdp: local?.sdp, type: "offer", pc_id: null, restart_pc: false, requestData },
    });
    const answer = (await response.json()) as { sdp: string; type: string; pc_id: string };
    if (this.#closed) return;
    // Candidates the answer's wait gathered went with the offer; later ones trickle.
    this.#candidates = [];
    this.#pcId = answer.pc_id;
    const sdp = await this.#bridged(answer.sdp, bridge);
    if (this.#closed) return;
    await pc.setRemoteDescription(new RTCSessionDescription({ type: "answer", sdp }));
  }

  /** Says a typed line to her, which she answers aloud. */
  sendText(content: string): void {
    this.#send("send-text", { content, options: { run_immediately: true, audio_response: true } });
  }

  setMuted(muted: boolean): void {
    for (const track of this.#mic?.getAudioTracks() ?? []) track.enabled = !muted;
  }

  /** Hangs up. `onClosed` is not called for a hang-up of one's own. */
  close(): void {
    if (this.#closed) return;
    this.#closed = true;
    this.#release();
  }

  #release(): void {
    if (this.#ping !== null) clearInterval(this.#ping);
    if (this.#trickle !== null) clearTimeout(this.#trickle);
    this.#ping = null;
    this.#trickle = null;
    try {
      this.#channel?.close();
      this.#pc?.close();
    } catch {
      // Already closed.
    }
    for (const track of this.#mic?.getTracks() ?? []) track.stop();
    this.#mic?.release();
    this.#mic = null;
    this.#closeBridge?.();
    this.#closeBridge = null;
  }

  #end(detail: string): void {
    if (this.#closed) return;
    this.#closed = true;
    this.#release();
    this.#handlers.onClosed({ byBot: this.#botLeft, detail });
  }

  /** The offer waits a moment for candidates, so most go with it and none depends on a trickle. */
  #gathered(pc: RTCPeerConnection): Promise<void> {
    if (pc.iceGatheringState === "complete") return Promise.resolve();
    return new Promise((resolve) => {
      const done = () => {
        clearTimeout(timer);
        pc.removeEventListener("icegatheringstatechange", check);
        resolve();
      };
      const check = () => {
        if (pc.iceGatheringState === "complete") done();
      };
      const timer = setTimeout(done, GATHER_MS);
      pc.addEventListener("icegatheringstatechange", check);
    });
  }

  /**
   * The answer with a loopback socket of this phone's as a candidate, whose datagrams the tunnel
   * carries to the host's port and back: the only way through the Relay, and the way that still
   * works on a direct tunnel when the host's own addresses can't be reached.
   */
  async #bridged(sdp: string, bridge: CallBridge): Promise<string> {
    const target = extractHostUdpCandidate(sdp);
    if (target === null) return sdp;
    const socket = await openUdpSocket();
    const channel = await tunnel().openCallChannel(target.port, target.address);
    let closed = false;
    const close = () => {
      if (closed) return;
      closed = true;
      channel.close();
      socket.close();
    };
    socket.onDatagram((data) => {
      if (closed) return;
      channel.sendDatagram(data);
      if (isDtlsAlert(data)) setTimeout(close, 200);
    });
    channel.onDatagram((data) => {
      if (!closed) socket.send(data);
    });
    channel.onClose(close);
    this.#closeBridge = close;
    if (__DEV__) console.log(`[call] tunnel bridge on 127.0.0.1:${socket.port} (${bridge.mode})`);
    return rewriteSdpAnswer(sdp, {
      localPort: socket.port,
      mode: bridge.mode,
      directHost: bridge.directHost,
    });
  }

  /** Which way the call's packets go: straight to the host, or through the tunnel's loopback socket. */
  async #logRoute(pc: RTCPeerConnection): Promise<void> {
    const stats = (await pc.getStats()) as Map<string, Record<string, unknown>>;
    for (const report of stats.values()) {
      if (report.type !== "candidate-pair" || report.state !== "succeeded" || !report.nominated)
        continue;
      const remote = stats.get(String(report.remoteCandidateId));
      console.log(
        `[call] media goes to ${String(remote?.address ?? remote?.ip)}:${String(remote?.port)}`,
      );
    }
  }

  #scheduleTrickle(): void {
    if (this.#trickle !== null) return;
    this.#trickle = setTimeout(() => {
      this.#trickle = null;
      const candidates = this.#candidates.splice(0);
      if (candidates.length === 0 || this.#pcId === null || this.#closed) return;
      send("PATCH /api/offer", { body: { pc_id: this.#pcId, candidates } }).catch(() => {});
    }, TRICKLE_MS);
  }

  #opened(): void {
    this.#ping = setInterval(() => {
      try {
        this.#channel?.send(`ping: ${Date.now()}`);
      } catch {
        // The channel closed; the connection's own state ends the call.
      }
    }, PING_MS);
    this.#send("client-ready", {
      version: RTVI_VERSION,
      about: { library: "laplace-eidolon-mobile", library_version: "0" },
    });
  }

  #send(type: string, data: unknown): void {
    try {
      this.#channel?.send(JSON.stringify({ id: newId(), label: "rtvi-ai", type, data }));
    } catch {
      // Not open yet, or closed.
    }
  }

  #received(raw: unknown): void {
    if (typeof raw !== "string") return;
    let message: { label?: unknown; type?: unknown; data?: unknown; message?: { type?: unknown } };
    try {
      message = JSON.parse(raw);
    } catch {
      return;
    }
    if (message.type === "signalling") {
      // The bot is ending the call; the connection closes right after.
      if (message.message?.type === "peerLeft") {
        this.#botLeft = true;
        this.#end("the bot left");
      }
      return;
    }
    if (message.label !== "rtvi-ai" || typeof message.type !== "string") return;
    this.#handlers.onMessage(message.type, message.data);
  }
}
