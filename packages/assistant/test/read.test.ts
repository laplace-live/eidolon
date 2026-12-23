// Copyright (c) 2025 Mario Zechner
// SPDX-License-Identifier: MIT
//
// Ported from pi-mono packages/coding-agent/test/tools.test.ts@ac78a60
//
// pi's read cases in a task's folder, where an image is a note rather than an attachment and a
// failure a result rather than a rejection; then the task's own: refusals, files and arguments.
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { TaskToolResult } from "@eidolon/engine";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createReadTool } from "../src/tools/read.ts";
import type { AssistantTool } from "../src/types.ts";
import { folderGuard, removeTempFolders, tempFolder, toolContext } from "./tool-folder.ts";

const PNG_1X1 =
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR4nGNgYGD4DwABBAEAX+XDSwAAAABJRU5ErkJggg==";

function createTinyBmp1x1Red24bpp(): Buffer {
  const buffer = Buffer.alloc(58);
  buffer.write("BM", 0, "ascii");
  buffer.writeUInt32LE(buffer.length, 2);
  buffer.writeUInt32LE(54, 10);
  buffer.writeUInt32LE(40, 14);
  buffer.writeInt32LE(1, 18);
  buffer.writeInt32LE(1, 22);
  buffer.writeUInt16LE(1, 26);
  buffer.writeUInt16LE(24, 28);
  buffer.writeUInt32LE(0, 30);
  buffer.writeUInt32LE(4, 34);
  buffer[56] = 0xff;
  return buffer;
}

let testDir: string;
let readTool: AssistantTool;

function read(args: Record<string, unknown>, signal?: AbortSignal): Promise<TaskToolResult> {
  return readTool.execute(args, toolContext(signal));
}

beforeEach(async () => {
  testDir = await tempFolder();
  readTool = createReadTool(folderGuard(testDir));
});

afterEach(removeTempFolders);

describe("read tool", () => {
  it("should read file contents that fit within limits", async () => {
    const testFile = join(testDir, "test.txt");
    const content = "Hello, world!\nLine 2\nLine 3";
    writeFileSync(testFile, content);

    const result = await read({ path: testFile });

    expect(result.content).toBe(content);
    // No truncation message since file fits within limits
    expect(result.content).not.toContain("Use offset=");
    expect(result.details).toBeUndefined();
    expect(result.isError).toBeUndefined();
  });

  it("should handle non-existent files", async () => {
    const result = await read({ path: join(testDir, "nonexistent.txt") });

    expect(result.isError).toBe(true);
    expect(result.content).toMatch(/ENOENT|not found/i);
    expect(result.files).toBeUndefined();
  });

  it("should show error when offset is beyond file length", async () => {
    const testFile = join(testDir, "short.txt");
    writeFileSync(testFile, "Line 1\nLine 2\nLine 3");

    const result = await read({ path: testFile, offset: 100 });

    expect(result.isError).toBe(true);
    expect(result.content).toMatch(/Offset 100 is beyond end of file \(3 lines total\)/);
  });

  it("should detect image MIME type from file magic (not extension)", async () => {
    const testFile = join(testDir, "image.txt");
    writeFileSync(testFile, Buffer.from(PNG_1X1, "base64"));

    const result = await read({ path: testFile });

    expect(result.isError).toBeUndefined();
    expect(result.content).toBe(
      `${testFile} is an image (image/png) of 70B. read shows text only, so its contents aren't shown.`,
    );
  });

  it("should note BMP files as images", async () => {
    const testFile = join(testDir, "image.bmp");
    writeFileSync(testFile, createTinyBmp1x1Red24bpp());

    const result = await read({ path: testFile });

    expect(result.content).toContain("is an image (image/bmp) of 58B.");
  });

  it("should treat files with image extension but non-image content as text", async () => {
    const testFile = join(testDir, "not-an-image.png");
    writeFileSync(testFile, "definitely not a png");

    const result = await read({ path: testFile });

    expect(result.content).toBe("definitely not a png");
  });
});

