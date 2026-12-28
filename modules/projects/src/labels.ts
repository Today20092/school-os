import type { Person, ProjectStage } from "@school-os/contract";

export const STAGES: ProjectStage[] = ["idea", "doing", "waiting", "done"];

// Noon UTC, so a date never shifts a day in any time zone.
const parse = (isoDate: string) => new Date(`${isoDate.slice(0, 10)}T12:00:00Z`);

/** "Dec 9" in the screen's language. */
export const shortDate = (isoDate: string, locale: string) =>
  new Intl.DateTimeFormat(locale, { month: "short", day: "numeric", timeZone: "UTC" }).format(
    parse(isoDate),
  );

/** "tomorrow", "in 9 days", "2 days ago". */
export function relativeDay(isoDate: string, today: string, locale: string) {
  const days = Math.round((parse(isoDate).getTime() - parse(today).getTime()) / 86_400_000);
  return new Intl.RelativeTimeFormat(locale, { numeric: "auto" }).format(days, "day");
}

/** A step's day: "tomorrow" or "Friday" when it is near, else "Dec 17". */
export function stepDay(isoDate: string, today: string, locale: string) {
  const day = parse(isoDate);
  const away = Math.round((day.getTime() - parse(today).getTime()) / 86_400_000);
  if (Math.abs(away) <= 1) return relativeDay(isoDate, today, locale);
  return away > 0 && away < 7
    ? new Intl.DateTimeFormat(locale, { weekday: "long", timeZone: "UTC" }).format(day)
    : shortDate(isoDate, locale);
}

/** The name to show: the Arabic spelling in Arabic when the school has one. */
export const personName = (p: Person, language: string) =>
  language === "ar" && p.arabicName ? p.arabicName : `${p.givenName} ${p.familyName}`;

export const nameOf = (staff: Person[], id: string, language: string) => {
  const s = staff.find((x) => x.id === id);
  return s ? personName(s, language) : "";
};
