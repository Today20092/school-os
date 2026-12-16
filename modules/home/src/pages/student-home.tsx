import { errorKind } from "@school-os/contract";
import { Link } from "@tanstack/react-router";
import { ChevronRightIcon } from "lucide-react";
import { useTranslation } from "react-i18next";
import { WorkKindIcon } from "@school-os/ui/components/work-kind";
import { Badge } from "@school-os/ui/components/badge";
import { Page, PageHeader, PageSection } from "@school-os/ui/components/page";

import { firstName, greetingKey, longDate, relativeDay } from "@school-os/ui/lib/format";
import { AnnouncementList } from "../widgets/announcement-list.tsx";
import { TodoList } from "../widgets/todo-list.tsx";
import { UpcomingEvents } from "../widgets/upcoming-events.tsx";
import { ListSkeleton } from "@school-os/ui/components/list-skeleton";
import { QueryError } from "@school-os/ui/components/query-error";
import { useMe, useStudentHome } from "../hooks.ts";

/**
 * Grades 6–12. Students told us they don't know what's due, so the to-do list is
 * the loudest thing; recent grades and notices come after it.
 */
export function StudentHome() {
  const { t } = useTranslation();
  const me = useMe();
  const home = useStudentHome();
  const data = home.data;
  const error = home.isError && <QueryError kind={errorKind(home.error)} onRetry={home.refetch} />;

  const overdue = data?.todo.filter((x) => x.state === "overdue").length ?? 0;
  const dueToday = data?.todo.filter((x) => x.state === "dueToday").length ?? 0;

  return (
    <Page>
      <PageHeader
        title={t(greetingKey(), { name: firstName(me.person) })}
        description={data ? t("home.student.summary", { overdue, dueToday }) : longDate(me.today)}
      />
      <div className="grid grid-cols-1 gap-8 lg:grid-cols-[minmax(0,3fr)_minmax(0,2fr)]">
        <PageSection title={t("home.student.todo")}>
          {data ? (
            <TodoList items={data.todo} today={me.today} />
          ) : (
            error || <ListSkeleton rows={5} />
          )}
        </PageSection>
        <div className="flex flex-col gap-8">
          <PageSection title={t("home.student.recentGrades")}>
            {data ? (
              <ul className="flex flex-col divide-y overflow-hidden rounded-xl border bg-card">
                {data.recentGrades.map(({ lineItem, result, course, sectionId }) => (
                  <li key={result.id}>
                    <Link
                      to="/grades"
                      search={{ class: sectionId }}
                      className="flex items-center gap-3 p-3 outline-none hover:bg-muted/60 focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset"
                    >
                      <WorkKindIcon kind={lineItem.kind} />
                      <span className="flex min-w-0 flex-1 flex-col">
                        <span className="truncate font-medium">{lineItem.title}</span>
                        <span className="truncate text-sm text-muted-foreground">
                          {t(`work.kind.${lineItem.kind}`)} · {course} ·{" "}
                          {result.gradedAt && relativeDay(result.gradedAt, me.today)}
                        </span>
                      </span>
                      <span className="shrink-0 font-semibold tabular-nums">
                        {result.score}/{lineItem.pointsPossible}
                      </span>
                      {result.status === "late" && (
                        <Badge variant="warning">{t("grades.late")}</Badge>
                      )}
                      <ChevronRightIcon
                        className="size-4 shrink-0 text-muted-foreground rtl:rotate-180"
                        aria-hidden
                      />
                    </Link>
                  </li>
                ))}
              </ul>
            ) : (
              error || <ListSkeleton />
            )}
          </PageSection>
          <PageSection title={t("home.announcements")}>
            {data ? (
              <AnnouncementList items={data.announcements} today={me.today} />
            ) : (
              error || <ListSkeleton />
            )}
          </PageSection>
          <PageSection title={t("home.comingUp")}>
            {data ? <UpcomingEvents events={data.events} /> : error || <ListSkeleton />}
          </PageSection>
        </div>
      </div>
    </Page>
  );
}
