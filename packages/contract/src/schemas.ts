import * as z from "zod";
import { isPushServiceEndpoint } from "./endpoints.ts";

// The target domain model (the WIP port). Every record carries a school ID (docs/features.md, "Many schools on one install").
const Id = z.string();
const SchoolScoped = z.object({ id: Id, schoolId: Id });
/** IDs that are easy to mix up are branded, so a section ID can't go where a person ID belongs. */
export const PersonId = z.string().brand<"PersonId">();
export type PersonId = z.infer<typeof PersonId>;
export const SectionId = z.string().brand<"SectionId">();
export type SectionId = z.infer<typeof SectionId>;
const IsoDate = z.string().describe("YYYY-MM-DD");
const IsoDateTime = z.string().describe("ISO 8601 date and time");

export const School = z.object({
  id: Id,
  name: z.string(),
  shortName: z.string(),
  /** OKLCH hue (0–360) of the school's one accent colour (ADR 0006). */
  accentHue: z.number().min(0).max(360),
  timeZone: z.string(),
  /** The tool the school uses for tuition and payments until billing moves in (version 1.0). */
  billingTool: z.object({ name: z.string(), url: z.url() }).optional(),
  /** Letter grades, highest first: a percent at or above `min` gets `label`. */
  scoreScale: z.array(z.object({ label: z.string(), min: z.number() })),
  gradingPeriods: z.array(
    z.object({ id: Id, name: z.string(), startsOn: IsoDate, endsOn: IsoDate }),
  ),
});

export const Role = z.enum(["parent", "student", "teacher", "admin"]);
/** Admin permissions (#26). Principal sees everything; Office people and attendance; Billing money only. */
export const AdminPermission = z.enum(["principal", "office", "billing"]);

export const Language = z.enum(["en", "ar"]);

export const Person = SchoolScoped.extend({
  id: PersonId,
  givenName: z.string(),
  familyName: z.string(),
  /** Name as the school writes it in Arabic, when it has one. */
  arabicName: z.string().optional(),
  /** Given name in Arabic, for greetings. Compound names like عبد الرحمن stay whole. */
  arabicGivenName: z.string().optional(),
  email: z.string().optional(),
  phone: z.string().optional(),
  /** One account per person: a teacher whose children study here is ["teacher", "parent"] (issue 119). */
  roles: z.array(Role).min(1),
  /** Students only. 0 is kindergarten. */
  gradeLevel: z.number().int().min(0).max(12).optional(),
  permissions: z.array(AdminPermission).default([]),
  /** Staff only, for example "Science teacher". */
  title: z.string().optional(),
  /** The language this person chose; it follows them to every device (#25). */
  language: Language.optional(),
});

/** Does this person hold this role? Someone can hold several (issue 119). */
export const hasRole = (
  person: { roles: readonly z.infer<typeof Role>[] } | undefined,
  role: z.infer<typeof Role>,
) => person?.roles.includes(role) ?? false;

type Staff = {
  roles: readonly z.infer<typeof Role>[];
  permissions: readonly z.infer<typeof AdminPermission>[];
};

/** The principal. Admin permissions count only together with the admin role (issue 150). */
export const isPrincipal = (person: Staff) =>
  hasRole(person, "admin") && person.permissions.includes("principal");

/** Principal or Office: the admin role with either permission. Billing alone is not the office. */
export const isOffice = (person: Staff) =>
  hasRole(person, "admin") && person.permissions.some((p) => p === "principal" || p === "office");

export const Family = SchoolScoped.extend({
  name: z.string(),
  guardianIds: z.array(PersonId),
  studentIds: z.array(PersonId),
});

/**
 * One guardian's link to one student, with what they may do (docs/privacy.md). A child with two
 * homes has one family record per household and a guardianship per parent.
 */
export const Guardianship = SchoolScoped.extend({
  guardianId: PersonId,
  studentId: PersonId,
  /** May read the child's grades and work. */
  seesGrades: z.boolean(),
  /** Gets school notices and alerts about the child. */
  receivesNotices: z.boolean(),
  /** May collect the child from school. */
  canPickUp: z.boolean(),
  /** Lives apart from the child's other guardians: never shares their threads or contact details. */
  separateHousehold: z.boolean(),
  /** Office only: court orders and pickup limits. Never sent to teachers or other guardians. */
  custodyNote: z.string().optional(),
});

