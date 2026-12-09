import { useTranslation } from "react-i18next"
import { Badge } from "@workspace/ui/components/badge"
import { Page, PageHeader, PageSection } from "@workspace/ui/components/page"

import { addDays } from "@/lib/dates"
import { firstName, greetingKey, longDate, relativeDay } from "@/lib/format"
import { AnnouncementList } from "@/modules/announcements/announcement-list"
import { TodoList } from "@/modules/assignments/todo-list"
import { UpcomingEvents } from "@/modules/calendar/upcoming-events"
import { ListSkeleton } from "@/modules/core/list-skeleton"
import {
  useAnnouncements,
  useEvents,
  useMe,
  useStudentGrades,
  useTodo,
} from "@/modules/hooks"

/**
 * Grades 6–12. Students told us they don't know what's due, so the to-do list is
 * the loudest thing; recent grades and notices come after it.
 */
export function StudentHome() {
  const { t } = useTranslation()
  const me = useMe()
  const id = me.person.id
  const todo = useTodo(id)
  const grades = useStudentGrades(id)
  const announcements = useAnnouncements(id)
  const events = useEvents(me.today, addDays(me.today, 21), id)

  const overdue = todo.data?.filter((x) => x.state === "overdue").length ?? 0
  const dueToday = todo.data?.filter((x) => x.state === "dueToday").length ?? 0
  const recent = (grades.data ?? [])
    .flatMap((g) =>
      g.recent.map((r) => ({ ...r, course: g.section.courseName }))
    )
    .sort((a, b) => b.result.gradedAt!.localeCompare(a.result.gradedAt!))
    .slice(0, 5)

  return (
    <Page>
      <PageHeader
        title={t(greetingKey(), { name: firstName(me.person) })}
        description={
          todo.data
            ? t("home.student.summary", { overdue, dueToday })
            : longDate(me.today)
        }
      />
      <div className="grid grid-cols-1 gap-8 lg:grid-cols-[3fr_2fr]">
        <PageSection title={t("home.student.todo")}>
          {todo.data ? (
            <TodoList items={todo.data} today={me.today} />
          ) : (
            <ListSkeleton rows={5} />
          )}
        </PageSection>
        <div className="flex flex-col gap-8">
          <PageSection title={t("home.student.recentGrades")}>
            {grades.data ? (
              <ul className="flex flex-col divide-y rounded-xl border bg-card">
                {recent.map(({ lineItem, result, course }) => (
                  <li key={result.id} className="flex items-center gap-3 p-3">
                    <span className="flex min-w-0 flex-1 flex-col">
                      <span className="truncate font-medium">
                        {lineItem.title}
                      </span>
                      <span className="truncate text-sm text-muted-foreground">
                        {course} · {relativeDay(result.gradedAt!, me.today)}
                      </span>
                    </span>
                    <span className="shrink-0 font-heading font-semibold tabular-nums">
                      {result.score}/{lineItem.pointsPossible}
                    </span>
                    {result.status === "late" && (
                      <Badge variant="warning">{t("grades.late")}</Badge>
                    )}
                  </li>
                ))}
              </ul>
            ) : (
              <ListSkeleton />
            )}
          </PageSection>
          <PageSection title={t("home.announcements")}>
            {announcements.data ? (
              <AnnouncementList items={announcements.data} today={me.today} />
            ) : (
              <ListSkeleton />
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
