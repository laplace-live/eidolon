// The ChatGPT sign-in: the browser's round trip through the loopback port or a pasted address,
// the tokens saved private and never shown, and a refresh that spends the rotating refresh token
// once however many requests wait on it.
import "../../../../packages/config/test/isolated-guard.ts";
import { createHash } from "node:crypto";
import { existsSync, readFileSync, rmSync, statSync } from "node:fs";
import { createServer, type Server } from "node:http";
import { join } from "node:path";
import { dataHome } from "@eidolon/config";
import { afterEach, describe, expect, test } from "vitest";
import { ChatGptAuth, ChatGptSignedOut } from "../../src/local/chatgpt.ts";
import { DryHands } from "../../src/local/hands/executor.ts";
import { SkydiveHost } from "../../src/local/hands/host.ts";
import { HandsSession } from "../../src/local/hands/session.ts";
import type { LocalRequestContext } from "../../src/local/router.ts";
import { chatgptRoutes } from "../../src/local/routes/chatgpt.ts";

const NOW = Date.UTC(2026, 11, 21, 12, 0, 0);
const DAY = 24 * 60 * 60 * 1000;

function jwt(claims: Record<string, unknown>): string {
  const part = (value: unknown) => Buffer.from(JSON.stringify(value)).toString("base64url");
  return `${part({ alg: "none" })}.${part(claims)}.sig`;
}

function tokens(n: number, options: { account?: boolean } = {}): Record<string, unknown> {
  const auth =
    options.account === false ? {} : { chatgpt_account_id: "acct-1", chatgpt_plan_type: "promax" };
  return {
    access_token: jwt({ "https://api.openai.com/auth": auth, exp: NOW / 1000 + 10 * 86400, n }),
    refresh_token: `refresh-${n}`,
    id_token: jwt({ email: "owner@example.com", "https://api.openai.com/auth": auth }),
    expires_in: 10 * 86400,
  };
}

interface TokenCall {
  readonly url: string;
  readonly form: URLSearchParams;
  readonly headers: Headers;
}

/** A token endpoint answering each request with the next of `answers`. */
function tokenEndpoint(answers: (() => Response)[]): { fetch: typeof fetch; calls: TokenCall[] } {
  const calls: TokenCall[] = [];
  const fake = (async (input: string | URL | Request, init?: RequestInit) => {
    calls.push({
      url: String(input),
      form: new URLSearchParams(String(init?.body)),
      headers: new Headers(init?.headers),
    });
    const answer = answers.shift();
    if (answer === undefined) throw new Error("No more token answers");
    return answer();
  }) as typeof fetch;
  return { fetch: fake, calls };
}

const json = (status: number, body: unknown) => () => Response.json(body, { status });

async function freePort(): Promise<number> {
  const server = createServer();
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  await new Promise<void>((resolve) => server.close(() => resolve()));
  if (address === null || typeof address === "string") throw new Error("No port");
  return address.port;
}

let auth: ChatGptAuth | null = null;
const holders: Server[] = [];

afterEach(async () => {
  auth?.cancel();
  auth = null;
  for (const holder of holders.splice(0)) holder.close();
  rmSync(join(dataHome(), "chatgpt.json"), { force: true });
});

async function signedIn(
  answers: (() => Response)[],
  options: { now?: () => number } = {},
): Promise<{ auth: ChatGptAuth; calls: TokenCall[] }> {
  const endpoint = tokenEndpoint([json(200, tokens(1)), ...answers]);
  const port = await freePort();
  auth = new ChatGptAuth({
    fetch: endpoint.fetch,
    now: options.now ?? (() => NOW),
    callbackPort: port,
  });
  const status = await auth.start();
  if (status.signIn.state !== "waiting") throw new Error("Not waiting");
  const state = new URL(status.signIn.url).searchParams.get("state");
  await auth.finish(`http://localhost:1455/auth/callback?code=c1&state=${state}`);
  endpoint.calls.splice(0);
  return { auth, calls: endpoint.calls };
}

