// The follow-ups the personas planned in a chat, read under the chat's own key so that each read of
// its log reads them again, and the time the header's menu says each is due at.
import { queryOptions } from "@tanstack/react-query";
import { listFollowUps } from "@/lib/chats";
import { cached, formatClockMinute } from "@/lib/format";
import type { Lang } from "@/locales/i18n";

/** A mod's server.js plans and cancels them with no chat event that would read them again. */
const FOLLOW_UPS_POLL_MS = 15_000;

export function followUpsQuery(id: string) {
  return queryOptions({
    queryKey: ["chats", id, "follow-ups"],
    queryFn: ({ signal }) => listFollowUps(id, signal),
    refetchInterval: FOLLOW_UPS_POLL_MS,
  });
}

/** The calendar day of `ms` on this browser's clock, as a UTC midnight. */
function dayOf(ms: number): number {
  const date = new Date(ms);
  return Date.UTC(date.getFullYear(), date.getMonth(), date.getDate());
}

/**
 * When a follow-up is due, on this browser's clock: yesterday, today or tomorrow by name, else its
 * weekday and date, then the time.
 */
export function followUpTime(at: number, now: number, lang: Lang): string {
  const days = Math.round((dayOf(at) - dayOf(now)) / 86_400_000);
  const clock = formatClockMinute(at, lang);
  if (Math.abs(days) <= 1) {
    const day = cached(
      `followUpDay:${lang}`,
      () => new Intl.RelativeTimeFormat(lang, { numeric: "auto" }),
    ).format(days, "day");
    return `${day.charAt(0).toLocaleUpperCase(lang)}${day.slice(1)} ${clock}`;
  }
  const date = cached(
    `followUpDate:${lang}`,
    () => new Intl.DateTimeFormat(lang, { weekday: "short", month: "short", day: "numeric" }),
  );
  return `${date.format(at)} ${clock}`;
}
