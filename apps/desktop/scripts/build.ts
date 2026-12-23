// `pnpm build:desktop`: stages the backend for this machine's target in apps/desktop/.stage, then
// builds main, the preload and the shell pages into apps/desktop/dist.
import { build } from "vite";
import { buildMacNotify } from "./build-mac-notify.ts";
import { buildSkydiveHands } from "./build-skydive-hands.ts";
import { describeStage, hostTarget, stageBackend } from "./stage-backend.ts";
import { mainBundle, preloadBundle, shellPages } from "./vite-common.ts";

// clang needs nothing of the stage, and on CI's runners takes about as long.
const parts = [stageBackend(hostTarget()), buildMacNotify(), buildSkydiveHands()] as const;
// One that fails waits for the rest, whose npm and clang would go on writing after this process.
await Promise.allSettled(parts);
const [stage, ...natives] = await Promise.all(parts);
console.log(describeStage(stage));
for (const config of [mainBundle(), preloadBundle(), shellPages()]) await build(config);
for (const native of natives) {
  if (native !== null) console.log(`built ${native}`);
}
console.log("apps/desktop/dist built");
