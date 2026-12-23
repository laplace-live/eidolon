// /api/local/skydive: what each route takes, the one session it holds, and the refusal it names
// when the sign-in, macOS or the plan isn't ready.
import { describe, expect, onTestFinished, test } from "vitest";
import { ChatGptAuth } from "../../src/local/chatgpt.ts";
import { DryHands } from "../../src/local/hands/executor.ts";
import { SkydiveHost } from "../../src/local/hands/host.ts";
import { HandsSession } from "../../src/local/hands/session.ts";
import { type SkydiveRefusal, SkydiveRefused } from "../../src/local/hands/skydive.ts";
import type { LocalRequestContext } from "../../src/local/router.ts";
import { skydiveRoutes } from "../../src/local/routes/skydive.ts";

const VIEW = {
  frame: { width: 1280, height: 800 },
  display: { x: -1512, y: 98, width: 1512, height: 982 },
};
const OFFER = { sdp: "v=0 offer", model: "sd-fast" };
const OPEN = "POST /api/local/skydive";
const EXCHANGE = "POST /api/local/skydive/exchange";
const POLL = "POST /api/local/skydive/poll";
const STOP = "POST /api/local/skydive/stop";
const OFF = "DELETE /api/local/skydive";

/** A host whose sessions open with `open`, and act through `executor`. */
function hostWith(
  options: { open?: () => Promise<{ id: string; sdp: string }>; executor?: () => DryHands } = {},
) {
  const made: HandsSession[] = [];
  const host = new SkydiveHost(() => {
    const session = new HandsSession({
      auth: new ChatGptAuth(),
      executor: options.executor?.() ?? new DryHands(() => {}),
      open: async () => (options.open ?? (async () => ({ id: "rtc_1", sdp: "v=0 answer" })))(),
    });
    made.push(session);
    return session;
  });
  // Else a request still open ends, and logs, while a later file runs.
  onTestFinished(() => {
    for (const session of made) session.close();
  });
  return { host, made };
}

