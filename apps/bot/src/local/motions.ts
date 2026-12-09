// A persona's motions: a folder each in her motions/ in the data home, never in a template, holding
// motion.vrma and motion.json, which keeps its name and what the check read of the file at import.
// Her VRM models' pools name them by id, beside the motions the app bundles.
import { hash } from "node:crypto";
import { existsSync, readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { isPlainObject, personaHomeDir } from "@eidolon/config";
import { BUILT_IN_MOTIONS, type CharacterMotion } from "./api.ts";
import { freeName, modelSlug, nameFrom, namesIn, pruneMotion } from "./appearance.ts";
import { PERSONA_ID, userFolder, writeDataFile } from "./write.ts";

export const MOTIONS_DIR = "motions";
export const MOTION_FILE = "motion.vrma";
const MANIFEST_FILE = "motion.json";
const SHA256 = /^[0-9a-f]{64}$/;
/** What an import's filename ends with: converted Unity clips keep their name. */
const MOTION_EXTENSION = /\.(?:vrma|anim)$/i;

/** A motion id: a slug, as a model's is, since it names a folder. */
export function isMotionId(value: unknown): value is string {
  return typeof value === "string" && PERSONA_ID.test(value);
}

function motionsDir(persona: string): string {
  return join(personaHomeDir(persona), MOTIONS_DIR);
}

export function motionFilePath(persona: string, motion: string): string {
  return join(motionsDir(persona), motion, MOTION_FILE);
}

/**
 * Her motion `motion`; null when the id isn't a slug, or its folder lacks either file, or holds a
 * motion.json this code didn't write.
 */
export function readMotion(persona: string, motion: string): CharacterMotion | null {
  if (!isMotionId(motion)) return null;
  const folder = join(motionsDir(persona), motion);
  let parsed: unknown;
  try {
    parsed = JSON.parse(readFileSync(join(folder, MANIFEST_FILE), "utf8"));
  } catch {
    return null;
  }
  if (!isPlainObject(parsed) || parsed.format !== 1) return null;
  const { name, size, sha256, duration, importedAt } = parsed;
  if (
    typeof name !== "string" ||
    !Number.isSafeInteger(size) ||
    typeof sha256 !== "string" ||
    !SHA256.test(sha256) ||
    typeof duration !== "number" ||
    typeof importedAt !== "string" ||
    !existsSync(join(folder, MOTION_FILE))
  ) {
    return null;
  }
  return { id: motion, name, size: size as number, sha256, duration, importedAt };
}

/** Her motions, by id. */
export function listMotions(persona: string): CharacterMotion[] {
  return namesIn(motionsDir(persona)).flatMap((name) => readMotion(persona, name) ?? []);
}

/** The ids a model's pool may name: hers and the bundled ones. */
export function poolMotionIds(persona: string): Set<string> {
  return new Set([...BUILT_IN_MOTIONS, ...listMotions(persona).map(({ id }) => id)]);
}

/**
 * Keeps `bytes`, a motion read as `duration` seconds long, as a new motion of hers under an id and a
 * name made from `filename`, the id never a bundled one's and the name numbered past her others'.
 */
export function importMotion(
  persona: string,
  filename: string | null,
  bytes: Uint8Array,
  duration: number,
): CharacterMotion {
  const taken = new Set([...BUILT_IN_MOTIONS, ...namesIn(motionsDir(persona))]);
  const id = modelSlug(filename, taken, MOTION_EXTENSION, "motion");
  const names = new Set(listMotions(persona).map(({ name }) => name));
  const motion: CharacterMotion = {
    id,
    name: freeName(nameFrom(filename, MOTION_EXTENSION) || id, names),
    size: bytes.byteLength,
    sha256: hash("sha256", bytes, "hex"),
    duration,
    importedAt: new Date().toISOString(),
  };
  const folder = join(motionsDir(persona), id);
  const { name, size, sha256, importedAt } = motion;
  const manifest = { format: 1, name, size, sha256, duration, importedAt };
  try {
    writeDataFile(join(folder, MOTION_FILE), bytes);
    writeDataFile(join(folder, MANIFEST_FILE), `${JSON.stringify(manifest, null, 2)}\n`);
  } catch (error) {
    // A folder without both files lists nothing, and would keep its id taken for good.
    if (userFolder(folder)) rmSync(folder, { recursive: true, force: true });
    throw error;
  }
  return motion;
}

/**
 * Deletes her motion `motion`'s folder, and takes it out of her models' pools first; false when the
 * folder doesn't lie in the data home.
 */
export function deleteMotion(persona: string, motion: string): boolean {
  const folder = join(motionsDir(persona), motion);
  if (!userFolder(folder)) return false;
  pruneMotion(persona, motion);
  rmSync(folder, { recursive: true, force: true });
  return true;
}
