// Copyright (c) 2025 Mario Zechner
// SPDX-License-Identifier: MIT
//
// Ported from pi-mono packages/coding-agent/test/path-utils.test.ts@ac78a60
//
// resolveReadPath is pi's resolveReadPathAsync here, so its cases await it.
import { readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  expandPath,
  isNetworkPath,
  normalizeWindowsShellPath,
  resolveReadPath,
  resolveToCwd,
} from "../src/tools/path.ts";
import { removeTempFolders, tempFolder } from "./tool-folder.ts";

describe("path-utils", () => {
  describe("expandPath", () => {
    it("should expand ~ to home directory", () => {
      const result = expandPath("~");
      expect(result).not.toContain("~");
    });

    it("should expand ~/path to home directory", () => {
      const result = expandPath("~/Documents/file.txt");
      expect(result).not.toContain("~/");
    });

    it("should keep tilde-prefixed filenames literal", () => {
      expect(expandPath("~draft.md")).toBe("~draft.md");
      expect(expandPath("@~draft.md")).toBe("~draft.md");
    });

    it("should normalize Unicode spaces", () => {
      // Non-breaking space (U+00A0) should become regular space
      const withNBSP = "file\u00A0name.txt";
      const result = expandPath(withNBSP);
      expect(result).toBe("file name.txt");
    });
  });

  describe("resolveToCwd", () => {
    it("should resolve absolute paths as-is", () => {
      const absolutePath = resolve(tmpdir(), "absolute", "path", "file.txt");
      const result = resolveToCwd(absolutePath, resolve(tmpdir(), "some", "cwd"));
      expect(result).toBe(absolutePath);
    });

    it("should resolve relative paths against cwd", () => {
      const result = resolveToCwd("relative/file.txt", "/some/cwd");
      expect(result).toBe(resolve("/some/cwd", "relative/file.txt"));
    });
  });

  describe("resolveReadPath", () => {
    let tempDir: string;

    beforeEach(async () => {
      tempDir = await tempFolder();
    });

    afterEach(removeTempFolders);

    it("should resolve existing file path", async () => {
      const fileName = "test-file.txt";
      writeFileSync(join(tempDir, fileName), "content");

      const result = await resolveReadPath(fileName, tempDir);
      expect(result).toBe(join(tempDir, fileName));
    });

    it("should handle NFC vs NFD Unicode normalization (macOS filenames with accents)", async () => {
      // macOS stores filenames in NFD (decomposed) form:
      //   é = e + combining acute accent (U+0301)
      // Users typically type in NFC (composed) form:
      //   é = single character (U+00E9)
      //
      // Note: macOS APFS normalizes Unicode automatically, so both paths work.
      // This test verifies the NFD variant fallback works on systems that don't.

      // NFD: e (U+0065) + combining acute accent (U+0301)
      const nfdFileName = "file\u0065\u0301.txt";
      // NFC: é as single character (U+00E9)
      const nfcFileName = "file\u00e9.txt";

      // Create file with NFD name
      writeFileSync(join(tempDir, nfdFileName), "content");

      // User provides NFC path - should find the file (via filesystem normalization or our fallback)
      const result = await resolveReadPath(nfcFileName, tempDir);
      expect(readFileSync(result, "utf8")).toBe("content");
    });

    it("should handle curly quotes vs straight quotes (macOS filenames)", async () => {
      // macOS uses curly apostrophe (U+2019) in screenshot filenames:
      //   Capture d'écran (U+2019)
      // Users typically type straight apostrophe (U+0027):
      //   Capture d'ecran (U+0027)

      const curlyQuoteName = "Capture d\u2019cran.txt"; // U+2019 right single quotation mark
      const straightQuoteName = "Capture d'cran.txt"; // U+0027 apostrophe

      // Create file with curly quote name (simulating macOS behavior)
      writeFileSync(join(tempDir, curlyQuoteName), "content");

      // User provides straight quote path - should find the curly quote file
      const result = await resolveReadPath(straightQuoteName, tempDir);
      expect(result).toBe(join(tempDir, curlyQuoteName));
    });

    it("should handle combined NFC + curly quote (French macOS screenshots)", async () => {
      // Full macOS screenshot filename: "Capture d'écran" with NFD é, or NFC, and curly quote
      writeFileSync(join(tempDir, "Capture d\u2019e\u0301cran.txt"), "NFD");
      writeFileSync(join(tempDir, "Capture d\u2019\u00e9cran 2.txt"), "NFC");

      // User provides NFC and a straight quote
      const read = async (name: string) =>
        readFileSync(await resolveReadPath(name, tempDir), "utf8");
      expect(await read("Capture d'\u00e9cran.txt")).toBe("NFD");
      expect(await read("Capture d'\u00e9cran 2.txt")).toBe("NFC");
    });

    it("should handle macOS screenshot AM/PM with narrow no-break space, lowercase too", async () => {
      // Some locales like en_AU use lowercase am/pm in screenshot names
      for (const meridiem of ["AM", "pm"]) {
        // macOS uses narrow no-break space (U+202F) before AM/PM in screenshot names
        const macosName = `Screenshot 2024-01-01 at 10.00.00\u202F${meridiem}.png`;
        writeFileSync(join(tempDir, macosName), "content");

        const userName = `Screenshot 2024-01-01 at 10.00.00 ${meridiem}.png`;
        expect(await resolveReadPath(userName, tempDir)).toBe(join(tempDir, macosName));
      }
    });
  });
});

describe("normalizeWindowsShellPath", () => {
  it("makes Git Bash's, Cygwin's and WSL's drive paths Windows', as pi does, and leaves the rest", () => {
    expect(normalizeWindowsShellPath("/c/Users/t/notes.md")).toBe("C:\\Users\\t\\notes.md");
    expect(normalizeWindowsShellPath("/mnt/d/work")).toBe("D:\\work");
    expect(normalizeWindowsShellPath("/cygdrive/c")).toBe("C:\\");
    for (const kept of ["/usr/bin", "//server/share", "C:\\x", "c/x", "/c\\x", "/cd/x"]) {
      expect(normalizeWindowsShellPath(kept)).toBe(kept);
    }
  });
});

it("a path goes over the network on Windows when it names a host, and nowhere else", () => {
  for (const path of ["\\\\host\\share\\x", "//host/share/x", "\\\\?\\UNC\\host\\share"]) {
    expect(isNetworkPath(path, "win32")).toBe(true);
    expect(isNetworkPath(path, "darwin")).toBe(false);
  }
  expect(isNetworkPath("C:\\Users\\t", "win32")).toBe(false);
});
