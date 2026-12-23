import { createElement } from "react";
import { expect, test } from "vitest";
import { markup } from "@/test/app";
import { EMPTY_TRANSCRIPT, reduceTranscript } from "./transcript";
import { Markdown, TranscriptLog } from "./transcript-view";

test("a call's target spells out its hidden characters, as its card does", () => {
  const calls = [{ id: "c1", name: "bash", arguments: { command: "cat notes\u202Etxt.exe" } }];
  const { rows } = reduceTranscript(EMPTY_TRANSCRIPT, [
    { seq: 1, at: 0, type: "assistant", text: "", calls, finishReason: "tool_calls" },
  ]);
  const log = markup(createElement(TranscriptLog, { rows, running: true, loading: false }));
  expect(log).toContain("\\u{202E}");
  expect(log).not.toContain("\u202E");
});

test("a report's headings are headings, at their level", () => {
  const report = markup(createElement(Markdown, { text: "# Done\n\n### Files\nok" }));
  expect(report).toMatch(/<h1[^>]*>(<[^>]+>)*Done/);
  expect(report).toMatch(/<h3[^>]*>(<[^>]+>)*Files/);
});
