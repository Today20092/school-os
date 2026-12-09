import { createFileRoute, Link, useNavigate } from "@tanstack/react-router"
import { ArrowDownIcon, ArrowUpIcon } from "lucide-react"
import { useTranslation } from "react-i18next"
import * as z from "zod"
import { Badge } from "@workspace/ui/components/badge"
import { Page, PageHeader, PageSection } from "@workspace/ui/components/page"

import { addDays } from "@/lib/dates"
import { firstName, percent, shortDate } from "@/lib/format"
import { TodoList } from "@/modules/assignments/todo-list"
import { ChildSwitcher } from "@/modules/core/child-switcher"
import { ListSkeleton } from "@/modules/core/list-skeleton"
import { GradeTrendChart } from "@/modules/gradebook/charts"
import {
  useGradeTrend,
  useMe,
  useStudentGrades,
  useTodo,
} from "@/modules/hooks"

export const Route = createFileRoute("/grades")({
  validateSearch: z.object({
    student: z.string().optional(),
    class: z.string().optional(),
  }),
  component: HowAmIDoing,
})

/**
 * "How am I doing": for each class, the grade, which way it is moving, and the
 * one thing that would help most (missing work to turn in). Students and parents see the same page.
 */
function HowAmIDoing() {
  const { t } = useTranslation()
  const me = useMe()
  const navigate = useNavigate()
  const search = Route.useSearch()
  const student =
    me.students.find((s) => s.id === search.student) ?? me.students[0]
  if (!student) return null
  const studentId = student.id
  return (
    <Page>
      <PageHeader
        title={
          me.person.role === "student"
            ? t("grades.titleSelf")
            : t("grades.titleChild", { name: firstName(student) })
        }
        description={me.school.gradingPeriods.at(-1)?.name}
      />
      <ChildSwitcher
        students={me.students}
        value={studentId}
        onChange={(id) => navigate({ to: "/grades", search: { student: id } })}
      />
      <ClassDetails
        key={studentId}
        studentId={studentId}
        selected={search.class}
      />
    </Page>
  )
}

function ClassDetails({
  studentId,
  selected,
}: {
  studentId: string
  selected?: string
}) {
  const { t } = useTranslation()
  const me = useMe()
  const grades = useStudentGrades(studentId)
  const trend = useGradeTrend(studentId)
  const todo = useTodo(studentId)
  if (!grades.data) return <ListSkeleton rows={6} />

  const current =
    grades.data.find((g) => g.section.id === selected) ?? grades.data[0]
  const pointsFor = (sectionId: string) =>
    trend.data?.find((x) => x.sectionId === sectionId)?.points ?? []
  /** Change over the last two weeks of graded work, in percentage points. */
  const change = (sectionId: string) => {
    const pts = pointsFor(sectionId)
    if (pts.length < 2) return null
    const recent = pts.at(-1)!
    const before =
      [...pts].reverse().find((p) => p.date <= addDays(me.today, -14)) ??
      pts[0]!
    return Math.round((recent.percent - before.percent) * 10) / 10
  }

  return (
    <div className="grid grid-cols-1 gap-8 lg:grid-cols-[2fr_3fr]">
      <PageSection title={t("grades.classes")}>
        <ul className="flex flex-col gap-2">
          {grades.data.map((g) => {
            const delta = change(g.section.id)
            const active = g.section.id === current?.section.id
            return (
              <li key={g.section.id}>
                <Link
                  to="/grades"
                  search={{ student: studentId, class: g.section.id }}
                  aria-current={active ? "true" : undefined}
                  className="flex items-center gap-3 rounded-xl border bg-card p-3 outline-none hover:bg-muted/60 focus-visible:ring-2 focus-visible:ring-ring aria-[current]:border-primary aria-[current]:ring-1 aria-[current]:ring-primary"
                >
                  <span className="flex size-10 shrink-0 items-center justify-center rounded-lg bg-secondary font-heading font-semibold text-secondary-foreground">
                    {g.letter ?? "–"}
                  </span>
                  <span className="flex min-w-0 flex-1 flex-col">
                    <span className="truncate font-medium">
                      {g.section.courseName}
                    </span>
                    <span className="text-sm text-muted-foreground">
                      {g.percent === null
                        ? t("grades.noneYet")
                        : percent(g.percent)}
                    </span>
                  </span>
                  {delta !== null && delta !== 0 && <Change delta={delta} />}
                  {g.missingCount > 0 && (
                    <Badge variant="destructive">
                      {t("grades.missing", { count: g.missingCount })}
                    </Badge>
                  )}
                </Link>
              </li>
            )
          })}
        </ul>
      </PageSection>

      {current && (
        <div className="flex flex-col gap-8">
          <PageSection
            title={current.section.courseName}
            description={current.teacherNames.join(", ")}
          >
            <div className="flex items-baseline gap-3">
              <span className="font-heading text-5xl font-semibold">
                {current.letter ?? "–"}
              </span>
              <span className="text-xl text-muted-foreground">
                {current.percent === null
                  ? t("grades.noneYet")
                  : percent(current.percent)}
              </span>
            </div>
            {pointsFor(current.section.id).length > 1 ? (
              <GradeTrendChart
                points={pointsFor(current.section.id)}
                label={t("grades.trendLabel", {
                  course: current.section.courseName,
                })}
              />
            ) : (
              <p className="text-sm text-muted-foreground">
                {t("grades.trendSoon")}
              </p>
            )}
          </PageSection>
          <PageSection
            title={t("grades.toRaise")}
            description={t("grades.toRaiseDetail")}
          >
            {todo.data ? (
              <TodoList
                items={todo.data.filter(
                  (x) => x.section.id === current.section.id
                )}
                today={me.today}
              />
            ) : (
              <ListSkeleton rows={2} />
            )}
          </PageSection>
          <PageSection title={t("grades.recent")}>
            {current.recent.length === 0 ? (
              <p className="text-sm text-muted-foreground">
                {t("grades.noneYet")}
              </p>
            ) : (
              <ul className="flex flex-col divide-y rounded-xl border bg-card">
                {current.recent.map(({ lineItem, result }) => (
                  <li key={result.id} className="flex items-center gap-3 p-3">
                    <span className="flex min-w-0 flex-1 flex-col">
                      <span className="truncate font-medium">
                        {lineItem.title}
                      </span>
                      <span className="text-sm text-muted-foreground">
                        {shortDate(result.gradedAt!)}
                        {result.comment ? ` · “${result.comment}”` : ""}
                      </span>
                    </span>
                    <span className="font-heading font-semibold tabular-nums">
                      {result.score}/{lineItem.pointsPossible}
                    </span>
                  </li>
                ))}
              </ul>
            )}
          </PageSection>
        </div>
      )}
    </div>
  )
}

/** Up or down since two weeks ago. An arrow and a word, not colour alone. */
function Change({ delta }: { delta: number }) {
  const { t } = useTranslation()
  const up = delta > 0
  const Icon = up ? ArrowUpIcon : ArrowDownIcon
  return (
    <span
      className={
        up
          ? "flex items-center text-sm text-success"
          : "flex items-center text-sm text-destructive"
      }
    >
      <Icon className="size-4" aria-hidden />
      <span className="sr-only">{up ? t("grades.up") : t("grades.down")}</span>
      {Math.abs(delta)}
    </span>
  )
}
