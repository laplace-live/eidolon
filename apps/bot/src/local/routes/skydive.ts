// /api/local/skydive: the one Skydive session the desktop app's Skydive page holds. Each refusal is
// its own code, so the page can say what to fix: the ChatGPT sign-in, macOS's Accessibility, or the
// plan.
import { isPlainObject } from "@eidolon/config";
import { HANDS_MODELS, type HandsRect, type HandsView } from "../api.ts";
import type { SkydiveHost } from "../hands/host.ts";
import { MAX_OFFER_CHARS, SkydiveRefused } from "../hands/skydive.ts";
import { localError, localJson, readJson } from "../responses.ts";
import type { LocalRouteSpec } from "../router.ts";

const MAX_INSTRUCTION_CHARS = 4000;
/** No frame is wider or taller, and no display lies farther out. */
const MAX_SIDE = 16_384;
const MAX_COORDINATE = 100_000;

function isSide(value: unknown): value is number {
  return typeof value === "number" && Number.isInteger(value) && value > 0 && value <= MAX_SIDE;
}

function isCoordinate(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value) && Math.abs(value) <= MAX_COORDINATE;
}

function rectOf(value: unknown): HandsRect | null {
  if (!isPlainObject(value)) return null;
  const { x, y, width, height } = value;
  if (!isCoordinate(x) || !isCoordinate(y)) return null;
  if (!isCoordinate(width) || !isCoordinate(height) || width <= 0 || height <= 0) return null;
  return { x, y, width, height };
}

function viewOf(value: unknown): HandsView | null {
  if (!isPlainObject(value) || !isPlainObject(value.frame)) return null;
  const { width, height } = value.frame;
  const display = rectOf(value.display);
  if (!isSide(width) || !isSide(height) || display === null) return null;
  return { frame: { width, height }, display };
}

function refusedOpen(error: unknown): Response {
  if (!(error instanceof SkydiveRefused)) throw error;
  switch (error.refusal) {
    case "unavailable":
      return localError(
        409,
        "skydive-unavailable",
        "Only the server the Mac desktop app starts can act on the screen",
      );
    case "accessibility":
      return localError(
        409,
        "skydive-accessibility",
        "macOS hasn't given this app Accessibility, which posting clicks and keys needs",
      );
    case "signed-out":
      return localError(409, "chatgpt-signed-out", "Sign in with ChatGPT in Settings first");
    case "forbidden":
      return localError(403, "skydive-forbidden", "This ChatGPT account can't use Skydive");
    case "rate-limited":
      return localError(429, "skydive-rate-limited", "The plan's Skydive quota is spent for now");
    case "failed":
      return localError(502, "upstream-failed", error.message);
  }
}

export function skydiveRoutes(host: SkydiveHost): LocalRouteSpec[] {
  const closed = () => localError(409, "skydive-closed", "Skydive isn't on");
  return [
    {
      route: "POST /api/local/skydive",
      async handler(request) {
        const body = await readJson(request);
        if (!body.ok) return body.response;
        const value = isPlainObject(body.value) ? body.value : {};
        const sdp = value.sdp;
        const model = HANDS_MODELS.find((each) => each === value.model);
        if (typeof sdp !== "string" || sdp === "" || sdp.length > MAX_OFFER_CHARS) {
          return localError(400, "bad-request", "`sdp` is the page's offer");
        }
        if (model === undefined) {
          return localError(400, "bad-request", "`model` is sd-fast or sd-ultrafast");
        }
        try {
          return localJson(200, { sdp: await host.open(sdp, model) });
        } catch (error) {
          return refusedOpen(error);
        }
      },
    },
    {
      route: "POST /api/local/skydive/exchange",
      async handler(request) {
        // The session on as the exchange arrives: one opened after it never gets its messages.
        const session = host.current();
        if (session === null) return closed();
        const body = await readJson(request);
        if (!body.ok) return body.response;
        const value = isPlainObject(body.value) ? body.value : {};
        const { received, instruct, front, talking } = value;
        const view = viewOf(value.view);
        const stop = rectOf(value.stop) ?? undefined;
        if (!Array.isArray(received) || !received.every((item) => typeof item === "string")) {
          return localError(400, "bad-request", "`received` lists the data channel's messages");
        }
        if (view === null) {
          return localError(400, "bad-request", "`view` gives the frame's size and the display's");
        }
        if (
          instruct !== undefined &&
          (typeof instruct !== "string" || instruct.length > MAX_INSTRUCTION_CHARS)
        ) {
          return localError(400, "bad-request", "`instruct` is at most 4,000 characters");
        }
        if (front !== undefined && front !== "note" && front !== "restore") {
          return localError(400, "bad-request", "`front` is note or restore");
        }
        if (talking !== undefined && typeof talking !== "boolean") {
          return localError(400, "bad-request", "`talking` is a boolean");
        }
        if (stop === undefined && value.stop !== undefined) {
          return localError(400, "bad-request", "`stop` is where Stop shows");
        }
        return localJson(
          200,
          await session.exchange({ received, view, instruct, front, talking, stop }),
        );
      },
    },
    {
      route: "POST /api/local/skydive/poll",
      // Ten a second while Skydive works.
      quiet: true,
      async handler(request) {
        const session = host.current();
        if (session === null) return closed();
        const body = await readJson(request);
        if (!body.ok) return body.response;
        const value = isPlainObject(body.value) ? body.value.stop : undefined;
        const stop = rectOf(value);
        if (stop === null && value !== null) {
          return localError(400, "bad-request", "`stop` is where Stop shows, or null");
        }
        if (stop !== null) session.stopButton(stop);
        return localJson(200, session.state());
      },
    },
    {
      route: "POST /api/local/skydive/stop",
      async handler() {
        const session = host.current();
        if (session === null) return closed();
        await session.stop();
        return localJson(200, session.state());
      },
    },
    {
      route: "DELETE /api/local/skydive",
      async handler() {
        const session = host.current();
        if (session === null) return closed();
        await session.stop();
        host.close(session);
        return localJson(200, session.state());
      },
    },
  ];
}
