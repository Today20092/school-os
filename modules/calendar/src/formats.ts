import { useMemo } from "react";
import { useTranslation } from "react-i18next";
import type { CalendarEvent } from "@school-os/contract";
import { parseLocal } from "./dates.ts";

/** Date and time formats in the active language, with Western digits so dates match what the school prints. */
export function useFormats() {
  const { i18n } = useTranslation();
  const lang = i18n.language;
  return useMemo(() => {
    const locale = lang === "ar" ? "ar-u-nu-latn" : "en-US";
    const f = (o: Intl.DateTimeFormatOptions) => new Intl.DateTimeFormat(locale, o);
    return {
      month: f({ month: "long", year: "numeric" }),
      range: f({ month: "short", day: "numeric", year: "numeric" }),
      weekday: f({ weekday: "short" }),
      day: f({ weekday: "long", month: "long", day: "numeric" }),
      date: f({ month: "short", day: "numeric" }),
      span: f({ weekday: "short", month: "short", day: "numeric" }),
      time: f({ hour: "numeric", minute: "2-digit" }),
    };
  }, [lang]);
}
export type Formats = ReturnType<typeof useFormats>;

export function useTimeLabel(fmt: Formats) {
  const { t } = useTranslation();
  return (e: CalendarEvent) =>
    e.allDay ? t("calendar.allDay") : fmt.time.format(parseLocal(e.startsAt));
}
