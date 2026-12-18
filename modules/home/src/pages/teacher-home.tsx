import { errorKind, mayInClass, mayPostToStaff, type Section } from "@school-os/contract";
import { Link } from "@tanstack/react-router";
import { ChevronRightIcon } from "lucide-react";
import { useTranslation } from "react-i18next";
import { WorkKindIcon } from "@school-os/ui/components/work-kind";
import { Badge } from "@school-os/ui/components/badge";
import { Button } from "@school-os/ui/components/button";
import { Page, PageHeader, PageSection } from "@school-os/ui/components/page";
import { statusIcon } from "@school-os/ui/lib/icons";

import { clock, firstName, greetingKey, longDate, relativeDay } from "@school-os/ui/lib/format";
import { UpcomingEvents } from "../widgets/upcoming-events.tsx";
import { StaffLinks } from "../widgets/staff-links.tsx";
import { AnnouncementList } from "../widgets/announcement-list.tsx";
import { NewAnnouncementButton } from "../widgets/announcement-form.tsx";
import { ListSkeleton } from "@school-os/ui/components/list-skeleton";
import { QueryError } from "@school-os/ui/components/query-error";
import { useMe, useTeacherHome } from "../hooks.ts";

/**
 * A teacher's day starts with attendance, then grading. Today's classes come
 * first, and a class still waiting for attendance gets the only primary button.
 */
export function TeacherHome() {
  const { t } = useTranslation();
  const me = useMe();
  const home = useTeacherHome();
  const data = home.data;
  const error = home.isError && <QueryError kind={errorKind(home.error)} onRetry={home.refetch} />;
  // Only the first class still waiting for attendance gets the loud status.
  const mayTake = (s: Section) => mayInClass(me.person, s, "takeAttendance");
  const nextToTake = data?.today.find((c) => !c.taken && mayTake(c.section))?.section;

  return (
    <Page>
      <PageHeader
        title={t(greetingKey(), { name: firstName(me.person) })}
        description={longDate(me.today)}
      />
      <div className="grid grid-cols-1 gap-8 lg:grid-cols-[minmax(0,3fr)_minmax(0,2fr)]">
        <div className="flex flex-col gap-8">
          <PageSection title={t("home.teacher.today")}>
            {home.isError ? (
              error
            ) : data ? (
              <ul className="flex flex-col divide-y rounded-xl border bg-card">
                {data.today.map(({ section: s, taken }) => (
                  <TodayClass
                    key={s.id}
                    section={s}
                    taken={taken}
                    isNext={s.id === nextToTake?.id}
                    mayTake={mayTake(s)}
                  />
                ))}
              </ul>
            ) : (
              error || <ListSkeleton rows={4} />
            )}
          </PageSection>
          <PageSection title={t("home.teacher.toGrade")}>
            {home.isError ? (
              error
            ) : !data ? (
              <ListSkeleton />
            ) : data.toGrade.length === 0 ? (
              <p className="text-sm text-muted-foreground">{t("home.teacher.nothingToGrade")}</p>
            ) : (
              <ul className="flex flex-col divide-y rounded-xl border bg-card">
                {data.toGrade.map(({ lineItem, section, waiting }) => (
                  <li key={lineItem.id}>
                    <Link
                      to="/classes/$sectionId/grades"
                      params={{ sectionId: section.id }}
                      className="flex items-center gap-3 p-3 outline-none hover:bg-muted/60 focus-visible:ring-2 focus-visible:ring-ring"
                    >
                      <WorkKindIcon kind={lineItem.kind} />
                      <span className="flex min-w-0 flex-1 flex-col">
                        <span className="truncate font-medium">{lineItem.title}</span>
                        <span className="truncate text-sm text-muted-foreground">
                          {t(`work.kind.${lineItem.kind}`)} · {section.courseName} ·{" "}
                          {t("home.teacher.due", {
                            when: relativeDay(lineItem.dueAt, me.today),
                          })}
                        </span>
                      </span>
                      <Badge variant="secondary">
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
          <PageSection
            title={t("home.announcements")}
            actions={mayPostToStaff(me.person) && <NewAnnouncementButton />}
          >
            {home.isError ? (
              error
            ) : data ? (
              <AnnouncementList items={data.announcements} today={me.today} />
            ) : (
              <ListSkeleton rows={2} />
            )}
          </PageSection>
          <PageSection title={t("home.teacher.messages")}>
            {home.isError ? (
              error
            ) : !data ? (
              <ListSkeleton rows={2} />
            ) : data.unread.length === 0 ? (
              <p className="text-sm text-muted-foreground">{t("home.teacher.noNewMessages")}</p>
            ) : (
              <ul className="flex flex-col gap-2">
                {data.unread.map((th) => (
                  <li key={th.id}>
                    <Link
                      to="/inbox"
                      search={{ c: th.id }}
                      className="flex flex-col rounded-xl border bg-card p-3 hover:bg-muted/60"
                    >
                      <span dir="auto" className="font-medium">
                        {th.subject}
                      </span>
                      <span dir="auto" className="line-clamp-2 text-sm text-muted-foreground">
                        {th.last}
                      </span>
                    </Link>
                  </li>
                ))}
              </ul>
            )}
          </PageSection>
          <StaffLinks />
          <PageSection title={t("home.comingUp")}>
            {home.isError ? (
              error
            ) : data ? (
              <UpcomingEvents events={data.events} />
            ) : (
              <ListSkeleton />
            )}
          </PageSection>
        </div>
      </div>
    </Page>
  );
}

function TodayClass({
  section,
  taken,
  isNext,
  mayTake,
}: {
  section: Section;
  taken?: boolean | undefined;
  isNext: boolean;
  mayTake: boolean;
}) {
  const { t } = useTranslation();
  return (
    <li className="flex flex-wrap items-center gap-3 p-3">
      <span className="w-20 shrink-0 text-sm text-muted-foreground tabular-nums">
        {clock(section.startsAt)}
      </span>
      <span className="flex min-w-40 flex-1 flex-col">
        <Link
          to="/classes/$sectionId"
          params={{ sectionId: section.id }}
          className="truncate font-medium hover:underline"
        >
          {section.courseName}
        </Link>
        <span className="text-sm text-muted-foreground">
          {section.room} · {t("home.teacher.students", { count: section.studentIds.length })}
        </span>
      </span>
      {taken ? (
        <span className="flex items-center gap-1 text-sm text-success">
          <statusIcon.success className="size-4" aria-hidden />
          {t("home.teacher.attendanceTaken")}
        </span>
      ) : (
        mayTake && (
          <Button
            size="sm"
            variant={isNext ? "default" : "outline"}
            render={<Link to="/classes/$sectionId/attendance" params={{ sectionId: section.id }} />}
          >
            {t("home.teacher.takeAttendance")}
          </Button>
        )
      )}
    </li>
  );
}
