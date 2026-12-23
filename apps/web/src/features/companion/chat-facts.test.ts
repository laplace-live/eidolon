import { describe, expect, test } from "vitest";
import { decision, herLine, line, recording, toolCall, userLine } from "@/test/chats";
import { onChatFact, saidFacts, tellCompanion } from "./chat-facts";
import type { ChatFact } from "./protocol";

const CHAT = "0199a3f2-7c1e-7d40-9b6a-3f5e8c2d1a07";
const told = (seq: number, text: string, persona = "mio"): ChatFact => ({
  type: "said",
  persona,
  chat: CHAT,
  seq,
  text,
});

/** The chat's log as the page held it: `last` events, her lines. */
const held = (last: number) => ({
  events: Array.from({ length: last }, (_, index) => herLine(index + 1, "嗯")),
});

describe("saidFacts", () => {
  test("tells each of her messages, voice messages too, and nothing else", () => {
    const events = [
      userLine(1, "在吗？"),
      decision(2, 1),
      herLine(3, "[开心地] 在呀！"),
      herLine(4, "听我说哦", { modality: "voice", attachments: [recording()] }),
      herLine(5, "我在通话里说的", { modality: "call" }),
      userLine(6, "好呀", { modality: "voice" }),
      line(7, "hazel", "我也在"),
    ];
    expect(saidFacts(CHAT, events, held(0))).toEqual([
      told(3, "[开心地] 在呀！"),
      told(4, "听我说哦"),
      told(7, "我也在", "hazel"),
    ]);
  });

  test("tells her words before a tool call, which the chat shows as her reply", () => {
    const events = [
      toolCall(2, "take_selfie", { said: "[开心地] 等我一下哦～" }),
      toolCall(3, "take_selfie"),
      toolCall(4, "take_selfie", { said: "" }),
      herLine(5, "拍好啦"),
    ];
    const words = [told(2, "[开心地] 等我一下哦～"), told(5, "拍好啦")];
    expect(saidFacts(CHAT, events, held(1))).toEqual(words);
    expect(saidFacts(CHAT, events, held(2))).toEqual(words.slice(1));
  });

  test("tells only what the log the page held doesn't, as GET live replays a turn from its start", () => {
    const events = [herLine(3, "晚上好呀"), line(4, "hazel", "我也在"), herLine(5, "还想说一句")];
    expect(saidFacts(CHAT, events, held(5))).toEqual([]);
    expect(saidFacts(CHAT, events, held(4))).toEqual([told(5, "还想说一句")]);
    // With no log held, the read it waits for holds them.
    expect(saidFacts(CHAT, events, undefined)).toEqual([]);
  });
});

test("tellCompanion hands each fact to every listener until it unsubscribes", () => {
  const first: ChatFact[] = [];
  const second: ChatFact[] = [];
  const stopFirst = onChatFact((fact) => first.push(fact));
  const stopSecond = onChatFact((fact) => second.push(fact));
  tellCompanion(told(1, "一"));
  stopFirst();
  tellCompanion(told(2, "二"));
  stopSecond();
  tellCompanion(told(3, "三"));
  expect(first).toEqual([told(1, "一")]);
  expect(second).toEqual([told(1, "一"), told(2, "二")]);
});
