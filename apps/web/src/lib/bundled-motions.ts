// The bundled motions' files, which the build fingerprints. The phone app bundles its own copies in
// this module's place (apps/mobile/src/web/bundled-motions.ts); NOTICE credits them.
import chatvrmIdle from "@/assets/motions/chatvrm-idle.vrma?url";
import staystillIdle06 from "@/assets/motions/staystill-idle-06.vrma?url";
import staystillIdle21 from "@/assets/motions/staystill-idle-21.vrma?url";
import type { BuiltInMotion } from "./api";

const URLS: Readonly<Record<BuiltInMotion, string>> = {
  "chatvrm-idle": chatvrmIdle,
  "staystill-idle-21": staystillIdle21,
  "staystill-idle-06": staystillIdle06,
};

export async function bundledMotionFile(
  id: BuiltInMotion,
  signal?: AbortSignal,
): Promise<ArrayBuffer> {
  const response = await fetch(URLS[id], { signal });
  if (!response.ok) throw new Error(`Motion ${id} answered ${response.status}`);
  return response.arrayBuffer();
}
