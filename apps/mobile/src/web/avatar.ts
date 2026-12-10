// What the web app's files take from the SDK's avatar entry, without the entry itself: its stage
// draws in a worker through WebGL, which React Native can't run.
export type { AvatarMotion } from "../../../../packages/sdk/src/avatar/model.ts";
export {
  type MotionCategory,
  REACTIONS,
  STANCES,
} from "../../../../packages/sdk/src/avatar/pools.ts";
