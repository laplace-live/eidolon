// A motion picked to import: a VRM Animation (.vrma) as it is, or a Unity humanoid clip (.anim)
// converted to one in the page, and the category a name such as `drag__swing.vrma` puts it in.
import {
  isMotionCategory,
  type MotionCategory,
  unityAnimToVrma,
} from "@laplace.live/eidolon-sdk/avatar";
import type { MAX_MOTION_BYTES as LIMIT } from "@/lib/api";

/** The server refuses larger motions. */
export const MAX_MOTION_BYTES: typeof LIMIT = 33_554_432;

/** A file input's `accept`. */
export const MOTION_ACCEPT = ".vrma,.anim";

/**
 * Why a file can't be imported as a motion: neither a .vrma nor an .anim (`type`), too large
 * (`size`), or an .anim this page can't convert, such as one of no humanoid's (`convert`).
 */
export type MotionFileProblem = "type" | "size" | "convert";

export interface MotionFile {
  /** What the server names it by: the file's name without its category. */
  readonly filename: string;
  /** The category its name puts it in; null for none. */
  readonly category: MotionCategory | null;
  readonly file: Blob;
}

/** `filename` without a leading `<category>__`, and that category; null for none. */
function motionName(filename: string): {
  readonly filename: string;
  readonly category: MotionCategory | null;
} {
  const match = /^([a-z-]+)__(.+)$/.exec(filename);
  const category = match?.[1];
  return match !== null && isMotionCategory(category)
    ? { filename: match[2] ?? filename, category }
    : { filename, category: null };
}

/** `file` ready to import, an .anim converted; else why it can't be. */
export async function motionFileOf(file: File): Promise<MotionFile | MotionFileProblem> {
  const anim = /\.anim$/i.test(file.name);
  if (!anim && !/\.vrma$/i.test(file.name)) return "type";
  const { filename, category } = motionName(file.name);
  if (!anim) return file.size > MAX_MOTION_BYTES ? "size" : { filename, category, file };
  // The limit is the .vrma's: Unity humanoid clips measured 15 to 90 times the .vrma they make, a
  // 24 s clip's 49 MiB of YAML making 0.6 MiB.
  try {
    const converted = unityAnimToVrma(await file.text()).vrma;
    if (converted.byteLength > MAX_MOTION_BYTES) return "size";
    return {
      filename,
      category,
      file: new Blob([converted.slice()], { type: "model/gltf-binary" }),
    };
  } catch {
    return "convert";
  }
}
