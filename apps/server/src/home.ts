// Each home screen in one request, built from the same reads as the screens they link to, so the
// same permission checks apply (issue 445). Lists are cut to what the screen shows (HOME_LIMITS).
import {
  HOME_LIMITS,
  scoreAsCounted,
  usesStaffHub,
  type HomeChild,
  type HomeMeeting,
  type HomeMessage,
  type ParentHomeData,
  type PersonId,
} from "@school-os/contract";
import { hubPlain } from "@school-os/contract/staff-text";
import { inArray } from "drizzle-orm";
import {
  authed,
  can,
  factsOf,
  isStaff,
  isStaffAdmin,
  schoolWide,
  type SignedIn,
} from "./access.ts";
import { absenceOf } from "./absence-reasons.ts";
import { announcementsFor, reachedChildren } from "./announcements.ts";
import { todoFor, toGradeFor } from "./assignments.ts";
import { eventsFor } from "./calendar.ts";
import { attendanceOf, registersOf } from "./attendance.ts";
import { addDays, wallTimeIn } from "./clock.ts";
import { conferencesToBook, visibleSlots } from "./conferences.ts";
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

  parent: os.home.parent.handler(async ({ context }): Promise<ParentHomeData> => {
    const { today, viewer } = context;
    can.openParentHome(viewer);
    const nextWeek = addDays(today, 7);
    const links = (await factsOf(context)).children;
    const ids = links.map((c) => c.studentId);
    const [children, reached, events, announcements, slots, threads] = await Promise.all([
      Promise.all(links.map((c) => childOnHome(context, c, nextWeek))),
      reachedChildren(context, ids),
      eventsFor(context, today, nextWeek),
      announcementsFor(context, {}),
      visibleSlots(context),
      threadsOf(context),
    ]);
    const toBook = await conferencesToBook(context, slots);
    const news = announcements.map((announcement) => ({
      announcement,
      studentIds: reached(announcement.audience),
    }));
    // The newest few of the whole family's and of each child's, so picking a child leaves none out.
    const newest = new Set(
      [undefined, ...ids].flatMap((id) =>
        news.filter((n) => !id || n.studentIds.includes(id)).slice(0, HOME_LIMITS.announcements),
      ),
    );
    return {
      children: children.map((c) => {
        const conferencesFrom = toBook.get(c.studentId);
        return conferencesFrom ? { ...c, conferencesFrom } : c;
      }),
      messages: await messagesAbout(context, threads, ids),
      // Schoolwork is in each child's own list, on their own due date.
      events: events
        .filter((e) => !e.workKind)
        .map((event) => ({
          event,
          studentIds: event.studentIds ?? (event.ownerId ? [] : reached(event.audience)),
        })),
      news: news.filter(
        (n) =>
          newest.has(n) || (n.announcement.urgent && n.announcement.publishedAt.startsWith(today)),
      ),
    };
  }),

  teacher: os.home.teacher.handler(async ({ context }) => {
    const { db, today, schoolId } = context;
    const weekday = new Date(`${today}T00:00:00Z`).getUTCDay() || 7;
    const [{ timeZone }, sections, groups, events, toGrade, threads, mentions] = await Promise.all([
      schoolWide(db, schoolId),
      sectionsFor(context, {}),
      groupMeetings(context, today, today),
      eventsFor(context, today, today),
      toGradeFor(context),
      threadsOf(context),
      staffHubWaiting(context),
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

/** One child on a parent's Home. What this guardian may not see is left out, not refused. */
async function childOnHome(
  context: SignedIn,
  { studentId, seesGrades, left }: { studentId: PersonId; seesGrades: boolean; left?: true },
  dueBy: string,
): Promise<HomeChild> {
  const [{ summary }, absence, grades, todo] = await Promise.all([
    attendanceOf(context, studentId),
    left ? undefined : absenceOf(context, studentId),
    seesGrades ? studentGradesFor(context, { studentId }) : undefined,
    // Nothing is asked about a child who left (issue 925).
    seesGrades && !left ? todoFor(context, { studentId }) : [],
  ]);
  return {
    studentId,
    attendance: summary,
    ...(absence && { absence }),
    ...(grades && {
      work: {
        letters: [
          ...new Set(
            grades
              .toSorted((a, b) => (b.percent ?? 0) - (a.percent ?? 0))
              .flatMap((g) => g.letter ?? []),
          ),
        ],
        missing: left
          ? []
          : grades
              .filter((g) => g.missingCount > 0)
              .map(({ section, missingCount }) => ({
                sectionId: section.id,
                courseName: section.courseName,
                count: missingCount,
              })),
        due: todo
          .filter(
            (x) =>
              (x.state === "dueToday" || x.state === "upcoming") &&
              x.lineItem.dueAt.slice(0, 10) <= dueBy,
          )
          .map(({ lineItem, section, state }) => ({ lineItem, section, state })),
      },
    }),
  };
}

type Threads = Awaited<ReturnType<typeof threadsOf>>;

/** The conversations the viewer hasn't read, each with who last wrote. */
const unreadOf = ({ viewer }: SignedIn, threads: Threads) =>
  threads.flatMap((th) => {
    const last = th.messages.findLast((m) => m.authorId !== viewer.id);
    const from = th.participants.find((p) => p.id === last?.authorId);
    return th.unread && !th.archived && last && from ? [{ th, last, from }] : [];
  });

/** A parent's unread conversations, each with every child of theirs it is about. */
async function messagesAbout(
  context: SignedIn,
  threads: Threads,
  children: PersonId[],
): Promise<ParentHomeData["messages"]> {
  const unread = unreadOf(context, threads);
  const th = t.messageThread;
  const others = unread.length
    ? await context.db
        .select({ id: th.id, studentIds: th.otherStudentIds })
        .from(th)
        .where(
          inArray(
            th.id,
            unread.map((u) => u.th.id),
          ),
        )
    : [];
  return unread.map(({ th: { id, studentId }, last, from }) => {
    const about = [studentId, ...(others.find((o) => o.id === id)?.studentIds ?? [])];
    return {
      threadId: id,
      from: nameOf(from),
      excerpt: excerpt(last.body),
      studentIds: children.filter((c) => about.includes(c)),
      officeToday: isStaffAdmin(from) && last.sentAt.startsWith(context.today),
    };
  });
}

/** Unread conversations the viewer takes part in, each with who last wrote and about which child. */
async function familyMessages(context: SignedIn, threads: Threads): Promise<HomeMessage[]> {
  const { db } = context;
  const unread = unreadOf(context, threads);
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
