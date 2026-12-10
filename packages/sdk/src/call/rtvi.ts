import type { BotReadyData, RTVIMessage } from "@pipecat-ai/client-js";
import { RTVIError } from "@pipecat-ai/client-js";
import { isJsonObject } from "../chat/parse.ts";
import type {
  DeviceErrorReason,
  DeviceErrorType,
  EidolonBotAbout,
  EidolonBotReadyData,
  EidolonErrorMessage,
} from "./types.ts";

export {
  parseServerMessage,
  selfiePaths,
  selfiePersona,
  speakerOf,
} from "./server-message.ts";

function parseBotAbout(raw: unknown): EidolonBotAbout | null {
  if (!isJsonObject(raw)) return null;
  if (typeof raw.library !== "string" || typeof raw.library_version !== "string") return null;
  return { ...raw, library: raw.library, library_version: raw.library_version };
}

export function parseBotReadyData(data: BotReadyData): EidolonBotReadyData {
  return {
    version: data.version,
    about: parseBotAbout(data.about),
    rawAbout: data.about,
    ...(data.capabilities === undefined ? {} : { capabilities: data.capabilities }),
  };
}

export function parseErrorMessage(message: RTVIMessage): EidolonErrorMessage {
  const raw = message.data;
  let error = "";
  let fatal = false;
  if (isJsonObject(raw)) {
    if (typeof raw.error === "string") error = raw.error;
    else if (typeof raw.message === "string") error = raw.message;
    fatal = raw.fatal === true;
  }
  return {
    id: message.id,
    type: message.type,
    data: { error, fatal },
    rawData: raw,
  };
}

const SOURCE_ERROR_REASONS: Readonly<Record<string, DeviceErrorReason>> = {
  NotAllowedError: "blocked",
  SecurityError: "blocked",
  NotReadableError: "already-in-use",
  NotFoundError: "not-found",
  OverconstrainedError: "invalid-constraints",
};

export function normalizeDeviceErrorReason(
  type: DeviceErrorType,
  details?: unknown,
): DeviceErrorReason {
  switch (type) {
    case "permissions":
      return "blocked";
    case "in-use":
      return "already-in-use";
    case "not-found":
      return "not-found";
    case "constraints":
      return "invalid-constraints";
    case "undefined-mediadevices":
      return "not-supported";
    default: {
      // WavRecorder reports every getUserMedia failure as "unknown" and stashes the DOMException in details.sourceError.
      const cause = isJsonObject(details) ? details.sourceError : undefined;
      const name =
        typeof cause === "object" && cause !== null && "name" in cause ? String(cause.name) : "";
      return SOURCE_ERROR_REASONS[name] ?? "unknown";
    }
  }
}

/** HTTP status carried by a rejected `connect()` error, or undefined when none is attached. */
export function callErrorStatus(error: unknown): number | undefined {
  return error instanceof RTVIError ? error.status : undefined;
}

/** Whether a `connect()` rejection is an HTTP 429 quota refusal on `/api/offer`. */
export function isRateLimitCallError(error: unknown): boolean {
  return callErrorStatus(error) === 429;
}
