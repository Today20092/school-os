import type { Section } from "@workspace/contract"
import { Link } from "@tanstack/react-router"
import { CheckIcon, ChevronRightIcon } from "lucide-react"
import { useTranslation } from "react-i18next"
import { Badge } from "@workspace/ui/components/badge"
import { buttonVariants } from "@workspace/ui/components/button"
import { Page, PageHeader, PageSection } from "@workspace/ui/components/page"

import { addDays } from "@/lib/dates"
import {
  clock,
  firstName,
  greetingKey,
  longDate,
  relativeDay,
} from "@/lib/format"
import { isUnread } from "@/lib/threads"
import { UpcomingEvents } from "@/modules/calendar/upcoming-events"
import { ListSkeleton } from "@/modules/core/list-skeleton"
import {
  useEvents,
  useMe,
  useSectionsAttendance,
  useSections,
  useThreads,
  useToGrade,
} from "@/modules/hooks"

/**
 * A teacher's day starts with attendance, then grading. Today's classes come
 * first, and a class still waiting for attendance gets the only primary button.
 */
export function TeacherHome() {
  const { t } = useTranslation()
  const me = useMe()
  const sections = useSections()
  const toGrade = useToGrade()
  const threads = useThreads()
  const events = useEvents(me.today, addDays(me.today, 14))
  const weekday = new Date(`${me.today}T00:00:00`).getDay() || 7
  const today = (sections.data ?? [])
    .filter((s) => s.days.includes(weekday))
    .sort((a, b) => a.startsAt - b.startsAt)
  const attendance = useSectionsAttendance(today.map((s) => s.id))
  // Only the first class still waiting for attendance gets the primary button.
  const nextToTake = today.find(
    (_, i) => attendance[i]?.data && !attendance[i]!.data!.taken
  )
  const unread = (threads.data ?? []).filter((th) => isUnread(th, me.person.id))

  return (
    <Page>
      <PageHeader
        title={t(greetingKey(), { name: firstName(me.person) })}
        description={longDate(me.today)}
      />
      <div className="grid grid-cols-1 gap-8 lg:grid-cols-[3fr_2fr]">
        <div className="flex flex-col gap-8">
          <PageSection title={t("home.teacher.today")}>
            {sections.data ? (
              <ul className="flex flex-col divide-y rounded-xl border bg-card">
                {today.map((s, i) => (
                  <TodayClass
                    key={s.id}
                    section={s}
                    taken={attendance[i]?.data?.taken}
                    isNext={s.id === nextToTake?.id}
                  />
                ))}
              </ul>
            ) : (
              <ListSkeleton rows={4} />
            )}
          </PageSection>
          <PageSection title={t("home.teacher.toGrade")}>
            {!toGrade.data ? (
              <ListSkeleton />
            ) : toGrade.data.length === 0 ? (
              <p className="text-sm text-muted-foreground">
                {t("home.teacher.nothingToGrade")}
              </p>
            ) : (
              <ul className="flex flex-col divide-y rounded-xl border bg-card">
                {toGrade.data
                  .slice(0, 6)
                  .map(({ lineItem, section, waiting }) => (
                    <li key={lineItem.id}>
                      <Link
                        to="/classes/$sectionId"
                        params={{ sectionId: section.id }}
                        className="flex items-center gap-3 p-3 outline-none hover:bg-muted/60 focus-visible:ring-2 focus-visible:ring-ring"
                      >
                        <span className="flex min-w-0 flex-1 flex-col">
                          <span className="truncate font-medium">
                            {lineItem.title}
                          </span>
                          <span className="truncate text-sm text-muted-foreground">
                            {section.courseName} ·{" "}
                            {t("home.teacher.due", {
                              when: relativeDay(lineItem.dueAt, me.today),
                            })}
                          </span>
                        </span>
                        <Badge variant="info">
                          {t("home.teacher.waiting", { count: waiting })}
                        </Badge>
                        <ChevronRightIcon
                          className="size-4 text-muted-foreground rtl:rotate-180"
                          aria-hidden
                        />
                      </Link>
                    </li>
                  ))}
              </ul>
            )}
          </PageSection>
        </div>
        <div className="flex flex-col gap-8">
          <PageSection title={t("home.teacher.messages")}>
            {!threads.data ? (
              <ListSkeleton rows={2} />
            ) : unread.length === 0 ? (
              <p className="text-sm text-muted-foreground">
                {t("home.teacher.noNewMessages")}
              </p>
            ) : (
              <ul className="flex flex-col gap-2">
                {unread.map((th) => (
                  <li key={th.id}>
                    <Link
                      to="/messages"
                      search={{ thread: th.id }}
                      className="flex flex-col rounded-xl border bg-card p-3 hover:bg-muted/60"
                    >
                      <span dir="auto" className="font-medium">
                        {th.subject}
                      </span>
                      <span
                        dir="auto"
                        className="line-clamp-2 text-sm text-muted-foreground"
                      >
                        {th.messages.at(-1)?.body}
                      </span>
                    </Link>
                  </li>
                ))}
              </ul>
            )}
          </PageSection>
          <PageSection title={t("home.comingUp")}>
            {events.data ? (
              <UpcomingEvents events={events.data} />
            ) : (
              <ListSkeleton />
            )}
          </PageSection>
        </div>
      </div>
    </Page>
  )
}

function TodayClass({
  section,
  taken,
  isNext,
}: {
  section: Section
  taken?: boolean
  isNext: boolean
}) {
  const { t } = useTranslation()
  return (
    <li className="flex flex-wrap items-center gap-3 p-3">
      <span className="w-20 shrink-0 text-sm text-muted-foreground tabular-nums">
        {clock(section.startsAt)}
      </span>
      <span className="flex min-w-0 flex-1 flex-col">
        <Link
          to="/classes/$sectionId"
          params={{ sectionId: section.id }}
          className="truncate font-medium hover:underline"
        >
          {section.courseName}
        </Link>
        <span className="text-sm text-muted-foreground">
          {section.room} ·{" "}
          {t("home.teacher.students", { count: section.studentIds.length })}
        </span>
      </span>
      {taken ? (
        <span className="flex items-center gap-1 text-sm text-success">
          <CheckIcon className="size-4" aria-hidden />
          {t("home.teacher.attendanceTaken")}
        </span>
      ) : (
        <Link
          to="/classes/$sectionId/attendance"
          params={{ sectionId: section.id }}
          className={buttonVariants({
            size: "sm",
            variant: isNext ? "default" : "outline",
          })}
        >
          {t("home.teacher.takeAttendance")}
        </Link>
      )}
    </li>
  )
}
