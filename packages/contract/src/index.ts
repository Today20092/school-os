import { oc } from "@orpc/contract";
import type { ContractRouterClient } from "@orpc/contract";
import * as z from "zod";
import {
  AdminPermission,
  Alert,
  AlertTemplate,
  Attachment,
  Discussion,
  DiscussionReply,
  RichText,
  AnnouncementCard,
  Audience,
  AttendanceRecord,
  AttendanceStatus,
  AuditEntry,
  CalendarEvent,
  Category,
  CoverGrant,
  Language,
  LineItem,
  Notice,
  Person,
  PushSubscription,
  Feedback,
  Project,
  ProjectLabel,
  ProjectStage,
  Result,
  ResultStatus,
  Role,
  School,
  Section,
  Thread,
  WebhookDelivery,
  WebhookEndpoint,
  WebhookEventType,
  PersonId,
  SectionId,
} from "./schemas.ts";
import {
  Assignment,
  AssignmentDraft,
  GradeInput,
  QueueEntry,
  Submission,
  SubmissionDraft,
} from "./assignments.ts";

// Every record carries schoolId, so exports, audits and multi-school accounts never lose track of the school.
const id = z.string().min(1);

// A small fixed palette, so every tint has a token that passes contrast in both themes (ADR 0006).
export const ClassColor = z.enum(["blue", "teal", "green", "amber", "rose", "violet"]);

/** A student's standing in one class this grading period. */
export const ClassGrade = z.object({
  section: Section,
  teacherNames: z.array(z.string()),
  /** Null until the first graded result. Never show a missing grade as 0. */
  percent: z.number().nullable(),
  letter: z.string().nullable(),
  missingCount: z.number().int(),
  /** Most recent graded results, newest first. */
  recent: z.array(z.object({ lineItem: LineItem, result: Result })),
});

/** One piece of a student's work, with where it stands. */
export const TodoItem = z.object({
  lineItem: LineItem,
  section: Section,
  result: Result.nullable(),
  /** "overdue" is past due and not turned in. */
  state: z.enum(["overdue", "dueToday", "upcoming", "done"]),
});

const AnnouncementInput = z.object({
  title: z.string().trim().min(1).max(120),
  body: z.string().trim().min(1).max(5000),
  urgent: z.boolean().default(false),
});

const MAX_RANGE_DAYS = 100;

/**
 * How far back a teacher's register may land (today and this many days before): a change queued
 * offline over a long weekend still saves. Older days go to the office's correction.
 */
export const TAKE_WINDOW_DAYS = 7;
export const TAKE_WINDOW_MESSAGE =
  "Attendance can be saved for today and the week before only. Ask the office.";
/** School dates, YYYY-MM-DD, both inclusive. */
const CalendarRange = z
  .object({ from: z.iso.date(), to: z.iso.date(), studentId: PersonId.optional() })
  .refine((r) => r.from <= r.to, "from must not be after to")
  .refine(
    (r) => Date.parse(r.to) - Date.parse(r.from) <= MAX_RANGE_DAYS * 86_400_000,
    `A range covers at most ${MAX_RANGE_DAYS} days`,
  );

/** A personal event: no time means all day. */
export const NewPersonalEvent = z.object({
  title: z.string().trim().min(1).max(200),
  date: z.iso.date(),
  time: z.iso.time({ precision: -1 }).optional(),
});

/** A private iCal feed link (#36). A secret: anyone with the link can read the feed. */
export const CalendarFeedLink = z.object({ schoolId: id, url: z.url() });
/** Which feed link: the person's own (no class) or one class they are in (#36). */
const FeedOf = z.object({ sectionId: SectionId.optional() }).optional();
/** School-wide feed switches (#36): private feeds on or off, off for some roles, and the public feed. */
export const FeedSettings = z.object({
  enabled: z.boolean(),
  offForRoles: z.array(Role),
  publicFeed: z.boolean(),
});
const MessageBody = z.string().trim().min(1).max(5000);

/** A thread as the signed-in person sees it: everyone in it, and their own read, star and archive. */
export const ThreadWithPeople = Thread.omit({ starredBy: true, archivedBy: true }).extend({
  participants: z.array(Person),
  /** The class's name, when the thread is about one. */
  sectionName: z.string().optional(),
  unread: z.boolean(),
  starred: z.boolean(),
  archived: z.boolean(),
});

/**
 * A student on a class roster. `custody` tells staff to ask the office before releasing the child
 * or sharing details; the custody notes themselves stay with the office (docs/privacy.md).
 */
