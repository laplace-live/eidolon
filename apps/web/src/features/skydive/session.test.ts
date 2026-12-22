// What the page shows of a Skydive session and tells the server, over a connection and a server
// the test holds: each exchange is answered when the test says so.
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import type { HandsExchangeRequest, HandsExchangeResponse, HandsRect, HandsState } from "@/lib/api";
import { openSkydive, type SkydiveLink } from "./session";

const OPEN: HandsState = { phase: "open", turn: null, halted: false };
const HALTED: HandsState = { ...OPEN, halted: true };
const WORKING: HandsState = {
  ...OPEN,
  turn: { id: 1, source: "typed", text: "Open Notes", actions: 0, labels: [], outcome: null },
};
const STOP = { x: 700, y: 60, width: 24, height: 24 };

/** Every exchange the page made, in order, and how the test answers each. */
let exchanges: {
  readonly body: HandsExchangeRequest;
  readonly answer: (state: HandsState, cut?: HandsExchangeResponse["cut"]) => void;
}[];
/** Where the window shows Stop, and where each poll said it does. */
let stop: HandsRect | null;
let polled: unknown[];
/** How often the page ended the server's session. */
let ended: number;
let channel: { onmessage?: (event: { readonly data: string }) => void };
/** The display's track, and what happens as the server takes the page's offer. */
let video: MediaStreamTrack;
let offered: () => void;
let shown: unknown[];
let cuts: unknown[];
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
    onCut: (at) => cuts.push(at),
    stopButton: () => stop,
    onLost: () => {},
  });

beforeEach(async () => {
  exchanges = [];
  stop = null;
  polled = [];
  ended = 0;
  shown = [];
  cuts = [];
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
        exchanges.push({
          body: JSON.parse(String(init.body)),
          answer: (state, cut) => resolve(Response.json({ send: [], state, cut })),
        });
      });
    }
    if (url.endsWith("/poll")) {
      polled.push(JSON.parse(String(init.body)).stop);
      return Response.json(WORKING);
    }
    if (url.endsWith("/stop")) return Response.json(HALTED);
    if (init.method === "DELETE") {
      ended++;
      return Response.json(OPEN);
    }
    offered();
    return Response.json({ sdp: "v=0 answer" });
  });
  link = await open();
});

afterEach(() => {
  link.close();
  vi.unstubAllGlobals();
});

/** What each exchange carried: Skydive's clicks, and what the owner asked for. */
const carried = () =>
  exchanges.map(({ body: { received, view: _, ...asked } }) => ({
    clicks: received.map((raw) => JSON.parse(raw).updates[0].command.x),
    ...asked,
  }));

test("after a stop, what Skydive sends shows from when the owner talks, and the server hears of it in that order", async () => {
  const stopping = link.stop();
  send(1);
  await stopping;
  send(2);
  expect(shown).toHaveLength(0);
  // The refused batch is still out as they talk, and as Skydive answers them.
  link.talk(track());
  send(3);
  exchanges[0]?.answer(HALTED);
  await settle();
  send(4);
  exchanges[1]?.answer(OPEN);
  await settle();
  expect(shown).toMatchObject([{ command_id: "cmd_3" }, { command_id: "cmd_4" }]);
  expect(carried()).toEqual([{ clicks: [1] }, { clicks: [2], talking: true }, { clicks: [3, 4] }]);
});

test("after a stop, what Skydive sends shows once a typed request has gone, and goes with it before", async () => {
  const stopping = link.stop();
  send(1);
  await stopping;
  link.instruct("Open Notes");
  send(2);
  exchanges[0]?.answer(HALTED);
  await settle();
  send(3);
  expect(shown).toMatchObject([{ command_id: "cmd_3" }]);
  expect(carried()).toEqual([{ clicks: [1] }, { clicks: [2], instruct: "Open Notes" }]);
});

test("a stop the server saw while they talk ends what they were saying too", async () => {
  send(1);
  link.talk(track());
  exchanges[0]?.answer(HALTED);
  await settle();
  send(2);
  expect(shown).toMatchObject([{ command_id: "cmd_1" }]);
  expect(carried()).toEqual([{ clicks: [1] }, { clicks: [2] }]);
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
  expect(carried()).toEqual([{ clicks: [], talking: true }, { clicks: [1] }]);
});

test("what the owner held back is dropped from the overlay as its batch is answered", async () => {
  send(1);
  exchanges[0]?.answer(OPEN);
  await settle();
  send(2);
  exchanges[1]?.answer(OPEN, { x: 10, y: 20 });
  await settle();
  expect(cuts).toEqual([{ x: 10, y: 20 }]);
});

test("the server hears where Stop shows with each exchange, as it comes up, and from each poll", async () => {
  vi.useFakeTimers();
  try {
    // It shows as the owner begins to talk, before the page hears of any request.
    stop = STOP;
    link.showsStop();
    expect(polled).toEqual([STOP]);
    send(1);
    await vi.advanceTimersByTimeAsync(100);
    stop = null;
    await vi.advanceTimersByTimeAsync(100);
    expect(polled).toEqual([STOP, STOP, null]);
    exchanges[0]?.answer(WORKING);
    await vi.advanceTimersByTimeAsync(0);
    send(2);
    expect(exchanges.map(({ body }) => body.stop)).toEqual([STOP, undefined]);
  } finally {
    vi.useRealTimers();
  }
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