describe("signing in", () => {
  test("the authorize address asks Codex's client for a PKCE code back on the loopback port", async () => {
    const endpoint = tokenEndpoint([json(200, tokens(1))]);
    const port = await freePort();
    auth = new ChatGptAuth({ fetch: endpoint.fetch, now: () => NOW, callbackPort: port });
    const status = await auth.start();
    expect(status.signIn).toMatchObject({ state: "waiting", callback: true });
    if (status.signIn.state !== "waiting") return;
    const url = new URL(status.signIn.url);
    expect(url.origin + url.pathname).toBe("https://auth.openai.com/oauth/authorize");
    const query = url.searchParams;
    expect(query.get("client_id")).toBe("app_EMoamEEZ73f0CkXaXp7hrann");
    expect(query.get("redirect_uri")).toBe("http://localhost:1455/auth/callback");
    expect(query.get("scope")).toBe("openid profile email offline_access");
    expect(query.get("response_type")).toBe("code");
    expect(query.get("code_challenge_method")).toBe("S256");
    expect((await fetch(`http://127.0.0.1:${port}//`)).status).toBe(404);

    // The browser comes back to the loopback port with the code.
    const back = await fetch(
      `http://127.0.0.1:${port}/auth/callback?code=c1&state=${query.get("state")}`,
    );
    expect(back.status).toBe(200);
    expect(await back.text()).toContain("Signed in to ChatGPT");

    const [exchange] = endpoint.calls;
    expect(exchange?.url).toBe("https://auth.openai.com/oauth/token");
    expect(exchange?.form.get("grant_type")).toBe("authorization_code");
    expect(exchange?.form.get("code")).toBe("c1");
    expect(exchange?.form.get("client_id")).toBe("app_EMoamEEZ73f0CkXaXp7hrann");
    expect(exchange?.form.get("redirect_uri")).toBe("http://localhost:1455/auth/callback");
    expect(exchange?.headers.get("user-agent")).toMatch(/^laplace-eidolon\//);
    const verifier = exchange?.form.get("code_verifier") ?? "";
    const challenge = createHash("sha256").update(verifier).digest("base64url");
    expect(query.get("code_challenge")).toBe(challenge);

    expect(auth.status()).toEqual({
      account: { email: "owner@example.com", plan: "promax" },
      signIn: { state: "idle" },
    });
    // The loopback port is let go once the sign-in is done.
    await expect(fetch(`http://127.0.0.1:${port}/auth/callback`)).rejects.toThrow();
  });

  test("the tokens are saved readable by this user alone, and no answer shows one", async () => {
    await signedIn([]);
    const path = join(dataHome(), "chatgpt.json");
    expect(statSync(path).mode & 0o777).toBe(0o600);
    const saved = JSON.parse(readFileSync(path, "utf8")) as Record<string, unknown>;
    expect(saved.refreshToken).toBe("refresh-1");
    expect(saved.accountId).toBe("acct-1");
    expect(JSON.stringify(auth?.status())).not.toMatch(/refresh-1|eyJ/);
  });

  test("another sign-in's callback leaves it waiting, its address pasted fails it, and a refusal says so", async () => {
    const port = await freePort();
    auth = new ChatGptAuth({ fetch: tokenEndpoint([]).fetch, callbackPort: port });
    await auth.start();
    const wrong = await fetch(`http://127.0.0.1:${port}/auth/callback?code=c1&state=other`);
    expect(wrong.status).toBe(410);
    expect(auth.status().signIn).toMatchObject({ state: "waiting" });
    const pasted = await auth.finish("?code=c1&state=other");
    expect(pasted.signIn).toEqual({ state: "failed", reason: "mismatch" });

    const status = await auth.start();
    if (status.signIn.state !== "waiting") throw new Error("Not waiting");
    const state = new URL(status.signIn.url).searchParams.get("state");
    await fetch(`http://127.0.0.1:${port}/auth/callback?error=access_denied&state=${state}`);
    expect(auth.status().signIn).toEqual({ state: "failed", reason: "denied" });
    expect(auth.status().account).toBeNull();
  });

  test("with the port taken, the address the browser ended on is pasted instead", async () => {
    const port = await freePort();
    const holder = createServer();
    holders.push(holder);
    await new Promise<void>((resolve) => holder.listen(port, "127.0.0.1", resolve));
    const endpoint = tokenEndpoint([json(200, tokens(1))]);
    auth = new ChatGptAuth({ fetch: endpoint.fetch, now: () => NOW, callbackPort: port });
    const status = await auth.start();
    expect(status.signIn).toMatchObject({ state: "waiting", callback: false });
    if (status.signIn.state !== "waiting") return;
    const state = new URL(status.signIn.url).searchParams.get("state");
    const done = await auth.finish(`?code=c2&state=${state}`);
    expect(endpoint.calls[0]?.form.get("code")).toBe("c2");
    expect(done.account?.plan).toBe("promax");
  });

  test("a sign-in whose tokens name no ChatGPT account fails as such", async () => {
    const endpoint = tokenEndpoint([json(200, tokens(1, { account: false }))]);
    auth = new ChatGptAuth({ fetch: endpoint.fetch, callbackPort: await freePort() });
    const status = await auth.start();
    if (status.signIn.state !== "waiting") throw new Error("Not waiting");
    const state = new URL(status.signIn.url).searchParams.get("state");
    const done = await auth.finish(`http://localhost:1455/auth/callback?code=c1&state=${state}`);
    expect(done).toEqual({ account: null, signIn: { state: "failed", reason: "no-account" } });
  });

  test("signing out deletes the tokens", async () => {
    await signedIn([]);
    auth?.signOut();
    expect(existsSync(join(dataHome(), "chatgpt.json"))).toBe(false);
    await expect(auth?.credentials()).rejects.toBeInstanceOf(ChatGptSignedOut);
  });
});

describe("credentials", () => {
  test("a token far from its end is used as it is", async () => {
    const { auth, calls } = await signedIn([]);
    const credentials = await auth.credentials();
    expect(credentials.accountId).toBe("acct-1");
    expect(calls).toHaveLength(0);
  });

  test("near its end, one refresh serves every caller and its rotated token is saved", async () => {
    let now = NOW;
    const { auth, calls } = await signedIn([json(200, tokens(2))], { now: () => now });
    now = NOW + 10 * DAY - 60_000;
    const [a, b] = await Promise.all([auth.credentials(), auth.credentials()]);
    expect(calls).toHaveLength(1);
    expect(calls[0]?.form.get("grant_type")).toBe("refresh_token");
    expect(calls[0]?.form.get("refresh_token")).toBe("refresh-1");
    expect(a.accessToken).toBe(b.accessToken);
    const saved = JSON.parse(readFileSync(join(dataHome(), "chatgpt.json"), "utf8"));
    expect(saved.refreshToken).toBe("refresh-2");
    // A fresh process reads the rotated token, not the spent one.
    const again = new ChatGptAuth({ fetch: tokenEndpoint([]).fetch, now: () => now });
    expect((await again.credentials()).accessToken).toBe(a.accessToken);
  });

  test("signing out ends the Skydive session that runs on it", async () => {
    const { auth } = await signedIn([]);
    const host = new SkydiveHost(
      () =>
        new HandsSession({
          auth,
          executor: new DryHands(() => {}),
          open: async () => ({ id: "rtc_1", sdp: "v=0 answer" }),
        }),
    );
    await host.open("v=0 offer", "sd-fast");
    const signOut = chatgptRoutes(auth, host).find(
      (each) => each.route === "DELETE /api/local/chatgpt",
    );
    await signOut?.handler(new Request("http://127.0.0.1/x", { method: "DELETE" }), {
      params: {},
    } as unknown as LocalRequestContext);
    expect(host.current()).toBeNull();
    expect(auth.status().account).toBeNull();
  });

  test("signing out while a refresh is out stays signed out, whatever the refresh answers", async () => {
    for (const answer of [json(200, tokens(2)), json(400, { error: "invalid_grant" })]) {
      let now = NOW;
      const { auth } = await signedIn([answer], { now: () => now });
      now = NOW + 11 * DAY;
      const refreshing = auth.credentials();
      auth.signOut();
      await expect(refreshing).rejects.toBeInstanceOf(ChatGptSignedOut);
      expect(auth.status().account).toBeNull();
      expect(existsSync(join(dataHome(), "chatgpt.json"))).toBe(false);
    }
  });

  test("a refused refresh signs out; a failing token endpoint keeps the sign-in", async () => {
    let now = NOW;
    const { auth } = await signedIn(
      [json(500, { error: "server_error" }), json(400, { error: "invalid_grant" })],
      { now: () => now },
    );
    now = NOW + 11 * DAY;
    await expect(auth.credentials()).rejects.toThrow(/500/);
    expect(existsSync(join(dataHome(), "chatgpt.json"))).toBe(true);
    await expect(auth.credentials()).rejects.toBeInstanceOf(ChatGptSignedOut);
    expect(existsSync(join(dataHome(), "chatgpt.json"))).toBe(false);
    expect(auth.status().account).toBeNull();
  });

  test("a token refused early is refreshed once, and a stale refusal reuses the fresh one", async () => {
    const { auth, calls } = await signedIn([json(200, tokens(2))]);
    const first = await auth.credentials();
    const fresh = await auth.refused(first.accessToken);
    expect(fresh.accessToken).not.toBe(first.accessToken);
    expect(await auth.refused(first.accessToken)).toEqual(fresh);
    expect(calls).toHaveLength(1);
  });
});
