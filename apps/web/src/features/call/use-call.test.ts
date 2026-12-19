import type { EidolonConnectOptions } from "@laplace.live/eidolon-sdk";
import { createElement } from "react";
import { afterEach, describe, expect, test, vi } from "vitest";
import { EXPECTED_HOST_HEADER } from "../../../../bot/src/local/api.ts";
import {
  bumpHostMutationEpoch,
  resetExpectedSubspaceHost,
  setExpectedSubspaceHost,
  subscribeExpectedHostConflict,
} from "../../lib/api";
import { keepProof } from "../../lib/proof";
import { type MountedRoot, mountFakeDom } from "../../test/fake-dom";
import type { Call } from "./use-call";

let probeMicMock = vi.fn<() => Promise<null>>(() => Promise.resolve(null));
const fetchIceMock = vi.fn<(host?: string) => Promise<RTCIceServer[]>>(() => Promise.resolve([]));
const connectMock = vi.fn<(options: EidolonConnectOptions) => Promise<void>>(() =>
  Promise.resolve(),
);
const disconnectMock = vi.fn<() => Promise<void>>(() => Promise.resolve());

vi.doMock("./media", () => ({
  deviceProblemOf: () => ({ kind: "unknown", message: "mic error" }),
  probeMic: () => probeMicMock(),
}));

vi.doMock("@laplace.live/eidolon-sdk", async () => {
  const actual = await vi.importActual<typeof import("@laplace.live/eidolon-sdk")>(
    "@laplace.live/eidolon-sdk",
  );
  class MockEidolonClient {
    on() {
      return () => {};
    }
    enableMic() {}
    connect(options: EidolonConnectOptions) {
      return connectMock(options);
    }
    disconnect() {
      return disconnectMock();
    }
    sendText() {
      return Promise.resolve();
    }
  }
  return {
    ...actual,
    EidolonClient: MockEidolonClient,
  };
});

const realSignalling = await import("./signalling");
vi.doMock("./signalling", () => ({
  fetchIceServers: (expectedHost?: string) => {
    fetchIceMock(expectedHost);
    return realSignalling.fetchIceServers(expectedHost);
  },
  offerOptions: realSignalling.offerOptions,
}));

/** The latest share's way to send a frame, and how many shares started. */
let sendFrame: ((frame: Blob) => Promise<boolean>) | null = null;
let shares = 0;
vi.doMock("./screen-share", async () => ({
  ...(await vi.importActual<typeof import("./screen-share")>("./screen-share")),
  canShareScreen: () => true,
  shareScreen: async (_media: unknown, send: (frame: Blob) => Promise<boolean>) => {
    sendFrame = send;
    shares++;
    return () => {};
  },
}));
const putScreenMock = vi.fn<(id: string, frame: Blob) => Promise<void>>(() => Promise.resolve());
const deleteScreenMock = vi.fn<(id: string) => Promise<void>>(() => Promise.resolve());
vi.doMock("../../lib/chats", async () => ({
  ...(await vi.importActual<typeof import("../../lib/chats")>("../../lib/chats")),
  shareCallScreen: putScreenMock,
  stopCallScreen: deleteScreenMock,
}));

const { useCall } = await import("./use-call");
const { CallSignals } = await import("./signals");

