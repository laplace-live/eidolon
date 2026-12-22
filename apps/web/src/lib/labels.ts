// The labels more than one feature shows: roles, API errors, and how a list is joined.
import type { MessageDescriptor } from "@lingui/core";
import { msg, t } from "@lingui/core/macro";
import { ApiError, type ClientErrorCode, type ErrorCode } from "@/lib/api";
import { desktop } from "@/lib/desktop";
import type { Category, RoleId } from "@/lib/providers";

export const ROLE_LABELS: Readonly<Record<RoleId, MessageDescriptor>> = {
  hearing: msg`Speech Recognition`,
  mind: msg`Chat`,
  voice: msg`Voice`,
  realtime: msg`Realtime Voice`,
  gate: msg`Retrieval Gate`,
  rerank: msg`Reranking`,
  memory: msg`Memory`,
  selfie: msg`Selfies`,
  transcription: msg`Transcription`,
  refine: msg`Transcript Refinement`,
  embeddings: msg`Embeddings`,
  assistant: msg`Assistant Tasks`,
  "assistant-quick": msg`Quick Tasks`,
  "assistant-coding": msg`Coding Tasks`,
  "assistant-research": msg`Research Tasks`,
  search: msg`Web Search`,
};

/** The kinds of model a provider offers. */
export const CATEGORY_LABELS: Readonly<Record<Category, MessageDescriptor>> = {
  llm: msg`Chat`,
  stt: msg`Speech Recognition`,
  tts: msg`Voice`,
  realtime: msg`Realtime Voice`,
  embedding: msg`Embeddings`,
  rerank: msg`Reranking`,
  decision: msg`Decision Models`,
  image: msg`Images`,
  transcription: msg`Transcription`,
  search: msg`Web Search`,
};

/** A provider's own account settings, by field key. */
export const ACCOUNT_FIELD_LABELS: Readonly<Record<string, MessageDescriptor>> = {
  groupId: msg`Group ID`,
  sttProtocol: msg`Speech Recognition Transport`,
};

/** Fixed choices for account fields that offer an option list. */
export const ACCOUNT_FIELD_OPTION_LABELS: Readonly<
  Record<string, Readonly<Record<string, MessageDescriptor>>>
> = {
  sttProtocol: {
    http: msg`HTTP (/audio/transcriptions)`,
    realtime: msg`Realtime WebSocket (/realtime)`,
  },
};

/** What a provider's key needs besides itself, for the providers a call needs by default. */
export const KEY_NOTES: Readonly<Record<string, MessageDescriptor>> = {
  soniox: msg`Needs credit on the account; calls and transcription bill per minute of audio.`,
  openrouter: msg`Needs prepaid credit.`,
  fish: msg`Needs API credit, which is separate from a fish.audio membership; new accounts start at $0.`,
};

