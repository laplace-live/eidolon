// The local server as laplace-pair meets it: it proves it holds its token, gives its Subspace state
// and makes pairing offers. Run as a program, it stands in for the headless server the command
// starts, and exits once it has made an offer, as FAKE_LOCAL_SERVER (a FakeRun) says.
import { createHmac } from "node:crypto";
import { appendFileSync, mkdirSync, writeFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { dirname } from "node:path";
import { text } from "node:stream/consumers";

export interface FakeRun {
  /** Where the command looks for a running server and its token. */
  readonly infoPath: string;
  readonly tokenPath: string;
  /** Gets a JSON line for each start: its arguments, and the port it listens on. */
  readonly startsPath: string;
  readonly exitCode: number;
  /** What it prints on stderr as it exits. */
  readonly lastWords?: string;
}

export function fakeLocalServer(options: {
  readonly token: string;
  /** The devices paired with it. */
  readonly grants?: readonly object[];
  /** Whether it knows `mode`; one it doesn't is answered 400. */
  readonly knows?: (mode: string) => boolean;
  /** Called once an offer's answer is sent. */
  readonly offered?: () => void;
}): Server {
  const { token, grants = [], knows = () => true, offered } = options;
  const state = {
    activeHostId: null,
    servers: [],
    share: {
      hostName: "Fake",
      shareMode: "direct",
      directPort: 45123,
      directAddress: null,
      addresses: [],
      listening: true,
      listeningPort: 45123,
      relayConnected: false,
      relayError: null,
      activeOffer: null,
      grants,
    },
    relayAuth: {
      authUrl: "https://id.laplace.live",
      relayUrl: "https://eidolon-relay.vrp.moe",
      status: "signed-out",
      user: null,
      deviceFlow: {
        status: "idle",
        userCode: null,
        verificationUri: null,
        verificationUriComplete: null,
        expiresAt: null,
        error: null,
      },
    },
  };
  return createServer(async (req, res) => {
    const { pathname, searchParams } = new URL(req.url ?? "/", "http://127.0.0.1");
    const answer = (status: number, body: object, sent?: () => void): void => {
      res
        .writeHead(status, { "content-type": "application/json" })
        .end(JSON.stringify(body), "utf8", sent);
    };
    if (pathname === "/api/local/session") {
      const probe = `probe:${searchParams.get("probe") ?? ""}`;
      const proof = createHmac("sha256", token).update(probe, "utf8").digest("base64url");
      return answer(200, { proof });
    }
    if (req.headers.authorization !== `Bearer ${token}`) return answer(401, {});
    if (pathname === "/api/local/subspace") return answer(200, state);
    if (pathname !== "/api/local/subspace/share/offer") return answer(404, {});
    const { mode } = JSON.parse(await text(req)) as { mode: string };
    if (!knows(mode)) return answer(400, { error: { code: "bad-request", message: mode } });
    const offer = {
      pairingUrl: "eidolon://pair?code=123",
      pairingCode: "123",
      qrSvg: "<svg/>",
      expiresAt: Date.now() + 60_000,
      state,
    };
    answer(200, offer, offered);
  });
}

if (import.meta.main) {
  const run = JSON.parse(process.env.FAKE_LOCAL_SERVER as string) as FakeRun;
  const args = process.argv.slice(2);
  // The command restarts it on the port it had. It takes another then, and a new token and device:
  // only a new look at its files finds it.
  const restarted = !args.includes("--port=0");
  const token = (restarted ? "b" : "a").repeat(43);
  const server = fakeLocalServer({
    token,
    grants: restarted
      ? [
          {
            id: "g_after_reboot",
            clientName: "Phone",
            mode: "direct",
            createdAt: 2,
            lastSeenAt: null,
          },
        ]
      : [],
    offered() {
      // By then the command waits for devices to pair.
      setTimeout(() => {
        if (run.lastWords !== undefined) console.error(run.lastWords);
        process.exit(run.exitCode);
      }, 20);
    },
  });
  server.listen(0, "127.0.0.1", () => {
    const { port } = server.address() as AddressInfo;
    appendFileSync(run.startsPath, `${JSON.stringify({ args, port })}\n`);
    process.send?.({ kind: "listening", port });
    writeFileSync(run.tokenPath, token);
    mkdirSync(dirname(run.infoPath), { recursive: true });
    writeFileSync(run.infoPath, JSON.stringify({ pid: process.pid, host: "127.0.0.1", port }));
  });
}
