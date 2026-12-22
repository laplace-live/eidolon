// The one Skydive session this server holds: the desktop app's Skydive page opens it, and turning
// Skydive off, or opening another, ends it.
import { envFlag, logger } from "@eidolon/config";
import type { HandsModel } from "../api.ts";
import type { ChatGptAuth } from "../chatgpt.ts";
import { DryHands } from "./executor.ts";
import { MacHands } from "./mac.ts";
import { HandsSession } from "./session.ts";
import { SkydiveRefused } from "./skydive.ts";

export class SkydiveHost {
  readonly #make: (() => HandsSession) | null;
  #session: HandsSession | null = null;

  /** `make` is null where nothing here can act on the screen, which off a Mac is everywhere. */
  constructor(make: (() => HandsSession) | null) {
    this.#make = make;
  }

  /** Skydive's answer to `offer`, on a new session: the one there was ends, and so does a refused one. */
  async open(offer: string, model: HandsModel): Promise<string> {
    if (this.#make === null) {
      throw new SkydiveRefused("unavailable", "Nothing here can act on the screen");
    }
    this.#session?.close();
    const session = this.#make();
    this.#session = session;
    try {
      return await session.open(offer, model);
    } catch (error) {
      this.close(session);
      throw error;
    }
  }

  current(): HandsSession | null {
    return this.#session;
  }

  /** Ends `session`, and forgets it when it is still the one held. */
  close(session: HandsSession | null = this.#session): void {
    session?.close();
    if (this.#session === session) this.#session = null;
  }
}

/** Skydive on this computer: a Mac's pointer and keys, or EIDOLON_SKYDIVE_DRY's log anywhere. */
export function skydiveHere(auth: ChatGptAuth): SkydiveHost {
  const dry = envFlag("EIDOLON_SKYDIVE_DRY", false);
  if (!dry && process.platform !== "darwin") return new SkydiveHost(null);
  return new SkydiveHost(
    () =>
      new HandsSession({
        auth,
        executor: dry ? new DryHands((line) => logger.info(line)) : new MacHands(),
      }),
  );
}
