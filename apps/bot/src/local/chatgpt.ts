// Sign in with ChatGPT: the owner's ChatGPT plan, signed in through the OAuth client OpenAI's Codex
// CLI uses, which is the sign-in Skydive accepts. The tokens stay in the data home, readable by this
// user alone; production never reads them. Refresh tokens rotate: a refresh
// spends the stored one, so the one that replaces it is saved before the new access token is used.
import { createHash, randomBytes } from "node:crypto";
import { readFileSync, rmSync } from "node:fs";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import { join } from "node:path";
import { dataHome, errorText, isPlainObject, logger } from "@eidolon/config";
import manifest from "../../package.json" with { type: "json" };
import type { ChatGptAccount, ChatGptSignIn, ChatGptSignInFailure, ChatGptStatus } from "./api.ts";
import { writeDataFile } from "./write.ts";

/** Codex CLI's public client: no secret, and the loopback redirect below is the only one it takes. */
const CLIENT_ID = "app_EMoamEEZ73f0CkXaXp7hrann";
const AUTHORIZE_URL = "https://auth.openai.com/oauth/authorize";
const TOKEN_URL = "https://auth.openai.com/oauth/token";
const CALLBACK_PORT = 1455;
const CALLBACK_PATH = "/auth/callback";
const REDIRECT_URI = `http://localhost:${CALLBACK_PORT}${CALLBACK_PATH}`;
const SCOPE = "openid profile email offline_access";
const AUTH_CLAIM = "https://api.openai.com/auth";
const PROFILE_CLAIM = "https://api.openai.com/profile";
export const USER_AGENT = `laplace-eidolon/${manifest.version}`;
/** A sign-in the browser hasn't finished by then is dropped, its loopback port let go. */
const SIGN_IN_TIMEOUT_MS = 10 * 60 * 1000;
/** An access token this close to its end is refreshed first; they last 10 days. */
const EXPIRY_MARGIN_MS = 5 * 60 * 1000;
const TOKEN_TIMEOUT_MS = 30 * 1000;

/** The sign-in is gone: never made, signed out, or refused on refresh. */
export class ChatGptSignedOut extends Error {
  override readonly name = "ChatGptSignedOut";
}

/** What a request to ChatGPT carries. */
export interface ChatGptCredentials {
  readonly accessToken: string;
  readonly accountId: string;
}

interface Stored {
  readonly accessToken: string;
  readonly refreshToken: string;
  readonly accountId: string;
  /** Epoch ms. */
  readonly expiresAt: number;
  readonly email: string | null;
  readonly plan: string | null;
}

interface Flow {
  readonly state: string;
  readonly verifier: string;
  readonly url: string;
  readonly server: Server | null;
  readonly timer: ReturnType<typeof setTimeout>;
  /** The code is being exchanged: a second callback or paste for it is refused. */
  exchanging: boolean;
}

export interface ChatGptAuthOptions {
  readonly fetch?: typeof fetch;
  readonly now?: () => number;
  /** The loopback port the browser comes back to; tests take another. */
  readonly callbackPort?: number;
}

/** A JWT's payload, unverified: the token endpoint just handed it over TLS. */
function claimsOf(token: string | null): Record<string, unknown> {
  const payload = token?.split(".")[1];
  if (payload === undefined) return {};
  try {
    const value: unknown = JSON.parse(Buffer.from(payload, "base64url").toString("utf8"));
    return isPlainObject(value) ? value : {};
  } catch {
    return {};
  }
}

function text(value: unknown): string | null {
  return typeof value === "string" && value.trim() !== "" ? value : null;
}

function objectAt(claims: Record<string, unknown>, key: string): Record<string, unknown> {
  const value = claims[key];
  return isPlainObject(value) ? value : {};
}

function storedFile(): string {
  return join(dataHome(), "chatgpt.json");
}

function readStored(): Stored | null {
  let value: unknown;
  try {
    value = JSON.parse(readFileSync(storedFile(), "utf8"));
  } catch {
    return null;
  }
  if (!isPlainObject(value)) return null;
  const accessToken = text(value.accessToken);
  const refreshToken = text(value.refreshToken);
  const accountId = text(value.accountId);
  const expiresAt = value.expiresAt;
  if (accessToken === null || refreshToken === null || accountId === null) return null;
  if (typeof expiresAt !== "number" || !Number.isFinite(expiresAt)) return null;
  return {
    accessToken,
    refreshToken,
    accountId,
    expiresAt,
    email: text(value.email),
    plan: text(value.plan),
  };
}

