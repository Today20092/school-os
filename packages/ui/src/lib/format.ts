// Names, dates and numbers for screens, in the app's current language. The app owns the strings;
// this reads its i18next instance (set up in apps/web/src/lib/i18n.ts) through react-i18next.
import { getI18n } from "react-i18next";

type Named = { givenName: string; familyName: string; arabicName?: string | undefined };

const lang = () => getI18n().language;
// Western digits in Arabic too: grades and dates must match what the school prints in English.
const locale = () => (lang() === "ar" ? "ar-u-nu-latn" : "en-US");

/** The name to show: the Arabic spelling in Arabic when the school has one. */
export function personName(person: Named) {
  if (lang() === "ar" && person.arabicName) return person.arabicName;
  return `${person.givenName} ${person.familyName}`;
}

export function firstName(person: { givenName: string; arabicGivenName?: string | undefined }) {
  if (lang() === "ar" && person.arabicGivenName) return person.arabicGivenName;
  return person.givenName;
}

export function initials(person: { givenName: string; familyName: string }) {
  return `${person.givenName[0] ?? ""}${person.familyName[0] ?? ""}`.toUpperCase();
}

const parse = (iso: string) => new Date(iso.length === 10 ? `${iso}T00:00:00` : iso);

/** "Wed, Dec 9" */
export function shortDate(iso: string) {
  return new Intl.DateTimeFormat(locale(), {
    weekday: "short",
    month: "short",
    day: "numeric",
  }).format(parse(iso));
}

/** "Dec 9" */
export function monthDay(iso: string) {
  return new Intl.DateTimeFormat(locale(), { month: "short", day: "numeric" }).format(parse(iso));
}

/** "Dec 9, 2026": a date that may be years old. */
export function mediumDate(iso: string) {
  return new Intl.DateTimeFormat(locale(), { dateStyle: "medium" }).format(parse(iso));
}

/** "Wednesday, December 9" */
export function longDate(iso: string) {
  return new Intl.DateTimeFormat(locale(), {
    weekday: "long",
    month: "long",
    day: "numeric",
  }).format(parse(iso));
}

/** "Friday", for a weekday numbered 1 (Monday) to 7. */
export function weekdayName(day: number) {
  return new Intl.DateTimeFormat(locale(), { weekday: "long" }).format(new Date(2027, 0, 3 + day));
}

/** "Dec", "17" and "Thu", for a date block beside a list. */
export function dayParts(iso: string) {
  const at = parse(iso.slice(0, 10));
  return {
    month: new Intl.DateTimeFormat(locale(), { month: "short" }).format(at),
    day: new Intl.DateTimeFormat(locale(), { day: "numeric" }).format(at),
    weekday: new Intl.DateTimeFormat(locale(), { weekday: "short" }).format(at),
  };
}

export function time(iso: string) {
  return new Intl.DateTimeFormat(locale(), { hour: "numeric", minute: "2-digit" }).format(
    parse(iso),
  );
}

/** Minutes after midnight as a clock time. */
export function clock(minutes: number) {
  const d = new Date(2000, 0, 1, Math.floor(minutes / 60), minutes % 60);
  return new Intl.DateTimeFormat(locale(), { hour: "numeric", minute: "2-digit" }).format(d);
}

/** "9:00 PM", for a time of day written "21:00". */
export const clockTime = (hhmm: string) =>
  clock(Number(hhmm.slice(0, 2)) * 60 + Number(hhmm.slice(3, 5)));

/** "today", "tomorrow", "in 3 days", "2 days ago", relative to the school's today. */
export function relativeDay(iso: string, today: string) {
  const days = Math.round(
    (parse(iso.slice(0, 10)).getTime() - parse(today).getTime()) / 86_400_000,
  );
  return new Intl.RelativeTimeFormat(locale(), { numeric: "auto" }).format(days, "day");
}

export function percent(value: number) {
  return new Intl.NumberFormat(locale(), { maximumFractionDigits: 1 }).format(value) + "%";
}

export function gradeName(level: number) {
  const i18n = getI18n();
  return level === 0 ? i18n.t("common.kindergarten") : i18n.t("common.grade", { level });
}

/** Morning, afternoon or evening greeting key for the fake school's clock. */
export function greetingKey(now = new Date()) {
  const h = now.getHours();
  return h < 12
    ? "home.greeting.morning"
    : h < 17
      ? "home.greeting.afternoon"
      : "home.greeting.evening";
}

/** Adds days to a YYYY-MM-DD date. */
export function addDays(date: string, days: number) {
  const d = new Date(`${date}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}
