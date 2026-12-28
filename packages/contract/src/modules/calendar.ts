import * as z from "zod";
import { api, id } from "../procedure.ts";
import { SchoolScoped } from "../record.ts";
import { Audience, PersonId, Role, Section, SectionId, WorkKind } from "../schemas.ts";

/** School-wide feed switches (#36): private feeds on or off, off for some roles, and the public feed. */
export const FeedSettings = z.object({
  enabled: z.boolean(),
  offForRoles: z.array(Role),
  publicFeed: z.boolean(),
});
export type FeedSettings = z.infer<typeof FeedSettings>;

export const CalendarEvent = SchoolScoped.extend({
  title: z.string(),
  /** School-local wall time, "2026-12-11T13:00:00". */
  startsAt: z.string(),
  endsAt: z.string(),
  allDay: z.boolean(),
  audience: Audience,
  kind: z.enum(["event", "holiday", "exam", "due", "trip", "meeting", "project", "personal"]),
  /** Exam and due events only: the kind of work, for its icon. */
  workKind: WorkKind.optional(),
  /** Personal events only: the one person who sees it. */
  ownerId: PersonId.optional(),
  /**
   * Work on some of a parent's children's own due date: only these children (issue 309). Empty: the
   * class's date a teacher-parent keeps, for none of their children. A conference or a group meeting
   * names its own. Absent: for everyone it reaches.
   */
  studentIds: z.array(PersonId).optional(),
  /** A group meeting that is called off (issue 964): the group's name, and why if they said. */
  calledOff: z.object({ group: z.string(), reason: z.string().optional() }).optional(),
  /** Where it is: a shared event's, or a group meeting's room. */
  place: z.string().optional(),
  /** A shared event's short note, as plain text with line breaks. */
  note: z.string().optional(),
});
export type CalendarEvent = z.infer<typeof CalendarEvent>;

/** One event as the signed-in person sees it, for the pop-up over Calendar (issue 819). */
export const CalendarEventDetail = z.object({
  event: CalendarEvent,
  /** They may change and delete it here. */
  mayChange: z.boolean(),
  /** With mayChange: send it back with a save, so it can't silently replace a newer change. */
  version: z.string().optional(),
  /** A class's event: the class, and whether this person may open its page. */
  section: z
    .object({ courseName: z.string(), gradeLevel: z.number(), open: z.boolean() })
    .optional(),
  /** Teachers, on a test or homework: the grade's other tests that day. No students, no scores. */
  sameDay: z
    .object({
      gradeLevel: z.number(),
      tests: z.array(
        CalendarEvent.pick({ id: true, title: true, startsAt: true, allDay: true }).extend({
          courseName: z.string().optional(),
        }),
      ),
    })
    .optional(),
});
export type CalendarEventDetail = z.infer<typeof CalendarEventDetail>;

/** An event's address: its ID, and the day it is on, which a booked conference needs. */
const EventAt = z.object({ id: z.string(), date: z.iso.date().optional() });

const MAX_RANGE_DAYS = 100;
/** School dates, YYYY-MM-DD, both inclusive. */
const CalendarRange = z
  .object({
    from: z.iso.date(),
    to: z.iso.date(),
    studentId: PersonId.optional(),
    includeOtherSections: z.boolean().optional(),
    otherSectionIds: z.array(SectionId).max(500).optional(),
  })
  .refine((r) => r.from <= r.to, "from must not be after to")
  .refine(
    (r) => Date.parse(r.to) - Date.parse(r.from) <= MAX_RANGE_DAYS * 86_400_000,
    `A range covers at most ${MAX_RANGE_DAYS} days`,
  );

/** The longest place and note a shared event takes. */
export const EVENT_PLACE_MAX = 200;
export const EVENT_NOTE_MAX = 500;

/**
 * An ID the browser makes for a new event, so a save sent again changes that event instead of
 * adding a second one.
 */
const NewEventId = z.string().regex(/^[0-9a-f]{24}$/);

const PersonalFields = z.object({
  title: z.string().trim().min(1).max(200),
  date: z.iso.date(),
  time: z.iso.time({ precision: -1 }).optional(),
  /** The last day of an event over several days; without it, `date`. */
  endDate: z.iso.date().optional(),
  /** Without it, a timed event ends when it starts. Ignored without `time`. */
  endTime: z.iso.time({ precision: -1 }).optional(),
});

const inOrder = (e: z.infer<typeof PersonalFields>) =>
  `${e.endDate ?? e.date}T${e.time ? (e.endTime ?? e.time) : ""}` >= `${e.date}T${e.time ?? ""}`;