describe("useCall host pinning and cancellation", () => {
  let mounted: MountedRoot | null = null;

  afterEach(async () => {
    resetExpectedSubspaceHost();
    vi.restoreAllMocks();
    probeMicMock.mockReset();
    fetchIceMock.mockReset();
    connectMock.mockReset();
    disconnectMock.mockReset();
    sendFrame = null;
    shares = 0;
    putScreenMock.mockClear();
    deleteScreenMock.mockClear();
    if (mounted !== null) {
      const current = mounted;
      mounted = null;
      await current.unmount();
    }
  });

  test("cancels dialing while probeMic awaits if host switches via bumpHostMutationEpoch", async () => {
    keepProof("proof-use-call-cancel");
    setExpectedSubspaceHost("srv_before");
    let resolveMic!: (problem: null) => void;
    probeMicMock = vi.fn(
      () =>
        new Promise<null>((resolve) => {
          resolveMic = resolve;
        }),
    );

    let callHandle!: Call;
    const signals = new CallSignals();
    function Harness() {
      callHandle = useCall(signals);
      return null;
    }

    mounted = await mountFakeDom(createElement(Harness));
    await mounted.act(() => {
      callHandle.start();
    });
    expect(callHandle.phase.name).toBe("starting");

    await mounted.act(() => {
      bumpHostMutationEpoch();
    });
    expect(callHandle.phase.name).toBe("ended");

    await mounted.act(async () => {
      resolveMic(null);
      await Promise.resolve();
    });
    expect(fetchIceMock).not.toHaveBeenCalled();
    expect(connectMock).not.toHaveBeenCalled();
    signals.close();
  });

  test("pins captured dial host on offerOptions when host changes before connect, and notifies on 409", async () => {
    keepProof("proof-use-call-pin");
    setExpectedSubspaceHost("srv_dial");
    vi.spyOn(globalThis, "fetch").mockResolvedValue(Response.json({ iceServers: [] }));
    let resolveMic!: (problem: null) => void;
    probeMicMock = vi.fn(
      () =>
        new Promise<null>((resolve) => {
          resolveMic = resolve;
        }),
    );
    const conflictError = Object.assign(new Error("Host changed"), { status: 409 });
    connectMock.mockRejectedValueOnce(conflictError);

    const onConflict = vi.fn();
    const unsub = subscribeExpectedHostConflict(onConflict);

    let callHandle!: Call;
    const signals = new CallSignals();
    function Harness() {
      callHandle = useCall(signals);
      return null;
    }

    try {
      mounted = await mountFakeDom(createElement(Harness));
      await mounted.act(() => {
        callHandle.start();
      });

      // Even if active host header updates externally before offer submits (without epoch bump yet),
      // the dial attempt still pins the originally selected server and triggers 409 handling.
      setExpectedSubspaceHost("srv_other");
      await mounted.act(async () => {
        resolveMic(null);
        await vi.waitFor(() => {
          expect(connectMock).toHaveBeenCalledTimes(1);
        });
      });

      expect(fetchIceMock).toHaveBeenCalledWith("srv_dial");
      const sentHeaders = new Headers(connectMock.mock.calls[0]?.[0]?.headers);
      expect(sentHeaders.get(EXPECTED_HOST_HEADER)).toBe("srv_dial");
      expect(onConflict).toHaveBeenCalledTimes(1);
      expect(callHandle.phase).toMatchObject({
        name: "ended",
        end: { kind: "connect", status: 409 },
      });
    } finally {
      unsub();
      signals.close();
    }
  });

  test("Stop Sharing Screen lands after the frame on its way, and before a new share's first", async () => {
    probeMicMock = vi.fn(() => Promise.resolve(null));
    vi.spyOn(globalThis, "fetch").mockResolvedValue(Response.json({ iceServers: [] }));
    let callHandle!: Call;
    const signals = new CallSignals();
    function Harness() {
      callHandle = useCall(signals);
      return null;
    }
    try {
      mounted = await mountFakeDom(createElement(Harness));
      await mounted.act(async () => {
        callHandle.start({ chatId: "c1", persona: "milky-green" });
        await vi.waitFor(() => expect(connectMock).toHaveBeenCalledTimes(1));
      });
      await mounted.act(async () => {
        callHandle.shareScreen();
        await vi.waitFor(() => expect(shares).toBe(1));
      });
      expect(callHandle.sharingScreen).toBe(true);
      let land!: () => void;
      putScreenMock.mockImplementationOnce(
        () =>
          new Promise<void>((resolve) => {
            land = resolve;
          }),
      );
      const sent = sendFrame?.(new Blob(["jpeg"], { type: "image/jpeg" }));
      await vi.waitFor(() => expect(putScreenMock).toHaveBeenCalledTimes(1));
      await mounted.act(() => {
        callHandle.stopScreen();
      });
      expect(callHandle.sharingScreen).toBe(false);
      // Landing after a stop, it would show her the screen again.
      expect(deleteScreenMock).not.toHaveBeenCalled();
      // Shared again at once: the stop still waiting must not clear the new share's frame.
      await mounted.act(async () => {
        callHandle.shareScreen();
        await vi.waitFor(() => expect(shares).toBe(2));
      });
      const again = sendFrame?.(new Blob(["jpeg 2"], { type: "image/jpeg" }));
      expect(putScreenMock).toHaveBeenCalledTimes(1);
      await mounted.act(async () => {
        land();
        await sent;
        await again;
      });
      expect(deleteScreenMock).toHaveBeenCalledWith("c1");
      expect(putScreenMock).toHaveBeenCalledTimes(2);
      expect(deleteScreenMock.mock.invocationCallOrder[0]).toBeLessThan(
        putScreenMock.mock.invocationCallOrder[1] ?? 0,
      );
    } finally {
      signals.close();
    }
  });

  test("a frame queued behind a stop is never sent once its share ends with the call", async () => {
    probeMicMock = vi.fn(() => Promise.resolve(null));
    vi.spyOn(globalThis, "fetch").mockResolvedValue(Response.json({ iceServers: [] }));
    let callHandle!: Call;
    const signals = new CallSignals();
    function Harness() {
      callHandle = useCall(signals);
      return null;
    }
    try {
      mounted = await mountFakeDom(createElement(Harness));
      await mounted.act(async () => {
        callHandle.start({ chatId: "c1", persona: "milky-green" });
        await vi.waitFor(() => expect(connectMock).toHaveBeenCalledTimes(1));
      });
      await mounted.act(async () => {
        callHandle.shareScreen();
        await vi.waitFor(() => expect(shares).toBe(1));
      });
      let land!: () => void;
      putScreenMock.mockImplementationOnce(
        () =>
          new Promise<void>((resolve) => {
            land = resolve;
          }),
      );
      const slow = sendFrame?.(new Blob(["jpeg"], { type: "image/jpeg" }));
      await vi.waitFor(() => expect(putScreenMock).toHaveBeenCalledTimes(1));
      await mounted.act(() => {
        callHandle.stopScreen();
      });
      await mounted.act(async () => {
        callHandle.shareScreen();
        await vi.waitFor(() => expect(shares).toBe(2));
      });
      const queued = sendFrame?.(new Blob(["jpeg 2"], { type: "image/jpeg" }));
      await mounted.act(async () => {
        callHandle.hangUp();
        land();
        await slow;
      });
      expect(await queued).toBe(false);
      expect(putScreenMock).toHaveBeenCalledTimes(1);
      expect(deleteScreenMock).toHaveBeenCalledTimes(1);
    } finally {
      signals.close();
    }
  });

  test("a second click while the picker is open asks no second time, and the share sends its frames", async () => {
    probeMicMock = vi.fn(() => Promise.resolve(null));
    vi.spyOn(globalThis, "fetch").mockResolvedValue(Response.json({ iceServers: [] }));
    let callHandle!: Call;
    const signals = new CallSignals();
    function Harness() {
      callHandle = useCall(signals);
      return null;
    }
    try {
      mounted = await mountFakeDom(createElement(Harness));
      await mounted.act(async () => {
        callHandle.start({ chatId: "c1", persona: "milky-green" });
        await vi.waitFor(() => expect(connectMock).toHaveBeenCalledTimes(1));
      });
      await mounted.act(async () => {
        callHandle.shareScreen();
        callHandle.shareScreen();
        await vi.waitFor(() => expect(shares).toBe(1));
      });
      expect(callHandle.sharingScreen).toBe(true);
      expect(shares).toBe(1);
      expect(await sendFrame?.(new Blob(["jpeg"], { type: "image/jpeg" }))).toBe(true);
      expect(putScreenMock).toHaveBeenCalledWith("c1", expect.any(Blob));
    } finally {
      signals.close();
    }
  });
});
