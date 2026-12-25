import * as z from "zod";
import { api } from "../procedure.ts";
import { Section, SectionId } from "../schemas.ts";
import { AnnouncementCard } from "./announcements.ts";
import { TodoItem } from "./assignments.ts";
import { CalendarEvent } from "./calendar.ts";
import { LineItem, Result, ScoreAsCounted } from "./gradebook.ts";

// One request per home screen, carrying only what the screen shows (issue 445).

/** How many of each list a home screen shows; the server sends no more. */
export const HOME_LIMITS = { grades: 5, announcements: 3, events: 4 } as const;

export const StudentHomeData = z.object({
  todo: z.array(TodoItem),
  /** The newest graded work across every class. */
  recentGrades: z.array(
    z.object({
      lineItem: LineItem,
      result: Result,
      counted: ScoreAsCounted,
      course: z.string(),
      sectionId: SectionId,
    }),
  ),
  announcements: z.array(AnnouncementCard),
  /** The next three weeks. */
  events: z.array(CalendarEvent),
});
export type StudentHomeData = z.infer<typeof StudentHomeData>;

const PersonName = z.object({ givenName: z.string(), familyName: z.string() });

/** Something on the teacher's day: a class they take, or a group they run. Times are minutes. */
export const HomeMeeting = z.discriminatedUnion("kind", [
  z.object({
    kind: z.literal("class"),
    section: Section,
    /** "none": no register is expected (no students, or a school holiday). */
    register: z.enum(["taken", "missing", "none"]),
  }),
  z.object({
    kind: z.literal("group"),
    id: z.string(),
    title: z.string(),
    startsAt: z.number().int(),
    endsAt: z.number().int(),
  }),
]);
export type HomeMeeting = z.infer<typeof HomeMeeting>;

/** A message that needs the teacher, on their Home. */
export const HomeMessage = z.discriminatedUnion("kind", [
  z.object({
    kind: z.literal("family"),
    threadId: z.string(),
    from: PersonName,
    role: z.enum(["parent", "student", "staff"]),
    /** The student the conversation is about, when there is one. */
    about: PersonName.optional(),
    excerpt: z.string(),
  }),
  z.object({
    kind: z.literal("staffHub"),
    topicId: z.string(),
    messageId: z.string(),
    from: PersonName.optional().describe("Absent once the writer has left the staff list."),
    excerpt: z.string(),
  }),
]);
export type HomeMessage = z.infer<typeof HomeMessage>;

export const TeacherHomeData = z.object({
  announcements: z.array(AnnouncementCard),
  /** The school's wall-clock time when this was read, such as "2026-12-09T10:00:00". */
  now: z.string(),
  /** Today's classes and the groups the teacher runs, earliest first. */
  meetings: z.array(HomeMeeting),
  /** Everything waiting to be graded, and the piece due longest ago. */
  grading: z.object({
    waiting: z.number().int(),
    oldest: z.object({ lineItem: LineItem, section: Section }).optional(),
  }),
  /** Unread family conversations, then what Staff Hub's "Needs you" holds. */
  messages: z.array(HomeMessage),
});
export type TeacherHomeData = z.infer<typeof TeacherHomeData>;

export const homeProcedures = {
  student: api
    .route({
      method: "GET",
      path: "/me/home/student",
      summary: "What the signed-in student's home screen shows",
    })
    .errors({ FORBIDDEN: {} })
    .output(StudentHomeData),
  teacher: api
    .route({
      method: "GET",
      path: "/me/home/teacher",
      summary: "What the signed-in teacher's home screen shows",
    })
    .output(TeacherHomeData),
};
