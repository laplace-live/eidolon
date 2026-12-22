// A Skydive session this page holds: the display main named as its video, captured with no picker,
// and silence as its audio, or the owner's voice while they talk to it. Its data channel's messages
// go to the server, which runs each command and answers what to send back; the page only carries
// them, one exchange at a time, in order, and hands each batch to the overlay as it arrives.

import {
  call,
  type HandsExchangeResponse,
  type HandsModel,
  type HandsRect,
  type HandsState,
  type HandsView,
} from "@/lib/api";
import type { SkydiveScreen } from "@/lib/desktop";

const CHANNEL = "skydive_v1";
/** Skydive takes no trickle: the offer goes once its candidates are all in, or after this long. */
const GATHER_MS = 5000;
/**
 * How often the page asks how a request is going, while the server runs a batch included, and tells
 * it where Stop shows, which moves with the words beside it: the owner's click on it is one the
 * server sees.
 */
const POLL_MS = 100;
/** Between requests too: a session the server ended, as signing out does, must stop the video. */
const IDLE_POLL_MS = 5000;
const STATS_MS = 2000;
/** The video's longest side: a Retina display sent at its points, not its pixels. */
const MAX_EDGE = 1920;

export interface SkydiveLink {
  /** Asks Skydive, in words, to do something on the screen. */
  instruct(text: string): void;
  /** The owner may be about to type: the app in front now is noted, to bring back after. */
  note(): void;
  /** The owner's mic track while they talk to Skydive; null sends silence again. */
  talk(mic: MediaStreamTrack | null): void;
  /** The window has just shown Stop: the server hears where at once. */
  showsStop(): void;
  /** The encoded frame's size, which Skydive's coordinates are on. */
  frame(): { readonly width: number; readonly height: number };
  /** Stops what Skydive is doing now; the session stays for the next request. */
  stop(): Promise<void>;
  /** Lets the display, the mic and the connection go; the server hears of it from main. */
  close(): void;
}

export interface SkydiveOptions {
  /** Aborted once the page wants another session instead: this one then asks for nothing. */
  readonly signal: AbortSignal;
  readonly screen: SkydiveScreen;
  readonly model: HandsModel;
  readonly onState: (state: HandsState) => void;
  /** Each batch of commands the server will run, as it arrives, for the overlay to draw. */
  readonly onCommands: (updates: readonly unknown[]) => void;
  /** What the owner did held back what was left of them: Skydive's pointer stays at `at`. */
  readonly onCut: (at: NonNullable<HandsExchangeResponse["cut"]>) => void;
  /** Where the window shows Stop, null while it doesn't. */
  readonly stopButton: () => HandsRect | null;
  /** The session ended on its own: its connection or its server side went. */
  readonly onLost: () => void;
}

/** A track of silence, for the audio Skydive expects while the owner isn't talking to it. */
function silence(): { readonly track: MediaStreamTrack; readonly close: () => void } {
  const context = new AudioContext();
  const destination = context.createMediaStreamDestination();
  const tone = context.createOscillator();
  const mute = context.createGain();
  mute.gain.value = 0;
  tone.connect(mute).connect(destination);
  tone.start();
  const track = destination.stream.getAudioTracks()[0];
  if (track === undefined) throw new Error("No silent track");
  return { track, close: () => void context.close() };
}

/** H.264 first, Constrained Baseline in packetization mode 1 before the rest: Skydive's own. */
function h264First(codecs: readonly RTCRtpCodec[]): RTCRtpCodec[] {
  const h264 = codecs.filter((codec) => codec.mimeType === "video/H264");
  const baseline = h264.filter(
    (codec) =>
      /packetization-mode=1/.test(codec.sdpFmtpLine ?? "") &&
      /profile-level-id=42e01f/.test(codec.sdpFmtpLine ?? ""),
  );
  return [...baseline, ...h264.filter((codec) => !baseline.includes(codec))];
}

function gathered(pc: RTCPeerConnection): Promise<void> {
  return new Promise((resolve) => {
    if (pc.iceGatheringState === "complete") return resolve();
    const timer = setTimeout(resolve, GATHER_MS);
    pc.addEventListener("icegatheringstatechange", () => {
      if (pc.iceGatheringState !== "complete") return;
      clearTimeout(timer);
      resolve();
    });
  });
}

