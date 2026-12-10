// The web app's lib/bundled-motions.ts as this app has it: the same files, which `pnpm build:stage`
// copies into this app's assets.
import { Asset } from "expo-asset";
import { File } from "expo-file-system";
import type { BuiltInMotion } from "./api";

const FILES: Readonly<Record<BuiltInMotion, number>> = {
  "chatvrm-idle": require("../../assets/motions/chatvrm-idle.vrma"),
  "staystill-idle-21": require("../../assets/motions/staystill-idle-21.vrma"),
  "staystill-idle-06": require("../../assets/motions/staystill-idle-06.vrma"),
};

export async function bundledMotionFile(
  id: BuiltInMotion,
  _signal?: AbortSignal,
): Promise<ArrayBuffer> {
  const asset = await Asset.fromModule(FILES[id]).downloadAsync();
  return await new File(asset.localUri ?? asset.uri).arrayBuffer();
}
