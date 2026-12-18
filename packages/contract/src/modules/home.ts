import * as z from "zod";
import { api } from "../procedure.ts";
import { Section, SectionId } from "../schemas.ts";
import { AnnouncementCard } from "./announcements.ts";
import { TodoItem } from "./assignments.ts";
import { CalendarEvent } from "./calendar.ts";
import { LineItem, Result } from "./gradebook.ts";

// One request per home screen, carrying only what the screen shows (issue 445).

/** How many of each list a home screen shows; the server sends no more. */
export const HOME_LIMITS = { grades: 5, announcements: 3, events: 4, toGrade: 6 } as const;

export const StudentHomeData = z.object({
  todo: z.array(TodoItem),
  /** The newest graded work across every class. */
  recentGrades: z.array(
    z.object({ lineItem: LineItem, result: Result, course: z.string(), sectionId: SectionId }),
  ),
  announcements: z.array(AnnouncementCard),
  /** The next three weeks. */
  events: z.array(CalendarEvent),
});
export type StudentHomeData = z.infer<typeof StudentHomeData>;

export const TeacherHomeData = z.object({
  /** Classes that meet today, earliest first, and whether attendance is taken. */
  today: z.array(z.object({ section: Section, taken: z.boolean() })),
  toGrade: z.array(z.object({ lineItem: LineItem, section: Section, waiting: z.number().int() })),
  /** Unread conversations, newest first, with the last message. */
  unread: z.array(z.object({ id: z.string(), subject: z.string(), last: z.string() })),
  /** Staff notices and notices for this teacher's own classes. */
  announcements: z.array(AnnouncementCard),
  /** Classes this person actually teaches, not every class a staff role lets them see. */
  taughtSectionIds: z.array(SectionId),
  /** The next two weeks. */
  events: z.array(CalendarEvent),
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
