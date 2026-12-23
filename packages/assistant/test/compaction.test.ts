import { expect, test } from "vitest";
import { COMPACTION_INSTRUCTIONS } from "../src/compaction.ts";

test("the instructions name the tag the engine gives an earlier summary in", () => {
  expect(COMPACTION_INSTRUCTIONS).toContain("<previous-summary>");
});