/** Staff see only "ask the office" for a student with a custody note or a pickup limit (docs/privacy.md). */
export const limitsCustody = (g: { custodyNote?: string | null | undefined; canPickUp: boolean }) =>
  Boolean(g.custodyNote) || !g.canPickUp;

/** A section of a course: what people call "a class". */
export const Section = SchoolScoped.extend({
  id: SectionId,
  courseName: z.string(),
  subject: z.string(),
  gradeLevel: z.number().int().min(0).max(12),
  teacherIds: z.array(PersonId),
  studentIds: z.array(PersonId),
  room: z.string(),
  /** Minutes after midnight, school time. */
  startsAt: z.number().int(),
  endsAt: z.number().int(),
  /** Days the class meets, 1 = Monday … 5 = Friday. */
  days: z.array(z.number().int().min(1).max(7)),
});

/**
 * A student's place in a section, with dates. `Section.studentIds` keeps everyone ever enrolled, so
 * past results and attendance stay readable; the register lists only enrolments open on the day.
 */
export const Enrolment = SchoolScoped.extend({
  sectionId: SectionId,
  studentId: PersonId,
  startsOn: IsoDate,
  /** Last day in the class; null while still enrolled. */
  endsOn: IsoDate.nullable(),
});

/** One notice in a person's in-app inbox (issue 124). Email, push and SMS are copies of it. */
export const Notice = z.object({
  id: Id,
  title: z.string(),
  body: z.string(),
  emergency: z.boolean(),
  createdAt: z.iso.datetime({ offset: true }),
  readAt: z.iso.datetime({ offset: true }).optional(),
});
export type Notice = z.infer<typeof Notice>;

/** A browser's Web Push subscription, as `PushManager.subscribe()` returns it (issue 124). */
export const PushSubscription = z.object({
  // The server POSTs here, so it must be a known browser push service, never an arbitrary host.
  endpoint: z
    .url({ protocol: /^https$/ })
    .refine(isPushServiceEndpoint, "A push endpoint must be on a browser push service."),
  keys: z.object({ p256dh: z.string().min(1), auth: z.string().min(1) }),
});
export type PushSubscription = z.infer<typeof PushSubscription>;

/** A substitute's temporary access to one section: the roster and the register, never the gradebook. */
export const CoverGrant = SchoolScoped.extend({
  sectionId: SectionId,
  teacherId: PersonId,
  /** Both inclusive. */
  startsOn: IsoDate,
  endsOn: IsoDate,
  grantedBy: PersonId,
});

/** OneRoster 1.2 terms (GLOSSARY.md). */
export const Category = SchoolScoped.extend({
  sectionId: SectionId,
  name: z.string(),
  /** Share of the grade, 0–1. A section's weights add up to 1. */
  weight: z.number().min(0).max(1),
});

/** What kind of work a line item is, so screens can mark tests apart from homework. */
export const WorkKind = z.enum(["test", "quiz", "homework", "classwork"]);

export const LineItem = SchoolScoped.extend({
  sectionId: SectionId,
  categoryId: Id,
  gradingPeriodId: Id,
  /** The topic, without the kind ("Revision", not "Test: Revision"). */
  title: z.string(),
  kind: WorkKind,
  description: z.string().optional(),
  assignedAt: IsoDateTime,
  dueAt: IsoDateTime,
  pointsPossible: z.number().positive(),
  source: z.enum(["assignments", "quizzes", "hifdh", "import", "lti"]),
});

export const ResultStatus = z.enum([
  "notSubmitted",
  "submitted",
  "graded",
  "missing",
  "late",
  "excused",
]);

export const Result = SchoolScoped.extend({
  lineItemId: Id,
  studentId: PersonId,
  status: ResultStatus,
  score: z.number().nullable(),
  submittedAt: IsoDateTime.nullable(),
  gradedAt: IsoDateTime.nullable(),
  comment: z.string().optional(),
});

