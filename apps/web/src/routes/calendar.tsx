import type { CalendarEvent } from "@workspace/contract"
import { createFileRoute } from "@tanstack/react-router"
import { useTranslation } from "react-i18next"
import { Badge } from "@workspace/ui/components/badge"
import { Button } from "@workspace/ui/components/button"
import { Page, PageHeader, PageSection } from "@workspace/ui/components/page"
import { DownloadIcon } from "lucide-react"

import { addDays } from "@/lib/dates"
import { longDate, time } from "@/lib/format"
import { ListSkeleton } from "@/modules/core/list-skeleton"
import { useCalendarFeed, useEvents, useMe } from "@/modules/hooks"

export const Route = createFileRoute("/calendar")({ component: Calendar })

/**
 * The next six weeks as a list grouped by day: what most people need is "what's
 * next", and a list works on every phone. A month grid and the Google Calendar
 * feed come with the calendar module (docs/roadmap.md).
 */
function Calendar() {
  const { t } = useTranslation()
  const me = useMe()
  const events = useEvents(me.today, addDays(me.today, 42))

  const byDay = new Map<string, CalendarEvent[]>()
  for (const e of events.data ?? []) {
    const day =
      e.startsAt.slice(0, 10) < me.today ? me.today : e.startsAt.slice(0, 10)
    byDay.set(day, [...(byDay.get(day) ?? []), e])
  }

  return (
    <Page width="narrow">
      <PageHeader
        title={t("calendar.title")}
        description={t("calendar.description")}
      />
      {!events.data ? (
        <ListSkeleton rows={5} />
      ) : byDay.size === 0 ? (
        <p className="text-muted-foreground">{t("calendar.nothingSoon")}</p>
      ) : (
        <ol className="flex flex-col gap-6">
          {[...byDay].map(([day, list]) => (
            <li key={day} className="flex flex-col gap-2">
              <h2 className="font-heading font-semibold">
                {day === me.today ? `${t("calendar.today")} · ` : ""}
                {longDate(day)}
              </h2>
              <ul className="flex flex-col divide-y rounded-xl border bg-card">
                {list.map((e) => (
                  <li key={e.id} className="flex items-center gap-3 p-3">
                    <span className="w-20 shrink-0 text-sm text-muted-foreground tabular-nums">
                      {e.allDay ? t("calendar.allDay") : time(e.startsAt)}
                    </span>
                    <span className="min-w-0 flex-1">{e.title}</span>
                    <Badge
                      variant={
                        e.kind === "holiday"
                          ? "success"
                          : e.kind === "exam"
                            ? "warning"
                            : "secondary"
                      }
                    >
                      {t(`calendar.kind.${e.kind}`)}
                    </Badge>
                  </li>
                ))}
              </ul>
            </li>
          ))}
        </ol>
      )}
      <AddToCalendar />
    </Page>
  )
}

/**
 * Puts school dates in the calendar people already open (#36). For now a file to
 * import; a link that keeps itself up to date needs the real server.
 */
function AddToCalendar() {
  const { t } = useTranslation()
  const feed = useCalendarFeed()
  // shortcut: download a snapshot; offer the secret webcal:// link, copy and reset once the server exists (#36).
  const get = (scope: "me" | "public") =>
    feed.mutate(
      { scope },
      {
        onSuccess: ({ filename, ics }) => {
          const url = URL.createObjectURL(
            new Blob([ics], { type: "text/calendar;charset=utf-8" })
          )
          Object.assign(document.createElement("a"), {
            href: url,
            download: filename,
          }).click()
          URL.revokeObjectURL(url)
        },
      }
    )
  return (
    <PageSection
      className="mt-10"
      title={t("calendar.add.title")}
      description={t("calendar.add.description")}
    >
      <div className="flex flex-wrap gap-2">
        <Button onClick={() => get("me")} disabled={feed.isPending}>
          <DownloadIcon data-icon="inline-start" />
          {t("calendar.add.mine")}
        </Button>
        <Button
          variant="outline"
          onClick={() => get("public")}
          disabled={feed.isPending}
        >
          {t("calendar.add.school")}
        </Button>
      </div>
      {feed.isError && (
        <p role="alert" className="text-sm text-destructive">
          {t("calendar.add.failed")}
        </p>
      )}
      <ul className="flex list-disc flex-col gap-1 ps-5 text-sm text-muted-foreground">
        <li>{t("calendar.add.google")}</li>
        <li>{t("calendar.add.apple")}</li>
        <li>{t("calendar.add.outlook")}</li>
      </ul>
      <p className="text-sm text-muted-foreground">
        {t("calendar.add.snapshot")}
      </p>
    </PageSection>
  )
}
