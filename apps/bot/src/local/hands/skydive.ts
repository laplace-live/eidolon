// OpenAI's Skydive, the model that watches a live screen and answers in mouse and keyboard
// commands: a WebRTC session the page holds (its shared screen as video, a microphone or silence
// as audio, and the `skydive_v1` data channel), opened by a POST of the page's offer that only the
// server makes, since it carries the owner's ChatGPT sign-in. The wire is what skyphone found
// (github.com/qybaihe/skyphone): JSON events on the data channel, coordinates in the encoded
// video frame's pixels.
import { randomUUID } from "node:crypto";
import { errorText, isPlainObject } from "@eidolon/config";
import type { HandsModel } from "../api.ts";
import {
  type ChatGptAuth,
  type ChatGptCredentials,
  ChatGptSignedOut,
  USER_AGENT,
} from "../chatgpt.ts";

export const SKYDIVE_URL = "https://chatgpt.com/realtime/sd";
export const SKYDIVE_CHANNEL = "skydive_v1";
const HANDSHAKE_TIMEOUT_MS = 20 * 1000;
/** The page's offer: a few kB of SDP, never near this. */
export const MAX_OFFER_CHARS = 64 * 1024;

/** Why a session didn't open, each its own answer to the page. */
export type SkydiveRefusal =
  /** Nothing here can act on the screen: only the desktop app, on a Mac, ships what does. */
  | "unavailable"
  /** macOS hasn't given this app Accessibility, which posting clicks and keys needs. */
  | "accessibility"
  /** No ChatGPT sign-in, or it was refused. */
  | "signed-out"
  /** The account may not use Skydive: no plan that has it, or OpenAI turned it off. */
  | "forbidden"
  /** The plan's Skydive quota is spent for now. */
  | "rate-limited"
  /** Anything else Skydive answered, or no answer. */
  | "failed";

export class SkydiveRefused extends Error {
  override readonly name = "SkydiveRefused";
  readonly refusal: SkydiveRefusal;
  constructor(refusal: SkydiveRefusal, message: string) {
    super(message);
    this.refusal = refusal;
  }
}

export interface SkydiveSession {
  readonly id: string;
  /** Skydive's answer to the page's offer. */
  readonly sdp: string;
}

function handshakeBody(offer: string, model: HandsModel): string {
  return JSON.stringify({
    session: {
      type: "skydive",
      model,
      computer: {
        platform: "macos",
        reasoning_effort: "low",
        drawing: { supported: [] },
        previews: [],
        timing: { client_action_freshness: 1 },
      },
    },
    transport: { type: "webrtc", sdp: offer },
  });
}

/**
 * Opens a Skydive session for the page's `offer`, its ICE gathered whole (Skydive takes no
 * trickle). A 401 refreshes the sign-in and tries once more, since a token can be revoked before
 * its end.
 */
export async function openSkydive(
  auth: ChatGptAuth,
  offer: string,
  model: HandsModel,
  deps: { readonly fetch?: typeof fetch } = {},
): Promise<SkydiveSession> {
  const post = async ({ accessToken, accountId }: ChatGptCredentials): Promise<Response> => {
    try {
      return await (deps.fetch ?? fetch)(SKYDIVE_URL, {
        method: "POST",
        headers: {
          authorization: `Bearer ${accessToken}`,
          "chatgpt-account-id": accountId,
          "user-agent": USER_AGENT,
          "x-skydive-preview": "1",
          "content-type": "application/json",
        },
        body: handshakeBody(offer, model),
        signal: AbortSignal.timeout(HANDSHAKE_TIMEOUT_MS),
      });
    } catch (error) {
      throw new SkydiveRefused("failed", `Skydive didn't answer: ${errorText(error)}`);
    }
  };
  const credentials = await signedIn(() => auth.credentials());
  let response = await post(credentials);
  if (response.status === 401) {
    await response.body?.cancel();
    response = await post(await signedIn(() => auth.refused(credentials.accessToken)));
  }
  return answerOf(response);
}

async function signedIn<T>(read: () => Promise<T>): Promise<T> {
  try {
    return await read();
  } catch (error) {
    if (error instanceof ChatGptSignedOut) throw new SkydiveRefused("signed-out", error.message);
    throw new SkydiveRefused(
      "failed",
      `The ChatGPT sign-in couldn't be refreshed: ${errorText(error)}`,
    );
  }
}

async function answerOf(response: Response): Promise<SkydiveSession> {
  const text = await response.text().catch(() => "");
  // The status alone: a body may hold an account's details, and the page shows its own words.
  const detail = `Skydive answered ${response.status}`;
  if (response.status === 401) throw new SkydiveRefused("signed-out", detail);
  if (response.status === 403) throw new SkydiveRefused("forbidden", detail);
  if (response.status === 429) throw new SkydiveRefused("rate-limited", detail);
  if (response.status !== 201 && response.status !== 200) {
    throw new SkydiveRefused("failed", detail);
  }
  let body: unknown;
  try {
    body = JSON.parse(text);
  } catch {
    throw new SkydiveRefused("failed", "Skydive's answer isn't JSON");
  }
  const session = isPlainObject(body) && isPlainObject(body.session) ? body.session : null;
  const transport = isPlainObject(body) && isPlainObject(body.transport) ? body.transport : null;
  const id = session?.id;
  const sdp = transport?.sdp;
  if (typeof id !== "string" || typeof sdp !== "string" || !/^m=video /m.test(sdp)) {
    throw new SkydiveRefused("failed", "Skydive's answer has no session or video");
  }
  return { id, sdp };
}

/** The owner's words, for Skydive to act on. */
export function textAppend(text: string): Record<string, unknown> {
  return {
    type: "input.text.append",
    event_id: `event_${randomUUID().replaceAll("-", "")}`,
    submission_id: randomUUID(),
    text,
    source: "typed",
  };
}

export interface CommandResult {
  readonly command_id: string;
  /** `skipped` and `interrupted` are the owner's doing: Skydive looks again before it goes on. */
  readonly status: "succeeded" | "failed" | "skipped" | "interrupted";
  /** Epoch ms as a float, taken as the command started. */
  readonly timestamp: number;
  readonly code?: string;
}

/** The acknowledgement of a batch's commands, in the order they ran. */
export function commandResults(results: readonly CommandResult[]): Record<string, unknown> {
  return { type: "computer.command.results", event_id: randomUUID(), results };
}
