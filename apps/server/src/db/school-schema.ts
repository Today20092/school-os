// One school's database (ADR 0004). Each table holds one contract record, and every record carries
// its school ID, so an export or audit never loses track of the school.
// After an edit, run `pnpm --filter @school-os/server db:generate` to write the migration.
import {
  AdminPermission,
  AttendanceStatus,
  Language,
  Role,
  type LineItem,
  type PersonId,
  type ResultStatus,
  type School,
  type SectionId,
  type SubmissionMode,
  type WorkAttachment,
  type Audience,
  type CalendarEvent,
  type FeedSettings,
} from "@school-os/contract";
import { sql } from "drizzle-orm";
import {
  boolean,
  date,
  doublePrecision,
  index,
  integer,
  jsonb,
  pgEnum,
  pgTable,
  primaryKey,
  text,
  timestamp,
  unique,
  uniqueIndex,
} from "drizzle-orm/pg-core";

export const role = pgEnum("role", Role.enum);
export const adminPermission = pgEnum("admin_permission", AdminPermission.enum);
export const language = pgEnum("language", Language.enum);
export const attendanceStatus = pgEnum("attendance_status", AttendanceStatus.enum);

export const school = pgTable("school", {
  id: text().primaryKey(),
  name: text().notNull(),
  shortName: text("short_name").notNull(),
  accentHue: doublePrecision("accent_hue").notNull(),
  timeZone: text("time_zone").notNull(),
  scoreScale: jsonb("score_scale").$type<School["scoreScale"]>().notNull(),
  billingTool: jsonb("billing_tool").$type<NonNullable<School["billingTool"]>>(),
  /** The attendance marks this school uses, in the order teachers see them (issue 130). */
  attendanceCodes: attendanceStatus("attendance_codes")
    .array()
    .notNull()
    .default(["present", "absent", "tardy", "excused"]),
  /** Calendar feed switches (#36). The public feed starts off until an admin turns it on. */
  feedSettings: jsonb("feed_settings")
    .$type<FeedSettings>()
    .notNull()
    .default({ enabled: true, offForRoles: [], publicFeed: false }),
});

const schoolId = () =>
  text("school_id")
    .notNull()
    .references(() => school.id);

export const gradingPeriod = pgTable("grading_period", {
  id: text().primaryKey(),
  schoolId: schoolId(),
  name: text().notNull(),
  startsOn: date("starts_on", { mode: "string" }).notNull(),
  endsOn: date("ends_on", { mode: "string" }).notNull(),
});

export const person = pgTable(
  "person",
  {
    id: text().$type<PersonId>().primaryKey(),
    schoolId: schoolId(),
    givenName: text("given_name").notNull(),
    familyName: text("family_name").notNull(),
    arabicName: text("arabic_name"),
    arabicGivenName: text("arabic_given_name"),
    email: text(),
    phone: text(),
    roles: role().array().notNull(),
    gradeLevel: integer("grade_level"),
    permissions: adminPermission().array().notNull().default([]),
    title: text(),
    language: language(),
  },
  // One person per email address: sign-in finds a person by email, so two rows would make it pick
  // one at random (an imported parent who is also staff, say).
  (t) => [uniqueIndex("person_email_unique").on(sql`lower(${t.email})`)],
);

export const family = pgTable("family", {
  id: text().primaryKey(),
  schoolId: schoolId(),
  name: text().notNull(),
});

const personId = () =>
  text("person_id")
    .$type<PersonId>()
    .notNull()
    .references(() => person.id);

export const familyMember = pgTable(
  "family_member",
  {
    familyId: text("family_id")
      .notNull()
      .references(() => family.id),
    personId: personId(),
    kind: text({ enum: ["guardian", "student"] }).notNull(),
  },
  (t) => [primaryKey({ columns: [t.familyId, t.personId] }), index().on(t.personId)],
);

/** One guardian's link to one student and what they may do (docs/privacy.md). */
export const guardianship = pgTable(
  "guardianship",
  {
    id: text().primaryKey(),
    schoolId: schoolId(),
    guardianId: text("guardian_id")
      .$type<PersonId>()
      .notNull()
      .references(() => person.id),
    studentId: text("student_id")
      .$type<PersonId>()
      .notNull()
      .references(() => person.id),
    seesGrades: boolean("sees_grades").notNull(),
    receivesNotices: boolean("receives_notices").notNull(),
    canPickUp: boolean("can_pick_up").notNull(),
    separateHousehold: boolean("separate_household").notNull(),
    /** Office only. */
    custodyNote: text("custody_note"),
  },
  (t) => [unique().on(t.guardianId, t.studentId), index().on(t.studentId)],
);

