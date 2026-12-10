import { periodOn, type Person } from "@school-os/contract";
import { useNavigate } from "@tanstack/react-router";
import { useTranslation } from "react-i18next";
import { Page, PageHeader, PageSection } from "@school-os/ui/components/page";

import { AnnouncementList } from "../widgets/announcement-list.tsx";
import { TodoList } from "../widgets/todo-list.tsx";
import { AttendanceSummary } from "../widgets/attendance-summary.tsx";
import { UpcomingEvents } from "../widgets/upcoming-events.tsx";
import { Attention, type AttentionItem } from "../widgets/attention.tsx";
import { ChildSwitcher } from "../widgets/child-switcher.tsx";
import { ListSkeleton } from "@school-os/ui/components/list-skeleton";
import { GradeList } from "../widgets/grade-list.tsx";
import { addDays, firstName, greetingKey, longDate } from "@school-os/ui/lib/format";
import {
  useAnnouncements,
  useEvents,
  useMe,
  useStudentAttendance,
  useStudentGrades,
  useThreads,
  useTodo,
} from "../hooks.ts";

/**
 * A parent opens to one child at a time: what needs them first, then work due,
 * grades, notices and what's coming. The sibling switcher is one tap (docs/features.md).
 */
export function ParentHome({ studentId }: { studentId?: string | undefined }) {
  const { t } = useTranslation();
  const me = useMe();
  const navigate = useNavigate();
  const child = me.students.find((s) => s.id === studentId) ?? me.students[0];

  return (
    <Page>
      <PageHeader
        title={t(greetingKey(), { name: firstName(me.person) })}
        description={longDate(me.today)}
      />
      <ChildSwitcher
        students={me.students}
        value={child?.id}
        onChange={(id) => navigate({ to: "/", search: { student: id } })}
      />
      {child ? (
        <ChildOverview key={child.id} child={child} />
      ) : (
        <p>{t("home.parent.noChildren")}</p>
      )}
    </Page>
  );
}

function ChildOverview({ child }: { child: Person }) {
  const { t } = useTranslation();
  const me = useMe();
  const grades = useStudentGrades(child.id);
  const todo = useTodo(child.id);
  const attendance = useStudentAttendance(child.id);
  const announcements = useAnnouncements(child.id);
  const events = useEvents(me.today, addDays(me.today, 21), child.id);
  const threads = useThreads();
  const name = firstName(child);

  const attention: AttentionItem[] = [];
  // An emergency alert from today leads, above everything about the child (#23).
  for (const a of announcements.data ?? []) {
    if (a.urgent && a.publishedAt.startsWith(me.today))
      attention.push({
        id: a.id,
        tone: "urgent",
        title: a.title,
        detail: a.body,
      });
  }
  const unreadAboutChild = (threads.data ?? []).filter(
    (th) => th.studentId === child.id && th.unread && !th.archived,
  );
  const todayRecord = attendance.data?.records.find((r) => r.date === me.today);
  // The office's message about today's absence is answered from the absence item, not listed twice.
  let absenceThreadId: string | undefined;
  if (
    todayRecord &&
    (todayRecord.status === "absent" || todayRecord.status === "tardy") &&
    !todayRecord.reason
  ) {
    absenceThreadId = unreadAboutChild.find((th) =>
      th.participantIds.some((id) => id.startsWith("staff-office")),
    )?.id;
    attention.push({
      id: "absent-today",
      tone: "urgent",
      title: t(`home.parent.${todayRecord.status}Today`, { name }),
      detail: t("home.parent.tellOffice"),
      // shortcut: replying to the office's message is the reason; a reason form comes with the attendance port.
      ...(absenceThreadId && {
        action: {
          label: t("home.parent.giveReason"),
          link: { to: "/inbox", search: { c: absenceThreadId } },
        },
      }),
    });
  }
  for (const th of unreadAboutChild) {
    if (th.id === absenceThreadId) continue;
    attention.push({
      id: th.id,
      tone: "info",
      title: t("home.parent.newMessage", { subject: th.subject }),
      detail: th.messages.at(-1)?.body,
      action: { label: t("home.parent.read"), link: { to: "/inbox", search: { c: th.id } } },
    });
  }
  const missing = grades.data?.reduce((n, g) => n + g.missingCount, 0) ?? 0;
  if (missing > 0) {
    attention.push({
      id: "missing",
      tone: "warning",
      title: t("home.parent.missingWork", { name, count: missing }),
      detail: t("home.parent.missingWorkDetail"),
      action: {
        label: t("home.parent.seeGrades"),
        link: { to: "/grades", search: { student: child.id } },
      },
    });
  }

  const loadingAttention = grades.isPending || attendance.isPending || threads.isPending;
  return (
    <>
      <PageSection title={t("home.needsYou")}>
        {loadingAttention ? <ListSkeleton rows={1} /> : <Attention items={attention} />}
      </PageSection>
      <div className="grid grid-cols-1 gap-8 lg:grid-cols-[minmax(0,3fr)_minmax(0,2fr)]">
        <div className="flex flex-col gap-8">
          <PageSection title={t("home.dueSoon", { name })}>
            {todo.data ? (
              <TodoList items={todo.data} today={me.today} limit={6} studentId={child.id} />
            ) : (
              <ListSkeleton />
            )}
          </PageSection>
          <PageSection
            title={t("home.grades")}
            description={periodOn(me.school.gradingPeriods, me.today)?.name}
          >
            {grades.data ? (
              <GradeList grades={grades.data} studentId={child.id} />
            ) : (
              <ListSkeleton rows={5} />
            )}
          </PageSection>
        </div>
        <div className="flex flex-col gap-8">
          <PageSection title={t("home.announcements")}>
            {announcements.data ? (
              <AnnouncementList items={announcements.data} today={me.today} />
            ) : (
              <ListSkeleton />
            )}
          </PageSection>
          <PageSection title={t("home.comingUp")}>
            {events.data ? <UpcomingEvents events={events.data} /> : <ListSkeleton />}
          </PageSection>
          <PageSection title={t("home.attendance")} description={t("home.thisQuarter")}>
            {attendance.data ? (
              <AttendanceSummary summary={attendance.data.summary} />
            ) : (
              <ListSkeleton rows={1} />
            )}
          </PageSection>
        </div>
      </div>
    </>
  );
}
