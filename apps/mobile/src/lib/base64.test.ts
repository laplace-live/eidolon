import { expect, test } from "vitest";
import { base64Of } from "./base64";

test("encodes as Node does, at every tail length and across the piece boundary", () => {
  for (const length of [0, 1, 2, 3, 4, 5, 255, 0x8000 * 3 - 1, 0x8000 * 3, 0x8000 * 3 + 2]) {
    const bytes = Uint8Array.from({ length }, (_, index) => (index * 31 + 7) & 0xff);
    expect(base64Of(bytes)).toBe(Buffer.from(bytes).toString("base64"));
  }
});
