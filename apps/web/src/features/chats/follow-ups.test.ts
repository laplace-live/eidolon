import { expect, test } from "vitest";
import { followUpsQuery, followUpTime } from "./follow-ups";

const NOW = new Date(2026, 10, 29, 14, 0).getTime();
const at = (month: number, day: number, hour: number, minute: number) =>
  new Date(2026, month, day, hour, minute).getTime();

test("a follow-up's time names yesterday, today or tomorrow, else its weekday and date", () => {
  expect(followUpTime(at(10, 29, 21, 30), NOW, "en")).toBe("Today 21:30");
  expect(followUpTime(at(10, 30, 9, 5), NOW, "en")).toBe("Tomorrow 09:05");
  // Due late last night, and still waiting for its chat to be free.
  expect(followUpTime(at(10, 28, 23, 50), NOW, "en")).toBe("Yesterday 23:50");
  expect(followUpTime(at(11, 5, 20, 0), NOW, "en")).toBe("Sat, Dec 5 20:00");
  expect(followUpTime(at(10, 30, 9, 5), NOW, "zh-Hans")).toBe("明天 9:05");
  expect(followUpTime(at(11, 5, 20, 0), NOW, "zh-Hans")).toBe("12月5日周六 20:00");
});

test("they're read under the chat's key, so each read of its log reads them again", () => {
  expect(followUpsQuery("c1").queryKey).toEqual(["chats", "c1", "follow-ups"]);
});
