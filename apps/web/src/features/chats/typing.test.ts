import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { TYPING_SIGNAL_MS, TypingSignal } from "./typing";

beforeEach(() => {
  vi.useFakeTimers();
});

afterEach(() => {
  vi.useRealTimers();
});

test("signals at the first key, then at most once a second, the last key's at the end of its second", () => {
  const send = vi.fn();
  const typing = new TypingSignal();
  typing.typed("在", send);
  expect(send).toHaveBeenCalledTimes(1);
  for (const draft of ["在吗", "在吗？", "在吗？我"]) {
    vi.advanceTimersByTime(200);
    typing.typed(draft, send);
  }
  expect(send).toHaveBeenCalledTimes(1);
  vi.advanceTimersByTime(TYPING_SIGNAL_MS - 600 - 1);
  expect(send).toHaveBeenCalledTimes(1);
  vi.advanceTimersByTime(1);
  expect(send).toHaveBeenCalledTimes(2);
  // No key since: nothing more goes out.
  vi.advanceTimersByTime(5 * TYPING_SIGNAL_MS);
  expect(send).toHaveBeenCalledTimes(2);
  // A key a while later goes out at once.
  typing.typed("在吗？我来了", send);
  expect(send).toHaveBeenCalledTimes(3);
});

test("sends nothing for an empty draft", () => {
  const send = vi.fn();
  new TypingSignal().typed("   ", send);
  expect(send).not.toHaveBeenCalled();
});

test("drops the signal still due once the line is sent, no answer waits on it, or the composer closes", () => {
  const ends: readonly ((typing: TypingSignal, send: () => void) => void)[] = [
    (typing, send) => typing.typed("", send),
    (typing) => typing.typed("好的呀", undefined),
    (typing) => typing.cancel(),
  ];
  for (const end of ends) {
    const send = vi.fn();
    const typing = new TypingSignal();
    typing.typed("好", send);
    vi.advanceTimersByTime(300);
    typing.typed("好的", send);
    end(typing, send);
    vi.advanceTimersByTime(5 * TYPING_SIGNAL_MS);
    expect(send).toHaveBeenCalledTimes(1);
  }
});