const PAGE_STYLE =
  "font:16px/1.5 system-ui,sans-serif;max-width:32rem;margin:20vh auto;padding:0 1.5rem;color:#222";

function page(response: ServerResponse, status: number, title: string, body: string): void {
  response.writeHead(status, {
    "content-type": "text/html; charset=utf-8",
    "cache-control": "no-store",
    "content-security-policy": "default-src 'none'; style-src 'unsafe-inline'",
  });
  response.end(
    `<!doctype html><meta charset="utf-8"><title>${title}</title>` +
      `<body style="${PAGE_STYLE}"><h1 style="font-size:1.25rem">${title}</h1><p>${body}</p>`,
  );
}

/** The token endpoint refused the request: the code or refresh token it spent is no use now. */
class TokenRefused extends Error {
  override readonly name = "TokenRefused";
}

/** The tokens name no ChatGPT account, which every ChatGPT request carries. */
class NoChatGptAccount extends Error {
  override readonly name = "NoChatGptAccount";
}

/** The owner's ChatGPT sign-in: making one, keeping it fresh, and what requests carry. */
export class ChatGptAuth {
  readonly #fetch: typeof fetch;
  readonly #now: () => number;
  readonly #port: number;
  #stored: Stored | null | undefined = undefined;
  #refreshing: Promise<Stored> | null = null;
  #flow: Flow | null = null;
  #failure: ChatGptSignInFailure | null = null;
  #starting: Promise<unknown> = Promise.resolve();

  constructor(options: ChatGptAuthOptions = {}) {
    this.#fetch = options.fetch ?? fetch;
    this.#now = options.now ?? Date.now;
    this.#port = options.callbackPort ?? CALLBACK_PORT;
  }

  /** The account signed in and the sign-in under way, with no token in either. */
  status(): ChatGptStatus {
    const stored = this.#load();
    const account: ChatGptAccount | null =
      stored === null ? null : { email: stored.email, plan: stored.plan };
    return { account, signIn: this.#signIn() };
  }

  #signIn(): ChatGptSignIn {
    const flow = this.#flow;
    if (flow !== null) return { state: "waiting", url: flow.url, callback: flow.server !== null };
    if (this.#failure !== null) return { state: "failed", reason: this.#failure };
    return { state: "idle" };
  }

  /**
   * Starts a sign-in, ending any under way: the page opens `url`, and the browser comes back to
   * the loopback port, which the Codex CLI's own sign-in shares; while that holds it, the address
   * the browser ends on is pasted into `finish` instead.
   */
  start(): Promise<ChatGptStatus> {
    // One at a time: two at once would leave the first's port held with nothing to let it go.
    const started = this.#starting.then(() => this.#start());
    this.#starting = started;
    return started;
  }

  async #start(): Promise<ChatGptStatus> {
    this.cancel();
    this.#failure = null;
    const verifier = randomBytes(32).toString("base64url");
    const challenge = createHash("sha256").update(verifier).digest("base64url");
    const state = randomBytes(24).toString("base64url");
    const url = new URL(AUTHORIZE_URL);
    url.search = new URLSearchParams({
      response_type: "code",
      client_id: CLIENT_ID,
      redirect_uri: REDIRECT_URI,
      scope: SCOPE,
      code_challenge: challenge,
      code_challenge_method: "S256",
      id_token_add_organizations: "true",
      codex_cli_simplified_flow: "true",
      state,
      originator: "laplace_eidolon",
    }).toString();
    const server = await this.#listen(state);
    const timer = setTimeout(() => this.#fail(state, "timeout"), SIGN_IN_TIMEOUT_MS);
    timer.unref?.();
    this.#flow = { state, verifier, url: url.toString(), server, timer, exchanging: false };
    return this.status();
  }

  /** The address the browser ended on, or its query, pasted where the loopback port didn't answer. */
  async finish(pasted: string): Promise<ChatGptStatus> {
    const flow = this.#flow;
    if (flow === null) return this.status();
    let params: URLSearchParams;
    try {
      const value = pasted.trim();
      params = value.includes("://") ? new URL(value).searchParams : new URLSearchParams(value);
    } catch {
      this.#fail(flow.state, "mismatch");
      return this.status();
    }
    await this.#complete(flow, params);
    return this.status();
  }

  /** Ends the sign-in under way, if any; an account already signed in stays. */
  cancel(): void {
    const flow = this.#flow;
    if (flow === null) return;
    this.#flow = null;
    clearTimeout(flow.timer);
    flow.server?.close();
  }

  signOut(): void {
    this.cancel();
    this.#failure = null;
    this.#forget();
  }

  /**
   * The access token and account a request carries, refreshed first when it is close to its end.
   * ChatGptSignedOut when there is no sign-in, or its refresh was refused.
   */
  async credentials(): Promise<ChatGptCredentials> {
    let stored = this.#signedIn();
    if (stored.expiresAt - EXPIRY_MARGIN_MS <= this.#now()) stored = await this.#refresh(stored);
    return { accessToken: stored.accessToken, accountId: stored.accountId };
  }

  /** A request answered 401: the token was revoked early, so the next one refreshes first. */
  async refused(accessToken: string): Promise<ChatGptCredentials> {
    const stored = this.#signedIn();
    const fresh = stored.accessToken === accessToken ? await this.#refresh(stored) : stored;
    return { accessToken: fresh.accessToken, accountId: fresh.accountId };
  }

  #load(): Stored | null {
    if (this.#stored === undefined) this.#stored = readStored();
    return this.#stored;
  }

  #signedIn(): Stored {
    const stored = this.#load();
    if (stored === null) throw new ChatGptSignedOut("No ChatGPT sign-in");
    return stored;
  }

  #save(stored: Stored): void {
    writeDataFile(storedFile(), `${JSON.stringify(stored, null, 2)}\n`, { secret: true });
    this.#stored = stored;
  }

