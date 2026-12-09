import * as z from "zod"

// Every record carries a school ID (docs/features.md, "Many schools on one install").
const Id = z.string()
const SchoolScoped = z.object({ id: Id, schoolId: Id })
const IsoDate = z.string().describe("YYYY-MM-DD")
const IsoDateTime = z.string().describe("ISO 8601 date and time")

export const School = z.object({
  id: Id,
  name: z.string(),
  shortName: z.string(),
  /** OKLCH hue (0–360) of the school's one accent colour (ADR 0006). */
  accentHue: z.number().min(0).max(360),
  timeZone: z.string(),
  /** Letter grades, highest first: a percent at or above `min` gets `label`. */
  scoreScale: z.array(z.object({ label: z.string(), min: z.number() })),
  gradingPeriods: z.array(
    z.object({ id: Id, name: z.string(), startsOn: IsoDate, endsOn: IsoDate })
  ),
})

export const Role = z.enum(["parent", "student", "teacher", "admin"])
/** Admin permissions (#26). Principal sees everything; Office people and attendance; Billing money only. */
export const AdminPermission = z.enum(["principal", "office", "billing"])
export const StudentBand = z.enum(["k5", "612"])

export const Person = SchoolScoped.extend({
  givenName: z.string(),
  familyName: z.string(),
  /** Name as the school writes it in Arabic, when it has one. */
  arabicName: z.string().optional(),
  /** Given name in Arabic, for greetings. Compound names like عبد الرحمن stay whole. */
  arabicGivenName: z.string().optional(),
  email: z.string().optional(),
  phone: z.string().optional(),
  role: Role,
  /** Students only. 0 is kindergarten. */
  gradeLevel: z.number().int().min(0).max(12).optional(),
  permissions: z.array(AdminPermission).default([]),
  /** Staff only, for example "Science teacher". */
  title: z.string().optional(),
  /** The language this person chose; it follows them to every device (#25). */
  language: z.enum(["en", "ar"]).optional(),
})

export const Family = SchoolScoped.extend({
  name: z.string(),
  guardianIds: z.array(Id),
  studentIds: z.array(Id),
})

/** A section of a course: what people call "a class". */
export const Section = SchoolScoped.extend({
  courseName: z.string(),
  subject: z.string(),
  gradeLevel: z.number().int().min(0).max(12),
  teacherIds: z.array(Id),
  studentIds: z.array(Id),
  room: z.string(),
  /** Minutes after midnight, school time. */
  startsAt: z.number().int(),
  endsAt: z.number().int(),
  /** Days the class meets, 1 = Monday … 5 = Friday. */
  days: z.array(z.number().int().min(1).max(7)),
})

/** OneRoster 1.2 terms (GLOSSARY.md). */
export const Category = SchoolScoped.extend({
  sectionId: Id,
  name: z.string(),
  /** Share of the grade, 0–1. A section's weights add up to 1. */
  weight: z.number().min(0).max(1),
})

export const LineItem = SchoolScoped.extend({
  sectionId: Id,
  categoryId: Id,
  gradingPeriodId: Id,
  title: z.string(),
  description: z.string().optional(),
  assignedAt: IsoDateTime,
  dueAt: IsoDateTime,
  pointsPossible: z.number().positive(),
  source: z.enum(["assignments", "quizzes", "hifdh", "import", "lti"]),
})

export const ResultStatus = z.enum([
  "notSubmitted",
  "submitted",
  "graded",
  "missing",
  "late",
  "excused",
])

export const Result = SchoolScoped.extend({
  lineItemId: Id,
  studentId: Id,
  status: ResultStatus,
  score: z.number().nullable(),
  submittedAt: IsoDateTime.nullable(),
  gradedAt: IsoDateTime.nullable(),
  comment: z.string().optional(),
})

export const AttendanceStatus = z.enum([
  "present",
  "absent",
  "tardy",
  "excused",
])

export const AttendanceRecord = SchoolScoped.extend({
  studentId: Id,
  date: IsoDate,
  /** Null for the daily register the office keeps. */
  sectionId: Id.nullable(),
  status: AttendanceStatus,
  /** Set when a parent or the office gave a reason. */
  reason: z.string().optional(),
})

export const Message = z.object({
  id: Id,
  authorId: Id,
  body: z.string(),
  sentAt: IsoDateTime,
})

export const Thread = SchoolScoped.extend({
  subject: z.string(),
  participantIds: z.array(Id),
  /** The student the conversation is about, if any. */
  studentId: Id.optional(),
  messages: z.array(Message),
  /** Last time each participant opened the thread. */
  readAt: z.record(Id, IsoDateTime),
})

export const Audience = z.discriminatedUnion("scope", [
  z.object({ scope: z.literal("school") }),
  z.object({ scope: z.literal("grade"), gradeLevel: z.number().int() }),
  z.object({ scope: z.literal("section"), sectionId: Id }),
])

export const Announcement = SchoolScoped.extend({
  authorId: Id,
  audience: Audience,
  title: z.string(),
  body: z.string(),
  publishedAt: IsoDateTime,
  urgent: z.boolean(),
})

