import { SubspaceConnectError } from "@eidolon/subspace/tunnel";
import type { MessageDescriptor } from "@lingui/core";
import { msg } from "@lingui/core/macro";

/** What to tell the owner when reaching their computer fails, by the failure's code. */
export function connectErrorText(error: unknown): MessageDescriptor {
  if (error instanceof SubspaceConnectError) return codeText(error.code);
  return msg`Something went wrong. Try again.`;
}

function codeText(code: SubspaceConnectError["code"]): MessageDescriptor {
  switch (code) {
    case "invalid-pairing-code":
      return msg`That isn't a pairing link from Eidolon.`;
    case "pairing-expired":
      return msg`This pairing code has expired. Show a new one on your computer.`;
    case "pairing-failed":
      return msg`Your computer refused this phone. Show a new pairing code and try again.`;
    case "local-network-blocked":
      return msg`This phone isn't allowed on your local network. Allow Local Network for Eidolon in Settings.`;
    case "subspace-unreachable":
      return msg`Your computer can't be reached. Check that Eidolon is running there.`;
  }
}

/** What to tell the owner when a request to their computer fails, by the server's code. */
export function errorText(error: unknown): MessageDescriptor {
  const code = (error as { readonly code?: unknown } | null)?.code;
  switch (code) {
    case "unreachable":
      return msg`Your computer can't be reached. Check that Eidolon is running there.`;
    case "chat-in-call":
      return msg`This chat is in a call.`;
    case "call-active":
      return msg`A call is going on. Try again once it ends.`;
    case "missing-key":
      return msg`A provider key is missing. Add it in Settings on your computer.`;
    case "assistant-off":
      return msg`Assistant Mode is off on your computer.`;
    case "assistant-not-ready":
      return msg`Assistant Mode isn't set up yet on your computer.`;
    case "nothing-pending":
      return msg`That was already answered.`;
    case "not-interrupted":
      return msg`That task isn't waiting to be continued.`;
    case "task-locked":
      return msg`The task is busy. Try again in a moment.`;
    case "payload-too-large":
      return msg`That file is too large.`;
    case "unsupported-media-type":
      return msg`That kind of file can't be sent.`;
    case "unknown-chat":
      return msg`This chat no longer exists.`;
    case "unknown-task":
      return msg`This task no longer exists.`;
    case "upstream-failed":
      return msg`A provider failed. Try again.`;
    case "forbidden":
      return msg`A paired phone can't do that.`;
    default:
      return msg`Something went wrong. Try again.`;
  }
}
