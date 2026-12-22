// What the page shows of a Skydive session and tells the server, over a connection and a server
// the test holds: each exchange is answered when the test says so.
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import type { HandsExchangeRequest, HandsState } from "@/lib/api";
import { openSkydive, type SkydiveLink } from "./session";

const OPEN: HandsState = { phase: "open", turn: null, halted: false };
const HALTED: HandsState = { ...OPEN, halted: true };

/** Every exchange the page made, in order, and how the test answers each. */
let exchanges: { readonly body: HandsExchangeRequest; readonly answer: (s: HandsState) => void }[];
let channel: { onmessage?: (event: { readonly data: string }) => void };
let shown: unknown[];
let link: SkydiveLink;

const track = () =>
  ({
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

beforeEach(async () => {
  exchanges = [];
  shown = [];
  channel = {};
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
    mediaDevices: { getUserMedia: async () => ({ getVideoTracks: () => [track()] }) },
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
    return Response.json(init.method === "POST" ? { sdp: "v=0 answer" } : OPEN);
  });
  link = await openSkydive({
    signal: new AbortController().signal,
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
});

afterEach(() => {
  link.close();
  vi.unstubAllGlobals();
});

test("after a stop, Skydive's commands show again from when the owner asks, as they run again", async () => {
  await link.stop();
  send(1);
  expect(shown).toHaveLength(0);
  // They ask while the refused batch is still out: its answer is from before.
  link.talk(track());
  exchanges[0]?.answer(HALTED);
  await settle();
  expect(exchanges[1]?.body).toMatchObject({ received: [], talking: true });
  send(2);
  expect(shown).toMatchObject([{ command_id: "cmd_2" }]);
  // Stopped once more, by the server this time.
  exchanges[1]?.answer(HALTED);
  await settle();
  send(3);
  expect(shown).toHaveLength(1);
});

test("a stop takes back what the owner asked for while the server was busy", async () => {
  send(1);
  link.instruct("Open Notes");
  link.talk(track());
  await link.stop();
  exchanges[0]?.answer(HALTED);
  send(2);
  await settle();
  expect(shown).toHaveLength(1);
  expect(exchanges).toHaveLength(2);
  expect(exchanges[1]?.body).not.toHaveProperty("instruct");
  expect(exchanges[1]?.body).not.toHaveProperty("talking");
});
