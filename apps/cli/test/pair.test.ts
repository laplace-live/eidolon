import "../../../packages/config/test/isolated-guard.ts";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { dataHome } from "@eidolon/config";
import { lockInfoPath } from "@eidolon/config/lock";
import { SubspaceStore } from "@eidolon/subspace";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { cutWaits } from "../../../packages/config/test/cut-waits.ts";
import { pairMain, startHeadlessServer } from "../src/pair.ts";
import { probeRunningLocalServer, subspaceMain } from "../src/subspace.ts";
import { type FakeRun, fakeLocalServer } from "./fake_local_server.ts";
import { captureIo } from "./helpers.ts";

const FAKE_SERVER = join(import.meta.dirname, "fake_local_server.ts");
const infoPath = () => lockInfoPath("local-server");
const tokenPath = () => join(dataHome(), "local-token");
let work = "";

beforeEach(() => {
  work = mkdtempSync(join(tmpdir(), "cli-pair-"));
  mkdirSync(dirname(infoPath()), { recursive: true });
  // Between two looks for a server that is starting.
  cutWaits((ms) => (ms === 200 ? 5 : ms));
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  rmSync(work, { recursive: true, force: true });
  rmSync(dataHome(), { recursive: true, force: true });
});

/** Has the server the command starts be the fake one, which exits as `run` says. */
function headless(run: Pick<FakeRun, "exitCode" | "lastWords">): void {
  const paths = { infoPath: infoPath(), tokenPath: tokenPath(), startsPath: join(work, "starts") };
  vi.stubEnv("FAKE_LOCAL_SERVER", JSON.stringify({ ...paths, ...run } satisfies FakeRun));
}

