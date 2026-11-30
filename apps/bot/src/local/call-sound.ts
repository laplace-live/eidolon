// A persona's calling sound, which the app plays while her calls ring: her `call.sound` names one of
// the sounds the app bundles, `none`, or `own`, the call-sound.<ext> at the root of her folder that
// Studio uploads, the user's copy first.
import { statSync } from "node:fs";
import { join } from "node:path";
import { personaHomeDir, personaTemplateDir } from "@eidolon/config";
import { CALL_SOUNDS, type CallSound, type CallSoundState, type ReferenceImage } from "./api.ts";
import { personaSetting } from "./personas.ts";

export const CALL_SOUND_STEM = "call-sound";

/** The audio an upload may be, by its first bytes, and the extension it is saved under. */
export interface SniffedAudio {
  readonly type: string;
  readonly extension: string;
}

const MP3: SniffedAudio = { type: "audio/mpeg", extension: ".mp3" };
const AAC: SniffedAudio = { type: "audio/aac", extension: ".aac" };
const M4A: SniffedAudio = { type: "audio/mp4", extension: ".m4a" };
const OGG: SniffedAudio = { type: "audio/ogg", extension: ".ogg" };
const WAV: SniffedAudio = { type: "audio/wav", extension: ".wav" };
const FLAC: SniffedAudio = { type: "audio/flac", extension: ".flac" };
const WEBM: SniffedAudio = { type: "audio/webm", extension: ".webm" };

export const AUDIO_EXTENSIONS = [MP3, AAC, M4A, OGG, WAV, FLAC, WEBM].map(
  (audio) => audio.extension,
);

const startsWith = (bytes: Uint8Array, prefix: readonly number[], at = 0): boolean =>
  prefix.every((byte, i) => bytes[at + i] === byte);

/** MP3, AAC, M4A, Ogg, WAV, FLAC or WebM by magic bytes, whatever the name says; null otherwise. */
export function sniffAudio(bytes: Uint8Array): SniffedAudio | null {
  // An ID3v2 tag, which leads an MP3.
  if (startsWith(bytes, [0x49, 0x44, 0x33])) return MP3;
  if (startsWith(bytes, [0x4f, 0x67, 0x67, 0x53])) return OGG;
  if (startsWith(bytes, [0x66, 0x4c, 0x61, 0x43])) return FLAC;
  // RIFF, a four-byte size, then WAVE.
  if (
    startsWith(bytes, [0x52, 0x49, 0x46, 0x46]) &&
    startsWith(bytes, [0x57, 0x41, 0x56, 0x45], 8)
  ) {
    return WAV;
  }
  // A four-byte box size, then ftyp: an MP4 file.
  if (startsWith(bytes, [0x66, 0x74, 0x79, 0x70], 4)) return M4A;
  // EBML, which Matroska and WebM open with.
  if (startsWith(bytes, [0x1a, 0x45, 0xdf, 0xa3])) return WEBM;
  // A frame sync: an ADTS frame's layer bits are 00, an MPEG audio frame's never are.
  const second = bytes[1] ?? 0;
  if (bytes[0] === 0xff && (second & 0xe0) === 0xe0) return (second & 0x06) === 0 ? AAC : MP3;
  return null;
}

/** Her own calling sound, the user's copy first; null without one. */
export function findCallSound(id: string): (ReferenceImage & { readonly path: string }) | null {
  const layers = [
    [personaHomeDir(id), "own"],
    [personaTemplateDir(id), "template"],
  ] as const;
  for (const [root, source] of layers) {
    for (const extension of AUDIO_EXTENSIONS) {
      const name = `${CALL_SOUND_STEM}${extension}`;
      const path = join(root, name);
      try {
        const stat = statSync(path);
        if (stat.isFile()) return { name, source, size: stat.size, path };
      } catch {
        // Not this one.
      }
    }
  }
  return null;
}

/** A value `call.sound` takes, in any case; null for any other. */
export function callSoundValue(raw: string): CallSound | null {
  const value = raw.trim().toLowerCase();
  if (value === "own" || value === "none") return value;
  return (CALL_SOUNDS as readonly string[]).includes(value) ? (value as CallSound) : null;
}

/** What her calls play, and her own file. */
export function callSoundState(id: string): CallSoundState {
  const found = findCallSound(id);
  const file = found === null ? null : { name: found.name, source: found.source, size: found.size };
  const value = callSoundValue(personaSetting(id, "CALL_SOUND") ?? "");
  const sound = value === null || (value === "own" && file === null) ? CALL_SOUNDS[0] : value;
  return { sound, file };
}
