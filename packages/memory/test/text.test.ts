import { createHash } from "node:crypto";
import { pyJsonDumps, pyJsonLoads } from "@eidolon/config";
import { describe, expect, test } from "vitest";
import { ADDITIVE_EXTRACTION_PROMPT, AGENT_CONTEXT_SUFFIX } from "../src/extraction-prompt.ts";
import { generateAdditiveExtractionPrompt, type StoredMessage } from "../src/prompts.ts";
import { buildSessionScope, scopeFilters } from "../src/scope.ts";
import { extractJson, parseExtraction, parseMessages, removeCodeBlocks } from "../src/text.ts";
import fixtures from "./fixtures/text.json";
import { captureLogs } from "./support.ts";

function sha256(text: string): string {
  return createHash("sha256").update(text, "utf8").digest("hex");
}

describe("extraction prompts", () => {
  test("system prompts are mem0's bytes", () => {
    expect(sha256(ADDITIVE_EXTRACTION_PROMPT)).toBe(
      "ad19187a37813ef77ee156e714c0650e6ec749e0264bdc07d499bc9b24115155",
    );
    expect(sha256(AGENT_CONTEXT_SUFFIX)).toBe(
      "04d709c8ef32bb65ea74c5a91ca99d283d76bea2ee1b25059cb94956c96230ad",
    );
    expect(Buffer.byteLength(ADDITIVE_EXTRACTION_PROMPT)).toBe(33831);
  });

  const row = (role: unknown, content: unknown): StoredMessage => ({
    role,
    content,
    name: null,
    created_at: "x",
  });

  test("golden user prompt with history and existing memories", () => {
    const prompt = generateAdditiveExtractionPrompt({
      existingMemories: [
        { id: "0", text: '用户喜欢"猫"' },
        { id: "1", text: "User likes tea" },
      ],
      newMessages: "user: 我养了一只猫\nassistant: 好可爱\n",
      lastKMessages: [row("user", "早上好")],
      currentDate: "2026-11-03",
    });
    expect(prompt).toBe(fixtures.prompt_golden);
  });

  test("history truncates by code point and skips empty rows; memories serialize as json.dumps", () => {
    const prompt = generateAdditiveExtractionPrompt({
      existingMemories: [
        { id: "0", text: "a\nb \t\\\x01é😀" },
        { id: "1", text: null },
        { id: "2", text: 5 },
      ],
      newMessages: "user: x\n",
      lastKMessages: [
        row("user", "猫".repeat(301)),
        row("assistant", "😀".repeat(301)),
        row("user", "猫".repeat(300)),
        row("", "skip"),
        row("user", ""),
        row("user", null),
      ],
      currentDate: "2026-11-03",
    });
    expect(prompt).toBe(fixtures.prompt_truncation);
  });
});

describe("text helpers", () => {
  test("parse_messages keeps system/user/assistant lines with content", () => {
    const messages = [
      { role: "user", content: "你好" },
      { role: "assistant", content: "嗨\n你好" },
      { role: "tool", content: "x" },
      { role: "assistant", tool_calls: [{ id: "1" }] },
      { role: "system", content: "sys" },
    ];
    expect(parseMessages(messages)).toBe(fixtures.parse_messages);
  });

  for (const [input, expected] of fixtures.remove_code_blocks as [unknown, string][]) {
    test(`remove_code_blocks ${JSON.stringify(input)}`, () => {
      expect(removeCodeBlocks(input)).toBe(expected);
    });
  }

  test("remove_code_blocks raises as str.join does on a non-string text part", () => {
    expect(() => removeCodeBlocks([{ text: null }])).toThrow(
      "sequence item 0: expected str instance, NoneType found",
    );
  });

  for (const [input, expected] of fixtures.extract_json as [string, string][]) {
    test(`extract_json ${JSON.stringify(input)}`, () => {
      expect(extractJson(input)).toBe(expected);
    });
  }
});

describe("json.loads(strict=False)", () => {
  for (const [input, ok, expected] of fixtures.json_loads as [string, boolean, string][]) {
    test(JSON.stringify(input), () => {
      if (!ok) {
        expect(() => pyJsonLoads(input)).toThrow(expected);
        return;
      }
      const value = pyJsonLoads(input);
      // JS has one number type, so 1500.0 and 10**22 can't round-trip Python's spelling.
      if (input.includes("1.5e3")) expect(value).toEqual({ a: 1500, b: 0, c: 1e22 });
      else expect(pyJsonDumps(value, { ensureAscii: true })).toBe(expected);
    });
  }

  test("a __proto__ key stays an own property", () => {
    const value = pyJsonLoads('{"__proto__": {"text": "x"}}') as Record<string, unknown>;
    expect(Object.keys(value)).toEqual(["__proto__"]);
    expect(Object.getPrototypeOf(value)).toBe(Object.prototype);
  });
});

describe("parseExtraction", () => {
  test("a top-level array is logged and yields []", () => {
    const logs = captureLogs();
    expect(parseExtraction("[1]")).toEqual([]);
    logs.stop();
    expect(logs.at("ERROR")).toEqual([
      ["ERROR", "Error parsing extraction response: 'list' object has no attribute 'get'"],
    ]);
  });

  test("a missing or null memory key is passed through for the caller to judge", () => {
    expect(parseExtraction('{"facts": ["x"]}')).toEqual([]);
    expect(parseExtraction('{"memory": null}')).toBeNull();
  });
});

describe("scope", () => {
  for (const [value, ok, expected] of fixtures.validate_entity_id as [string, boolean, string][]) {
    test(`validate ${JSON.stringify(value)}`, () => {
      if (ok) expect(scopeFilters({ userId: value })).toEqual({ user_id: expected });
      else expect(() => scopeFilters({ userId: value })).toThrow(expected);
    });
  }

  test("null ids are absent and keys keep mem0's order", () => {
    expect(scopeFilters({ userId: null })).toEqual({});
    expect(Object.keys(scopeFilters({ runId: "r", agentId: "a", userId: "u" }))).toEqual([
      "user_id",
      "agent_id",
      "run_id",
    ]);
  });

  for (const [filters, expected] of fixtures.session_scope as [Record<string, string>, string][]) {
    test(`session scope ${JSON.stringify(filters)}`, () => {
      expect(buildSessionScope(filters)).toBe(expected);
    });
  }
});