export const section = pgTable("section", {
  id: text().$type<SectionId>().primaryKey(),
  schoolId: schoolId(),
  courseName: text("course_name").notNull(),
  subject: text().notNull(),
  gradeLevel: integer("grade_level").notNull(),
  room: text().notNull(),
  /** Minutes after midnight, school time. */
  startsAt: integer("starts_at").notNull(),
  endsAt: integer("ends_at").notNull(),
  /** 1 = Monday … 7 = Sunday. */
  days: integer().array().notNull(),
});

export const sectionMember = pgTable(
  "section_member",
  {
    sectionId: text("section_id")
      .$type<SectionId>()
      .notNull()
      .references(() => section.id),
    personId: personId(),
    kind: text({ enum: ["teacher", "student"] }).notNull(),
    /** Students: the enrolment's dates. Null `ends_on` means still enrolled. */
    startsOn: date("starts_on", { mode: "string" }),
    endsOn: date("ends_on", { mode: "string" }),
  },
  (t) => [primaryKey({ columns: [t.sectionId, t.personId] }), index().on(t.personId)],
);

/** A substitute's access to one section's roster and register, both dates inclusive (issue 121). */
export const coverGrant = pgTable(
  "cover_grant",
  {
    id: text().primaryKey(),
    schoolId: schoolId(),
    sectionId: text("section_id")
      .$type<SectionId>()
      .notNull()
      .references(() => section.id),
    teacherId: text("teacher_id")
      .$type<PersonId>()
      .notNull()
      .references(() => person.id),
    startsOn: date("starts_on", { mode: "string" }).notNull(),
    endsOn: date("ends_on", { mode: "string" }).notNull(),
    grantedBy: text("granted_by")
      .$type<PersonId>()
      .notNull()
      .references(() => person.id),
  },
  (t) => [index().on(t.teacherId, t.startsOn)],
);

/**
 * The legal register (issue 130): one mark per student, day and class; `section_id` null is the daily
 * register. The ID is `student:section-or-day:date`, so a resent mark replaces itself.
 */
export const attendanceMark = pgTable(
  "attendance_mark",
  {
    id: text().primaryKey(),
    schoolId: schoolId(),
    studentId: text("student_id")
      .$type<PersonId>()
      .notNull()
      .references(() => person.id),
    sectionId: text("section_id")
      .$type<SectionId>()
      .references(() => section.id),
    date: date({ mode: "string" }).notNull(),
    status: attendanceStatus().notNull(),
    reason: text(),
    /** The class whose mark set this daily row; null once the office set it. */
    fromSectionId: text("from_section_id").$type<SectionId>(),
  },
  (t) => [index().on(t.date, t.sectionId), index().on(t.studentId, t.date)],
);

/** Append-only (a trigger refuses update and delete). Fields beyond the common ones go in `details`. */
export const auditEntry = pgTable(
  "audit_entry",
  {
    id: text().primaryKey(),
    schoolId: schoolId(),
    at: timestamp({ withTimezone: true, mode: "string" }).notNull().defaultNow(),
    actorId: text("actor_id").notNull(),
    subjectId: text("subject_id").notNull(),
    action: text().notNull(),
    details: jsonb().$type<Record<string, unknown>>().notNull(),
  },
  (t) => [index().on(t.actorId, t.at), index().on(t.subjectId, t.at)],
);

/** Notes from the feedback button (issue 132). The page is the route only, never its query string. */
export const feedback = pgTable(
  "feedback",
  {
    id: text().primaryKey(),
    schoolId: schoolId(),
    at: timestamp({ withTimezone: true, mode: "string" }).notNull().defaultNow(),
    personId: personId(),
    page: text().notNull(),
    note: text().notNull(),
  },
  (t) => [index().on(t.at)],
);

/** One notice to one person: their in-app inbox (issue 124). */
export const notice = pgTable(
  "notice",
  {
    id: text().primaryKey(),
    schoolId: schoolId(),
    recipientId: personId(),
    title: text().notNull(),
    body: text().notNull(),
    emergency: boolean().notNull().default(false),
    createdAt: timestamp("created_at", { withTimezone: true, mode: "string" })
      .notNull()
      .defaultNow(),
    readAt: timestamp("read_at", { withTimezone: true, mode: "string" }),
  },
  (t) => [index().on(t.recipientId, t.createdAt)],
);

