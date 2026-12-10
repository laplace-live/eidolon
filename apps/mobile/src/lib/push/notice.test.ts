import { randomBytes } from "node:crypto";
import { expect, test } from "vitest";
import { sealPush } from "../../../../bot/src/local/push/seal";
import { openPush, type PushNotice, targetFrom, targetOf } from "./notice";

const key = () => randomBytes(32);
const b64 = (bytes: Uint8Array) => Buffer.from(bytes).toString("base64");
const message: PushNotice = {
  kind: "message",
  chat: "c1",
  seq: 7,
  title: "奶绿",
  body: "你好呀 🌱",
  persona: "milky-green",
};

test("opens what the computer sealed, with the key of the computer that sealed it", async () => {
  const [mine, other] = [key(), key()];
  const opened = await openPush(sealPush(mine, message), { a: b64(other), b: b64(mine) });
  expect(opened).toEqual({ host: "b", notice: message });
});

test("opens nothing without the key, or once the sealed text changed", async () => {
  const mine = key();
  const sealed = sealPush(mine, message);
  expect(await openPush(sealed, { a: b64(key()) })).toBeNull();
  expect(await openPush(sealed, {})).toBeNull();
  const flipped = Buffer.from(sealed, "base64");
  flipped[20] = (flipped[20] ?? 0) ^ 1;
  expect(await openPush(flipped.toString("base64"), { a: b64(mine) })).toBeNull();
  expect(await openPush("not base64 !", { a: b64(mine) })).toBeNull();
});

test("takes only a notice it can show and lead somewhere from", async () => {
  const mine = key();
  const keys = { a: b64(mine) };
  expect(
    await openPush(sealPush(mine, { kind: "message", title: "x", body: "y" }), keys),
  ).toBeNull();
  expect(await openPush(sealPush(mine, { kind: "other", title: "x", body: "y" }), keys)).toBeNull();
  expect(await openPush(sealPush(mine, "text"), keys)).toBeNull();
});

test("a notice leads to its chat or its task, and a shown notification says where again", async () => {
  expect(targetOf({ host: "h", notice: message })).toEqual({
    host: "h",
    kind: "message",
    chat: "c1",
  });
  const task: PushNotice = {
    kind: "task",
    task: "t1",
    title: "奶绿",
    body: "A task needs you",
    state: "waiting",
  };
  const target = targetOf({ host: "h", notice: task });
  expect(target).toEqual({ host: "h", kind: "task", task: "t1", chat: null });
  expect(targetFrom({ eidolon: target })).toEqual(target);
  expect(targetFrom({ eidolon: { host: "h", kind: "message" } })).toBeNull();
  expect(targetFrom({ e: "sealed" })).toBeNull();
  expect(targetFrom(null)).toBeNull();
});
