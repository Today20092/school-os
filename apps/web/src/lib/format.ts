import type { Person } from "@workspace/contract"

import i18n from "@/lib/i18n"

// Western digits in Arabic too: grades and dates must match what the school prints in English.
const locale = () => (i18n.language === "ar" ? "ar-u-nu-latn" : "en-US")

/** The name to show: the Arabic spelling in Arabic when the school has one. */
export function personName(
  person: Pick<Person, "givenName" | "familyName" | "arabicName">
) {
  if (i18n.language === "ar" && person.arabicName) return person.arabicName
  return `${person.givenName} ${person.familyName}`
}

export function firstName(
  person: Pick<Person, "givenName" | "arabicGivenName">
) {
  if (i18n.language === "ar" && person.arabicGivenName)
    return person.arabicGivenName
  return person.givenName
}

export function initials(person: Pick<Person, "givenName" | "familyName">) {
  return `${person.givenName[0] ?? ""}${person.familyName[0] ?? ""}`.toUpperCase()
}

const parse = (iso: string) =>
  new Date(iso.length === 10 ? `${iso}T00:00:00` : iso)

/** "Wed, Dec 9" */
export function shortDate(iso: string) {
  return new Intl.DateTimeFormat(locale(), {
    weekday: "short",
    month: "short",
    day: "numeric",
  }).format(parse(iso))
}

/** "Wednesday, December 9" */
export function longDate(iso: string) {
  return new Intl.DateTimeFormat(locale(), {
    weekday: "long",
    month: "long",
    day: "numeric",
  }).format(parse(iso))
}

export function time(iso: string) {
  return new Intl.DateTimeFormat(locale(), {
    hour: "numeric",
    minute: "2-digit",
  }).format(parse(iso))
}

/** Minutes after midnight as a clock time. */
export function clock(minutes: number) {
  const d = new Date(2000, 0, 1, Math.floor(minutes / 60), minutes % 60)
  return new Intl.DateTimeFormat(locale(), {
    hour: "numeric",
    minute: "2-digit",
  }).format(d)
}

/** "today", "tomorrow", "in 3 days", "2 days ago", relative to the school's today. */
export function relativeDay(iso: string, today: string) {
  const days = Math.round(
    (parse(iso.slice(0, 10)).getTime() - parse(today).getTime()) / 86_400_000
  )
  return new Intl.RelativeTimeFormat(locale(), { numeric: "auto" }).format(
    days,
    "day"
  )
}

export function percent(value: number | null) {
  if (value === null) return null
  return (
    new Intl.NumberFormat(locale(), { maximumFractionDigits: 1 }).format(
      value
    ) + "%"
  )
}

export function gradeName(level: number) {
  return level === 0
    ? i18n.t("common.kindergarten")
    : i18n.t("common.grade", { level })
}

/** Morning, afternoon or evening greeting key for the fake school's clock. */
export function greetingKey(now = new Date()) {
  const h = now.getHours()
  return h < 12
    ? "home.greeting.morning"
    : h < 17
      ? "home.greeting.afternoon"
      : "home.greeting.evening"
}