export const AttendanceStatus = z.enum(["present", "absent", "tardy", "excused"]);

export const AttendanceRecord = SchoolScoped.extend({
  studentId: PersonId,
  date: IsoDate,
  /** Null for the daily register the office keeps. */
  sectionId: SectionId.nullable(),
  status: AttendanceStatus,
  /** Set when a parent or the office gave a reason. */
  reason: z.string().optional(),
});

export const Message = z.object({
  id: Id,
  authorId: PersonId,
  body: z.string(),
  sentAt: IsoDateTime,
});

export const Thread = SchoolScoped.extend({
  subject: z.string(),
  participantIds: z.array(PersonId),
  /** The student the conversation is about, if any. */
  studentId: PersonId.optional(),
  /** The class it is about, if any. */
  sectionId: SectionId.optional(),
  messages: z.array(Message),
  /** Last time each participant opened the thread. "" means they marked it unread. */
  readAt: z.record(Id, IsoDateTime),
  /** Each person's own star and archive; nobody else sees them. */
  starredBy: z.array(Id).default([]),
  archivedBy: z.array(Id).default([]),
});

export const Audience = z.discriminatedUnion("scope", [
  z.object({ scope: z.literal("school") }),
  z.object({ scope: z.literal("grade"), gradeLevel: z.number().int() }),
  z.object({ scope: z.literal("section"), sectionId: SectionId }),
]);

export const Announcement = SchoolScoped.extend({
  authorId: PersonId,
  audience: Audience,
  title: z.string(),
  body: z.string(),
  publishedAt: IsoDateTime,
  /** Set when the author changed it after posting, so readers know the text moved. */
  editedAt: IsoDateTime.optional(),
  urgent: z.boolean(),
});

/** An announcement as readers see it: who sent it, and which class for a class notice. */
export const AnnouncementCard = Announcement.extend({
  author: Person.pick({ givenName: true, familyName: true, arabicName: true }),
  /** A school or grade notice from the principal or office shows this role instead of a name. */
  postedAs: z.enum(["principal", "office"]).optional(),
  courseName: z.string().optional(),
});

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
});

export const ProjectStage = z.enum(["idea", "doing", "waiting", "done"]);

const AuditBase = SchoolScoped.extend({
  at: IsoDateTime,
  actorId: PersonId,
  subjectId: Id,
});

/** Who changed what, for changes that must be traceable (ADR 0007, #26, #31). Append-only. */
export const AuditEntry = z.discriminatedUnion("action", [
  AuditBase.extend({
    action: z.literal("permissions.changed"),
    before: z.array(AdminPermission),
    after: z.array(AdminPermission),
    /** Set when the change granted a role too, as a host's grant-principal does. */
    rolesBefore: z.array(Role).optional(),
    rolesAfter: z.array(Role).optional(),
  }),
  AuditBase.extend({
    action: z.literal("project.moved"),
    title: z.string(),
    from: ProjectStage,
    to: ProjectStage,
  }),
  AuditBase.extend({ action: z.literal("project.deleted"), title: z.string() }),
  /** `subjectId` is the cover teacher. */
  AuditBase.extend({
    action: z.literal("cover.granted"),
    sectionId: SectionId,
    startsOn: IsoDate,
    endsOn: IsoDate,
  }),
  AuditBase.extend({
    action: z.literal("grade.changed"),
    assignmentId: Id,
    /** The score before and after; the same when only the status or comment changed. */
    before: z.number().nullable(),
    after: z.number().nullable(),
    /** Present when the status changed (late, missing, excused, graded…). */
    status: z.object({ before: ResultStatus.nullable(), after: ResultStatus }).optional(),
    /** Present when the teacher's comment changed. */
    comment: z.object({ before: z.string().nullable(), after: z.string().nullable() }).optional(),
  }),
  AuditBase.extend({
    action: z.literal("attendance.changed"),
    date: z.string(),
    before: AttendanceStatus.nullable(),
    after: AttendanceStatus.nullable(),
    sectionId: SectionId.nullable().optional(),
    reason: z.string().optional(),
  }),
  /** A hosting operator opened this school's data; the subject is the school (ADR 0007). */
  AuditBase.extend({ action: z.literal("host.accessed"), reason: z.string() }),
  /** Principal or Office opened a thread they are not in; the subject is the thread. */
  AuditBase.extend({ action: z.literal("thread.opened"), reason: z.string() }),
  /** School records left the school in a bulk export; the subject is the school (disclosure log, docs/privacy.md). */
  AuditBase.extend({
    action: z.literal("records.exported"),
    format: z.literal("oneroster"),
    includes: z.array(z.enum(["email", "parents"])),
  }),
  /** A students-and-families import; the subject is the school. */
  AuditBase.extend({
    action: z.literal("people.imported"),
    studentsAdded: z.number().int(),
    guardiansAdded: z.number().int(),
    guardiansReused: z.number().int(),
    familiesAdded: z.number().int(),
  }),
]);

