import { describe, expect, test, vi } from "vitest";
import { linguiMacro } from "@/test/lingui-macro";

vi.doMock("@lingui/core/macro", linguiMacro);
const { MCP_HINT_TEXT, PROFILE_LABELS, STATUS_LABELS, visibleCommand } = await import("./labels");

const english = (labels: Readonly<Record<string, { readonly message?: string }>>) =>
  Object.fromEntries(Object.entries(labels).map(([code, label]) => [code, label.message]));

test("each status has its name", () => {
  expect(english(STATUS_LABELS)).toEqual({
    running: "Running",
    waiting: "Waiting for You",
    interrupted: "Interrupted",
    succeeded: "Done",
    failed: "Failed",
    cancelled: "Stopped",
  });
  // Shared with the jobs' "Done", which a context keeps apart.
  expect(STATUS_LABELS.succeeded).toMatchObject({ context: "task status" });
});

test("each kind she gives a task has its name, apart from other words like it", () => {
  expect(english(PROFILE_LABELS)).toEqual({
    quick: "Quick",
    coding: "Coding",
    research: "Research",
  });
  for (const label of Object.values(PROFILE_LABELS)) {
    expect(label).toMatchObject({ context: "task kind" });
  }
});

test("an MCP server's hint is a sentence of its claim", () => {
  expect(english(MCP_HINT_TEXT)).toEqual({
    "read-only": "The server says this tool only reads.",
    destructive: "The server says this tool can change or delete things.",
  });
});

describe("visibleCommand", () => {
  const shown = (command: string) =>
    visibleCommand(command)
      .map((part) => (part.escaped ? `[${part.text}]` : part.text))
      .join("");

  test("spells out bidi controls, zero-width marks, ESC and CR, so what runs is what shows", () => {
    // Trojan Source: U+202E turns the rest of the line around on screen, never in bash.
    expect(shown("echo safe\u202E;rm -rf ~\u202C")).toBe(
      "echo safe[\\u{202E}];rm -rf ~[\\u{202C}]",
    );
    expect(shown("rm -rf /tmp/a\u200Bb")).toBe("rm -rf /tmp/a[\\u{200B}]b");
    expect(shown("rm -rf /tmp/a\u034Fb")).toBe("rm -rf /tmp/a[\\u{034F}]b");
    expect(shown("printf '\u001B[2Kok'")).toBe("printf '[\\u{001B}][2Kok'");
    expect(shown("make\r\n")).toBe("make[\\u{000D}]\n");
  });

  test("leaves CJK, emoji, tabs and newlines as they are", () => {
    const plain = "echo '你好，世界' \u{1F642}\n\tls -la\n";
    expect(visibleCommand(plain)).toEqual([{ at: 0, text: plain, escaped: false }]);
    expect(visibleCommand("")).toEqual([]);
  });

  test("spells out the other invisible characters, each in full", () => {
    const hidden = [
      0x00, 0x07, 0x0b, 0x1f, 0x7f, 0x85, 0x9f, 0xad, 0x34f, 0x61c, 0x200e, 0x200f, 0x2028, 0x2029,
      0x202a, 0x2060, 0x2064, 0x2066, 0x2069, 0xfeff, 0xe0001, 0xe007f,
    ];
    for (const code of hidden) {
      const parts = visibleCommand(`a${String.fromCodePoint(code)}b`);
      expect([code, parts.map((part) => part.escaped)]).toEqual([code, [false, true, false]]);
      expect(parts[1]?.text).toBe(`\\u{${code.toString(16).toUpperCase().padStart(4, "0")}}`);
    }
    // Their neighbours show as they are.
    for (const code of [
      0x20, 0x7e, 0xa0, 0xae, 0x34e, 0x350, 0x200a, 0x2030, 0x2065, 0x206a, 0xe0080,
    ]) {
      expect([code, visibleCommand(`a${String.fromCodePoint(code)}b`).length]).toEqual([code, 1]);
    }
  });

  test("each part's offset is where it starts in the command, an astral escape included", () => {
    expect(visibleCommand("a\u{E0041}b")).toEqual([
      { at: 0, text: "a", escaped: false },
      { at: 1, text: "\\u{E0041}", escaped: true },
      { at: 3, text: "b", escaped: false },
    ]);
    const command = "\u202Eab\u200Bc";
    expect(visibleCommand(command).map((part) => part.at)).toEqual([0, 1, 3, 4]);
    for (const part of visibleCommand(command)) {
      if (!part.escaped) expect(command.slice(part.at, part.at + part.text.length)).toBe(part.text);
    }
  });
});
