import { Link, useNavigate } from "@tanstack/react-router";
import { errorKind, hasRole, periodOn, scoreAsCounted } from "@school-os/contract";
import { ArrowDownIcon, ArrowUpIcon } from "lucide-react";
import { useTranslation } from "react-i18next";
import { WorkKindIcon } from "@school-os/ui/components/work-kind";
import { Alert, AlertDescription, AlertTitle } from "@school-os/ui/components/alert";
import { Badge } from "@school-os/ui/components/badge";
import { Button } from "@school-os/ui/components/button";
import { ListSkeleton } from "@school-os/ui/components/list-skeleton";
import { PageHeader, PageSection } from "@school-os/ui/components/page";
import { QueryError } from "@school-os/ui/components/query-error";
import { firstName, longDate, percent, shortDate } from "@school-os/ui/lib/format";
import { statusIcon } from "@school-os/ui/lib/icons";

import { GradeTrendChart } from "../charts.tsx";
import { AttendanceSummary, ChildSwitcher, TodoList } from "@school-os/module-home";
import { useGradeTrend, useMe, useStudentAttendance, useStudentGrades, useTodo } from "../hooks.ts";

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
  if (!student)
    return (
      <div className="flex flex-col gap-8">
        <PageHeader title={t("nav.grades")} />
        <p className="text-muted-foreground">
          {hasRole(me.person, "parent")
            ? t("home.parent.noChildren")
            : t("classes.grades.notAllowed")}
        </p>
      </div>
    );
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
  const attendance = useStudentAttendance(studentId);
  // Missing work stays on a left child's record, but nothing asks for it (issue 925).
  const student = me.students.find((s) => s.id === studentId);
  const left = student?.left;
  if (!grades.data)
    return grades.isError ? (
      <QueryError kind={errorKind(grades.error)} onRetry={grades.refetch} />
    ) : (
      <ListSkeleton rows={6} />
    );

  const current = grades.data.find((g) => g.section.id === selected) ?? grades.data[0];
  const pointsFor = (sectionId: string) =>
    trend.data?.find((x) => x.sectionId === sectionId)?.points ?? [];

  return (
    <div className="grid grid-cols-1 gap-8 lg:grid-cols-[2fr_3fr]">
      {student?.left && (
        <Alert className="lg:col-span-2">
          <statusIcon.info aria-hidden="true" />
          <AlertTitle>
            {hasRole(me.person, "student")
              ? t("classes.grades.leftSelf")
              : t("classes.grades.leftChild", { name: firstName(student) })}
          </AlertTitle>
          <AlertDescription>
            {student.lastDay &&
              `${t("classes.people.lastDay", { date: longDate(student.lastDay) })}. `}
            {t("classes.grades.leftDetail")}
          </AlertDescription>
        </Alert>
      )}
      <div className="flex min-w-0 flex-col gap-8">
        <PageSection title={t("classes.grades.classes")}>
          <ul className="flex flex-col gap-2">
            {grades.data.map((g) => {
              const delta = trend.data?.find((x) => x.sectionId === g.section.id)?.change ?? null;
              const active = g.section.id === current?.section.id;
              return (
                <li key={g.section.id}>
                  <Link
                    to="/grades"
                    search={{ student: studentId, class: g.section.id }}
                    aria-current={active ? "true" : undefined}
                    className="flex items-center gap-3 large-text:flex-wrap rounded-xl border bg-card p-3 outline-none hover:bg-muted/60 focus-visible:ring-2 focus-visible:ring-ring aria-[current]:border-primary aria-[current]:ring-1 aria-[current]:ring-primary"
                  >
                    <span className="flex size-10 shrink-0 items-center justify-center rounded-lg bg-secondary font-semibold text-secondary-foreground">
                      {g.letter ?? "–"}
                    </span>
                    <span className="flex min-w-0 flex-1 flex-col large-text:min-w-auto large-text:max-w-full">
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
        <PageSection title={t("home.attendance")} description={t("home.thisQuarter")}>
          {attendance.data ? (
            <AttendanceSummary summary={attendance.data.summary} />
          ) : attendance.isError ? (
            <QueryError kind={errorKind(attendance.error)} onRetry={attendance.refetch} />
          ) : (
            <ListSkeleton rows={1} />
          )}
        </PageSection>
      </div>

      {current && (
        <div className="flex flex-col gap-8">
          <PageSection
            title={current.section.courseName}
            description={current.teacherNames.join(", ")}
            actions={
              <Button
                variant="outline"
                render={
                  <Link
                    to="/classes/$sectionId/student/$studentId"
                    params={{ sectionId: current.section.id, studentId }}
                  />
                }
              >
                {t("classes.grades.openClass")}
              </Button>
            }
          >
            <div className="flex items-baseline gap-3">
              <span className="text-5xl font-semibold">{current.letter ?? "–"}</span>
              <span className="text-xl text-muted-foreground">
                {current.percent === null ? t("classes.grades.noneYet") : percent(current.percent)}
              </span>
            </div>
            {!trend.data ? (
              trend.isError && <QueryError kind={errorKind(trend.error)} onRetry={trend.refetch} />
            ) : pointsFor(current.section.id).length > 1 ? (
              <GradeTrendChart
                points={pointsFor(current.section.id)}
                label={t("classes.grades.trendLabel", { course: current.section.courseName })}
              />
            ) : (
              <p className="text-sm text-muted-foreground">{t("classes.grades.trendSoon")}</p>
            )}
          </PageSection>
          {!left && (
            <PageSection
              title={t("classes.grades.toRaise")}
              description={t("classes.grades.toRaiseDetail")}
            >
              {todo.data ? (
                <TodoList
                  items={todo.data.filter((x) => x.section.id === current.section.id)}
                  today={me.today}
                />
              ) : todo.isError ? (
                <QueryError kind={errorKind(todo.error)} onRetry={todo.refetch} />
              ) : (
                <ListSkeleton rows={2} />
              )}
            </PageSection>
          )}
          <PageSection title={t("classes.grades.recent")}>
            {current.recent.length === 0 ? (
              <p className="text-sm text-muted-foreground">{t("classes.grades.noneYet")}</p>
            ) : (
              <ul className="flex flex-col divide-y rounded-xl border bg-card">
                {current.recent.map(({ lineItem, result }) => {
                  // The score as it counts, after the class's late and missing rules (issue 204).
                  const counted = scoreAsCounted(result, lineItem, current.rules, current.dueDates);
                  return (
                    <li key={result.id} className="flex items-center gap-3 p-3">
                      <WorkKindIcon kind={lineItem.kind} />
                      <span className="flex min-w-0 flex-1 flex-col">
                        <span className="truncate font-medium" dir="auto">
                          {lineItem.title}
                        </span>
                        <span className="text-sm text-muted-foreground">
                          {t(`work.kind.${lineItem.kind}`)}
                          {result.gradedAt && ` · ${shortDate(result.gradedAt)}`}
                          {result.status === "missing" && ` · ${t("classes.grades.missingWork")}`}
                          {counted.beforePenalty !== null &&
                            ` · ${t("classes.grades.latePenalty", { score: counted.beforePenalty })}`}
                          {result.comment && (
                            <>
                              {" · “"}
                              <bdi>{result.comment}</bdi>
                              {"”"}
                            </>
                          )}
                        </span>
                      </span>
                      <span className="font-semibold tabular-nums">
                        {counted.score}/{lineItem.pointsPossible}
                      </span>
                    </li>
                  );
                })}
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
