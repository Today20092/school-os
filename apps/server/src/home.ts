// Each home screen in one request, built from the same reads as the screens they link to, so the
// same permission checks apply (issue 445). Lists are cut to what the screen shows (HOME_LIMITS).
import { HOME_LIMITS } from "@school-os/contract";
import { and, eq, inArray } from "drizzle-orm";
import { authed, sectionIdsOf } from "./access.ts";
import { announcementsFor } from "./announcements.ts";
import { isStaffNotice } from "@school-os/contract";
import { todoFor, toGradeFor } from "./assignments.ts";
import { eventsFor } from "./calendar.ts";
import { addDays } from "./clock.ts";
import { sectionsFor } from "./core.ts";
import { schoolSchema as t } from "./db/index.ts";
import { studentGradesFor } from "./gradebook.ts";
import { threadsOf } from "./messaging.ts";

const os = authed;

export const home = {
  student: os.home.student.handler(async ({ context }) => {
    const studentId = context.viewer.id;
    const [todo, grades, announcements, events] = await Promise.all([
      todoFor(context, { studentId }),
      studentGradesFor(context, { studentId }),
      announcementsFor(context, { studentId }),
      eventsFor(context, context.today, addDays(context.today, 21), studentId),
    ]);
    const recentGrades = grades
      .flatMap((g) =>
        g.recent.map((r) => ({ ...r, course: g.section.courseName, sectionId: g.section.id })),
      )
      .sort((a, b) => (b.result.gradedAt ?? "").localeCompare(a.result.gradedAt ?? ""))
      .slice(0, HOME_LIMITS.grades);
    return {
      todo,
      recentGrades,
      announcements: announcements.slice(0, HOME_LIMITS.announcements),
      events: events.slice(0, HOME_LIMITS.events),
    };
  }),

  teacher: os.home.teacher.handler(async ({ context }) => {
    const { db, today } = context;
    const weekday = new Date(`${today}T00:00:00Z`).getUTCDay() || 7;
    const [sections, taughtSectionIds, toGrade, threads, events, announcements] = await Promise.all(
      [
        sectionsFor(context, {}),
        sectionIdsOf(db, context.viewer.id, "teacher", today),
        toGradeFor(context),
        threadsOf(context),
        eventsFor(context, today, addDays(today, 14)),
        announcementsFor(context, {}),
      ],
    );
    const taught = new Set(taughtSectionIds);
    const teacherAnnouncements = announcements
      .filter(
        (announcement) =>
          isStaffNotice(announcement.audience) ||
          (announcement.audience.scope === "section" &&
            taught.has(announcement.audience.sectionId)),
      )
      .slice(0, HOME_LIMITS.announcements);
    const meeting = sections
      .filter((s) => s.days.includes(weekday))
      .sort((a, b) => a.startsAt - b.startsAt);
    const marked = meeting.length
      ? await db
          .selectDistinct({ id: t.attendanceMark.sectionId })
          .from(t.attendanceMark)
          .where(
            and(
              eq(t.attendanceMark.date, today),
              inArray(
                t.attendanceMark.sectionId,
                meeting.map((s) => s.id),
              ),
            ),
          )
      : [];
    const taken = new Set(marked.map((r) => r.id));
    return {
      today: meeting.map((section) => ({ section, taken: taken.has(section.id) })),
      toGrade: toGrade.slice(0, HOME_LIMITS.toGrade),
      unread: threads
        .filter((th) => th.unread && !th.archived)
        .map((th) => ({ id: th.id, subject: th.subject, last: th.messages.at(-1)?.body ?? "" })),
      events: events.slice(0, HOME_LIMITS.events),
      announcements: teacherAnnouncements,
      taughtSectionIds,
    };
  }),
};
