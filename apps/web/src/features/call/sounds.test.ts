import { expect, test, vi } from "vitest";
import { linguiMacro } from "@/test/lingui-macro";
import { CALL_SOUNDS, MAX_CALL_SOUND_BYTES } from "../../../../bot/src/local/api.ts";

vi.doMock("@lingui/core/macro", linguiMacro);
const sounds = await import("./sounds");

test("the app bundles a file for every sound the server names, in its order, the default first", () => {
  expect(Object.keys(sounds.BUNDLED_SOUNDS)).toEqual([...CALL_SOUNDS]);
  expect(sounds.DEFAULT_CALL_SOUND).toBe(CALL_SOUNDS[0]);
  for (const [id, sound] of Object.entries(sounds.BUNDLED_SOUNDS)) {
    expect([id, sound.url]).toEqual([id, expect.stringMatching(new RegExp(`/${id}\\.mp3$`))]);
  }
});

test("an upload the page refuses for its size is one the server would", () => {
  expect(sounds.MAX_CALL_SOUND_BYTES).toBe(MAX_CALL_SOUND_BYTES);
});