describe("read tool in a task", () => {
  it("refuses a path the guard denies", async () => {
    const keys = join(testDir, "keys");
    mkdirSync(keys);
    writeFileSync(join(keys, "id"), "private\n");
    readTool = createReadTool(folderGuard(testDir, [keys]));

    expect(await read({ path: "keys/id" })).toEqual({
      content: `No task may read ${join(keys, "id")}, whatever access it is given.`,
      isError: true,
    });
  });

  it("notes a binary file instead of showing its bytes", async () => {
    writeFileSync(join(testDir, "data.bin"), Buffer.from([0x50, 0x4b, 0x03, 0x04, 0x00, 0x14]));

    const result = await read({ path: "data.bin" });

    expect(result).toEqual({
      content:
        "data.bin is a binary file of 6B. read shows text only, so its contents aren't shown.",
      files: { read: [join(testDir, "data.bin")] },
    });
  });

  it("reads UTF-16 by its byte order mark, and text that isn't UTF-8 as GB18030, saying so", async () => {
    const utf16 = Buffer.from("\u{feff}name\tscore\n小红\t200", "utf16le");
    writeFileSync(join(testDir, "export.txt"), utf16);
    // 你好，世界 as GBK, as a Chinese Windows saves text.
    const gbk = Buffer.from([0xc4, 0xe3, 0xba, 0xc3, 0xa3, 0xac, 0xca, 0xc0, 0xbd, 0xe7]);
    writeFileSync(join(testDir, "notes.txt"), gbk);

    expect(await read({ path: "export.txt" })).toEqual({
      content: "name\tscore\n小红\t200\n\n[export.txt is UTF-16LE text.]",
      files: { read: [join(testDir, "export.txt")] },
    });
    expect(await read({ path: "notes.txt" })).toEqual({
      content: "你好，世界\n\n[notes.txt isn't UTF-8: this is it read as GB18030.]",
      files: { read: [join(testDir, "notes.txt")] },
    });
  });

  it("reads UTF-8 with a stray byte, or Latin-1, as UTF-8 with a replacement character", async () => {
    // A Windows-1252 apostrophe pasted into UTF-8 notes, and a Windows-1252 CSV.
    const notes = ["# 直播笔记\n今天的歌单：晴天、稻香\nIt", "s done\n明天直播唱歌\n"];
    writeFileSync(
      join(testDir, "notes.md"),
      Buffer.concat([
        Buffer.from(notes[0] as string),
        Buffer.from([0x92]),
        Buffer.from(notes[1] as string),
      ]),
    );
    writeFileSync(
      join(testDir, "kunden.csv"),
      Buffer.from("Name;Stadt\nM\xfcller;M\xfcnchen\n", "latin1"),
    );

    expect((await read({ path: "notes.md" })).content).toBe(notes.join("\ufffd"));
    expect((await read({ path: "kunden.csv" })).content).toBe(
      "Name;Stadt\nM\ufffdller;M\ufffdnchen\n",
    );
  });

  it("points a directory at ls", async () => {
    mkdirSync(join(testDir, "src"));

    expect(await read({ path: "src" })).toEqual({
      content: "src is a directory. Use ls to list it.",
      isError: true,
    });
  });

  it("reads an empty file as nothing", async () => {
    writeFileSync(join(testDir, "empty.txt"), "");

    expect((await read({ path: "empty.txt" })).content).toBe("");
  });

  it("shows the head of a first line over the byte limit, and says how to read on", async () => {
    writeFileSync(join(testDir, "wide.txt"), `${"z".repeat(60 * 1024)}\nsecond`);
    // 中 is three bytes: the head stops at the last whole one.
    writeFileSync(join(testDir, "export.json"), "中".repeat(20 * 1024));

    const result = await read({ path: "wide.txt" });

    expect(result.content).toBe(
      `${"z".repeat(50 * 1024)}\n\n[Showing the first 50.0KB of line 1, which is 60.0KB. Use grep to see the text around a match further along it. Use offset=2 to continue.]`,
    );
    expect(await read({ path: "wide.txt", offset: 2 })).toMatchObject({ content: "second" });
    expect((await read({ path: "export.json" })).content).toBe(
      `${"中".repeat(17_066)}\n\n[Showing the first 50.0KB of line 1, which is 60.0KB. Use grep to see the text around a match further along it.]`,
    );
  });

  it("reads on from the offset its note gives", async () => {
    const lines = Array.from({ length: 2500 }, (_, i) => `Line ${i + 1}`);
    writeFileSync(join(testDir, "long.txt"), lines.join("\n"));

    const first = await read({ path: "long.txt" });
    const next = Number(/Use offset=(\d+)/.exec(first.content)?.[1]);
    const rest = await read({ path: "long.txt", offset: next });

    expect(next).toBe(2001);
    expect(rest.content).toBe(lines.slice(2000).join("\n"));
  });

  it("takes an offset and a limit sent as strings", async () => {
    const lines = Array.from({ length: 100 }, (_, i) => `Line ${i + 1}`);
    writeFileSync(join(testDir, "strings.txt"), lines.join("\n"));

    expect(await read({ path: "strings.txt", offset: "41", limit: "20" })).toEqual(
      await read({ path: "strings.txt", offset: 41, limit: 20 }),
    );
  });

  it("rejects arguments it can't use, naming each", async () => {
    const cases: [Record<string, unknown>, string][] = [
      [{}, "  - path: missing"],
      [{ path: 42 }, "  - path: expected string, got integer"],
      [{ path: "" }, "  - path: must not be empty"],
      [{ path: "a.txt", offset: "abc" }, "  - offset: expected integer, got string"],
      [{ path: "a.txt", offset: 2.5 }, "  - offset: expected integer, got number"],
      [{ path: "a.txt", limit: -1 }, "  - limit: must be 0 or more"],
    ];
    for (const [args, problem] of cases) {
      const result = await read(args);
      expect(result.isError).toBe(true);
      expect(result.content).toStartWith(`Validation failed for tool "read":\n${problem}\n`);
      expect(result.content).toEndWith(`Received arguments:\n${JSON.stringify(args, null, 2)}`);
    }
  });

  it("answers an abort before it starts without touching the file", async () => {
    const guard = folderGuard(testDir);
    readTool = createReadTool(guard);
    const controller = new AbortController();
    controller.abort();

    expect(await read({ path: "a.txt" }, controller.signal)).toEqual({
      content: "Operation aborted",
      isError: true,
    });
    expect(guard.resolved).toEqual([]);
  });
});