describe("laplace-pair and laplace-subspace", () => {
  test("pair validates --port range", async () => {
    const io = captureIo();
    expect(await pairMain(["--port", "70000"], io.io)).toBe(2);
    expect(io.stderr()).toContain("must be between 0 and 65535");
  });

  test("pair --no-wait exits 2 when no local server is running", async () => {
    const io = captureIo();
    expect(await pairMain(["--no-wait"], io.io)).toBe(2);
    expect(io.stderr()).toContain("--no-wait requires an already-running Eidolon server");
  });

  test("subspace status, grants, and revoke read/modify subspace store cleanly", async () => {
    const store = new SubspaceStore(dataHome());
    store.addGrant({
      id: "grant_cli_1",
      clientName: "CLI Test Phone",
      tokenSha256: "a".repeat(64),
      mode: "direct",
      createdAt: 1_760_000_000_000,
      lastSeenAt: null,
    });

    const statusIo = captureIo();
    expect(await subspaceMain(["status", "--json"], statusIo.io)).toBe(0);
    const status = JSON.parse(statusIo.stdout()) as {
      running: boolean;
      share: { grants: readonly { id: string }[] };
    };
    expect(status.running).toBe(false);
    expect(status.share.grants.map((g) => g.id)).toEqual(["grant_cli_1"]);

    const grantsIo = captureIo();
    expect(await subspaceMain(["grants", "--json"], grantsIo.io)).toBe(0);
    const grants = JSON.parse(grantsIo.stdout()) as Record<string, unknown>[];
    expect(grants).toEqual([
      {
        id: "grant_cli_1",
        clientName: "CLI Test Phone",
        mode: "direct",
        createdAt: 1_760_000_000_000,
        lastSeenAt: null,
      },
    ]);
    expect(grantsIo.stdout()).not.toContain("tokenSha256");
    expect(grantsIo.stdout()).not.toContain("relayTokenSha256");

    const revokeIo = captureIo();
    expect(await subspaceMain(["revoke", "grant_cli_1", "--json"], revokeIo.io)).toBe(0);
    expect(JSON.parse(revokeIo.stdout())).toEqual({ revoked: "grant_cli_1" });
    expect(store.readGrants()).toEqual([]);

    const missingRevoke = captureIo();
    expect(await subspaceMain(["revoke", "nonexistent"], missingRevoke.io)).toBe(1);
    expect(missingRevoke.stderr()).toContain("Unknown grant id");
  });

  test("subspace logout resets offline relay shareMode to off and probeRunningLocalServer refuses unverified listeners", async () => {
    const store = new SubspaceStore(dataHome());
    const identity = await store.loadOrCreateIdentity();
    store.saveIdentity({ ...identity, shareMode: "relay" });

    const logoutIo = captureIo();
    expect(await subspaceMain(["logout", "--json"], logoutIo.io)).toBe(0);
    expect(JSON.parse(logoutIo.stdout())).toEqual({ status: "signed-out" });
    expect((await store.loadOrCreateIdentity()).shareMode).toBe("off");

    // Corrupt relay-auth.json must still allow status and explicit logout offline.
    writeFileSync(join(store.dir, "relay-auth.json"), "{corrupt-json", "utf8");
    const corruptStatusIo = captureIo();
    expect(await subspaceMain(["status", "--json"], corruptStatusIo.io)).toBe(0);
    expect(JSON.parse(corruptStatusIo.stdout())).toMatchObject({
      relayAuth: { status: "signed-out", user: null },
    });
    const corruptLogoutIo = captureIo();
    expect(await subspaceMain(["logout", "--json"], corruptLogoutIo.io)).toBe(0);
    expect(JSON.parse(corruptLogoutIo.stdout())).toEqual({ status: "signed-out" });
    expect(corruptLogoutIo.stderr()).toContain("corrupted");
    expect(store.readRelayAuth()).toBeNull();

    // Partially corrupt relay-auth.json with valid authUrl + token still revokes the remote session.
    const signOutFetch = vi
      .spyOn(globalThis, "fetch")
      .mockResolvedValueOnce(new Response(null, { status: 200 }));
    writeFileSync(
      join(store.dir, "relay-auth.json"),
      JSON.stringify({ authUrl: "http://127.0.0.1:4321/", token: "recover-tok", user: "bad" }),
      "utf8",
    );
    const partialLogoutIo = captureIo();
    expect(await subspaceMain(["logout", "--json"], partialLogoutIo.io)).toBe(0);
    expect(partialLogoutIo.stderr()).toBe("");
    expect(signOutFetch).toHaveBeenCalledWith(
      "http://127.0.0.1:4321/api/auth/sign-out",
      expect.objectContaining({
        method: "POST",
        headers: expect.objectContaining({ authorization: "Bearer recover-tok" }),
      }),
    );
    expect(store.readRelayAuth()).toBeNull();

    // Schema-valid relay-auth.json with a disallowed plaintext non-loopback authUrl must skip
    // remote sign-out, warn clearly, and wipe the local file.
    signOutFetch.mockClear();
    store.saveRelayAuth({
      authUrl: "http://evil.example.com",
      relayUrl: "https://eidolon-relay.vrp.moe",
      token: "plaintext-secret",
      user: { id: "u1", name: "User", email: "user@example.com", image: null },
      savedAt: Date.now(),
    });
    const disallowedLogoutIo = captureIo();
    expect(await subspaceMain(["logout", "--json"], disallowedLogoutIo.io)).toBe(0);
    expect(signOutFetch).not.toHaveBeenCalled();
    expect(disallowedLogoutIo.stderr()).toContain("disallowed auth URL");
    expect(store.readRelayAuth()).toBeNull();

    // Non-loopback plaintext relay/auth URLs must be rejected before talking to any server.
    const badRelayIo = captureIo();
    expect(
      await subspaceMain(["login", "--relay-url", "http://relay.example.com"], badRelayIo.io),
    ).toBe(2);
    expect(badRelayIo.stderr()).toContain("https/wss or loopback");

    // A non-Eidolon server listening on the port from local-server.info must not receive Bearer token.
    const seenHeaders: (string | undefined)[] = [];
    const decoy = createServer((req, res) => {
      seenHeaders.push(req.headers.authorization);
      res.writeHead(404).end();
    });
    await new Promise<void>((resolve) => decoy.listen(0, "127.0.0.1", resolve));
    try {
      const addr = decoy.address();
      const port = typeof addr === "object" && addr !== null ? addr.port : 0;
      writeFileSync(infoPath(), JSON.stringify({ pid: process.pid, host: "127.0.0.1", port }));
      writeFileSync(tokenPath(), "a".repeat(43));

      expect(await probeRunningLocalServer()).toBeNull();
      expect(seenHeaders).toEqual([undefined]);
    } finally {
      await new Promise<void>((resolve) => decoy.close(() => resolve()));
    }
  });

  test("startHeadlessServer drains stderr before throwing on non-zero exit and ignores stdout flood", async () => {
    const entry = join(work, "fail-server.mjs");
    writeFileSync(
      entry,
      [
        'process.stdout.write("x".repeat(256 * 1024));',
        'process.stderr.write("fatal boot failure");',
        "setTimeout(() => { process.stderr.write(' tail\\n'); process.exit(1); }, 15);",
      ].join("\n"),
    );
    await expect(startHeadlessServer(new AbortController().signal, { entry })).rejects.toThrow(
      "Server exited with status 1: fatal boot failure tail",
    );
  });

  test("pairMain respawns headless server on exit 75 with bound port and re-probes to print new grants", async () => {
    headless({ exitCode: 75 });
    const controller = new AbortController();
    const io = captureIo();
    const exit = pairMain(["--json"], {
      ...io.io,
      signal: controller.signal,
      serverEntry: FAKE_SERVER,
      pollMs: 5,
    });
    try {
      await expect
        .poll(() => io.stdout(), { interval: 5, timeout: 10_000 })
        .toContain('"id":"g_after_reboot"');
    } finally {
      controller.abort();
    }
    expect(await exit).toBe(0);
    const starts = readFileSync(join(work, "starts"), "utf8")
      .trimEnd()
      .split("\n")
      .map((line) => JSON.parse(line) as { args: string[]; port: number });
    expect(starts).toHaveLength(2);
    expect(starts[0]?.args).toContain("--port=0");
    expect(starts[1]?.args).toContain(`--port=${starts[0]?.port}`);
  });

  test("pair --wait exits with stderr error when spawned headless server terminates unexpectedly, and subspace rejects ws auth URLs", async () => {
    const authIo = captureIo();
    expect(await subspaceMain(["login", "--auth-url", "wss://id.example.com"], authIo.io)).toBe(2);
    expect(authIo.stderr()).toContain("must use https or loopback http");

    headless({ exitCode: 2, lastWords: "fatal headless boom" });
    const io = captureIo();
    const code = await pairMain(["--json"], {
      ...io.io,
      signal: new AbortController().signal,
      serverEntry: FAKE_SERVER,
      pollMs: 30_000,
    });
    expect(code).toBe(2);
    expect(io.stderr()).toContain("exited unexpectedly (status 2)");
    expect(io.stderr()).toContain("fatal headless boom");
  });

  test("startHeadlessServer onExited unsubscribes listeners without retaining references", async () => {
    headless({ exitCode: 3 });
    const { server, onExited, stop } = await startHeadlessServer(new AbortController().signal, {
      entry: FAKE_SERVER,
    });
    const removed = vi.fn();
    const kept = vi.fn();
    try {
      onExited(removed)();
      const exited = new Promise<void>((resolve) => {
        onExited(() => {
          kept();
          resolve();
        });
      });
      const offer = await fetch(`${server.baseUrl}/api/local/subspace/share/offer`, {
        method: "POST",
        headers: { authorization: `Bearer ${server.token}` },
        body: JSON.stringify({ mode: "auto" }),
      });
      expect(offer.ok).toBe(true);
      await exited;
      expect(removed).not.toHaveBeenCalled();
      expect(kept).toHaveBeenCalledOnce();
    } finally {
      await stop();
    }
  });

  test("pair falls back to mode=direct when an older running local server rejects mode=auto with 400", async () => {
    const token = "legacy-server-token-0123456789ab";
    const modes: string[] = [];
    const legacy = fakeLocalServer({
      token,
      knows(mode) {
        modes.push(mode);
        return mode !== "auto";
      },
    });
    await new Promise<void>((resolve) => legacy.listen(0, "127.0.0.1", resolve));
    const { port } = legacy.address() as AddressInfo;
    writeFileSync(tokenPath(), token);
    writeFileSync(infoPath(), JSON.stringify({ pid: process.pid, host: "127.0.0.1", port }));
    const io = captureIo();
    try {
      expect(await pairMain(["--no-wait", "--json"], io.io)).toBe(0);
      expect(modes).toEqual(["auto", "direct"]);
      expect(JSON.parse(io.stdout())).toMatchObject({ mode: "direct", pairingCode: "123" });
    } finally {
      await new Promise<void>((resolve) => legacy.close(() => resolve()));
    }
  });
});
