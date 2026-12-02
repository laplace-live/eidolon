// What a clip is for, in the order the page lists them. Runs in Node and the page.
export const SLOTS = [
  "idle",
  "fidget",
  "greet",
  "react",
  "talk",
  "sit",
  "lie",
  "dance",
  "walk",
  "other",
  "choreo",
  "animal",
  "skip",
  "dance-noisy",
  "exclude",
] as const;
export type Slot = (typeof SLOTS)[number];

export const SLOT_LABEL: Readonly<Record<Slot, string>> = {
  idle: "Idle",
  fidget: "Idle action",
  greet: "Greeting",
  react: "Reaction",
  talk: "Talking",
  sit: "Sitting",
  lie: "Lying down",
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
