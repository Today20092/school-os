import { Link, useNavigate } from "@tanstack/react-router";
import { hasRole, periodOn } from "@school-os/contract";
import { ArrowDownIcon, ArrowUpIcon } from "lucide-react";
import { useTranslation } from "react-i18next";
import { WorkKindIcon } from "@school-os/ui/components/work-kind";
import { Badge } from "@school-os/ui/components/badge";
import { Button } from "@school-os/ui/components/button";
import { ErrorText } from "@school-os/ui/components/error-text";
import { ListSkeleton } from "@school-os/ui/components/list-skeleton";
import { PageHeader, PageSection } from "@school-os/ui/components/page";
import { addDays, firstName, percent, shortDate } from "@school-os/ui/lib/format";

import { GradeTrendChart } from "../charts.tsx";
import { ChildSwitcher, TodoList } from "@school-os/module-home";
import { useGradeTrend, useMe, useStudentGrades, useTodo } from "../hooks.ts";

/**
 * "How am I doing": for each class, the grade, which way it is moving, and the
 * one thing that would help most (missing work to turn in). Students and parents see the same page,
 * only for the students `core.me` gives them (themself, or their own children).
 */
export function GradesPage({
  studentId: wanted,
  classId,
}: {
  studentId?: string | undefined;
  classId?: string | undefined;
}) {
  const { t } = useTranslation();
  const me = useMe();
  const navigate = useNavigate();
  const student = me.students.find((s) => s.id === wanted) ?? me.students[0];
  if (!student) return null;
  return (
    <div className="flex flex-col gap-8">
      <PageHeader
        title={
          hasRole(me.person, "student")
            ? t("classes.grades.titleSelf")
            : t("classes.grades.titleChild", { name: firstName(student) })
        }
        description={periodOn(me.school.gradingPeriods, me.today)?.name}
      />
      <ChildSwitcher
        students={me.students}
        value={student.id}
        onChange={(id) => void navigate({ to: "/grades", search: { student: id } })}
      />
      <ClassDetails key={student.id} studentId={student.id} selected={classId} />
    </div>
  );
}

function ClassDetails({
  studentId,
  selected,
}: {
  studentId: string;
  selected: string | undefined;
}) {
  const { t } = useTranslation();
  const me = useMe();
  const grades = useStudentGrades(studentId);
  const trend = useGradeTrend(studentId);
  const todo = useTodo(studentId);
  if (grades.isError)
    return (
      <div className="flex flex-col items-start gap-2">
        <ErrorText>{t("grades.loadFailed")}</ErrorText>
        <Button variant="outline" onClick={() => void grades.refetch()}>
          {t("appError.retry")}
        </Button>
      </div>
    );
  if (!grades.data) return <ListSkeleton rows={6} />;

  const current = grades.data.find((g) => g.section.id === selected) ?? grades.data[0];
  const pointsFor = (sectionId: string) =>
    trend.data?.find((x) => x.sectionId === sectionId)?.points ?? [];
  /** Change over the last two weeks of graded work, in percentage points. */
  const change = (sectionId: string) => {
    const pts = pointsFor(sectionId);
    const recent = pts.at(-1);
    const before = [...pts].reverse().find((p) => p.date <= addDays(me.today, -14)) ?? pts[0];
    if (pts.length < 2 || !recent || !before) return null;
    return Math.round((recent.percent - before.percent) * 10) / 10;
  };

  return (
    <div className="grid grid-cols-1 gap-8 lg:grid-cols-[2fr_3fr]">
      <PageSection title={t("classes.grades.classes")}>
        <ul className="flex flex-col gap-2">
          {grades.data.map((g) => {
            const delta = change(g.section.id);
            const active = g.section.id === current?.section.id;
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
                    <span className="truncate font-medium">{g.section.courseName}</span>
                    <span className="text-sm text-muted-foreground">
                      {g.percent === null ? t("classes.grades.noneYet") : percent(g.percent)}
                    </span>
                  </span>
                  {delta !== null && delta !== 0 && <Change delta={delta} />}
                  {g.missingCount > 0 && (
                    <Badge variant="destructive">
                      {t("classes.grades.missing", { count: g.missingCount })}
                    </Badge>
                  )}
                </Link>
              </li>
            );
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
              <span className="font-heading text-5xl font-semibold">{current.letter ?? "–"}</span>
              <span className="text-xl text-muted-foreground">
                {current.percent === null ? t("classes.grades.noneYet") : percent(current.percent)}
              </span>
            </div>
            {pointsFor(current.section.id).length > 1 ? (
              <GradeTrendChart
                points={pointsFor(current.section.id)}
                label={t("classes.grades.trendLabel", { course: current.section.courseName })}
              />
            ) : (
              <p className="text-sm text-muted-foreground">{t("classes.grades.trendSoon")}</p>
            )}
          </PageSection>
          <PageSection
            title={t("classes.grades.toRaise")}
            description={t("classes.grades.toRaiseDetail")}
          >
            {todo.data ? (
              <TodoList
                items={todo.data.filter((x) => x.section.id === current.section.id)}
                today={me.today}
              />
            ) : (
              <ListSkeleton rows={2} />
            )}
          </PageSection>
          <PageSection title={t("classes.grades.recent")}>
            {current.recent.length === 0 ? (
              <p className="text-sm text-muted-foreground">{t("classes.grades.noneYet")}</p>
            ) : (
              <ul className="flex flex-col divide-y rounded-xl border bg-card">
                {current.recent.map(({ lineItem, result }) => (
                  <li key={result.id} className="flex items-center gap-3 p-3">
                    <WorkKindIcon kind={lineItem.kind} />
                    <span className="flex min-w-0 flex-1 flex-col">
                      <span className="truncate font-medium" dir="auto">
                        {lineItem.title}
                      </span>
                      <span className="text-sm text-muted-foreground">
                        {t(`work.kind.${lineItem.kind}`)}
                        {result.gradedAt && ` · ${shortDate(result.gradedAt)}`}
                        {result.comment && (
                          <>
                            {" · “"}
                            <bdi>{result.comment}</bdi>
                            {"”"}
                          </>
                        )}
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
  );
}

/** Up or down since two weeks ago. An arrow and a word, not colour alone. */
function Change({ delta }: { delta: number }) {
  const { t } = useTranslation();
  const up = delta > 0;
  const Icon = up ? ArrowUpIcon : ArrowDownIcon;
  return (
    // Neutral: a trend is not a status (no status icon), so the arrow shape carries the meaning.
    <span className="flex items-center text-sm text-muted-foreground">
      <Icon className="size-4" aria-hidden />
      <span className="sr-only">{up ? t("classes.grades.up") : t("classes.grades.down")}</span>
      {Math.abs(delta)}
    </span>
  );
}
