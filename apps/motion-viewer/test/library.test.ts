import { describe, expect, test } from "vitest";
import { cmuSlot } from "../src/library.ts";
import { referenceSlot } from "../src/references.ts";

describe("slot guesses", () => {
  test("CMU descriptions sort into slots, set routines and junk apart", () => {
    expect(cmuSlot("Bow")).toBe("appear");
    expect(cmuSlot("shooting bow and arrow")).toBe("skip");
    expect(cmuSlot("Stretch and yawn")).toBe("fidget");
    expect(cmuSlot("laughing")).toBe("react");
    expect(cmuSlot("conversation - explain with hand gestures (2 subjects - subject a)")).toBe(
      "talk",
    );
    expect(cmuSlot("macarena dance")).toBe("choreo");
    expect(cmuSlot("chicken (human subject)")).toBe("animal");
    expect(cmuSlot("playing violin")).toBe("fidget");
    expect(cmuSlot("duck to avoid flying object")).toBe("skip");
    expect(cmuSlot("range of motion")).toBe("exclude");
    expect(cmuSlot("salsa dance")).toBe("dance");
  });

  test("reference clips get a slot from their folders and names", () => {
    expect(referenceSlot("Animations/PET_SITTING/ME_02/suwari1.anim")).toBe("sit");
    expect(referenceSlot("Animations/PET_SLEEPING/PET_SLEEPING.anim")).toBe("doze");
    expect(referenceSlot("Animations/PET_DANCING/PET_DANCING_3.anim")).toBe("dance");
    expect(referenceSlot("Animations/PET_IDLE/PET_IDLE_5.anim")).toBe("idle");
    expect(referenceSlot("Animations/PET_MISC/PET_DRAGGING.anim")).toBe("drag");
    expect(referenceSlot("Animations/PET_HIDING/PET_HIDE_SHOW_LOOP_RIGHT.anim")).toBe("peek");
    expect(referenceSlot("Animations/PET_INTRO/PET_INTRO.anim")).toBe("appear");
    expect(referenceSlot("Animations/PET_MISC/PET_LAUGHING.anim")).toBe("happy");
  });
});
