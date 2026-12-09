import type { I18n } from "@lingui/core";

const DAY = 86_400_000;

/** When a chat last moved, as a list shows it: the time today, the weekday this week, else the date. */
export function listTime(at: number, i18n: I18n, now = Date.now()): string {
  const date = new Date(at);
  const today = new Date(now);
  if (date.toDateString() === today.toDateString()) {
    return i18n.date(date, { hour: "numeric", minute: "2-digit" });
  }
  if (now - at < 6 * DAY) return i18n.date(date, { weekday: "short" });
  return i18n.date(date, { month: "numeric", day: "numeric" });
}

/** A call's or a clip's length as m:ss. */
export function clock(ms: number): string {
  const seconds = Math.max(0, Math.round(ms / 1000));
  return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, "0")}`;
}
