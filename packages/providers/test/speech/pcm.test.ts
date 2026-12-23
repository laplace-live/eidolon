import { expect, test } from "vitest";
import { PcmBytes } from "../../src/speech/pcm.ts";
import { bytesOf } from "./fake.ts";

test("a sample split between chunks waits for its other byte", () => {
  const bytes = bytesOf([1, -1, 32767, -32768]);
  const pcm = new PcmBytes();
  expect([...pcm.push(bytes.subarray(0, 1))]).toEqual([]);
  expect([...pcm.push(bytes.subarray(1, 1))]).toEqual([]);
  expect([...pcm.push(bytes.subarray(1, 4))]).toEqual([1, -1]);
  expect([...pcm.push(bytes.subarray(4, 7))]).toEqual([32767]);
  expect([...pcm.push(bytes.subarray(7))]).toEqual([-32768]);
});
