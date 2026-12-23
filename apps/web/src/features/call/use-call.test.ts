import * as sdk from "@laplace.live/eidolon-sdk";
import {
  afterEach,
  beforeEach,
  describe,
  expect,
  type MockInstance,
  onTestFinished,
  test,
  vi,
} from "vitest";
import { EXPECTED_HOST_HEADER } from "../../../../bot/src/local/api.ts";
import {
  bumpHostMutationEpoch,
  resetExpectedSubspaceHost,
  setExpectedSubspaceHost,
  subscribeExpectedHostConflict,
} from "../../lib/api";
import * as chats from "../../lib/chats";
import { type MountedHook, mountHook } from "../../test/app";
import { soon } from "../../test/soon";
import * as media from "./media";
import * as screenShare from "./screen-share";
import * as signalling from "./signalling";
import { CallSignals } from "./signals";
import { type Call, useCall } from "./use-call";

const connect = vi.fn<(options: sdk.EidolonConnectOptions) => Promise<void>>();

/** A client that hears nothing. */
class QuietClient {
  readonly connect = connect;
  readonly disconnect = async () => {};
  enableMic() {}
  on() {
    return () => {};
  }
}

let signals: CallSignals;
let mounted: MountedHook<Call> | null = null;

async function mountCall(): Promise<MountedHook<Call>> {
  mounted = await mountHook(() => useCall(signals));
  return mounted;
}

beforeEach(() => {
  signals = new CallSignals();
  connect.mockReset().mockResolvedValue(undefined);
  vi.spyOn(sdk, "EidolonClient").mockImplementation(QuietClient as never);
  vi.spyOn(media, "probeMic").mockResolvedValue(null);
  vi.spyOn(signalling, "fetchIceServers");
  vi.spyOn(globalThis, "fetch").mockResolvedValue(Response.json({ iceServers: [] }));
});

afterEach(async () => {
  await mounted?.unmount();
  mounted = null;
  signals.close();
  resetExpectedSubspaceHost();
  vi.restoreAllMocks();
});

describe("useCall host pinning and cancellation", () => {
  test("cancels dialing while probeMic awaits if host switches via bumpHostMutationEpoch", async () => {
    setExpectedSubspaceHost("srv_before");
    const mic = Promise.withResolvers<null>();
    vi.mocked(media.probeMic).mockReturnValue(mic.promise);
    const call = await mountCall();
    await call.act(() => call.current.start());
    expect(call.current.phase.name).toBe("starting");

    await call.act(() => bumpHostMutationEpoch());
    expect(call.current.phase.name).toBe("ended");

    await call.act(() => mic.resolve(null));
    expect(signalling.fetchIceServers).not.toHaveBeenCalled();
    expect(connect).not.toHaveBeenCalled();
  });

  test("pins captured dial host on offerOptions when host changes before connect, and notifies on 409", async () => {
    setExpectedSubspaceHost("srv_dial");
    const mic = Promise.withResolvers<null>();
    vi.mocked(media.probeMic).mockReturnValue(mic.promise);
    connect.mockRejectedValueOnce(Object.assign(new Error("Host changed"), { status: 409 }));
    const onConflict = vi.fn();
    onTestFinished(subscribeExpectedHostConflict(onConflict));
    const call = await mountCall();
    await call.act(() => call.current.start());

    // Even if active host header updates externally before offer submits (without epoch bump yet),
    // the dial attempt still pins the originally selected server and triggers 409 handling.
    setExpectedSubspaceHost("srv_other");
    await call.act(async () => {
      mic.resolve(null);
      await soon(() => expect(connect).toHaveBeenCalledOnce());
    });

    expect(signalling.fetchIceServers).toHaveBeenCalledWith("srv_dial");
    const sent = new Headers(connect.mock.calls[0]?.[0].headers);
    expect(sent.get(EXPECTED_HOST_HEADER)).toBe("srv_dial");
    expect(onConflict).toHaveBeenCalledTimes(1);
    expect(call.current.phase).toMatchObject({
      name: "ended",
      end: { kind: "connect", status: 409 },
    });
  });
});

describe("sharing the screen", () => {
  let put: MockInstance<typeof chats.shareCallScreen>;
  let stop: MockInstance<typeof chats.stopCallScreen>;
  let share: MockInstance<typeof screenShare.shareScreen>;

  beforeEach(() => {
    vi.spyOn(screenShare, "canShareScreen").mockReturnValue(true);
    share = vi.spyOn(screenShare, "shareScreen").mockResolvedValue(() => {});
    put = vi.spyOn(chats, "shareCallScreen").mockResolvedValue(undefined);
    stop = vi.spyOn(chats, "stopCallScreen").mockResolvedValue(undefined);
  });

  /** A call up in chat c1. */
  async function chatCall(): Promise<MountedHook<Call>> {
    const call = await mountCall();
    await call.act(async () => {
      call.current.start({ chatId: "c1", persona: "milky-green" });
      await soon(() => expect(connect).toHaveBeenCalledOnce());
    });
    return call;
  }

  async function shareScreen(call: MountedHook<Call>): Promise<void> {
    await call.act(() => call.current.shareScreen());
    expect(call.current.sharingScreen).toBe(true);
  }

  /** Has the latest share send a frame. */
  const sendFrame = () => share.mock.lastCall?.[1](new Blob(["jpeg"], { type: "image/jpeg" }));

  test("Stop Sharing Screen lands after the frame on its way, and before a new share's first", async () => {
    const call = await chatCall();
    await shareScreen(call);
    const landed = Promise.withResolvers<void>();
    put.mockReturnValueOnce(landed.promise);
    const sent = sendFrame();
    await soon(() => expect(put).toHaveBeenCalledOnce());
    await call.act(() => call.current.stopScreen());
    expect(call.current.sharingScreen).toBe(false);
    // Landing after a stop, it would show her the screen again.
    expect(stop).not.toHaveBeenCalled();
    // Shared again at once: the stop still waiting must not clear the new share's frame.
    await shareScreen(call);
    const again = sendFrame();
    expect(put).toHaveBeenCalledOnce();
    await call.act(async () => {
      landed.resolve();
      await sent;
      await again;
    });
    expect(stop).toHaveBeenCalledWith("c1");
    expect(put).toHaveBeenCalledTimes(2);
    expect(stop.mock.invocationCallOrder[0]).toBeLessThan(put.mock.invocationCallOrder[1] ?? 0);
  });

  test("a frame queued behind a stop is never sent once its share ends with the call", async () => {
    const call = await chatCall();
    await shareScreen(call);
    const landed = Promise.withResolvers<void>();
    put.mockReturnValueOnce(landed.promise);
    const slow = sendFrame();
    await soon(() => expect(put).toHaveBeenCalledOnce());
    await call.act(() => call.current.stopScreen());
    await shareScreen(call);
    const queued = sendFrame();
    await call.act(async () => {
      call.current.hangUp();
      landed.resolve();
      await slow;
    });
    expect(await queued).toBe(false);
    expect(put).toHaveBeenCalledOnce();
    expect(stop).toHaveBeenCalledOnce();
  });

  test("a second click while the picker is open asks no second time, and the share sends its frames", async () => {
    const call = await chatCall();
    await call.act(() => {
      call.current.shareScreen();
      call.current.shareScreen();
    });
    expect(call.current.sharingScreen).toBe(true);
    expect(share).toHaveBeenCalledOnce();
    expect(await sendFrame()).toBe(true);
    expect(put).toHaveBeenCalledWith("c1", expect.any(Blob));
  });
});
