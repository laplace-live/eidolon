// The calling sounds: the ones the app bundles, by the ids the server's CALL_SOUNDS names, and a
// persona's own file. NOTICE credits the bundled ones.
import type { MessageDescriptor } from "@lingui/core";
import { msg } from "@lingui/core/macro";
import classic from "@/assets/sounds/classic.mp3";
import laplace from "@/assets/sounds/laplace.mp3";
import librem5 from "@/assets/sounds/librem-5.mp3";
import minimal from "@/assets/sounds/minimal.mp3";
import ocean from "@/assets/sounds/ocean.mp3";
import phobos from "@/assets/sounds/phobos.mp3";
import ringback from "@/assets/sounds/ringback.mp3";
import { type BundledCallSound, bytes, type CallSound, call } from "@/lib/api";

export interface BundledSound {
  readonly url: string;
  readonly name: MessageDescriptor;
  /** Whose it is. */
  readonly credit: string;
}

/** In CALL_SOUNDS' order. */
export const BUNDLED_SOUNDS: Readonly<Record<BundledCallSound, BundledSound>> = {
  "librem-5": { url: librem5, name: msg`Librem 5`, credit: "Feandesign" },
  ocean: { url: ocean, name: msg`Ocean`, credit: "KDE Plasma" },
  classic: { url: classic, name: msg`Classic`, credit: "Android" },
  phobos: { url: phobos, name: msg`Phobos`, credit: "Android" },
  ringback: { url: ringback, name: msg`Ringback`, credit: "Jitsi Meet" },
  minimal: { url: minimal, name: msg`Minimal`, credit: "Material Design" },
  laplace: { url: laplace, name: msg`LAPLACE`, credit: "LAPLACE" },
};

/** CALL_SOUNDS' first: what a persona who sets none, or whose file won't play, rings with. */
export const DEFAULT_CALL_SOUND: BundledCallSound = "librem-5";

/** The server's MAX_CALL_SOUND_BYTES. */
export const MAX_CALL_SOUND_BYTES = 5_000_000;

/** A file input's `accept` for a calling sound; the server takes the file by its bytes. */
export const SOUND_ACCEPT = "audio/*,.mp3,.m4a,.aac,.ogg,.oga,.opus,.wav,.flac,.webm";

/** The bytes of a bundled sound, or of `persona`'s own file. */
export async function soundBytes(
  persona: string,
  sound: Exclude<CallSound, "none">,
): Promise<ArrayBuffer> {
  if (sound === "own") {
    return bytes("GET /api/local/personas/:id/call-sound/file", { params: { id: persona } });
  }
  const response = await fetch(BUNDLED_SOUNDS[sound].url);
  if (!response.ok) throw new Error(`${sound}: HTTP ${response.status}`);
  return response.arrayBuffer();
}

/** `persona`'s calling sound, read now and decoded for `context`; null for none. */
export async function ringOf(
  context: BaseAudioContext,
  persona: string,
): Promise<AudioBuffer | null> {
  const { sound } = await call("GET /api/local/personas/:id/call-sound", {
    params: { id: persona },
  });
  if (sound === "none") return null;
  try {
    return await context.decodeAudioData(await soundBytes(persona, sound));
  } catch (error) {
    if (sound !== "own") throw error;
    // Her file, which this browser may not decode.
    return context.decodeAudioData(await soundBytes(persona, DEFAULT_CALL_SOUND));
  }
}
