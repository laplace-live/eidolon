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

test("sends nothing for an empty draft, and a sent line drops the signal still due", () => {
  const send = vi.fn();
  const typing = new TypingSignal();
  typing.typed("   ", send);
  expect(send).not.toHaveBeenCalled();
  typing.typed("好", send);
  vi.advanceTimersByTime(300);
  typing.typed("好的", send);
  // Enter: the draft empties as the line is sent.
  typing.typed("", send);
  vi.advanceTimersByTime(5 * TYPING_SIGNAL_MS);
  expect(send).toHaveBeenCalledTimes(1);
});

test("sends nothing where no answer waits on it", () => {
  const send = vi.fn();
  const typing = new TypingSignal();
  typing.typed("好", send);
  vi.advanceTimersByTime(300);
  typing.typed("好的", send);
  typing.typed("好的呀", undefined);
  vi.advanceTimersByTime(5 * TYPING_SIGNAL_MS);
  expect(send).toHaveBeenCalledTimes(1);
});

test("cancel drops the signal still due, as the composer does when it closes", () => {
  const send = vi.fn();
  const typing = new TypingSignal();
  typing.typed("好", send);
  vi.advanceTimersByTime(300);
  typing.typed("好的", send);
  typing.cancel();
  vi.advanceTimersByTime(5 * TYPING_SIGNAL_MS);
  expect(send).toHaveBeenCalledTimes(1);
});
