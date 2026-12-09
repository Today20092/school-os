import type { CalendarEvent } from "@workspace/contract"
import { useTranslation } from "react-i18next"

import { shortDate, time } from "@/lib/format"

/** The next few events, each with its date in a fixed-width column so rows line up. */
export function UpcomingEvents({
  events,
  limit = 4,
}: {
  events: CalendarEvent[]
  limit?: number
}) {
  const { t } = useTranslation()
  if (events.length === 0)
    return (
      <p className="text-sm text-muted-foreground">
        {t("calendar.nothingSoon")}
      </p>
    )
  return (
    <ul className="flex flex-col divide-y rounded-xl border bg-card">
      {events.slice(0, limit).map((e) => (
        <li key={e.id} className="flex items-center gap-3 p-3">
          <span className="w-24 shrink-0 text-sm font-medium">
            {shortDate(e.startsAt)}
          </span>
          <span className="flex min-w-0 flex-col">
            <span className="truncate">{e.title}</span>
            <span className="text-xs text-muted-foreground">
              {e.allDay ? t("calendar.allDay") : time(e.startsAt)} ·{" "}
              {t(`calendar.kind.${e.kind}`)}
            </span>
          </span>
        </li>
      ))}
    </ul>
  )
}