export const RosterEntry = Person.extend({ custody: z.literal("askOffice").optional() });

/** A class the signed-in person may write about. Families are reached through their child. */
export const RecipientClass = z.object({
  section: Section.pick({ id: true, courseName: true }),
  students: z.array(z.object({ student: Person, guardians: z.array(Person) })),
});

export type NewPersonalEvent = z.infer<typeof NewPersonalEvent>;
export type CalendarFeedLink = z.infer<typeof CalendarFeedLink>;
export type FeedSettings = z.infer<typeof FeedSettings>;
export type ClassColor = z.infer<typeof ClassColor>;
export type TodoItem = z.infer<typeof TodoItem>;
export type ClassGrade = z.infer<typeof ClassGrade>;
export type ThreadWithPeople = z.infer<typeof ThreadWithPeople>;
export type RosterEntry = z.infer<typeof RosterEntry>;
export type RecipientClass = z.infer<typeof RecipientClass>;

const ByStudent = z.object({ studentId: PersonId });
const BySection = z.object({ sectionId: SectionId });

const ImportInput = z.object({ csv: z.string().max(2_000_000) });
const Contact = z.string().optional();
export const ImportPreview = z.object({
  rows: z.array(
    z.object({
      line: z.number(),
      student: z.object({ givenName: z.string(), familyName: z.string(), gradeLevel: z.number() }),
      guardian: z.object({
        givenName: z.string(),
        familyName: z.string(),
        email: Contact,
        phone: Contact,
      }),
    }),
  ),
  problems: z.array(
    z.object({
      line: z.number(),
      level: z.enum(["error", "warning"]),
      code: z.string(),
      detail: z.string().optional(),
    }),
  ),
  families: z.array(
    z.object({ key: z.string(), rowLines: z.array(z.number()), matchedBy: z.array(z.string()) }),
  ),
  uncertain: z.array(
    z.object({
      id: z.string(),
      kind: z.enum(["sameSurnameNoContact", "sharedPhoneDifferentSurnames", "possibleDuplicate"]),
      lines: z.array(z.number()),
      familyKeys: z.array(z.string()),
      detail: z.string(),
    }),
  ),
});
export const ImportReport = z.object({
  studentsAdded: z.number(),
  guardiansAdded: z.number(),
  familiesAdded: z.number(),
  rowsSkipped: z.array(z.number()),
});
export type ImportPreview = z.infer<typeof ImportPreview>;
export type ImportReport = z.infer<typeof ImportReport>;

