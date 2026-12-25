/**
 * Date and time of a session as the buyer reads it: the UTC instant rendered in
 * the VENUE's time zone (the order status and "My tickets" carry `timezone`).
 * Browser-safe: no Node imports.
 */
export const DEFAULT_ZONE = 'Asia/Jerusalem';

function zoneOrDefault(tz: string | null | undefined): string {
  if (!tz) return DEFAULT_ZONE;
  try {
    new Intl.DateTimeFormat('en', { timeZone: tz });
    return tz;
  } catch {
    return DEFAULT_ZONE;
  }
}

/** "21 November 2026, 19:30" in the venue's zone, in the page language. */
export function formatWhen(startAt: string, tz: string | null | undefined, intl: string): string {
  const d = new Date(startAt);
  if (Number.isNaN(d.getTime())) return '';
  return new Intl.DateTimeFormat(intl.startsWith('en') ? 'en-GB' : intl, {
    timeZone: zoneOrDefault(tz),
    day: 'numeric',
    month: 'long',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
  }).format(d);
}

/** Calendar days from `now` to the start in the venue's zone: today 0, tomorrow 1, yesterday -1. */
export function daysUntil(startAt: string, tz: string | null | undefined, now: Date = new Date()): number {
  const f = new Intl.DateTimeFormat('en-CA', { timeZone: zoneOrDefault(tz), year: 'numeric', month: '2-digit', day: '2-digit' });
  return Math.round((Date.parse(f.format(new Date(startAt))) - Date.parse(f.format(now))) / 86_400_000);
}

export interface CountdownStrings {
  countdown: string;
  /** "%s days" per plural form of the language; a form that is not listed reads as `other`. */
  days: { one: string; few: string; other: string };
  today: string;
}

/** The countdown line of the event page: "До начала: 2 дня", "Сегодня" on the day itself, null once the day is over. */
export function countdownText(days: number, lang: string, t: CountdownStrings): string | null {
  if (days < 0) return null;
  if (days === 0) return t.today;
  const form = new Intl.PluralRules(lang).select(days);
  const words = form === 'one' || form === 'few' ? t.days[form] : t.days.other;
  return `${t.countdown} ${words.replace('%s', String(days))}`;
}
