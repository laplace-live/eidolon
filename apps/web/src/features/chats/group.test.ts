import type { Speaker } from "@eidolon/chat";
import { describe, expect, test } from "vitest";
import { decision, line, turnFailed, userLine } from "@/test/chats";
import { nextUp, reasonOf, scoreTable } from "./group";

describe("nextUp", () => {
  const chosen = [userLine(1, "大家好"), decision(2, 1, ["ken", "mio"])];

  test("is the first one chosen who hasn't answered yet, a failed turn being an answer", () => {
    expect(nextUp([])).toBeNull();
    expect(nextUp(chosen)).toBe("ken");
    expect(nextUp([...chosen, line(3, "ken", "嗯")])).toBe("mio");
    expect(nextUp([...chosen, turnFailed(3, { persona: "ken" })])).toBe("mio");
    expect(nextUp([...chosen, line(3, "ken", "嗯"), line(4, "mio", "嗯")])).toBeNull();
  });

  test("looks past a hop that chose no one to who the viewer's line still waits for", () => {
    expect(nextUp([...chosen, line(3, "ken", "嗯"), decision(4, 3, [])])).toBe("mio");
  });

  test("is no one while the viewer's newer line waits for its decision", () => {
    expect(nextUp([...chosen, userLine(3, "还有")])).toBeNull();
  });
});

test("the score table has each persona's on a row in the order asked, and invites_reply apart", () => {
  const scores = {
    addressed_ken: 0.9,
    interested_ken: 0.2,
    interested_milky_green: 0.75,
    invites_reply: 0.6,
  };
  expect(scoreTable(scores)).toEqual({
    rows: [
      { persona: "ken", addressed: 0.9, interested: 0.2 },
      { persona: "milky_green", addressed: null, interested: 0.75 },
    ],
    invites: 0.6,
  });
  // As a fallback decision has.
  expect(scoreTable({})).toEqual({ rows: [], invites: null });
});

test("a reason names who wrote the line it answered, when the log holds it", () => {
  const ken: Speaker = { kind: "persona", id: "ken" };
  const scores = { addressed_mio: 0.8 };
  const chose = decision(3, 2, ["mio"], { source: "model", scores });
  expect(reasonOf(chose, new Map([[2, ken]]))).toEqual({ source: "model", scores, to: ken });
  expect(reasonOf(decision(3, 2), new Map())).toEqual({ source: "single", scores: {}, to: null });
});