  #forget(): void {
    rmSync(storedFile(), { force: true });
    this.#stored = null;
  }

  /** One refresh at a time, which every caller waiting on the old token shares. */
  #refresh(stored: Stored): Promise<Stored> {
    this.#refreshing ??= (async () => {
      try {
        const fresh = await this.#token(
          { grant_type: "refresh_token", refresh_token: stored.refreshToken },
          stored,
        );
        // Signed out, or in again, while the refresh was out: that is the sign-in that counts.
        if (this.#stored !== stored) return this.#signedIn();
        this.#save(fresh);
        return fresh;
      } catch (error) {
        if (error instanceof TokenRefused) {
          if (this.#stored !== stored) return this.#signedIn();
          logger.warning("[chatgpt] The ChatGPT sign-in was refused on refresh; sign in again");
          this.#forget();
          throw new ChatGptSignedOut("The ChatGPT sign-in has expired");
        }
        throw error;
      } finally {
        this.#refreshing = null;
      }
    })();
    return this.#refreshing;
  }

  /** The token endpoint's answer to `form` as what is stored; `previous` fills what it leaves out. */
  async #token(form: Record<string, string>, previous: Stored | null): Promise<Stored> {
    const response = await this.#fetch(TOKEN_URL, {
      method: "POST",
      headers: {
        "content-type": "application/x-www-form-urlencoded",
        "user-agent": USER_AGENT,
      },
      body: new URLSearchParams({ client_id: CLIENT_ID, ...form }),
      signal: AbortSignal.timeout(TOKEN_TIMEOUT_MS),
    });
    if (response.status === 400 || response.status === 401) {
      await response.body?.cancel();
      throw new TokenRefused(`The token endpoint answered ${response.status}`);
    }
    if (!response.ok) {
      await response.body?.cancel();
      throw new Error(`The token endpoint answered ${response.status}`);
    }
    const body: unknown = await response.json();
    if (!isPlainObject(body)) throw new Error("The token endpoint answered no object");
    const accessToken = text(body.access_token);
    if (accessToken === null) throw new Error("The token endpoint answered no access token");
    const refreshToken = text(body.refresh_token) ?? previous?.refreshToken ?? null;
    if (refreshToken === null) throw new Error("The token endpoint answered no refresh token");
    const access = claimsOf(accessToken);
    const identity = claimsOf(text(body.id_token));
    const accessAuth = objectAt(access, AUTH_CLAIM);
    const identityAuth = objectAt(identity, AUTH_CLAIM);
    const accountId =
      text(accessAuth.chatgpt_account_id) ??
      text(identityAuth.chatgpt_account_id) ??
      previous?.accountId ??
      null;
    if (accountId === null) throw new NoChatGptAccount("The sign-in carries no ChatGPT account");
    const expiresIn = body.expires_in;
    const exp = access.exp;
    const expiresAt =
      typeof expiresIn === "number" && expiresIn > 0
        ? this.#now() + expiresIn * 1000
        : typeof exp === "number"
          ? exp * 1000
          : this.#now() + 60 * 60 * 1000;
    return {
      accessToken,
      refreshToken,
      accountId,
      expiresAt,
      email:
        text(identity.email) ??
        text(objectAt(access, PROFILE_CLAIM).email) ??
        previous?.email ??
        null,
      plan:
        text(accessAuth.chatgpt_plan_type) ??
        text(identityAuth.chatgpt_plan_type) ??
        previous?.plan ??
        null,
    };
  }

  /** The loopback listener for flow `state`; null when its port is taken. */
  #listen(state: string): Promise<Server | null> {
    const server = createServer((request, response) => this.#callback(state, request, response));
    return new Promise((resolve) => {
      server.once("error", (error) => {
        logger.info(`[chatgpt] The sign-in's loopback port is taken (${errorText(error)})`);
        resolve(null);
      });
      server.listen(this.#port, "127.0.0.1", () => resolve(server));
    });
  }

  #callback(state: string, request: IncomingMessage, response: ServerResponse): void {
    // Any page in the browser can reach this port, and `//` is a path new URL throws on.
    const url = URL.parse(request.url ?? "/", "http://localhost");
    if (request.method !== "GET" || url?.pathname !== CALLBACK_PATH) {
      response.writeHead(404).end();
      return;
    }
    const flow = this.#flow;
    // Another sign-in's tab, or any page that finds the port, ends nothing here.
    if (flow === null || flow.state !== state || url.searchParams.get("state") !== state) {
      page(response, 410, "This sign-in has ended", "Start it again from Eidolon's settings.");
      return;
    }
    void this.#complete(flow, url.searchParams).then((outcome) => {
      if (outcome === "saved") {
        page(
          response,
          200,
          "Signed in to ChatGPT",
          "You can close this tab and go back to Eidolon.",
        );
      } else if (outcome === "busy") {
        page(response, 202, "Finishing the sign-in", "Go back to Eidolon.");
      } else {
        page(response, 400, "ChatGPT sign-in failed", "Go back to Eidolon and try again.");
      }
    });
  }

  /** The browser's answer for `flow`: its code exchanged and saved, or why the sign-in failed. */
  async #complete(flow: Flow, params: URLSearchParams): Promise<"saved" | "failed" | "busy"> {
    if (this.#flow !== flow) return "failed";
    if (flow.exchanging) return "busy";
    if (params.get("state") !== flow.state) {
      this.#fail(flow.state, "mismatch");
      return "failed";
    }
    const code = params.get("code");
    if (params.has("error") || code === null || code === "") {
      this.#fail(flow.state, "denied");
      return "failed";
    }
    flow.exchanging = true;
    try {
      const stored = await this.#token(
        {
          grant_type: "authorization_code",
          code,
          redirect_uri: REDIRECT_URI,
          code_verifier: flow.verifier,
        },
        null,
      );
      // Cancelled or started again while the code was out: that sign-in is the one that counts.
      if (this.#flow !== flow) return "failed";
      this.#save(stored);
      this.cancel();
      logger.info(`[chatgpt] Signed in to ChatGPT (${stored.plan ?? "unknown"} plan)`);
      return "saved";
    } catch (error) {
      logger.info(`[chatgpt] The sign-in's code exchange failed: ${errorText(error)}`);
      this.#fail(flow.state, error instanceof NoChatGptAccount ? "no-account" : "exchange");
      return "failed";
    }
  }

  #fail(state: string, reason: ChatGptSignInFailure): void {
    if (this.#flow?.state !== state) return;
    this.cancel();
    this.#failure = reason;
  }
}
