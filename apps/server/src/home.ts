// Each home screen in one request, built from the same reads as the screens they link to, so the
// same permission checks apply (issue 445). Lists are cut to what the screen shows (HOME_LIMITS).
import {
  HOME_LIMITS,
  isStaffNotice,
  scoreAsCounted,
  usesStaffHub,
  type HomeMeeting,
  type HomeMessage,
} from "@school-os/contract";
import { hubPlain } from "@school-os/contract/staff-text";
import { inArray } from "drizzle-orm";
import { authed, isStaff, schoolWide, sectionIdsOf, type SignedIn } from "./access.ts";
import { announcementsFor } from "./announcements.ts";
import { todoFor, toGradeFor } from "./assignments.ts";
import { eventsFor } from "./calendar.ts";
import { registersOf } from "./attendance.ts";
import { addDays, wallTimeIn } from "./clock.ts";
import { peopleById, sectionsFor } from "./core.ts";
import { schoolSchema as t } from "./db/index.ts";
import { studentGradesFor } from "./gradebook.ts";
import { groupMeetings } from "./groups.ts";
import { threadsOf } from "./messaging.ts";
import { directory } from "./staff-hub/access.ts";
import { PAGE, waiting } from "./staff-hub/read.ts";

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
        g.recent.map((r) => ({
          ...r,
          counted: scoreAsCounted(r.result, r.lineItem, g.rules, g.dueDates),
          course: g.section.courseName,
          sectionId: g.section.id,
        })),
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
    const { db, today, schoolId } = context;
    const weekday = new Date(`${today}T00:00:00Z`).getUTCDay() || 7;
    const [
      { timeZone },
      sections,
      groups,
      events,
      toGrade,
      threads,
      mentions,
      announcements,
      taughtSectionIds,
    ] = await Promise.all([
      schoolWide(db, schoolId),
      sectionsFor(context, {}),
      groupMeetings(context, today, today),
      eventsFor(context, today, today),
      toGradeFor(context),
      threadsOf(context),
      staffHubWaiting(context),
      announcementsFor(context, {}),
      sectionIdsOf(db, context.viewer.id, "teacher", today),
    ]);
    const holiday = events.some(
      (e) => e.kind === "holiday" && e.allDay && e.audience.scope === "school",
    );
    const taking = sections
      // Only the classes they take today: a staff role can also show them every other class.
      .filter((s) => s.teacherIds.includes(context.viewer.id) || s.covering)
      .filter((s) => !holiday && s.days.includes(weekday));
    // A class without students has no register.
    const registers = taking.length
      ? await registersOf(
          db,
          today,
          inArray(
            t.section.id,
            taking.map((s) => s.id),
          ),
        )
      : undefined;
    const classes: HomeMeeting[] = taking.map((section) => {
      const register = registers?.get(section.id);
      return {
        kind: "class",
        section,
        register: !register ? "none" : register.taken ? "taken" : "missing",
      };
    });
    // Only the groups they run: a meeting for their own child carries that child's ID.
    const run: HomeMeeting[] = groups
      .filter((e) => !e.studentIds && !e.calledOff)
      .map((e) => ({
        kind: "group",
        id: e.id,
        title: e.title,
        startsAt: minutesOf(e.startsAt),
        endsAt: minutesOf(e.endsAt),
      }));
    const startsAt = (x: HomeMeeting) => (x.kind === "class" ? x.section.startsAt : x.startsAt);
    return {
      announcements: announcements
        .filter(
          (a) =>
            !a.alertTo &&
            (a.audience.scope === "school" ||
              isStaffNotice(a.audience) ||
              (a.audience.scope === "section" && taughtSectionIds.includes(a.audience.sectionId))),
        )
        .slice(0, HOME_LIMITS.announcements),
      now: wallTimeIn(timeZone),
      meetings: [...classes, ...run].sort((a, b) => startsAt(a) - startsAt(b)),
      grading: {
        waiting: toGrade.reduce((n, g) => n + g.waiting, 0),
        oldest: toGrade[0],
      },
      messages: [...(await familyMessages(context, threads)), ...mentions],
    };
  }),
};

const minutesOf = (at: string) => Number(at.slice(11, 13)) * 60 + Number(at.slice(14, 16));
const excerpt = (body: string) => body.slice(0, 200);
const nameOf = (p: { givenName: string; familyName: string }) => ({
  givenName: p.givenName,
  familyName: p.familyName,
});

/** Unread conversations the viewer takes part in, each with who last wrote and about which child. */
async function familyMessages(
  { db, viewer }: SignedIn,
  threads: Awaited<ReturnType<typeof threadsOf>>,
): Promise<HomeMessage[]> {
  const unread = threads.flatMap((th) => {
    const last = th.messages.findLast((m) => m.authorId !== viewer.id);
    const from = th.participants.find((p) => p.id === last?.authorId);
    return th.unread && !th.archived && last && from ? [{ th, last, from }] : [];
  });
  const studentIds = unread.flatMap((u) => u.th.studentId ?? []);
  const students = await peopleById(db, studentIds);
  return unread.map(({ th, last, from }) => {
    const student = th.studentId && students.get(th.studentId);
    return {
      kind: "family",
      threadId: th.id,
      from: nameOf(from),
      // A staff member who is also the child's guardian writes as the parent.
      role: th.about?.guardianIds.includes(from.id)
        ? "parent"
        : isStaff(from)
          ? "staff"
          : from.id === th.studentId
            ? "student"
            : "parent",
      ...(student && { about: nameOf(student) }),
      excerpt: excerpt(last.body),
    };
  });
}

/** Staff Hub mentions and direct messages not read yet; none where the school has Staff Hub off. */
async function staffHubWaiting(context: SignedIn): Promise<HomeMessage[]> {
  if (!usesStaffHub(context.viewer)) return [];
  const directoryNow = await directory(context, true);
  if (!directoryNow.policy.enabled) return [];
  // The rows of Staff Hub's first page of "Needs you".
  return (await waiting(context.db, directoryNow)).slice(0, PAGE).map((w) => {
    const from = directoryNow.people.find((p) => p.id === w.authorId);
    return {
      kind: "staffHub" as const,
      topicId: w.topicId,
      messageId: w.messageId,
      // No name for someone off the staff list, as in Staff Hub.
      ...(from && { from: nameOf(from) }),
      excerpt: excerpt(hubPlain(w.body)),
    };
  });
}
