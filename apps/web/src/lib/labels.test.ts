import { afterEach, expect, test, vi } from "vitest";
import { desktopApp } from "@/test/desktop";
import { ERROR_CODES } from "../../../bot/src/local/api.ts";
import { ApiError, CLIENT_ERROR_CODES } from "./api";
import { errorMessage } from "./labels";

afterEach(() => {
  vi.unstubAllGlobals();
});

const message = (error: unknown) => errorMessage(error).message;

test("an error says its code's sentence, and anything else a general one", () => {
  expect(message(new ApiError(409, "call-active", "a call is live"))).toBe(
    "A call is in progress. Hang up first.",
  );
  expect(message(new TypeError("x"))).toBe("Something went wrong.");
});

test("in the desktop app, no error sends you to the terminal, which it doesn't have", () => {
  const terminal = () =>
    [...ERROR_CODES, ...CLIENT_ERROR_CODES].filter((code) =>
      /the terminal/i.test(message(new ApiError(500, code, "")) ?? ""),
    );
  const internal = () => message(new ApiError(500, "internal", ""));
  expect(terminal()).toContain("internal");
  vi.stubGlobal("eidolonDesktop", desktopApp());
  expect(terminal()).toEqual([]);
  expect(internal()).toContain("Show Logs in the Help menu");
  vi.stubGlobal("eidolonDesktop", desktopApp({ platform: "win32" }));
  expect(internal()).toContain("Show Logs in the tray icon's menu");
});