// shortcut: a fixed label set, so each has a tint that passes contrast; make labels per school if schools ask.
export const ProjectLabel = z.enum(["urgent", "event", "admin", "facilities", "fundraising"]);

/** Staff work such as an event, a trip or accreditation (#31). Never student details. */
/** A note from the feedback button on every screen until beta ends (issue 132): who sent it and from which page. */
export const Feedback = SchoolScoped.extend({
  at: IsoDateTime,
  personId: PersonId,
  personName: z.string(),
  page: z.string().max(500),
  note: z.string().min(1).max(5000),
});
export type Feedback = z.infer<typeof Feedback>;

export const Project = SchoolScoped.extend({
  title: z.string(),
  description: z.string().optional(),
  stage: ProjectStage,
  /** Who or what, when the stage is "waiting". */
  waitingOn: z.string().optional(),
  /** One line. Required when moving to "doing". */
  nextStep: z.string().optional(),
  ownerId: PersonId,
  helperIds: z.array(PersonId),
  dueOn: IsoDate.optional(),
  links: z.array(z.object({ label: z.string(), url: z.string() })),
  comments: z.array(z.object({ authorId: PersonId, at: IsoDateTime, body: z.string() })),
  /** Any edit, comment or move. Stale after 14 days without one. */
  changedAt: IsoDateTime,
  labels: z.array(ProjectLabel),
  /** 0-based order in its stage's column; the server keeps each stage's positions 0..n-1. */
  position: z.number().int().min(0),
});

/**
 * Formatted text from the editor: a Tiptap (ProseMirror) JSON document, never HTML.
 * Screens render it through the editor's schema, so unknown nodes and marks are dropped.
 * shortcut: images ride inside as data URLs and nothing caps the size; move them to file storage with the real server.
 */
export const RichText = z.looseObject({
  type: z.literal("doc"),
  content: z.array(z.unknown()).optional(),
});

/** A file added to a post. shortcut: name and size only, the bytes go nowhere until there is file storage. */
export const Attachment = z.object({
  name: z.string().min(1).max(255),
  size: z.number().int().nonnegative(),
  mimeType: z.string().max(255),
});

/** A class discussion: the teacher's prompt, answered by the class (Canvas-style). */
export const Discussion = SchoolScoped.extend({
  sectionId: SectionId,
  authorId: PersonId,
  title: z.string(),
  prompt: RichText,
  /** Students' replies need at least this many words; 0 means no minimum. */
  minWords: z.number().int().min(0),
  createdAt: IsoDateTime,
});

export const DiscussionReply = SchoolScoped.extend({
  discussionId: Id,
  authorId: PersonId,
  body: RichText,
  attachments: z.array(Attachment),
  createdAt: IsoDateTime,
});

