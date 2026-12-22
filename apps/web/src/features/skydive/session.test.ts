// What the page shows of a Skydive session and tells the server, over a connection and a server
// the test holds: each exchange is answered when the test says so.
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import type { HandsExchangeRequest, HandsState } from "@/lib/api";
import { openSkydive, type SkydiveLink } from "./session";

const OPEN: HandsState = { phase: "open", turn: null, halted: false };
const HALTED: HandsState = { ...OPEN, halted: true };

/** Every exchange the page made, in order, and how the test answers each. */
let exchanges: { readonly body: HandsExchangeRequest; readonly answer: (s: HandsState) => void }[];
/** How often the page ended the server's session. */
let ended: number;
let channel: { onmessage?: (event: { readonly data: string }) => void };
/** The display's track, and what happens as the server takes the page's offer. */
let video: MediaStreamTrack;
let offered: () => void;
let shown: unknown[];
let link: SkydiveLink;

const track = () =>
  ({
    readyState: "live",
    stop() {},
    addEventListener() {},
    getSettings: () => ({ width: 1280, height: 800 }),
  }) as unknown as MediaStreamTrack;
const settle = () => new Promise((resolve) => setTimeout(resolve));

/** Skydive sends a batch of one click. */
function send(x: number): void {
  const updates = [{ op: "ready", command_id: `cmd_${x}`, command: { type: "computer.click", x } }];
  channel.onmessage?.({ data: JSON.stringify({ type: "computer.commands", updates }) });
}

const open = (signal = new AbortController().signal) =>
  openSkydive({
    signal,
    screen: {
      source: "screen:1:0",
      display: { x: 0, y: 0, width: 1280, height: 800 },
      menuBar: 24,
      shortcut: "⌃⌥Space",
      recording: true,
    },
    model: "sd-fast",
    onState: () => {},
    onCommands: (updates) => shown.push(...updates),
    onLost: () => {},
  });

beforeEach(async () => {
  exchanges = [];
  ended = 0;
  shown = [];
  channel = {};
  offered = () => {};
  video = track();
  const node = { connect: () => node, start() {}, gain: { value: 1 } };
  vi.stubGlobal(
    "AudioContext",
    class {
      createMediaStreamDestination = () => ({ stream: { getAudioTracks: () => [track()] } });
      createOscillator = () => node;
      createGain = () => node;
      close = async () => {};
    },
  );
  vi.stubGlobal("navigator", {
    mediaDevices: { getUserMedia: async () => ({ getVideoTracks: () => [video] }) },
  });
  vi.stubGlobal("RTCRtpSender", {
    getCapabilities: () => ({ codecs: [{ mimeType: "video/H264" }] }),
  });
  vi.stubGlobal(
    "RTCPeerConnection",
    class {
      iceGatheringState = "complete";
      localDescription = { sdp: "v=0 offer" };
      addTransceiver = () => ({
        setCodecPreferences() {},
        sender: {
          getParameters: () => ({ encodings: [] }),
          setParameters: async () => {},
          getStats: async () => new Map(),
          replaceTrack: async () => {},
        },
      });
      createDataChannel = () =>
        Object.assign(channel, { readyState: "open", send() {}, close() {} });
      createOffer = async () => ({});
      setLocalDescription = async () => {};
      setRemoteDescription = async () => {};
      close() {}
    },
  );
  vi.stubGlobal("fetch", async (url: string, init: RequestInit = {}) => {
    if (url.endsWith("/exchange")) {
      return new Promise((resolve) => {
        const answer = (state: HandsState) => resolve(Response.json({ send: [], state }));
        exchanges.push({ body: JSON.parse(String(init.body)), answer });
      });
    }
    if (url.endsWith("/stop")) return Response.json(HALTED);
    if (init.method === "DELETE") ended++;
    if (init.method !== "POST") return Response.json(OPEN);
    offered();
    return Response.json({ sdp: "v=0 answer" });
  });
  link = await open();
});

afterEach(() => {
  link.close();
  vi.unstubAllGlobals();
});

test("after a stop, only what Skydive sends once the server hears the owner ask again shows", async () => {
  const stopping = link.stop();
  send(1);
  await stopping;
  // They ask while the refused batch is still out: what comes before their request goes is refused.
  link.talk(track());
  send(2);
  exchanges[0]?.answer(HALTED);
  await settle();
  expect(shown).toHaveLength(0);
  expect(exchanges[1]?.body).toMatchObject({ received: [expect.any(String)], talking: true });
  send(3);
  expect(shown).toMatchObject([{ command_id: "cmd_3" }]);
  // Stopped once more, by the server this time.
  exchanges[1]?.answer(HALTED);
  await settle();
  send(4);
  expect(shown).toHaveLength(1);
});

test("a stop takes back what the owner asked for, whether it has gone to the server or not", async () => {
  link.talk(track());
  link.note();
  link.instruct("Open Notes");
  link.talk(track());
  await link.stop();
  send(1);
  exchanges[0]?.answer(HALTED);
  await settle();
  expect(shown).toHaveLength(0);
  expect(exchanges.map(({ body }) => Object.keys(body))).toEqual([
    ["received", "view", "talking"],
    ["received", "view"],
  ]);
});

test("a display that goes while Skydive answers opens nothing, and ends the server's session", async () => {
  offered = () => Object.assign(video, { readyState: "ended" });
  await expect(open()).rejects.toThrow("The display's video ended");
  expect(ended).toBe(1);
  // By the time a newer attempt has taken over, the session there is that one's.
  const superseded = new AbortController();
  offered = () => superseded.abort();
  await expect(open(superseded.signal)).rejects.toThrow("The display's video ended");
  expect(ended).toBe(1);
});
