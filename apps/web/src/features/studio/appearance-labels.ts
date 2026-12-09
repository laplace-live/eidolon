// Appearance's words by code: her moods, her gestures, what her motions play for, the bundled
// motions, the kinds of model she can have, why a model didn't show, and why a name can't be saved.
import type {
  AvatarErrorCode,
  Gesture,
  MoodTag,
  MotionCategory,
  Reaction,
  Stance,
} from "@laplace.live/eidolon-sdk/avatar";
import type { MessageDescriptor } from "@lingui/core";
import { msg, ph } from "@lingui/core/macro";
import type { BuiltInMotion, CharacterModelKind } from "@/lib/api";
import { MAX_NAME, type NameProblem } from "./model-draft";

export const MOOD_LABELS: Readonly<Record<MoodTag, MessageDescriptor>> = {
  happy: msg({ message: "Happy", context: "mood" }),
  gentle: msg({ message: "Gentle", context: "mood" }),
  lazy: msg({ message: "Lazy", context: "mood" }),
  pout: msg({ message: "Pouting", context: "mood" }),
  wry: msg({ message: "Wry", context: "mood" }),
  shy: msg({ message: "Shy", context: "mood" }),
  sad: msg({ message: "Sad", context: "mood" }),
  angry: msg({ message: "Angry", context: "mood" }),
  surprised: msg({ message: "Surprised", context: "mood" }),
  thinking: msg({ message: "Thinking", context: "mood" }),
  gloom: msg({ message: "Gloomy", context: "mood" }),
};

export const GESTURE_LABELS: Readonly<Record<Gesture, MessageDescriptor>> = {
  idle: msg({ message: "Idle", context: "gesture" }),
  talk: msg({ message: "Talking", context: "gesture" }),
  nod: msg({ message: "Nod", context: "gesture" }),
  shake: msg({ message: "Head Shake", context: "gesture" }),
};

/** The stances and reactions her motions play for, each with when. */
export const MOTION_LABELS: Readonly<
  Record<Stance | Reaction, { readonly name: MessageDescriptor; readonly when: MessageDescriptor }>
> = {
  drag: { name: msg({ message: "Dragged", context: "motion" }), when: msg`While you drag her.` },
  doze: { name: msg({ message: "Dozing", context: "motion" }), when: msg`After a while alone.` },
  sit: {
    name: msg({ message: "Sitting", context: "motion" }),
    when: msg`Put down below the screen's bottom edge, to sit on it.`,
  },
  peek: {
    name: msg({ message: "Peeking", context: "motion" }),
    when: msg`Put down partly past the screen's side.`,
  },
  appear: {
    name: msg({ message: "Appearing", context: "motion" }),
    when: msg`When she shows up on the desktop.`,
  },
  land: { name: msg({ message: "Landing", context: "motion" }), when: msg`When you put her down.` },
  wake: { name: msg({ message: "Waking Up", context: "motion" }), when: msg`When you wake her.` },
  "tap-head": {
    name: msg({ message: "Head Tapped", context: "motion" }),
    when: msg`When you tap her head; else she nods.`,
  },
  "pat-head": {
    name: msg({ message: "Head Patted", context: "motion" }),
    when: msg`When you stroke her head; else she nods.`,
  },
  "tap-chest": {
    name: msg({ message: "Chest Tapped", context: "motion" }),
    when: msg`When you tap her chest.`,
  },
  "tap-hips": {
    name: msg({ message: "Hips Tapped", context: "motion" }),
    when: msg`When you tap her hips.`,
  },
  "tap-body": {
    name: msg({ message: "Body Tapped", context: "motion" }),
    when: msg`When you tap her anywhere else.`,
  },
  annoyed: {
    name: msg({ message: "Annoyed", context: "motion" }),
    when: msg`After too many taps; else she shakes her head.`,
  },
};

/** A motion category's name: a stance's or a reaction's, a gesture's, or a mood's. */
export function motionCategoryLabel(category: MotionCategory): MessageDescriptor {
  if (Object.hasOwn(MOTION_LABELS, category))
    return MOTION_LABELS[category as Stance | Reaction].name;
  if (Object.hasOwn(GESTURE_LABELS, category)) return GESTURE_LABELS[category as Gesture];
  return MOOD_LABELS[category as MoodTag];
}

export const BUNDLED_MOTION_NAMES: Readonly<Record<BuiltInMotion, MessageDescriptor>> = {
  "chatvrm-idle": msg`Relaxed`,
  "staystill-idle-21": msg`Standing Still`,
  "staystill-idle-06": msg`At Ease`,
};

export const MODEL_KIND_LABELS: Readonly<Record<CharacterModelKind, MessageDescriptor>> = {
  psd2live: msg`2D Model · PSD2Live`,
  vrm: msg`3D Model · VRM`,
};

/** Why the preview couldn't show her model, by the SDK's error code. */
export const STAGE_ERRORS: Readonly<Record<AvatarErrorCode, MessageDescriptor>> = {
  runtime: msg`Her model's runtime didn't start in this browser.`,
  rig: msg`Eidolon couldn't read this model's file.`,
  webgl: msg`This browser can't draw her model: it needs WebGL.`,
  lost: msg`The browser stopped drawing her model to free up its graphics.`,
  trap: msg`Her model's runtime stopped while drawing her.`,
};

/** Why the server wouldn't take a model's or an outfit's name. */
export const NAME_PROBLEMS: Readonly<Record<NameProblem, MessageDescriptor>> = {
  empty: msg`Give it a name.`,
  long: msg`A name can be up to ${ph({ max: MAX_NAME })} characters.`,
  invalid: msg`A name is one line.`,
};
