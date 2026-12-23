// `pnpm build:desktop`: stages the backend for this machine's target in apps/desktop/.stage, then
// builds main, the preload and the shell pages into apps/desktop/dist.
import { build } from "vite";
import { buildMacNotify } from "./build-mac-notify.ts";
import { buildSkydiveHands } from "./build-skydive-hands.ts";
import { describeStage, hostTarget, stageBackend } from "./stage-backend.ts";
import { mainBundle, preloadBundle, shellPages } from "./vite-common.ts";

// clang needs nothing of the stage, and on CI's runners takes about as long.
const [stage, natives] = await Promise.all([
  stageBackend(hostTarget()),
  Promise.all([buildMacNotify(), buildSkydiveHands()]),
]);
console.log(describeStage(stage));
for (const config of [mainBundle(), preloadBundle(), shellPages()]) await build(config);
for (const native of natives) {
  if (native !== null) console.log(`built ${native}`);
}
console.log("apps/desktop/dist built");
