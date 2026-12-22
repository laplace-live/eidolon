// Opening a Skydive session: the page's offer posted with the ChatGPT sign-in and Eidolon's own
// name, a revoked token refreshed once, and each refusal told apart.
import "../../../../packages/config/test/isolated-guard.ts";
import { rmSync } from "node:fs";
import { join } from "node:path";
import { dataHome } from "@eidolon/config";
import { afterEach, describe, expect, test } from "vitest";
import { ChatGptAuth } from "../../src/local/chatgpt.ts";
import { openSkydive, SKYDIVE_URL, SkydiveRefused } from "../../src/local/hands/skydive.ts";

const NOW = Date.UTC(2026, 11, 21, 12, 0, 0);
const ANSWER = "v=0\r\nm=audio 9 UDP/TLS/RTP/SAVPF 111\r\nm=video 9 UDP/TLS/RTP/SAVPF 108\r\n";

function jwt(claims: Record<string, unknown>): string {
  const part = (value: unknown) => Buffer.from(JSON.stringify(value)).toString("base64url");
  return `${part({ alg: "none" })}.${part(claims)}.sig`;
}

function token(n: number): Record<string, unknown> {
  return {
    access_token: jwt({ "https://api.openai.com/auth": { chatgpt_account_id: "acct-1" }, n }),
    refresh_token: `refresh-${n}`,
    expires_in: 10 * 86400,
  };
}

interface Posted {
  readonly url: string;
  readonly headers: Headers;
  readonly body: string;
}

/** A fetch answering the token endpoint and Skydive, each from its own list. */
function upstream(skydive: (() => Response)[], tokens: (() => Response)[] = []) {
  const posted: Posted[] = [];
  const fake = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = String(input);
    posted.push({ url, headers: new Headers(init?.headers), body: String(init?.body) });
    const next = (url === SKYDIVE_URL ? skydive : tokens).shift();
    if (next === undefined) throw new Error(`No answer left for ${url}`);
    return next();
  }) as typeof fetch;
  return { fetch: fake, posted };
}

const created = () =>
  Response.json({ session: { id: "rtc_u1_abc" }, transport: { sdp: ANSWER } }, { status: 201 });

async function signedIn(tokens: (() => Response)[] = []) {
  const net = upstream([], [() => Response.json(token(1)), ...tokens]);
  const auth = new ChatGptAuth({ fetch: net.fetch, now: () => NOW, callbackPort: 0 });
  const status = await auth.start();
  if (status.signIn.state !== "waiting") throw new Error("Not waiting");
  const state = new URL(status.signIn.url).searchParams.get("state");
  await auth.finish(`?code=c&state=${state}`);
  return { auth, net };
}

afterEach(() => {
  rmSync(join(dataHome(), "chatgpt.json"), { force: true });
});

describe("openSkydive", () => {
  test("posts the offer with the sign-in, the account and Eidolon's name, and takes the answer", async () => {
    const { auth } = await signedIn();
    const sky = upstream([created]);
    const session = await openSkydive(auth, "v=0 offer", "sd-fast", { fetch: sky.fetch });
    expect(session).toEqual({ id: "rtc_u1_abc", sdp: ANSWER });
    const [post] = sky.posted;
    expect(post?.url).toBe("https://chatgpt.com/realtime/sd");
    expect(post?.headers.get("authorization")).toMatch(/^Bearer ey/);
    expect(post?.headers.get("chatgpt-account-id")).toBe("acct-1");
    expect(post?.headers.get("user-agent")).toMatch(/^laplace-eidolon\//);
    expect(JSON.parse(post?.body ?? "{}")).toEqual({
      session: {
        type: "skydive",
        model: "sd-fast",
        computer: {
          platform: "macos",
          reasoning_effort: "low",
          drawing: { supported: [] },
          previews: [],
          timing: { client_action_freshness: 1 },
        },
      },
      transport: { type: "webrtc", sdp: "v=0 offer" },
    });
  });

  test("a 401 refreshes the sign-in once and tries again with the new token", async () => {
    const { auth, net } = await signedIn([() => Response.json(token(2))]);
    const sky = upstream([() => new Response("", { status: 401 }), created]);
    await openSkydive(auth, "v=0 offer", "sd-fast", { fetch: sky.fetch });
    const [first, second] = sky.posted;
    expect(first?.headers.get("authorization")).not.toBe(second?.headers.get("authorization"));
    expect(net.posted.at(-1)?.body).toContain("grant_type=refresh_token");
  });

  test("each refusal is its own: signed out, no Skydive, quota spent, anything else", async () => {
    await expect(
      openSkydive(new ChatGptAuth({ fetch: upstream([]).fetch }), "v=0", "sd-fast"),
    ).rejects.toMatchObject({ refusal: "signed-out" });
    const { auth } = await signedIn();
    for (const [status, refusal] of [
      [403, "forbidden"],
      [429, "rate-limited"],
      [500, "failed"],
    ] as const) {
      const sky = upstream([() => new Response("{}", { status })]);
      const refused = openSkydive(auth, "v=0", "sd-fast", { fetch: sky.fetch });
      await expect(refused).rejects.toBeInstanceOf(SkydiveRefused);
      await expect(refused).rejects.toMatchObject({ refusal });
    }
    const noVideo = upstream([
      () => Response.json({ session: { id: "x" }, transport: { sdp: "v=0\r\n" } }, { status: 201 }),
    ]);
    await expect(
      openSkydive(auth, "v=0", "sd-fast", { fetch: noVideo.fetch }),
    ).rejects.toMatchObject({ refusal: "failed" });
  });
});