const ENDS_FIRST = "The event must not end before it starts";
const hasStart = (e: z.infer<typeof PersonalFields>) => !!e.time || !e.endTime;
const NEEDS_START = "An end time needs a start time";

/** A personal event: no time means all day. */
export const NewPersonalEvent = PersonalFields.extend({ newId: NewEventId.optional() })
  .refine(hasStart, NEEDS_START)
  .refine(inOrder, ENDS_FIRST);

/**
 * A change to the person's own event; `version` as `CalendarEventDetail` gave it. An `endDate` or
 * `endTime` left out keeps the event's own.
 */
export const PersonalEventChange = PersonalFields.extend({
  id: z.string(),
  version: z.string().optional(),
})
  .refine(hasStart, NEEDS_START)
  .refine(inOrder, ENDS_FIRST);

/** A private iCal feed link (#36). A secret: anyone with the link can read the feed. */
export const CalendarFeedLink = z.object({ schoolId: id, url: z.url() });
/** Which feed link: the person's own (no class) or one class they are in (#36). */
const FeedOf = z.object({ sectionId: SectionId.optional() }).optional();

/** The kinds staff add by hand (issue 360); due dates, projects and personal events come from elsewhere. */
export const SchoolEventKind = z.enum(["event", "holiday", "exam", "trip", "meeting"]);

/** School-local wall time with seconds and no zone, as events store it: "2026-12-11T13:00:00". */
const WallTime = z.iso.datetime({ local: true, precision: 0 }).regex(/T\d\d:\d\d:\d\d$/);

/** A shared event staff add or change; no `id` adds one. All day keeps only the dates. */
export const SchoolEventInput = z
  .object({
    id: z.string().optional(),
    title: z.string().trim().min(1).max(200),
    kind: SchoolEventKind,
    startsAt: WallTime,
    endsAt: WallTime,
    allDay: z.boolean(),
    audience: Audience,
    /** Left out, a change keeps what the event has; empty clears it. */
    place: z.string().trim().max(EVENT_PLACE_MAX).optional(),
    note: z.string().trim().max(EVENT_NOTE_MAX).optional(),
    /** Without `id`: see NewEventId. */
    newId: NewEventId.optional(),
    /** With `id`: refused with recordChanged if the event changed since `version`. */
    version: z.string().optional(),
  })
  .refine((e) => e.startsAt <= e.endsAt, "The event must not end before it starts");

/** The id prefix of a booked conference on the calendar; it is a slot, not a stored event. */
export const CONFERENCE_EVENT = "conference-";

/** The id prefix of a group's meeting on the calendar (issue 510); it comes from the group's schedule. */
export const GROUP_EVENT = "group-meeting-";

/** The group behind a meeting's event ID ("group-meeting-<group>-2026-12-09"), if it is one. */
export const groupOfEvent = (eventId: string) =>
  eventId.startsWith(GROUP_EVENT)
    ? eventId.slice(GROUP_EVENT.length, -"-2026-12-09".length)
    : undefined;

/**
 * A shared event staff added by hand, which they may change: not a due date, project, personal
 * event, booked conference or group meeting.
 */
export const isSchoolEvent = (e: {
  id: string;
  kind: string;
  ownerId?: string | null | undefined;
  workKind?: string | null | undefined;
}) =>
  !e.ownerId &&
  !e.workKind &&
  !e.id.startsWith(CONFERENCE_EVENT) &&
  !e.id.startsWith(GROUP_EVENT) &&
  SchoolEventKind.safeParse(e.kind).success;

export type NewPersonalEvent = z.infer<typeof NewPersonalEvent>;
export type SchoolEventInput = z.infer<typeof SchoolEventInput>;
export type CalendarFeedLink = z.infer<typeof CalendarFeedLink>;

