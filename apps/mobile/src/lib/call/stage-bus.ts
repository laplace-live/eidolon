import type { FromApp } from "../../../stage/protocol";

/** What a call sends her avatar's page: the bot's events as they come, and her loudness. */
export type StageMessage = Extract<FromApp, { t: "rtvi" | "mouth" | "reset" }>;

const listeners = new Set<(message: StageMessage) => void>();

export function tellStages(message: StageMessage): void {
  for (const listener of [...listeners]) listener(message);
}

export function onStageMessage(listener: (message: StageMessage) => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}
