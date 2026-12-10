// What a call's server messages may carry. No Pipecat import, so a client without its browser
// transport (the phone app) can read them too.
import { chatLineEventOf, isJsonObject } from "../chat/parse.ts";
import type { CallSpeaker, EidolonServerMessage, MouthServerMessage } from "./types.ts";

// Only root-relative `/api/selfie/<id>` paths are accepted, so an arbitrary URL in a server
// message can never load an external image.
const SELFIE_PATH = /^\/api\/selfie\/[\w-]{1,64}(?:\.[A-Za-z0-9]{1,8})?$/;

/** Verified `/api/selfie/<id>` paths in a server message; empty when it isn't a selfie. */
export function selfiePaths(data: unknown): string[] {
  if (!isJsonObject(data) || data.type !== "selfie" || !Array.isArray(data.urls)) return [];
  return data.urls.filter((url): url is string => typeof url === "string" && SELFIE_PATH.test(url));
}

/** Whose photo a selfie server message says it is, as on a group call; null when absent. */
export function selfiePersona(data: unknown): string | null {
  if (!isJsonObject(data)) return null;
  return typeof data.persona === "string" && data.persona !== "" ? data.persona : null;
}

/** Who a group call's `{ type: "speaker" }` server message names; null for any other message. */
export function speakerOf(data: unknown): CallSpeaker | null {
  if (!isJsonObject(data) || data.type !== "speaker") return null;
  const source = isJsonObject(data.speaker) ? data.speaker : data;
  if (typeof source.persona !== "string" || source.persona === "") return null;
  const name =
    typeof source.name === "string" && source.name.trim() !== "" ? source.name : source.persona;
  return { persona: source.persona, name };
}

/** A second of audio: the server sends 3 levels a message. */
const MAX_MOUTH_LEVELS = 50;

function isMouthLevel(level: unknown): level is number {
  return typeof level === "number" && Number.isInteger(level) && level >= -100 && level <= 0;
}

/** A `{ type: "mouth" }` server message whose levels are all whole dBFS; null for anything else. */
function mouthOf(data: unknown): MouthServerMessage | null {
  if (!isJsonObject(data) || data.type !== "mouth") return null;
  const { levels, persona } = data;
  if (!Array.isArray(levels) || levels.length === 0 || levels.length > MAX_MOUTH_LEVELS)
    return null;
  if (!levels.every(isMouthLevel)) return null;
  return {
    type: "mouth",
    levels,
    ...(typeof persona === "string" && persona !== "" ? { persona } : {}),
  };
}

export function parseServerMessage(raw: unknown): EidolonServerMessage {
  if (isJsonObject(raw)) {
    if (raw.type === "selfie") {
      return { type: "selfie", urls: selfiePaths(raw), persona: selfiePersona(raw) };
    }
    const line = chatLineEventOf(raw);
    if (line !== null) return { type: "chat-line", event: line };
    const speaker = speakerOf(raw);
    if (speaker !== null) return { type: "speaker", speaker };
    const mouth = mouthOf(raw);
    if (mouth !== null) return mouth;
  }
  return { type: "unknown", raw };
}