export type RichText = z.infer<typeof RichText>;
export type Attachment = z.infer<typeof Attachment>;
export type Discussion = z.infer<typeof Discussion>;
export type DiscussionReply = z.infer<typeof DiscussionReply>;
export type School = z.infer<typeof School>;
export type ProjectStage = z.infer<typeof ProjectStage>;
export type AuditEntry = z.infer<typeof AuditEntry>;
export type ProjectLabel = z.infer<typeof ProjectLabel>;
export type Project = z.infer<typeof Project>;
export type Role = z.infer<typeof Role>;
export type AdminPermission = z.infer<typeof AdminPermission>;
export type Language = z.infer<typeof Language>;
export type Person = z.infer<typeof Person>;
export type Family = z.infer<typeof Family>;
export type Guardianship = z.infer<typeof Guardianship>;
export type Section = z.infer<typeof Section>;
export type Enrolment = z.infer<typeof Enrolment>;
export type CoverGrant = z.infer<typeof CoverGrant>;
export type Category = z.infer<typeof Category>;
export type LineItem = z.infer<typeof LineItem>;
export type WorkKind = z.infer<typeof WorkKind>;
export type ResultStatus = z.infer<typeof ResultStatus>;
export type Result = z.infer<typeof Result>;
export type AttendanceStatus = z.infer<typeof AttendanceStatus>;
export type AttendanceRecord = z.infer<typeof AttendanceRecord>;
export type Message = z.infer<typeof Message>;
export type Thread = z.infer<typeof Thread>;
export type Audience = z.infer<typeof Audience>;
export type Announcement = z.infer<typeof Announcement>;
export type AnnouncementCard = z.infer<typeof AnnouncementCard>;
export type CalendarEvent = z.infer<typeof CalendarEvent>;

export const AlertTemplate = z.enum([
  "closure",
  "lockdown",
  "weather",
  "earlyDismissal",
  "allClear",
  "custom",
]);

/** An emergency text to every family, and what happened to it (#23). */
export const Alert = SchoolScoped.extend({
  senderId: PersonId,
  template: AlertTemplate,
  message: z.string(),
  sentAt: IsoDateTime,
  /** A test goes only to the sender's own phone. */
  test: z.boolean(),
  segments: z.number().int(),
  report: z.object({
    sent: z.number().int(),
    delivered: z.number().int(),
    failed: z.number().int(),
    optedOut: z.number().int(),
    noMobile: z.number().int(),
    /** Families none of whose phones got the text, so the office can call them. */
    notReached: z.array(
      z.object({
        familyId: Id,
        name: z.string(),
        reason: z.enum(["failed", "optedOut", "noMobile"]),
      }),
    ),
  }),
});

/** Events other systems can subscribe to (#34). Each is listed in the OpenAPI file's `webhooks`. */
export const WebhookEventType = z.enum([
  "student.enrolled",
  "attendance.recorded",
  "announcement.published",
  "alert.sent",
]);

/** What every webhook body looks like: the event, when, and the record's ids. Never names or grades. */
export const WebhookEvent = z.object({
  type: WebhookEventType,
  timestamp: IsoDateTime,
  data: z.record(z.string(), z.string()),
});

/** Where the school sends events (#34). The secret is shown once, when it is created. */
export const WebhookEndpoint = SchoolScoped.extend({
  url: z.string(),
  events: z.array(WebhookEventType).min(1),
  paused: z.boolean(),
  /** Allowed to reach an address on the school's own network. */
  allowPrivate: z.boolean(),
  /** The last 4 characters, so the admin can tell secrets apart. */
  secretEnd: z.string(),
  createdAt: IsoDateTime,
});

export const WebhookDelivery = SchoolScoped.extend({
  endpointId: Id,
  event: WebhookEventType,
  at: IsoDateTime,
  test: z.boolean(),
  status: z.enum(["delivered", "failed"]),
  /** The receiver's HTTP status, or null when it couldn't be reached. */
  responseCode: z.number().nullable(),
  /** The signed headers that were sent, for checking a receiver. */
  headers: z.record(z.string(), z.string()),
  body: z.string(),
});

export type AlertTemplate = z.infer<typeof AlertTemplate>;
export type Alert = z.infer<typeof Alert>;
export type WebhookEventType = z.infer<typeof WebhookEventType>;
export type WebhookEndpoint = z.infer<typeof WebhookEndpoint>;
export type WebhookDelivery = z.infer<typeof WebhookDelivery>;
