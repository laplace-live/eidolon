import { spawnSync } from "node:child_process";
import { expect, test } from "vitest";
import { buildMacNotify, macNotifyOutput } from "../scripts/build-mac-notify.ts";

test("skips compilation outside macOS", async () => {
  expect(await buildMacNotify("linux")).toBeNull();
  expect(await buildMacNotify("win32")).toBeNull();
});

test.skipIf(process.platform !== "darwin")(
  "builds mac_notify.node, which runs safely in plain Node without a bundle identifier and lets Node exit",
  async () => {
    expect(await buildMacNotify()).toBe(macNotifyOutput());
    const script = `
      const { createRequire } = require("node:module");
      const addon = createRequire(process.env.ADDON_PATH)(process.env.ADDON_PATH);
      const failures = [];
      const statuses = {};
      addon.init(() => {}, (id, error) => failures.push({ id, error }));
      addon.show({ id: "test-1", title: "Milky", body: "Hello" });
      addon.close("test-1");
      addon.getStatus((status) => {
        statuses.current = status;
        addon.requestPermission((next) => {
          statuses.requested = next;
          console.log(JSON.stringify({ failures, statuses }));
        });
      });
    `;
    const run = spawnSync(process.execPath, ["-e", script], {
      env: { ...process.env, ADDON_PATH: macNotifyOutput() },
      encoding: "utf8",
      timeout: 5000,
    });
    expect([run.status, run.stderr]).toEqual([0, ""]);
    expect(JSON.parse(run.stdout.trim())).toEqual({
      failures: [{ id: "test-1", error: "application bundle has no CFBundleIdentifier" }],
      statuses: { current: "unavailable", requested: "unavailable" },
    });
  },
);
