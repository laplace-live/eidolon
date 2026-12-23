import { expect, test } from "vitest";
import { toolState } from "./labels";

test("a tool with no words of its own reads as any tool", () => {
  expect(toolState("take_selfie").message).toBe("Taking a selfie…");
  expect(toolState("web_fetch").message).toBe("Using a tool…");
});