/** Each attempt to send a notice by email, push or SMS, and what the provider said. */
export const noticeDelivery = pgTable(
  "notice_delivery",
  {
    id: text().primaryKey(),
    noticeId: text("notice_id")
      .notNull()
      .references(() => notice.id),
    channel: text({ enum: ["email", "push", "sms"] }).notNull(),
    status: text().notNull(),
    detail: text(),
    at: timestamp({ withTimezone: true, mode: "string" }).notNull().defaultNow(),
  },
  (t) => [index().on(t.noticeId)],
);

/** One Web Push subscription per device. */
export const pushSubscription = pgTable("push_subscription", {
  endpoint: text().primaryKey(),
  personId: personId(),
  keys: jsonb().$type<{ p256dh: string; auth: string }>().notNull(),
});

// Better Auth's tables (issue 109). A sign-in account belongs to exactly one person of this school.
const createdUpdated = {
  createdAt: timestamp("created_at").notNull().defaultNow(),
  updatedAt: timestamp("updated_at").notNull().defaultNow(),
};

export const authUser = pgTable("auth_user", {
  id: text().primaryKey(),
  name: text().notNull(),
  email: text().notNull().unique(),
  emailVerified: boolean("email_verified").notNull().default(false),
  image: text(),
  personId: text("person_id")
    .$type<PersonId>()
    .notNull()
    .unique()
    .references(() => person.id, { onDelete: "cascade" }),
  ...createdUpdated,
});

export const authSession = pgTable("auth_session", {
  id: text().primaryKey(),
  token: text().notNull().unique(),
  expiresAt: timestamp("expires_at").notNull(),
  ipAddress: text("ip_address"),
  userAgent: text("user_agent"),
  userId: text("user_id")
    .notNull()
    .references(() => authUser.id, { onDelete: "cascade" }),
  ...createdUpdated,
});

export const authAccount = pgTable("auth_account", {
  id: text().primaryKey(),
  accountId: text("account_id").notNull(),
  providerId: text("provider_id").notNull(),
  userId: text("user_id")
    .notNull()
    .references(() => authUser.id, { onDelete: "cascade" }),
  accessToken: text("access_token"),
  refreshToken: text("refresh_token"),
  idToken: text("id_token"),
  accessTokenExpiresAt: timestamp("access_token_expires_at"),
  refreshTokenExpiresAt: timestamp("refresh_token_expires_at"),
  scope: text(),
  password: text(),
  ...createdUpdated,
});

export const authVerification = pgTable("auth_verification", {
  id: text().primaryKey(),
  identifier: text().notNull(),
  value: text().notNull(),
  expiresAt: timestamp("expires_at").notNull(),
  ...createdUpdated,
});

/** Development only: the people the View as switch offers, in order. Only the seed writes it. */
export const devViewer = pgTable("dev_viewer", {
  personId: personId().primaryKey(),
  position: integer().notNull(),
});

// The gradebook (issue 128). Times are the contract's ISO strings in school time, kept as written.
export const category = pgTable("category", {
  id: text().primaryKey(),
  schoolId: schoolId(),
  sectionId: text("section_id")
    .$type<SectionId>()
    .notNull()
    .references(() => section.id),
  name: text().notNull(),
  weight: doublePrecision().notNull(),
});

/** A piece of graded work. Assignments add their attachments, how work is handed in, and posting. */
export const lineItem = pgTable(
  "line_item",
  {
    id: text().primaryKey(),
    schoolId: schoolId(),
    sectionId: text("section_id")
      .$type<SectionId>()
      .notNull()
      .references(() => section.id),
    categoryId: text("category_id")
      .notNull()
      .references(() => category.id),
    gradingPeriodId: text("grading_period_id")
      .notNull()
      .references(() => gradingPeriod.id),
    title: text().notNull(),
    kind: text().$type<LineItem["kind"]>().notNull(),
    description: text(),
    assignedAt: text("assigned_at").notNull(),
    dueAt: text("due_at").notNull(),
    pointsPossible: doublePrecision("points_possible").notNull(),
    source: text().$type<LineItem["source"]>().notNull(),
    attachments: jsonb().$type<WorkAttachment[]>().notNull().default([]),
    submission: text().$type<SubmissionMode>().notNull().default("online"),
    posted: boolean().notNull().default(true),
  },
  (t) => [index().on(t.sectionId, t.dueAt)],
);

export const result = pgTable(
  "result",
  {
    id: text().primaryKey(),
    schoolId: schoolId(),
    lineItemId: text("line_item_id")
      .notNull()
      .references(() => lineItem.id),
    studentId: text("student_id")
      .$type<PersonId>()
      .notNull()
      .references(() => person.id),
    status: text().$type<ResultStatus>().notNull(),
    score: doublePrecision(),
    submittedAt: text("submitted_at"),
    gradedAt: text("graded_at"),
    comment: text(),
  },
  (t) => [unique().on(t.lineItemId, t.studentId), index().on(t.studentId)],
);

