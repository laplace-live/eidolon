import { expect, test } from "vitest";
import { scriptHead } from "../src/codemode/script.ts";

test("a script's question shows the code's first 4,000 characters and its whole size", () => {
  const short = 'console.log(await tools.ls({ path: "." }));\n';
  expect(scriptHead(short)).toEqual({ head: short, chars: short.length, lines: 1 });
  const long = `${"x".repeat(5000)}\nreturn 1;`;
  expect(scriptHead(long)).toEqual({ head: "x".repeat(4000), chars: 5010, lines: 2 });
});
