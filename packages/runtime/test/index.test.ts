import { logger } from "@eidolon/config";
import { afterEach, beforeEach, describe, expect, test } from "vitest";
import * as runtime from "../src/index.ts";
import { captureLogs, type LogCapture } from "./support.ts";

let logs: LogCapture;
beforeEach(() => {
  logs = captureLogs();
});
afterEach(() => logs.restore());

describe("@eidolon/runtime", () => {
  test("a signalling server answers malformed requests without touching ICE", async () => {
    let plans = 0;
    const signalling = runtime.createSignallingServer({
      ice: {
        serverPlan: async () => {
          plans++;
          return { iceServers: [], relayOnly: false, turnUrl: null };
        },
      },
    });
    expect(signalling.activeSessions).toBe(0);
    expect((await signalling.patch("not json")).status).toBe(400);
    expect(await signalling.patch(JSON.stringify({ pc_id: "x" }))).toEqual({
      status: 404,
      body: { detail: "Peer connection not found" },
    });
    expect(plans).toBe(0);
    await signalling.close();
  });

  test("configureLogging sets the logger's level", () => {
    runtime.configureLogging({ level: "INFO" });
    expect([logger.isEnabledFor("DEBUG"), logger.isEnabledFor("INFO")]).toEqual([false, true]);
  });

  // The version itself is checked against apps/bot/package.json by apps/bot/test/version.test.ts.
  test("BOT_ABOUT is the bot's identity, frozen", () => {
    const { BOT_ABOUT } = runtime;
    expect(Object.keys(BOT_ABOUT)).toEqual(["library", "library_version"]);
    expect(BOT_ABOUT.library).toBe("laplace-eidolon");
    expect(BOT_ABOUT.library_version).toMatch(/^\d+\.\d+\.\d+$/);
    expect(Object.isFrozen(BOT_ABOUT)).toBe(true);
  });
});