/** A student's handed-in work: the latest hand-in replaces the one before. */
export const submission = pgTable(
  "submission",
  {
    schoolId: schoolId(),
    lineItemId: text("line_item_id")
      .notNull()
      .references(() => lineItem.id),
    studentId: text("student_id")
      .$type<PersonId>()
      .notNull()
      .references(() => person.id),
    text: text().notNull(),
    attachments: jsonb().$type<WorkAttachment[]>().notNull(),
    submittedAt: text("submitted_at").notNull(),
  },
  (t) => [primaryKey({ columns: [t.lineItemId, t.studentId] })],
);

// Calendar, announcements and messages (issue 131). Times are school-local wall time, as the contract has them.
export const calendarEvent = pgTable(
  "calendar_event",
  {
    id: text().primaryKey(),
    schoolId: schoolId(),
    title: text().notNull(),
    startsAt: text("starts_at").notNull(),
    endsAt: text("ends_at").notNull(),
    allDay: boolean("all_day").notNull(),
    audience: jsonb().$type<Audience>().notNull(),
    kind: text().$type<CalendarEvent["kind"]>().notNull(),
    workKind: text("work_kind").$type<NonNullable<CalendarEvent["workKind"]>>(),
    ownerId: text("owner_id")
      .$type<PersonId>()
      .references(() => person.id),
    /** On the public school feed (#36). Never set for class or personal events. */
    public: boolean().notNull().default(false),
  },
  (t) => [index().on(t.startsAt)],
);

export const announcement = pgTable(
  "announcement",
  {
    id: text().primaryKey(),
    schoolId: schoolId(),
    authorId: text("author_id")
      .$type<PersonId>()
      .notNull()
      .references(() => person.id),
    audience: jsonb().$type<Audience>().notNull(),
    title: text().notNull(),
    body: text().notNull(),
    publishedAt: text("published_at").notNull(),
    editedAt: text("edited_at"),
    urgent: boolean().notNull(),
  },
  (t) => [index().on(t.publishedAt)],
);

export const messageThread = pgTable("message_thread", {
  id: text().primaryKey(),
  schoolId: schoolId(),
  subject: text().notNull(),
  studentId: text("student_id")
    .$type<PersonId>()
    .references(() => person.id),
  sectionId: text("section_id")
    .$type<SectionId>()
    .references(() => section.id),
});

/** One person in one thread, with their own read time ("" = marked unread), star and archive. */
export const threadParticipant = pgTable(
  "thread_participant",
  {
    threadId: text("thread_id")
      .notNull()
      .references(() => messageThread.id),
    personId: personId(),
    position: integer().notNull(),
    readAt: text("read_at"),
    starred: boolean().notNull().default(false),
    archived: boolean().notNull().default(false),
  },
  (t) => [primaryKey({ columns: [t.threadId, t.personId] }), index().on(t.personId)],
);

export const message = pgTable(
  "message",
  {
    id: text().primaryKey(),
    threadId: text("thread_id")
      .notNull()
      .references(() => messageThread.id),
    authorId: text("author_id")
      .$type<PersonId>()
      .notNull()
      .references(() => person.id),
    body: text().notNull(),
    sentAt: text("sent_at").notNull(),
  },
  (t) => [index().on(t.threadId, t.sentAt)],
);

/** A person's secret calendar feed links, their own and one per class; resetting replaces the token (#36). */
export const calendarFeed = pgTable(
  "calendar_feed",
  {
    personId: personId(),
    /** "" for the person's own feed, otherwise the class's section ID. */
    sectionId: text("section_id").notNull().default(""),
    token: text().notNull().unique(),
    fetchCount: integer("fetch_count").notNull().default(0),
    lastUsedAt: timestamp("last_used_at", { withTimezone: true, mode: "string" }),
  },
  (t) => [primaryKey({ columns: [t.personId, t.sectionId] })],
);

/** Changes sent with an Idempotency-Key (ADR 0003): a resend gets the saved answer, not a second run. */
export const idempotentRequest = pgTable(
  "idempotent_request",
  {
    personId: text("person_id").$type<PersonId>().notNull(),
    key: text().notNull(),
    // Null while the first send is still running.
    status: integer(),
    body: text(),
    // sha256 of the request body, so a key reused for a different request is refused. Null on rows saved before it.
    requestHash: text("request_hash"),
    at: timestamp({ withTimezone: true, mode: "string" }).notNull().defaultNow(),
  },
  (t) => [primaryKey({ columns: [t.personId, t.key] })],
);
