import type { I18n } from "@lingui/core";

const DAY = 86_400_000;

/** How far back a moment is, as a chat names its day: today, the last six days, or before. */
function dayOf(at: number): "today" | "week" | "older" {
  const now = Date.now();
  if (new Date(at).toDateString() === new Date(now).toDateString()) return "today";
  return now - at < 6 * DAY ? "week" : "older";
}

/** When a chat last moved, as a list shows it: the time today, the weekday this week, else the date. */
export function listTime(at: number, i18n: I18n): string {
  const date = new Date(at);
  switch (dayOf(at)) {
    case "today":
      return i18n.date(date, { hour: "numeric", minute: "2-digit" });
    case "week":
      return i18n.date(date, { weekday: "short" });
    case "older":
      return i18n.date(date, { month: "numeric", day: "numeric" });
  }
}

/** A day and time as a chat's log names them: the time today, the weekday this week, else the date. */
export function stampText(at: number, i18n: I18n): string {
  const date = new Date(at);
  const time = i18n.date(date, { hour: "numeric", minute: "2-digit" });
  switch (dayOf(at)) {
    case "today":
      return time;
    case "week":
      return `${i18n.date(date, { weekday: "long" })} ${time}`;
    case "older":
      return `${i18n.date(date, { month: "short", day: "numeric" })} ${time}`;
  }
}