export const calendarProcedures = {
  events: api
    .route({
      method: "GET",
      path: "/me/calendar/events",
      summary:
        "Events the signed-in person sees on school dates from to to (both inclusive), soonest first. A parent may narrow to one child; teachers may opt into events from other sections.",
    })
    .errors({ FORBIDDEN: {} })
    .input(CalendarRange)
    .output(z.array(CalendarEvent)),
  sections: api
    .route({
      method: "GET",
      path: "/me/calendar/sections",
      summary:
        "Classes whose events the signed-in person sees: taught, taken, or a child's. For a parent, studentIds names which of their children take it.",
    })
    .output(
      z.array(
        Section.pick({ id: true, courseName: true, gradeLevel: true }).extend({
          studentIds: z.array(PersonId),
        }),
      ),
    ),
  otherSections: api
    .route({
      method: "GET",
      path: "/me/calendar/other-sections",
      summary: "Other teachers' classes, grouped by grade, for a teacher to choose",
    })
    .errors({ FORBIDDEN: {} })
    .output(z.array(Section.pick({ id: true, courseName: true, gradeLevel: true }))),
  event: api
    .route({
      method: "GET",
      path: "/me/calendar/events/{id}",
      summary:
        "One event the signed-in person sees; NOT_FOUND for any other, the same as for one that doesn't exist",
    })
    .errors({ NOT_FOUND: {} })
    .input(EventAt)
    .output(CalendarEventDetail),
  updatePersonal: api
    .route({
      method: "PUT",
      path: "/me/calendar/events/{id}",
      summary: "Change the signed-in person's own event",
    })
    .errors({ NOT_FOUND: {} })
    .input(PersonalEventChange)
    .output(CalendarEvent),
  audience: api
    .route({
      method: "POST",
      path: "/calendar/audience",
      summary:
        "Who a shared event for this audience would reach today, before it is saved. Needs manageCalendar",
    })
    .meta({ reads: true })
    .errors({ FORBIDDEN: {}, NOT_FOUND: {} })
    .input(Audience)
    .output(
      z.object({
        /** Students still at the school; left out for someone who may not see that class list. */
        students: z.number().int().optional(),
        /** It also goes on the school's public calendar link. */
        public: z.boolean(),
      }),
    ),
  createPersonal: api
    .route({
      method: "POST",
      path: "/me/calendar/events",
      summary: "Add a personal event only the signed-in person sees",
    })
    .input(NewPersonalEvent)
    .output(CalendarEvent),
  saveSchoolEvent: api
    .route({
      method: "PUT",
      path: "/calendar/events",
      summary:
        "Add or change a shared event for the school, a grade or a class. Needs manageCalendar (Principal and Office by default)",
    })
    .errors({ FORBIDDEN: {}, NOT_FOUND: {} })
    .input(SchoolEventInput)
    .output(CalendarEvent),
  deleteEvent: api
    .route({
      method: "DELETE",
      path: "/calendar/events/{id}",
      summary:
        "Delete the person's own event, or a shared one with manageCalendar. Undo it with restoreEvent",
    })
    .errors({ FORBIDDEN: {}, NOT_FOUND: {} })
    .input(z.object({ id: z.string() }))
    .output(z.object({ id: z.string() })),
  restoreEvent: api
    .route({
      method: "POST",
      path: "/calendar/events/{id}/restore",
      summary: "Bring back a deleted event as it was, for whoever may delete it",
    })
    .errors({ NOT_FOUND: {} })
    .input(z.object({ id: z.string() }))
    .output(z.object({ id: z.string() })),
  /**
   * An iCal (RFC 5545) feed: "me" is everything the viewer sees plus due dates,
   * "section" is one class, "public" is school-wide events with no student names,
   * "event" is the one event `eventId` on `date`, with the same UID as in the person's feed.
   */
  feed: api
    .route({ method: "GET", path: "/me/calendar/feed.ics", summary: "A calendar file to import" })
    .errors({ NOT_FOUND: {}, FORBIDDEN: {} })
    .input(
      z.object({
        scope: z.enum(["me", "section", "public", "event"]),
        sectionId: SectionId.optional(),
        eventId: z.string().optional(),
        date: z.iso.date().optional(),
      }),
    )
    .output(z.object({ name: z.string(), filename: z.string(), ics: z.string() })),
  feedLink: api
    .route({
      method: "GET",
      path: "/me/calendar/feed",
      summary:
        "The person's private feed link, or one class's; FORBIDDEN when feeds are off for them",
    })
    .errors({ FORBIDDEN: {}, NOT_FOUND: {} })
    .input(FeedOf)
    .output(CalendarFeedLink),
  resetFeed: api
    .route({
      method: "POST",
      path: "/me/calendar/feed/reset",
      summary: "Replace the feed link; the old link stops working",
    })
    .errors({ FORBIDDEN: {}, NOT_FOUND: {} })
    .input(FeedOf)
    .output(CalendarFeedLink),
  feedSettings: api
    .route({
      method: "GET",
      path: "/admin/calendar-feeds",
      summary: "Feed switches. Principal only",
    })
    .errors({ FORBIDDEN: {} })
    .output(FeedSettings),
  setFeedSettings: api
    .route({
      method: "PUT",
      path: "/admin/calendar-feeds",
      summary:
        "Turn feeds off school-wide or by role, and the public feed on or off. Principal only",
    })
    .errors({ FORBIDDEN: {} })
    .input(FeedSettings)
    .output(FeedSettings),
};
