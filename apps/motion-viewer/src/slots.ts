// What a clip is for, in the order the page lists them: her motion categories, which a pick exports
// straight into, then the library's own buckets for clips no category takes. Runs in Node and the page.
import { MOTION_CATEGORIES } from "@laplace.live/eidolon-sdk/avatar";

const BUCKETS = [
  "fidget",
  "react",
  "dance",
  "walk",
  "other",
  "choreo",
  "animal",
  "skip",
  "dance-noisy",
  "exclude",
] as const;

export const SLOTS = [...MOTION_CATEGORIES, ...BUCKETS] as const;
export type Slot = (typeof SLOTS)[number];

export const SLOT_LABEL: Readonly<Record<Slot, string>> = {
  idle: "Idle",
  talk: "Talking",
  drag: "Dragged",
  doze: "Dozing",
  sit: "Sitting on an edge",
  peek: "Peeking in",
  appear: "Appearing",
  land: "Landing",
  wake: "Waking up",
  "tap-head": "Head tapped",
  "pat-head": "Head patted",
  "tap-chest": "Chest tapped",
  "tap-hips": "Hips tapped",
  "tap-body": "Body tapped",
  annoyed: "Annoyed",
  nod: "Nod",
  shake: "Head shake",
  happy: "Happy",
  gentle: "Gentle",
  lazy: "Lazy",
  pout: "Pout",
  wry: "Wry",
  shy: "Shy",
  sad: "Sad",
  angry: "Angry",
  surprised: "Surprised",
  thinking: "Thinking",
  gloom: "Gloom",
  fidget: "Idle action",
  react: "Reaction",
  dance: "Dance",
  walk: "Walk",
  other: "Other",
  choreo: "Set choreography",
  animal: "Animal acting",
  skip: "Skipped",
  "dance-noisy": "Dance (noisy)",
  exclude: "Calibration and junk",
};

export function slotLabel(slot: string): string {
  return (SLOT_LABEL as Readonly<Record<string, string>>)[slot] ?? slot;
}
