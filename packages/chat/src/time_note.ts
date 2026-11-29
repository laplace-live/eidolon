// When a line in her view was said, for lines after a gap: without it, a chat taken up days later
// reads to her as one sitting (asked again after 34 hours, she answered 刚还在…一转眼).

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

const WEEKDAYS: Record<string, string> = {
  Mon: "周一",
  Tue: "周二",
  Wed: "周三",
  Thu: "周四",
  Fri: "周五",
  Sat: "周六",
  Sun: "周日",
};

interface Wall {
  readonly year: number;
  readonly month: number;
  readonly day: number;
  readonly weekday: string;
  readonly time: string;
}

const formatters = new Map<string, Intl.DateTimeFormat>();

function wall(timeZone: string, at: number): Wall {
  let format = formatters.get(timeZone);
  if (format === undefined) {
    format = new Intl.DateTimeFormat("en-US", {
      timeZone,
      hourCycle: "h23",
      year: "numeric",
      month: "numeric",
      day: "numeric",
      hour: "2-digit",
      minute: "2-digit",
      weekday: "short",
    });
    formatters.set(timeZone, format);
  }
  const parts: Record<string, string> = {};
  for (const part of format.formatToParts(at)) parts[part.type] = part.value;
  return {
    year: Number(parts.year),
    month: Number(parts.month),
    day: Number(parts.day),
    weekday: WEEKDAYS[parts.weekday ?? ""] ?? "",
    time: `${parts.hour}:${parts.minute}`,
  };
}

/** A gap of an hour or more, as a person would round it: 1小时20分钟, 5小时, 1天10小时, 3天, 2个月. */
export function gapText(ms: number): string {
  const days = ms / DAY;
  if (days >= 365) return `${Math.floor(days / 365)}年`;
  if (days >= 30) return `${Math.floor(days / 30)}个月`;
  if (days >= 3) return `${Math.round(days)}天`;
  const minutes = Math.round(ms / MINUTE);
  if (minutes < 3 * 60) {
    const rest = minutes % 60;
    return rest === 0
      ? `${Math.floor(minutes / 60)}小时`
      : `${Math.floor(minutes / 60)}小时${rest}分钟`;
  }
  const hours = Math.round(ms / HOUR);
  if (hours < 24) return `${hours}小时`;
  const rest = hours % 24;
  return rest === 0 ? `${Math.floor(hours / 24)}天` : `${Math.floor(hours / 24)}天${rest}小时`;
}

/**
 * The note before a line said at `at` when the line before it in her view was said at `previous`:
 * when it was said, in `timeZone`, and the gap. Null within the hour, which is most of a chat.
 */
export function timeNote(timeZone: string, at: number, previous: number): string | null {
  const gap = at - previous;
  if (gap < HOUR) return null;
  const now = wall(timeZone, at);
  const date =
    now.year === wall(timeZone, previous).year
      ? `${now.month}月${now.day}日`
      : `${now.year}年${now.month}月${now.day}日`;
  return `（时间：${date} ${now.weekday} ${now.time}，距上一句${gapText(gap)}）`;
}
