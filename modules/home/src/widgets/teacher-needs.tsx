import { errorKind, mayInClass, type TeacherHomeData } from "@school-os/contract";
import { useTranslation } from "react-i18next";
import { QueryError } from "@school-os/ui/components/query-error";
import { clock, personName, relativeDay } from "@school-os/ui/lib/format";
import { classToolIcon, messageIcon, senderIcon, workKindIcon } from "@school-os/ui/lib/icons";
import { useSchoolClock } from "@school-os/ui/lib/school-clock";

import { useMe, useTeacherHome } from "../hooks.ts";
import { useMemoNeedRows } from "./memo-needs.tsx";
import { NeedsYou, type NeedRow } from "./needs-you.tsx";
import { useStepNeedRows } from "./step-needs.tsx";

/** A teacher's "Needs you": registers, the memo and project steps, then families, Staff Hub and grading. */
export default function TeacherNeeds() {
  const home = useTeacherHome();
  const memo = useMemoNeedRows();
  const steps = useStepNeedRows();
  if (home.data && !memo.isPending && !steps.isPending)
    return <TeacherRows data={home.data} readAt={home.dataUpdatedAt} memo={memo} steps={steps} />;
  return (
    <NeedsYou
      rows={undefined}
      error={home.isError && <QueryError kind={errorKind(home.error)} onRetry={home.refetch} />}
    />
  );
}

function TeacherRows({
  data,
  readAt,
  memo,
  steps,
}: {
  data: TeacherHomeData;
  readAt: number;
  memo: ReturnType<typeof useMemoNeedRows>;
  steps: ReturnType<typeof useStepNeedRows>;
}) {
  const { t } = useTranslation();
  const me = useMe();
  // Attendance can only be taken on the day, so today's started classes are all there can be.
  const minute = Math.floor(useSchoolClock(data.now, readAt, 15_000) / 60);
  const missing = data.meetings.flatMap((m) =>
    m.kind === "class" &&
    m.register === "missing" &&
    m.section.startsAt <= minute &&
    mayInClass(me.person, m.section, "takeAttendance")
      ? [m.section]
      : [],
  );
  const on = (s: { endsAt: number }) => minute < s.endsAt;
  const rows: NeedRow[] = missing
    .toSorted((a, b) => Number(on(b)) - Number(on(a)))
    .map((s) => ({
      id: s.id,
      kind: "attendance",
      icon: classToolIcon.attendance,
      tone: "warning",
      title: t("home.needs.attendance", { course: s.courseName }),
      detail: (
        <>
          <bdi>
            {on(s) ? t("home.needs.onNow") : t("home.needs.started", { time: clock(s.startsAt) })}
          </bdi>
          {s.room && (
            <>
              {" · "}
              <bdi>{s.room}</bdi>
            </>
          )}
        </>
      ),
      link: { to: "/classes/$sectionId/attendance", params: { sectionId: s.id } },
    }));

  for (const m of data.messages) {
    const excerpt = <bdi>{m.excerpt}</bdi>;
    if (m.kind === "family") {
      const role = t(`home.needs.role.${m.role}`);
      rows.push({
        id: m.threadId,
        kind: "family",
        icon: messageIcon.message,
        // Teachers know the child, not always the parent, so the child's name leads.
        title: (m.about && m.role !== "student"
          ? [personName(m.about), role, personName(m.from)]
          : [personName(m.from), role]
        ).join(" · "),
        detail: excerpt,
        link: { to: "/inbox", search: { c: m.threadId } },
      });
    } else
      rows.push({
        id: m.messageId,
        kind: "staffHub",
        icon: senderIcon.staff,
        title: `${m.from ? personName(m.from) : t("staffHub.former")} · ${t("nav.staffHub")}`,
        detail: excerpt,
        link: { to: "/staff-hub", search: { topic: m.topicId, message: m.messageId } },
      });
  }

  const { waiting, oldest } = data.grading;
  if (oldest)
    rows.push({
      id: "grading",
      kind: "grading",
      icon: workKindIcon[oldest.lineItem.kind],
      title: t("home.needs.grading", { count: waiting }),
      detail: t("home.needs.oldest", {
        title: oldest.lineItem.title,
        course: oldest.section.courseName,
        when: relativeDay(oldest.lineItem.dueAt, me.today),
      }),
      link: {
        to: "/classes/$sectionId/assignments/$assignmentId",
        params: { sectionId: oldest.section.id, assignmentId: oldest.lineItem.id },
      },
    });

  // After the registers, which can only be taken today, so the few shown rows include these.
  return (
    <NeedsYou
      rows={rows.toSpliced(missing.length, 0, ...memo.rows, ...steps.rows)}
      error={
        (memo.error || steps.error) && (
          <>
            {memo.error}
            {steps.error}
          </>
        )
      }
    />
  );
}