const ERRORS: Readonly<Record<ErrorCode | ClientErrorCode | "unknown", MessageDescriptor>> = {
  unreachable: msg`Can't reach Eidolon. Check that it's still running in the terminal.`,
  "bad-response": msg`Eidolon sent a reply this page couldn't read.`,
  unknown: msg`Something went wrong.`,
  "bad-json": msg`The request wasn't valid JSON.`,
  "bad-request": msg`The request wasn't valid.`,
  unauthorized: msg`This page isn't signed in. Open the link from the terminal.`,
  "link-expired": msg`That link has expired. Run the same command again for a fresh one.`,
  "proof-missing": msg`This page's sign-in isn't complete. Open the link from the terminal.`,
  forbidden: msg`The request was refused.`,
  misdirected: msg`Eidolon answers only at localhost or 127.0.0.1. Open it at one of those.`,
  "not-found": msg`That doesn't exist.`,
  "method-not-allowed": msg`That action isn't supported here.`,
  conflict: msg`That conflicts with what changed meanwhile. Reload and try again.`,
  "payload-too-large": msg`The file is too large.`,
  "unsupported-media-type": msg`That file type isn't supported.`,
  unavailable: msg`That service isn't available right now.`,
  "upstream-failed": msg`A service Eidolon relies on failed. Try again later.`,
  internal: msg`Eidolon hit an internal error. The terminal has the details.`,
  "invalid-persona-id": msg`A persona id uses lowercase letters, digits, - and _, and starts with a letter or digit.`,
  "unknown-persona": msg`There is no persona with that id.`,
  "persona-exists": msg`A persona with that id already exists.`,
  "call-active": msg`A call is in progress. Hang up first.`,
  "unknown-setting": msg`That setting doesn't exist.`,
  "invalid-setting": msg`That value isn't valid for this setting.`,
  "read-only-setting": msg`This setting can't be changed here.`,
  "invalid-path": msg`A path must be relative and stay inside the persona's folder.`,
  "unknown-credential": msg`Eidolon doesn't use that key.`,
  "unknown-account": msg`Eidolon has no such provider account.`,
  "account-in-use": msg`An account a persona uses can't be removed: pick another for her first.`,
  "invalid-file-name": msg`That file name isn't allowed.`,
  "template-file": msg`This file ships with Eidolon and can't be changed or deleted.`,
  "invalid-toml": msg`The glossary isn't valid TOML.`,
  "invalid-url": msg`Each link must be a full http or https URL.`,
  // A job's command, or a command allowed for good that was taken back meanwhile.
  "unknown-command": msg`That command doesn't exist.`,
  "invalid-option": msg`A job option isn't valid.`,
  "unknown-job": msg`There is no such job.`,
  "job-not-running": msg`That job isn't running.`,
  "job-not-resumable": msg`That job can't be resumed.`,
  "unknown-chat": msg`There is no such chat.`,
  "unknown-follow-up": msg`That follow-up is no longer planned.`,
  "missing-key": msg`Her chat model has no key yet. Add one in Settings.`,
  "chat-in-call": msg`This chat is in a call. Hang up first.`,
  "realtime-in-group": msg`Someone here talks through a realtime model, which can't join a group call.`,
  "no-call": msg`The call has ended.`,
  "screen-unseen": msg`She can't see a shared screen on this call.`,
  "skydive-closed": msg`Skydive isn't on.`,
  "skydive-unavailable": msg`Skydive needs the server this app starts. Quit the one you started yourself, then open Eidolon again.`,
  "skydive-accessibility": msg`macOS hasn't let Eidolon control your computer. Turn it on under Privacy & Security → Accessibility.`,
  "chatgpt-signed-out": msg`Sign in with ChatGPT in Settings → Providers first.`,
  "skydive-forbidden": msg`This ChatGPT account can't use Skydive. It may need a paid plan.`,
  "skydive-rate-limited": msg`Your ChatGPT plan's Skydive quota is used up for now.`,
  "assistant-off": msg`Assistant Mode is off. Turn it on in Settings.`,
  "assistant-not-ready": msg`Assistant Mode needs a model, and a key for its account. Set them in Settings.`,
  "unknown-task": msg`There is no such task.`,
  "task-locked": msg`This task is running elsewhere, such as in a terminal. Try again once it stops.`,
  "nothing-pending": msg`That task isn't waiting for an answer.`,
  "not-paused": msg`That task isn't paused.`,
  pending: msg`That task is waiting for an approval. Answer it first.`,
  "unknown-trusted-folder": msg`That folder's answer isn't saved anymore.`,
  "range-not-satisfiable": msg`That part of the file doesn't exist.`,
  "unknown-mcp-server": msg`mcp.json has no server by that name.`,
  // From Settings' switches and chips, and from Always on an MCP call's card.
  "invalid-mcp-config": msg`mcp.json doesn't parse, so nothing can be saved in it until it's fixed.`,
  "linked-mcp-config": msg`mcp.json links to another file, which Eidolon doesn't change. Change that file instead.`,
  // From Settings' Mods switches.
  "unknown-mod": msg`There is no such mod anymore.`,
  "invalid-mods-config": msg`mods.json doesn't check out, so no mod can be turned on or off until it's fixed.`,
  "unknown-mod-action": msg`The mod's server.js has no such action.`,
  "mod-not-running": msg`The mod's server.js isn't running. Settings → Mods says why.`,
  "mod-action-failed": msg`The mod's server.js couldn't do that.`,
  "unknown-skill": msg`No skill of yours has that name anymore.`,
  "skill-exists": msg`Eidolon's skills folder already has a skill by that name.`,
  "invalid-model": msg`Eidolon can't use that model file.`,
  "unknown-model": msg`That model was removed. Reload to see her models.`,
  "invalid-motion": msg`Eidolon can't use that motion file.`,
  "unknown-motion": msg`That motion was removed. Reload to see her motions.`,
  "subspace-unreachable": msg`Can't reach that Subspace server. Check that it's running and connected.`,
  "relay-unreachable": msg`Can't reach the Subspace Relay. Check that the Relay is running and reachable.`,
  "local-network-blocked": msg`Can't reach that server on your local network. Check that it's running, or allow LAPLACE Eidolon in System Settings > Privacy & Security > Local Network.`,
  "invalid-pairing-code": msg`That pairing link or code isn't valid.`,
  "pairing-expired": msg`That pairing link has expired. Generate a fresh one on the host.`,
  "pairing-failed": msg`Pairing with the Subspace server failed.`,
  "relay-auth-required": msg`Sign in to your Subspace Relay account first.`,
  "relay-auth-expired": msg`Your Subspace Relay session has expired. Sign out and sign in again.`,
  "relay-auth-rejected": msg`The Subspace Relay rejected your session. Sign out and sign in again, or check the Relay server's auth settings.`,
  "unknown-subspace-server": msg`That Subspace server is no longer saved.`,
  "unknown-subspace-grant": msg`That paired device is no longer listed.`,
};

/** The desktop app's own, for the sentences that send the viewer to a terminal it doesn't have. */
const DESKTOP_ERRORS: Partial<Record<ErrorCode | ClientErrorCode, MessageDescriptor>> = {
  unreachable: msg`Can't reach Eidolon's server. If it doesn't come back, quit Eidolon and open it again.`,
  unauthorized: msg`This window isn't signed in. Quit Eidolon and open it again.`,
  "proof-missing": msg`This window isn't signed in. Quit Eidolon and open it again.`,
};

/** Where its logs are: Show Logs is in macOS's Help menu, and elsewhere in the tray icon's menu. */
const DESKTOP_INTERNAL = {
  help: msg`Eidolon hit an internal error. Show Logs in the Help menu has the details.`,
  tray: msg`Eidolon hit an internal error. Show Logs in the tray icon's menu has the details.`,
};

/** What an error says to the viewer: its code's sentence, else a general one. */
export function errorMessage(error: unknown): MessageDescriptor {
  if (!(error instanceof ApiError)) return ERRORS.unknown;
  const app = desktop();
  if (app !== null) {
    if (error.code === "internal") {
      return app.platform === "darwin" ? DESKTOP_INTERNAL.help : DESKTOP_INTERNAL.tray;
    }
    const own = DESKTOP_ERRORS[error.code];
    if (own !== undefined) return own;
  }
  return ERRORS[error.code] ?? ERRORS.unknown;
}

/** `items` as one list in the active language: "a, b" or "a、b". */
export function listOf(items: readonly string[]): string {
  return items.join(t({ message: ", ", context: "list separator" }));
}