/** The display as a video track, through Electron's desktop source: no picker asks the owner. */
async function capture(source: string | null): Promise<MediaStreamTrack> {
  if (source === null) throw new Error("No capture source is the display Skydive is on");
  const stream = await navigator.mediaDevices.getUserMedia({
    audio: false,
    // Electron's own constraints for a desktopCapturer source.
    video: {
      mandatory: {
        chromeMediaSource: "desktop",
        chromeMediaSourceId: source,
        maxFrameRate: 15,
      },
    } as MediaTrackConstraints,
  });
  const track = stream.getVideoTracks()[0];
  if (track === undefined) throw new Error("The display gave no video");
  track.contentHint = "detail";
  return track;
}

/** Opens a Skydive session on the display main named; rejects as the server refuses it. */
export async function openSkydive(options: SkydiveOptions): Promise<SkydiveLink> {
  const video = await capture(options.screen.source);
  const quiet = silence();
  const pc = new RTCPeerConnection();
  const audio = pc.addTransceiver(quiet.track, { direction: "sendrecv" });
  const sending = pc.addTransceiver(video, { direction: "sendrecv" });
  const channel = pc.createDataChannel(CHANNEL, { ordered: true });
  let closed = false;
  let stats: ReturnType<typeof setInterval> | undefined;
  let poll: ReturnType<typeof setTimeout> | undefined;
  const settings = video.getSettings();
  const captured = {
    width: settings.width ?? options.screen.display.width,
    height: settings.height ?? options.screen.display.height,
  };
  const scale = Math.max(1, Math.max(captured.width, captured.height) / MAX_EDGE);
  let frame = {
    width: Math.round(captured.width / scale),
    height: Math.round(captured.height / scale),
  };
  const view = (): HandsView => ({ frame, display: options.screen.display });
  const close = (): void => {
    if (closed) return;
    closed = true;
    clearInterval(stats);
    clearTimeout(poll);
    channel.close();
    pc.close();
    video.stop();
    quiet.close();
  };
  /** The window stays up, so main has nothing to tell the server, whose batch would click on blind. */
  const end = (): void => void call("DELETE /api/local/skydive").catch(() => {});

  try {
    const codecs = h264First(RTCRtpSender.getCapabilities("video")?.codecs ?? []);
    if (codecs.length === 0) throw new Error("This app can't send H.264 video");
    sending.setCodecPreferences(codecs);
    const parameters = sending.sender.getParameters();
    parameters.degradationPreference = "maintain-resolution";
    for (const encoding of parameters.encodings) encoding.scaleResolutionDownBy = scale;
    await sending.sender.setParameters(parameters);
    await pc.setLocalDescription(await pc.createOffer());
    await gathered(pc);
    // One asked for after a newer would end that one on the server.
    options.signal.throwIfAborted();
    const opened = await call("POST /api/local/skydive", {
      signal: options.signal,
      body: { sdp: pc.localDescription?.sdp ?? "", model: options.model },
    });
    await pc.setRemoteDescription({ type: "answer", sdp: opened.sdp });
    // Its end is listened for from here on, and macOS's Stop Sharing can come sooner.
    if (video.readyState === "ended") throw new Error("The display's video ended");
  } catch (error) {
    close();
    // Once superseded, the session there is the newer attempt's.
    if (!options.signal.aborted) end();
    throw error;
  }

  const received: string[] = [];
  /** What goes to Skydive before its channel opens, sent once it does. */
  const outbox: string[] = [];
  let instruct: string | undefined;
  let front: "note" | "restore" | undefined;
  let talking: true | undefined;
  /** How many of `received` came before the owner began to talk, which Skydive hears from then on. */
  let before = 0;
  let noted = false;
  let exchanging = false;
  let working = false;
  /** The server runs nothing Skydive sends until it hears the owner ask again. */
  let halted = false;
  /** How many states were shown: a poll's answer that one overtook is older than it. */
  let shows = 0;

  const askLater = (): void => {
    clearTimeout(poll);
    const ms = working || exchanging ? POLL_MS : IDLE_POLL_MS;
    if (!closed) poll = setTimeout(() => void ask(), ms);
  };
  const lost = (): void => {
    if (closed) return;
    close();
    end();
    options.onLost();
  };
  const show = (state: HandsState): void => {
    if (state.phase === "closed") {
      lost();
      return;
    }
    shows++;
    // Cut short since they began to talk, which turns their mic off: they have yet to ask again.
    if (state.halted && !halted) talking = undefined;
    halted = state.halted;
    working = state.turn !== null && state.turn.outcome === null;
    options.onState(state);
    askLater();
  };
  const ask = async (): Promise<void> => {
    if (closed) return;
    const before = shows;
    try {
      const stop = options.stopButton();
      const state = await call("POST /api/local/skydive/poll", { body: { stop } });
      if (shows === before && !closed) show(state);
    } catch {
      lost();
    }
  };
  /** One exchange at a time, each carrying everything that came while the last was out. */
  const flush = async (): Promise<void> => {
    if (closed || exchanging) return;
    if (received.length === 0 && instruct === undefined && front === undefined && !talking) return;
    exchanging = true;
    // This one says they have. What came since they began to talk may answer them: it goes next.
    if (instruct !== undefined || talking) halted = false;
    const count = talking ? before : received.length;
    // The server answers once the whole batch has run, and a spoken request is first heard of there:
    // asking meanwhile shows it, and lets it be stopped.
    askLater();
    const body = {
      received: received.splice(0, count),
      view: view(),
      instruct,
      front,
      talking,
      stop: options.stopButton() ?? undefined,
    };
    instruct = undefined;
    front = undefined;
    talking = undefined;
    const answer = await call("POST /api/local/skydive/exchange", { body }).catch(() => null);
    exchanging = false;
    if (answer === null) return lost();
    if (closed) return;
    if (answer.cut !== undefined) options.onCut(answer.cut);
    for (const message of answer.send) {
      if (channel.readyState === "open") channel.send(message);
      else outbox.push(message);
    }
    show(answer.state);
    void flush();
  };

  channel.onmessage = (event) => {
    if (typeof event.data !== "string") return;
    try {
      const parsed: { type?: unknown; updates?: unknown } | null = JSON.parse(event.data);
      if (parsed?.type === "computer.commands" && (talking || !halted)) {
        options.onCommands(Array.isArray(parsed.updates) ? parsed.updates : []);
      }
    } catch {
      // The server reads it whole, as it is.
    }
    received.push(event.data);
    void flush();
  };
  channel.onopen = () => {
    for (const message of outbox.splice(0)) channel.send(message);
  };
  channel.onclose = lost;
  // macOS's own Stop Sharing, or a display that went: Skydive would go on acting on its last frame.
  video.addEventListener("ended", lost);
  pc.onconnectionstatechange = () => {
    if (pc.connectionState === "failed" || pc.connectionState === "closed") lost();
  };
  // The size the encoder settled on, which Skydive's coordinates are on.
  stats = setInterval(() => {
    void sending.sender.getStats().then((report) => {
      report.forEach((entry: { type?: string; frameWidth?: number; frameHeight?: number }) => {
        if (entry.type === "outbound-rtp" && entry.frameWidth && entry.frameHeight) {
          frame = { width: entry.frameWidth, height: entry.frameHeight };
        }
      });
    });
  }, STATS_MS);
  askLater();

  return {
    instruct(text) {
      instruct = text;
      if (noted) front = "restore";
      noted = false;
      void flush();
    },
    note() {
      if (front === "restore") return;
      noted = true;
      front = "note";
      void flush();
    },
    talk(mic) {
      void audio.sender.replaceTrack(mic ?? quiet.track);
      if (mic === null) return;
      before = received.length;
      talking = true;
      void flush();
    },
    showsStop: () => void ask(),
    frame: () => frame,
    async stop() {
      // Nothing runs from here until they ask again: not what Skydive sends, nor what has yet to go.
      halted = true;
      instruct = undefined;
      front = undefined;
      talking = undefined;
      try {
        show(await call("POST /api/local/skydive/stop"));
      } catch {
        lost();
      }
    },
    close,
  };
}