async function hit(
  host: SkydiveHost,
  route: string,
  body?: unknown,
): Promise<{ status: number; body: Record<string, unknown> }> {
  const spec = skydiveRoutes(host).find((each) => each.route === route);
  if (spec === undefined) throw new Error(`No ${route}`);
  const [method] = route.split(" ");
  const request = new Request("http://127.0.0.1/x", {
    method,
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  const response = await spec.handler(request, { params: {} } as unknown as LocalRequestContext);
  return { status: response.status, body: (await response.json()) as Record<string, unknown> };
}

describe("the Skydive routes", () => {
  test("a session opens for the page's offer, exchanges, and closes", async () => {
    const { host } = hostWith();
    const opened = await hit(host, OPEN, OFFER);
    expect(opened).toEqual({ status: 200, body: { sdp: "v=0 answer" } });
    const exchanged = await hit(host, EXCHANGE, {
      received: [],
      instruct: "Click Save.",
      view: VIEW,
    });
    expect(exchanged.status).toBe(200);
    expect(JSON.parse((exchanged.body.send as string[])[0] ?? "{}")).toMatchObject({
      type: "input.text.append",
      text: "Click Save.",
    });
    expect((await hit(host, OFF)).status).toBe(200);
    expect((await hit(host, EXCHANGE, { received: [], view: VIEW })).body).toMatchObject({
      error: { code: "skydive-closed" },
    });
  });

  test("stopping a request keeps the session for the next one", async () => {
    const { host } = hostWith();
    await hit(host, OPEN, OFFER);
    await hit(host, EXCHANGE, { received: [], instruct: "Click Save.", view: VIEW });
    expect(await hit(host, STOP)).toMatchObject({
      status: 200,
      body: { turn: { text: "Click Save.", outcome: "stopped" } },
    });
    const next = await hit(host, EXCHANGE, { received: [], instruct: "Click Open.", view: VIEW });
    expect(next.body).toMatchObject({ state: { turn: { text: "Click Open.", outcome: null } } });
    // Pressing to talk asks again too, as typing did.
    await hit(host, STOP);
    const talking = await hit(host, EXCHANGE, { received: [], talking: true, view: VIEW });
    expect(talking.body).toMatchObject({ state: { halted: false } });
  });

  test("opening another ends the one there was", async () => {
    const { host, made } = hostWith();
    await hit(host, OPEN, OFFER);
    await hit(host, OPEN, { ...OFFER, model: "sd-ultrafast" });
    expect(made.map((session) => session.state().phase)).toEqual(["closed", "opening"]);
  });

  test("a poll answers how the request goes, and says where Stop shows, as the exchange it begins with does", async () => {
    const shown: unknown[] = [];
    const executor = () =>
      Object.assign(new DryHands(() => {}), { stopButton: (at: unknown) => shown.push(at) });
    const { host } = hostWith({ executor });
    await hit(host, OPEN, OFFER);
    const early = { x: -704, y: 140, width: 24, height: 24 };
    const asked = { received: [], instruct: "Click Save.", view: VIEW, stop: early };
    await hit(host, EXCHANGE, asked);
    const stop = { x: -700, y: 140, width: 24, height: 24 };
    expect(await hit(host, POLL, { stop })).toMatchObject({
      status: 200,
      body: { halted: false, turn: { text: "Click Save.", outcome: null } },
    });
    expect((await hit(host, POLL, { stop: null })).status).toBe(200);
    expect(shown).toEqual([early, stop]);
    // The page's next poll says it too, before it has heard that the request ended.
    await hit(host, STOP);
    expect((await hit(host, POLL, { stop })).status).toBe(200);
    expect(shown).toEqual([early, stop]);
    await hit(host, OFF);
    expect((await hit(host, POLL, { stop: null })).body).toMatchObject({
      error: { code: "skydive-closed" },
    });
  });

  test("bodies that aren't an offer, a model, sizes or a front are refused", async () => {
    const { host } = hostWith();
    for (const body of [
      { ...OFFER, sdp: "" },
      { ...OFFER, model: "gpt-6" },
    ]) {
      expect((await hit(host, OPEN, body)).status).toBe(400);
    }
    await hit(host, OPEN, OFFER);
    for (const body of [
      { received: [], view: { ...VIEW, display: { x: 0, y: 0, width: 0, height: 1 } } },
      { received: [], view: VIEW, front: "steal" },
      { received: [], view: VIEW, talking: "yes" },
      { received: [], view: VIEW, stop: { x: 0, y: 0 } },
    ]) {
      expect((await hit(host, EXCHANGE, body)).status).toBe(400);
    }
    expect((await hit(host, POLL, { stop: { x: 0, y: 0 } })).status).toBe(400);
  });

  test("each refusal names what to fix, and a refused open leaves no session behind", async () => {
    const refusing = (refusal: SkydiveRefusal) => ({
      open: () => Promise.reject(new SkydiveRefused(refusal, "x")),
    });
    const unready = (refusal: SkydiveRefusal) => ({
      executor: () => Object.assign(new DryHands(() => {}), { prepare: async () => refusal }),
    });
    const cases: [Parameters<typeof hostWith>[0], number, string][] = [
      [refusing("signed-out"), 409, "chatgpt-signed-out"],
      [refusing("forbidden"), 403, "skydive-forbidden"],
      [refusing("rate-limited"), 429, "skydive-rate-limited"],
      [unready("accessibility"), 409, "skydive-accessibility"],
      [unready("unavailable"), 409, "skydive-unavailable"],
    ];
    for (const [options, status, code] of cases) {
      const { host } = hostWith(options);
      const answered = await hit(host, OPEN, OFFER);
      expect([answered.status, answered.body]).toEqual([
        status,
        { error: expect.objectContaining({ code }) },
      ]);
      expect(host.current()).toBeNull();
    }
  });
});
