import type { ChatEvent } from "@eidolon/chat";
import { describe, expect, test } from "vitest";
import type { TranscriptEvent } from "@/features/call/transcript";
import { callEnded, callStarted, herLine, picture, userLine } from "@/test/chats";
import { announce, said, speaking, transcriptOf } from "@/test/transcript";
import { callRows, ongoingCall, standsIn } from "./call-live";
import { chatItems } from "./items";

const onCall = { modality: "call" } as const;
const BEFORE = [userLine(1, "在吗"), herLine(2, "在呀")];

describe("ongoingCall", () => {
  const ongoing = (...after: ChatEvent[]) => ongoingCall([...BEFORE, ...after], "c1");
  const begun = callStarted(3, "c1");
  const heard = userLine(4, "你好", onCall);

  test("is the page's call, from its start until its end is stored", () => {
    expect(ongoing()).toBeNull();
    expect(ongoing(begun)).toBe(3);
    expect(ongoing(begun, heard)).toBe(3);
    expect(ongoing(begun, heard, callEnded(5, "c1"))).toBeNull();
  });

  test("never a call before it, though the page placed its own before its log held that one", () => {
    const earlier = [callStarted(3, "old"), callEnded(4, "old")];
    expect(ongoing(...earlier)).toBeNull();
    expect(ongoing(...earlier, callStarted(5, "c1"))).toBe(5);
  });

  test("a call the server lost is over once another call or the viewer's own line is stored", () => {
    expect(ongoing(begun, heard, userLine(5, "还在吗"))).toBeNull();
    expect(ongoing(begun, callStarted(4, "c2"))).toBeNull();
    // Her photo from a reply the call stopped lands after its start, and the call goes on.
    expect(ongoing(begun, herLine(4, "", { attachments: [picture()] }))).toBe(3);
  });
});

test("the transcript stands in only for the call's own lines after its start", () => {
  const items = chatItems([
    ...BEFORE,
    callStarted(3, "c1"),
    userLine(4, "你好", onCall),
    herLine(5, "你好呀", onCall),
    herLine(6, "", { attachments: [picture()] }),
  ]);
  expect(items.filter((item) => standsIn(item, 3)).map((item) => item.seq)).toEqual([4, 5]);
});

describe("callRows", () => {
  const items = chatItems([...BEFORE, callStarted(3, "c1")]);
  /** Each row as who said it, starred where it begins a run of hers. */
  const rows = (before: (typeof items)[number] | undefined, ...events: TranscriptEvent[]) =>
    callRows(transcriptOf(...events), "mio", before).map((row) =>
      row.kind === "viewer" ? "you" : `${row.persona}${row.first ? "*" : ""}`,
    );

  test("a call with her alone: the viewer's words as heard, then her reply as hers", () => {
    const heard = [said("你好"), said("在吗", false), announce(1, "在呀。")];
    expect(rows(items[2], ...heard)).toEqual(["you", "mio*"]);
  });

  test("a group call names whoever the server said speaks, and runs her photo on with her", () => {
    expect(
      rows(
        items[2],
        said("你们好"),
        speaking("mint", "薄荷"),
        announce(1, "我先说。"),
        { type: "selfie", paths: ["/api/selfie/a.png"], persona: "mint" },
        speaking("mio", "奶绿"),
        announce(2, "轮到我了。"),
      ),
    ).toEqual(["you", "mint*", "mint", "mio*"]);
  });

  test("her first reply continues her run when she spoke last above it", () => {
    expect(rows(items[1], announce(1, "还有。"))).toEqual(["mio"]);
  });
});