export const contract = {
  core: {
    me: oc
      .route({
        method: "GET",
        path: "/me/context",
        summary: "Who is signed in, their school, and the students they can see",
      })
      .output(
        z.object({
          person: Person,
          school: School,
          /** A parent's children, or the student themself. Empty for staff. */
          students: z.array(Person),
          /** The day the school is on, YYYY-MM-DD. Screens treat it as today. */
          today: z.string(),
        }),
      ),
    viewers: oc
      .route({
        method: "GET",
        path: "/dev/viewers",
        summary: "Development only: the people the View as switch offers",
      })
      .output(z.array(Person)),
    setLanguage: oc
      .route({
        method: "PUT",
        path: "/me/language",
        summary: "Save the signed-in person's language on their account (#25)",
      })
      .input(z.object({ language: Language }))
      .output(z.object({ ok: z.boolean() })),
    permissions: oc
      .route({
        method: "GET",
        path: "/admin/permissions",
        summary:
          "Admin staff with their permission sets, and the log of permission changes and cover grants newest first. Principal only",
      })
      .errors({ FORBIDDEN: {} })
      .output(z.object({ admins: z.array(Person), log: z.array(AuditEntry) })),
    setPermissions: oc
      .route({
        method: "PUT",
        path: "/admin/permissions/{personId}",
        summary:
          "Grant or remove admin permission sets. Principal only; logged; the last principal can't be removed (#26)",
      })
      .errors({ FORBIDDEN: {}, NOT_FOUND: {}, BAD_REQUEST: {} })
      .input(z.object({ personId: PersonId, permissions: z.array(AdminPermission) }))
      .output(Person),
    sections: oc
      .route({
        method: "GET",
        path: "/me/sections",
        summary: "Classes the signed-in person may see: their own, or one child's",
      })
      .errors({ FORBIDDEN: {} })
      .input(ByStudent.partial())
      .output(z.array(Section)),
    roster: oc
      .route({
        method: "GET",
        path: "/sections/{sectionId}/roster",
        summary: "Students in a class, for its teachers, the principal and the office",
      })
      .errors({ FORBIDDEN: {}, NOT_FOUND: {} })
      .input(BySection)
      .output(z.array(RosterEntry)),
    grantCover: oc
      .route({
        method: "POST",
        path: "/sections/{sectionId}/cover",
        summary:
          "Let a substitute see the roster and take the register in a class on these dates. Principal and office; logged",
      })
      .errors({ FORBIDDEN: {}, NOT_FOUND: {}, BAD_REQUEST: {} })
      .input(
        z
          .object({
            sectionId: SectionId,
            teacherId: PersonId,
            startsOn: z.iso.date(),
            endsOn: z.iso.date(),
          })
          .refine((r) => r.startsOn <= r.endsOn, "startsOn must not be after endsOn"),
      )
      .output(CoverGrant),
    teachers: oc
      .route({
        method: "GET",
        path: "/teachers",
        summary: "Every teacher, to choose a substitute for cover. Principal and office",
      })
      .errors({ FORBIDDEN: {} })
      .output(z.array(Person)),
    inbox: oc
      .route({
        method: "GET",
        path: "/me/inbox",
        summary: "The signed-in person's notices, newest first (issue 124)",
      })
      .output(z.array(Notice)),
    savePushSubscription: oc
      .route({
        method: "PUT",
        path: "/me/push-subscription",
        summary: "Save this device's Web Push subscription for the signed-in person (issue 124)",
      })
      .input(PushSubscription)
      .output(z.object({ ok: z.boolean() })),
  },
  gradebook: {
    studentGrades: oc
      .route({
        method: "GET",
        path: "/students/{studentId}/grades",
        summary:
          "A student's grade in each class for a grading period (today's by default); students and parents see posted work only",
      })
      .errors({ FORBIDDEN: {} })
      .input(ByStudent.extend({ gradingPeriodId: id.optional() }))
      .output(z.array(ClassGrade)),
    section: oc
      .route({
        method: "GET",
        path: "/sections/{sectionId}/gradebook",
        summary:
          "A class's gradebook for a grading period (today's by default): categories, work, students, results and each student's average",
      })
      .errors({ FORBIDDEN: {}, NOT_FOUND: {} })
      .input(BySection.extend({ gradingPeriodId: id.optional() }))
      .output(
        z.object({
          section: Section,
          categories: z.array(Category),
          lineItems: z.array(LineItem),
          students: z.array(Person),
          results: z.array(Result),
          /** Weighted percent per student ID; null when nothing is graded. */
          averages: z.record(z.string(), z.number().nullable()),
        }),
      ),
    setResult: oc
      .route({
        method: "PUT",
        path: "/line-items/{lineItemId}/results/{studentId}",
        summary: "Enter or clear one score; the class's teachers and the principal only",
      })
      .errors({ FORBIDDEN: {}, NOT_FOUND: {} })
      .input(
        z.object({
          lineItemId: id,
          studentId: PersonId,
          score: z.number().min(0).nullable(),
          status: ResultStatus.optional(),
        }),
      )
      .output(Result),
    trend: oc
      .route({
        method: "GET",
        path: "/students/{studentId}/grades/trend",
        summary:
          "A student's grade in each class after each graded piece of work this quarter; students and parents see posted work only",
      })
      .errors({ FORBIDDEN: {} })
      .input(ByStudent)
      .output(
        z.array(
          z.object({
            sectionId: SectionId,
            points: z.array(z.object({ date: z.string(), percent: z.number() })),
          }),
        ),
      ),
    glance: oc
      .route({
        method: "GET",
        path: "/sections/{sectionId}/glance",
        summary: "Class at a glance: grade spread, who is falling behind, and the hardest work",
      })
      .errors({ FORBIDDEN: {}, NOT_FOUND: {} })
      .input(BySection)
      .output(
        z.object({
          section: Section,
          distribution: z.array(z.object({ letter: z.string(), count: z.number().int() })),
          struggling: z.array(
            z.object({
              student: Person,
              percent: z.number().nullable(),
              missing: z.number().int(),
            }),
          ),
          hardest: z.array(z.object({ lineItem: LineItem, averagePercent: z.number() })),
          missingByItem: z.array(z.object({ lineItem: LineItem, missing: z.number().int() })),
        }),
      ),
  },
  assignments: {
    todo: oc
      .route({
        method: "GET",
        path: "/students/{studentId}/todo",
        summary: "A student's due and overdue work, soonest first",
      })
      .errors({ FORBIDDEN: {} })
      .input(ByStudent)
      .output(z.array(TodoItem)),
    toGrade: oc
      .route({
        method: "GET",
        path: "/me/to-grade",
        summary: "Work in the signed-in teacher's classes waiting to be graded",
      })
      .output(
        z.array(z.object({ lineItem: LineItem, section: Section, waiting: z.number().int() })),
      ),
    list: oc
      .route({
        method: "GET",
        path: "/sections/{sectionId}/assignments",
        summary: "A class's assignments, newest due first, with how many students turned each in",
      })
      .errors({ FORBIDDEN: {}, NOT_FOUND: {} })
      .input(BySection)
      .output(
        z.object({
          categories: z.array(Category),
          students: z.number().int(),
          assignments: z.array(z.object({ assignment: Assignment, turnedIn: z.number().int() })),
        }),
      ),
    get: oc
      .route({
        method: "GET",
        path: "/assignments/{assignmentId}",
        summary:
          "One assignment, with a student's submission and result (the signed-in student by default)",
      })
      .errors({ FORBIDDEN: {}, NOT_FOUND: {} })
      .input(z.object({ assignmentId: id, studentId: PersonId.min(1).optional() }))
      .output(
        z.object({
          assignment: Assignment,
          section: Section,
          submission: Submission.nullable(),
          result: Result.nullable(),
        }),
      ),
    save: oc
      .route({
        method: "POST",
        path: "/assignments",
        summary: "Create or edit an assignment and its gradebook line item; the class's teachers",
      })
      .errors({ FORBIDDEN: {}, NOT_FOUND: {}, BAD_REQUEST: {} })
      .input(AssignmentDraft)
      .output(Assignment),
    submit: oc
      .route({
        method: "PUT",
        path: "/assignments/{assignmentId}/submission",
        summary: "Hand in work: the signed-in student, for work handed in online",
      })
      .errors({ FORBIDDEN: {}, NOT_FOUND: {}, BAD_REQUEST: {} })
      .input(SubmissionDraft)
      .output(z.object({ submission: Submission, result: Result })),
    queue: oc
      .route({
        method: "GET",
        path: "/assignments/{assignmentId}/queue",
        summary: "Every student's submission and result, for grading on one screen",
      })
      .errors({ FORBIDDEN: {}, NOT_FOUND: {} })
      .input(z.object({ assignmentId: id }))
      .output(z.object({ assignment: Assignment, section: Section, entries: z.array(QueueEntry) })),
    grade: oc
      .route({
        method: "PUT",
        path: "/assignments/{assignmentId}/results/{studentId}",
        summary: "Score, comment and status for one student; writes the gradebook result",
      })
      .errors({ FORBIDDEN: {}, NOT_FOUND: {} })
      .input(GradeInput)
      .output(Result),
    setPosted: oc
      .route({
        method: "PUT",
        path: "/assignments/{assignmentId}/posted",
        summary: "Post scores and comments to students and parents, or hold them",
      })
      .errors({ FORBIDDEN: {}, NOT_FOUND: {} })
      .input(z.object({ assignmentId: id, posted: z.boolean() }))
      .output(Assignment),
  },
  attendance: {
    forStudent: oc
      .route({
        method: "GET",
        path: "/students/{studentId}/attendance",
        summary: "A student's daily register this grading period, newest first, with totals",
      })
      .errors({ FORBIDDEN: {} })
      .input(ByStudent)
      .output(
        z.object({
          records: z.array(AttendanceRecord),
          /** Days this grading period by status. */
          summary: z.record(AttendanceStatus, z.number().int()),
        }),
      ),
    sectionToday: oc
      .route({
        method: "GET",
        path: "/sections/{sectionId}/attendance/today",
        summary: "Today's attendance in one class, and whether it has been taken",
      })
      .errors({ FORBIDDEN: {}, NOT_FOUND: {} })
      .input(BySection)
      .output(
        z.object({
          date: z.string(),
          taken: z.boolean(),
          /** The marks this school uses, in the order to offer them. */
          codes: z.array(AttendanceStatus).min(1),
          entries: z.array(z.object({ student: Person, status: AttendanceStatus.nullable() })),
        }),
      ),
    take: oc
      .route({
        method: "PUT",
        path: "/sections/{sectionId}/attendance/today",
        summary: "Save today's attendance for students in one class",
        description:
          "date is the day the screen showed, so a change sent later from the offline queue lands on that day. Accepted for today and the TAKE_WINDOW_DAYS before; older days are the office's to correct.",
      })
      .errors({ FORBIDDEN: {}, NOT_FOUND: {}, BAD_REQUEST: {} })
      .input(
        BySection.extend({
          entries: z.array(z.object({ studentId: PersonId, status: AttendanceStatus })).max(200),
          /** The school day the screen showed (see TAKE_WINDOW_DAYS). */
          date: z.iso.date(),
        }),
      )
      .output(z.object({ saved: z.number().int() })),
    absencesToday: oc
      .route({
        method: "GET",
        path: "/attendance/absences/today",
        summary: "The office's list of today's unexcused absences, unexplained first",
      })
      .errors({ FORBIDDEN: {} })
      .output(
        z.array(
          z.object({ record: AttendanceRecord, student: Person, guardians: z.array(Person) }),
        ),
      ),
    correct: oc
      .route({
        method: "POST",
        path: "/attendance/corrections",
        summary: "Change a mark or record its reason, on any day so far; audited",
      })
      .errors({ FORBIDDEN: {}, BAD_REQUEST: {} })
      .input(
        z.object({
          studentId: PersonId.min(1),
          date: z.iso.date(),
          /** Null for the daily register. */
          sectionId: SectionId.min(1).nullable(),
          status: AttendanceStatus,
          reason: z.string().trim().min(1).max(500),
        }),
      )
      .output(AttendanceRecord),
    register: oc
      .route({
        method: "GET",
        path: "/attendance/register",
        summary: "The legal daily register between two dates, for export",
      })
      .errors({ FORBIDDEN: {} })
      .input(z.object({ from: z.iso.date(), to: z.iso.date() }))
      .output(z.array(z.object({ record: AttendanceRecord, student: Person }))),
  },
  announcements: {
    list: oc
      .route({
        method: "GET",
        path: "/announcements",
        summary:
          "Announcements the signed-in person, or one of their students, receives, newest first",
      })
      .errors({ FORBIDDEN: {} })
      .input(ByStudent.partial())
      .output(z.array(AnnouncementCard)),
    /** How many families a post would reach, shown beside Post before it goes out. */
    reach: oc
      .route({
        method: "POST",
        path: "/announcements/reach",
        summary: "How many families an announcement to this audience reaches. Changes nothing",
      })
      .errors({ FORBIDDEN: {} })
      .input(z.object({ audience: Audience }))
      .output(z.object({ families: z.number().int() })),
    /** A teacher posts to their own class; the principal and office to a grade or the school (canAnnounce). */
    create: oc
      .route({ method: "POST", path: "/announcements", summary: "Post an announcement" })
      .errors({ FORBIDDEN: {} })
      .input(AnnouncementInput.extend({ audience: Audience }))
      .output(AnnouncementCard),
    /** The author changes the text; the audience stays. */
    update: oc
      .route({ method: "PATCH", path: "/announcements/{id}", summary: "Edit an announcement" })
      .errors({ FORBIDDEN: {}, NOT_FOUND: {} })
      .input(AnnouncementInput.extend({ id }))
      .output(AnnouncementCard),
    /** The author, or the principal, takes a notice down. */
    delete: oc
      .route({ method: "DELETE", path: "/announcements/{id}", summary: "Delete an announcement" })
      .errors({ FORBIDDEN: {}, NOT_FOUND: {} })
      .input(z.object({ id }))
      .output(z.object({ ok: z.boolean() })),
  },
  discussions: {
    list: oc
      .route({
        method: "GET",
        path: "/sections/{sectionId}/discussions",
        summary: "A class's discussions, newest first, with how many replies each has",
      })
      .errors({ FORBIDDEN: {}, NOT_FOUND: {} })
      .input(z.object({ sectionId: SectionId }))
      .output(z.array(Discussion.extend({ replyCount: z.number().int() }))),
    get: oc
      .route({
        method: "GET",
        path: "/discussions/{id}",
        summary: "One discussion, its replies oldest first, and the names of everyone in it",
      })
      .errors({ FORBIDDEN: {}, NOT_FOUND: {} })
      .input(z.object({ id: z.string() }))
      .output(
        z.object({
          discussion: Discussion,
          replies: z.array(DiscussionReply),
          people: z.array(
            Person.pick({
              id: true,
              givenName: true,
              familyName: true,
              arabicName: true,
              roles: true,
            }),
          ),
        }),
      ),
    create: oc
      .route({
        method: "POST",
        path: "/sections/{sectionId}/discussions",
        summary: "Start a discussion in a class the teacher teaches",
      })
      .errors({ FORBIDDEN: {}, NOT_FOUND: {} })
      .input(
        z.object({
          sectionId: SectionId,
          title: z.string().trim().min(1).max(200),
          prompt: RichText,
          minWords: z.number().int().min(0).max(5000),
        }),
      )
      .output(Discussion),
    reply: oc
      .route({
        method: "POST",
        path: "/discussions/{id}/replies",
        summary: "Reply to a discussion. A student's reply needs the discussion's minimum words",
      })
      .errors({ FORBIDDEN: {}, NOT_FOUND: {}, BAD_REQUEST: {} })
      .input(
        z.object({
          id: z.string(),
          body: RichText,
          attachments: z.array(Attachment).max(10),
        }),
      )
      .output(DiscussionReply),
  },
  projects: {
    list: oc
      .route({
        method: "GET",
        path: "/projects",
        summary: "Every project, for staff only, with the staff who can own or help (#31)",
      })
      .output(
        z.object({
          projects: z.array(Project),
          staff: z.array(Person),
          /** Stage changes and deletions, newest first. */
          log: z.array(AuditEntry),
        }),
      ),
    /** Deletes a project; the deletion stays in the log. Owner or principal. */
    delete: oc
      .route({ method: "DELETE", path: "/projects/{id}", summary: "Delete a project" })
      .input(z.object({ id: z.string() }))
      .output(z.object({ ok: z.boolean() })),
    create: oc
      .route({ method: "POST", path: "/projects", summary: "A new project, last in its stage" })
      .input(
        z.object({
          title: z.string().trim().min(1).max(120),
          description: z.string().trim().max(1000).optional(),
          ownerId: PersonId,
          nextStep: z.string().trim().max(200).optional(),
          dueOn: z.string().optional(),
          labels: z.array(ProjectLabel).optional(),
        }),
      )
      .output(Project),
    /** Edits the details. A null due date clears it. Owner, helpers or principal. */
    update: oc
      .route({ method: "PATCH", path: "/projects/{id}", summary: "Edit a project" })
      .input(
        z.object({
          id: z.string(),
          title: z.string().trim().min(1).max(120).optional(),
          description: z.string().trim().max(1000).optional(),
          ownerId: PersonId.optional(),
          dueOn: z.string().nullable().optional(),
          labels: z.array(ProjectLabel).optional(),
        }),
      )
      .output(Project),
    /**
     * Moves a project to a stage, at a position in its column (last when left out).
     * "doing" needs a next step and "waiting" needs who or what. Owner, helpers or principal.
     */
    move: oc
      .route({ method: "POST", path: "/projects/{id}/move", summary: "Move a project" })
      .input(
        z.object({
          id: z.string(),
          stage: ProjectStage,
          position: z.number().int().min(0).optional(),
          nextStep: z.string().trim().max(200).optional(),
          waitingOn: z.string().trim().max(200).optional(),
        }),
      )
      .output(Project),
    comment: oc
      .route({ method: "POST", path: "/projects/{id}/comments", summary: "Comment on a project" })
      .input(z.object({ id: z.string(), body: z.string().trim().min(1).max(2000) }))
      .output(Project),
  },
  calendar: {
    events: oc
      .route({
        method: "GET",
        path: "/me/calendar/events",
        summary:
          "Events the signed-in person sees on school dates from to to (both inclusive), soonest first. A parent may narrow to one child.",
      })
      .errors({ FORBIDDEN: {} })
      .input(CalendarRange)
      .output(z.array(CalendarEvent)),
    sections: oc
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
    createPersonal: oc
      .route({
        method: "POST",
        path: "/me/calendar/events",
        summary: "Add a personal event only the signed-in person sees",
      })
      .input(NewPersonalEvent)
      .output(CalendarEvent),
    /**
     * An iCal (RFC 5545) feed: "me" is everything the viewer sees plus due dates,
     * "section" is one class, "public" is school-wide events with no student names.
     */
    feed: oc
      .route({ method: "GET", path: "/me/calendar/feed.ics", summary: "A calendar file to import" })
      .errors({ NOT_FOUND: {}, FORBIDDEN: {} })
      .input(
        z.object({
          scope: z.enum(["me", "section", "public"]),
          sectionId: SectionId.optional(),
        }),
      )
      .output(z.object({ name: z.string(), filename: z.string(), ics: z.string() })),
    feedLink: oc
      .route({
        method: "GET",
        path: "/me/calendar/feed",
        summary:
          "The person's private feed link, or one class's; FORBIDDEN when feeds are off for them",
      })
      .errors({ FORBIDDEN: {}, NOT_FOUND: {} })
      .input(FeedOf)
      .output(CalendarFeedLink),
    resetFeed: oc
      .route({
        method: "POST",
        path: "/me/calendar/feed/reset",
        summary: "Replace the feed link; the old link stops working",
      })
      .errors({ FORBIDDEN: {}, NOT_FOUND: {} })
      .input(FeedOf)
      .output(CalendarFeedLink),
    feedSettings: oc
      .route({
        method: "GET",
        path: "/admin/calendar-feeds",
        summary: "Feed switches. Principal only",
      })
      .errors({ FORBIDDEN: {} })
      .output(FeedSettings),
    setFeedSettings: oc
      .route({
        method: "PUT",
        path: "/admin/calendar-feeds",
        summary:
          "Turn feeds off school-wide or by role, and the public feed on or off. Principal only",
      })
      .errors({ FORBIDDEN: {} })
      .input(FeedSettings)
      .output(FeedSettings),
  },
  messaging: {
    threads: oc
      .route({
        method: "GET",
        path: "/me/threads",
        summary: "The signed-in person's conversations, newest first. Only threads they are in.",
      })
      .output(z.array(ThreadWithPeople)),
    recipients: oc
      .route({
        method: "GET",
        path: "/me/recipients",
        summary: "The classes the signed-in person may write about, each with its families",
      })
      .output(z.array(RecipientClass)),
    start: oc
      .route({
        method: "POST",
        path: "/threads",
        summary: "Start conversations: one per family, so families never see each other",
      })
      .errors({ FORBIDDEN: {} })
      .input(
        z.object({
          sectionId: SectionId,
          studentIds: z.array(PersonId).min(1).max(100),
          subject: z.string().trim().min(1).max(200),
          body: MessageBody,
        }),
      )
      .output(z.array(ThreadWithPeople)),
    send: oc
      .route({ method: "POST", path: "/threads/{threadId}/messages", summary: "Reply" })
      .errors({ NOT_FOUND: {} })
      .input(z.object({ threadId: id, body: MessageBody }))
      .output(ThreadWithPeople),
    update: oc
      .route({
        method: "PATCH",
        path: "/threads/{threadId}",
        summary: "Mark read or unread, star, or archive, for the signed-in person only",
      })
      .errors({ NOT_FOUND: {} })
      .input(
        z.object({
          threadId: id,
          unread: z.boolean().optional(),
          starred: z.boolean().optional(),
          archived: z.boolean().optional(),
        }),
      )
      .output(ThreadWithPeople),
    /** Principal and Office open a thread they are not in, with a recorded reason (docs/privacy.md). */
    oversee: oc
      .route({
        method: "POST",
        path: "/threads/{threadId}/oversee",
        summary: "Open someone else's thread with a reason, which the audit log records",
      })
      .errors({ FORBIDDEN: {}, NOT_FOUND: {} })
      .input(z.object({ threadId: id, reason: z.string().trim().min(3).max(500) }))
      .output(ThreadWithPeople),
  },
  webhooks: {
    list: oc
      .route({
        method: "GET",
        path: "/webhooks",
        summary: "Endpoints, and deliveries newest first",
      })
      .errors({ FORBIDDEN: {} })
      .output(
        z.object({ endpoints: z.array(WebhookEndpoint), deliveries: z.array(WebhookDelivery) }),
      ),
    create: oc
      .route({
        method: "POST",
        path: "/webhooks",
        summary:
          "Add an endpoint. Refuses an address on the school's own network unless allowPrivate is set",
      })
      .errors({ FORBIDDEN: {}, BAD_REQUEST: {} })
      .input(
        z.object({
          url: z.url({ protocol: /^https?$/ }),
          events: z.array(WebhookEventType).min(1),
          allowPrivate: z.boolean().default(false),
        }),
      )
      .output(z.object({ endpoint: WebhookEndpoint, secret: z.string() })),
    setPaused: oc
      .route({ method: "PATCH", path: "/webhooks/{id}", summary: "Pause or resume an endpoint" })
      .errors({ FORBIDDEN: {}, NOT_FOUND: {} })
      .input(z.object({ id, paused: z.boolean() }))
      .output(WebhookEndpoint),
    delete: oc
      .route({ method: "DELETE", path: "/webhooks/{id}", summary: "Remove an endpoint" })
      .errors({ FORBIDDEN: {}, NOT_FOUND: {} })
      .input(z.object({ id }))
      .output(z.object({ ok: z.boolean() })),
    test: oc
      .route({
        method: "POST",
        path: "/webhooks/{id}/test",
        summary: "Send a signed test event now",
      })
      .errors({ FORBIDDEN: {}, NOT_FOUND: {} })
      .input(z.object({ id }))
      .output(WebhookDelivery),
    resend: oc
      .route({
        method: "POST",
        path: "/webhook-deliveries/{deliveryId}/resend",
        summary: "Send a logged delivery again, with a fresh timestamp and signature",
      })
      .errors({ FORBIDDEN: {}, NOT_FOUND: {} })
      .input(z.object({ deliveryId: id }))
      .output(WebhookDelivery),
  },
  /** Emergency texts to every family (#23). Principal only. */
  alerts: {
    audience: oc
      .route({
        method: "GET",
        path: "/alerts/audience",
        summary: "Who an alert would reach right now",
      })
      .errors({ FORBIDDEN: {} })
      .output(
        z.object({
          families: z.number().int(),
          phones: z.number().int(),
          noMobile: z.number().int(),
          optedOut: z.number().int(),
        }),
      ),
    send: oc
      .route({
        method: "POST",
        path: "/alerts",
        summary:
          "Text every family (or only the sender, for a test) and post an urgent announcement",
      })
      .errors({ FORBIDDEN: {} })
      .input(
        z.object({
          template: AlertTemplate,
          message: z.string().trim().min(1).max(1000),
          test: z.boolean(),
        }),
      )
      .output(Alert),
    latest: oc
      .route({
        method: "GET",
        path: "/alerts/latest",
        summary: "The most recent real alert, so the principal is reminded to send All clear",
      })
      .errors({ FORBIDDEN: {} })
      .output(Alert.nullable()),
  },
  exports: {
    oneRoster: oc
      .route({
        method: "POST",
        path: "/exports/oneroster",
        summary:
          "A bulk OneRoster 1.2 CSV export (file name to contents). Principal only; it sends data outside the school",
      })
      .errors({ FORBIDDEN: {} })
      .input(z.object({ email: z.boolean(), parents: z.boolean() }))
      .output(z.record(z.string(), z.string())),
  },
  imports: {
    preview: oc
      .route({
        method: "POST",
        path: "/imports/preview",
        summary: "Read a students-and-families CSV and propose families. Changes nothing",
      })
      .errors({ FORBIDDEN: {} })
      .input(ImportInput)
      .output(ImportPreview),
    commit: oc
      .route({
        method: "POST",
        path: "/imports",
        summary:
          "Add the students and families. Refuses while any uncertain case has no decision. Sends no messages",
      })
      .errors({ FORBIDDEN: {}, BAD_REQUEST: {} })
      .input(
        ImportInput.extend({
          decisions: z.record(z.string(), z.enum(["join", "separate", "skip", "add"])),
        }),
      )
      .output(ImportReport),
  },
  feedback: {
    send: oc
      .route({
        method: "POST",
        path: "/feedback",
        summary:
          "Save a note from the feedback button with the page it came from. Anyone signed in",
      })
      .input(Feedback.pick({ page: true, note: true }))
      .output(z.object({ id: z.string() })),
    list: oc
      .route({
        method: "POST",
        path: "/feedback/list",
        summary: "Every feedback note, newest first. Principal only, for triage",
      })
      .errors({ FORBIDDEN: {} })
      .output(z.array(Feedback)),
  },
};

export type Contract = typeof contract;
export type ApiClient = ContractRouterClient<Contract>;
export type { ModuleManifest, ModuleNavItem } from "./module.ts";
export { navFor } from "./module.ts";
export * from "./schemas.ts";
export { isPrivateEndpoint } from "./endpoints.ts";
export * from "./import.ts";
export * from "./oneroster.ts";
export * from "./permissions.ts";
export * from "./projects.ts";
export * from "./assignments.ts";
export { counts, letterFor, periodOn, weightedPercent } from "./grading.ts";
export { countWords, plainText, wordCount } from "./discussions.ts";
export * from "./announcements.ts";
export { SMS_COST_PER_SEGMENT, smsSegments } from "./sms.ts";
export { type FeedEvent, toICalendar } from "./ical.ts";
