import { describe, expect, test } from "vitest";
import { scriptHead, scriptKey } from "../src/codemode/script.ts";

describe("a script's question", () => {
  test("its head is the code's first 4,000 characters, halved until its JSON fits 8 KiB", () => {
    const short = 'console.log(await tools.ls({ path: "." }));\n';
    expect(scriptHead(short)).toEqual({ head: short, chars: short.length, lines: 1 });
    const long = `${"x".repeat(5000)}\nreturn 1;`;
    expect(scriptHead(long)).toEqual({ head: "x".repeat(4000), chars: 5010, lines: 2 });
    // JSON escapes a control character in six bytes, and UTF-8 takes three for 文.
    const wide = [
      ["\u0001".repeat(5000), 1000],
      ["文".repeat(5000), 2000],
    ] as const;
    for (const [code, kept] of wide) {
      const { head, chars } = scriptHead(code);
      expect([head.length, chars]).toEqual([kept, 5000]);
      expect(Buffer.byteLength(JSON.stringify(head))).toBeLessThanOrEqual(8 * 1024);
    }
  });

  test("its key is the code's SHA-256, its first 32 hex digits, so the same code has the same key", () => {
    expect(scriptKey("return 1;")).toBe("f58b7c3af621b52a2bb7dc67d4491f9a");
    expect(scriptKey("return 2;")).not.toBe(scriptKey("return 1;"));
  });
});