export const CalendarEvent = SchoolScoped.extend({
  title: z.string(),
  startsAt: IsoDateTime,
  endsAt: IsoDateTime,
  allDay: z.boolean(),
  audience: Audience,
  kind: z.enum(["event", "holiday", "exam", "trip", "meeting", "project"]),
})

export const ProjectStage = z.enum(["idea", "doing", "waiting", "done"])

const AuditBase = SchoolScoped.extend({
  at: IsoDateTime,
  actorId: Id,
  subjectId: Id,
})

/** Who changed what, for changes that must be traceable (ADR 0007, #26, #31). Append-only. */
export const AuditEntry = z.discriminatedUnion("action", [
  AuditBase.extend({
    action: z.literal("permissions.changed"),
    before: z.array(AdminPermission),
    after: z.array(AdminPermission),
  }),
  AuditBase.extend({
    action: z.literal("project.moved"),
    title: z.string(),
    from: ProjectStage,
    to: ProjectStage,
  }),
  AuditBase.extend({ action: z.literal("project.deleted"), title: z.string() }),
])

/** Staff work such as an event, a trip or accreditation (#31). Never student details. */
export const Project = SchoolScoped.extend({
  title: z.string(),
  description: z.string().optional(),
  stage: ProjectStage,
  /** Who or what, when the stage is "waiting". */
  waitingOn: z.string().optional(),
  /** One line. Required when moving to "doing". */
  nextStep: z.string().optional(),
  ownerId: Id,
  helperIds: z.array(Id),
  dueOn: IsoDate.optional(),
  links: z.array(z.object({ label: z.string(), url: z.string() })),
  comments: z.array(
    z.object({ authorId: Id, at: IsoDateTime, body: z.string() })
  ),
  /** Any edit, comment or move. Stale after 14 days without one. */
  changedAt: IsoDateTime,
})

export const AlertTemplate = z.enum([
  "closure",
  "lockdown",
  "weather",
  "earlyDismissal",
  "allClear",
  "custom",
])

/** An emergency text to every family, and what happened to it (#23). */
export const Alert = SchoolScoped.extend({
  senderId: Id,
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
      })
    ),
  }),
})

/** Events other systems can subscribe to (#34). Each is listed in the OpenAPI file's `webhooks`. */
export const WebhookEventType = z.enum([
  "student.enrolled",
  "attendance.recorded",
  "announcement.published",
  "alert.sent",
])

/** What every webhook body looks like: the event, when, and the record's ids. Never names or grades. */
export const WebhookEvent = z.object({
  type: WebhookEventType,
  timestamp: IsoDateTime,
  data: z.record(z.string(), z.string()),
})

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
})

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
})

/** Everything the fake server holds. The real server stores the same records in PostgreSQL. */
export const Dataset = z.object({
  school: School,
  people: z.array(Person),
  families: z.array(Family),
  sections: z.array(Section),
  categories: z.array(Category),
  lineItems: z.array(LineItem),
  results: z.array(Result),
  attendance: z.array(AttendanceRecord),
  threads: z.array(Thread),
  announcements: z.array(Announcement),
  events: z.array(CalendarEvent),
  alerts: z.array(Alert),
  projects: z.array(Project),
  auditLog: z.array(AuditEntry),
  webhookEndpoints: z.array(WebhookEndpoint),
  webhookDeliveries: z.array(WebhookDelivery),
  /** The day the fake school is "on". Screens treat it as today. */
  today: IsoDate,
})

export type School = z.infer<typeof School>
export type Role = z.infer<typeof Role>
export type AdminPermission = z.infer<typeof AdminPermission>
export type StudentBand = z.infer<typeof StudentBand>
export type Person = z.infer<typeof Person>
export type Family = z.infer<typeof Family>
export type Alert = z.infer<typeof Alert>
export type Project = z.infer<typeof Project>
export type AuditEntry = z.infer<typeof AuditEntry>
export type WebhookEventType = z.infer<typeof WebhookEventType>
export type WebhookEndpoint = z.infer<typeof WebhookEndpoint>
export type WebhookDelivery = z.infer<typeof WebhookDelivery>
export type ProjectStage = z.infer<typeof ProjectStage>
export type AlertTemplate = z.infer<typeof AlertTemplate>
export type Section = z.infer<typeof Section>
export type Category = z.infer<typeof Category>
export type LineItem = z.infer<typeof LineItem>
export type ResultStatus = z.infer<typeof ResultStatus>
export type Result = z.infer<typeof Result>
export type AttendanceStatus = z.infer<typeof AttendanceStatus>
export type AttendanceRecord = z.infer<typeof AttendanceRecord>
export type Message = z.infer<typeof Message>
export type Thread = z.infer<typeof Thread>
export type Audience = z.infer<typeof Audience>
export type Announcement = z.infer<typeof Announcement>
export type CalendarEvent = z.infer<typeof CalendarEvent>
export type Dataset = z.infer<typeof Dataset>
