// One school's database (ADR 0004). Each table holds one contract record, and every record carries
// its school ID, so an export or audit never loses track of the school.
// After an edit, run `pnpm --filter @school-os/server db:generate` to write the migration.
import {
  type Ability,
  AdminPermission,
  type RoleScope,
  AttendanceStatus,
  type Attachment,
  Language,
  Role,
  type ImportRef,
  type LineItem,
  type PersonId,
  type QuizAccommodation,
  type QuizAnswer,
  type QuizLayout,
  type QuizLogEntry,
  type QuizQuestion,
  type ResultStatus,
  type RichText,
  type RubricCriterion,
  type RubricPicks,
  type School,
  type SectionId,
  type SubmissionMode,
  type UnitItem,
  type WorkAttachment,
  type Audience,
  type CalendarEvent,
  type FeedSettings,
  type Alert,
  type AlertTemplate,
  type Project,
  type ProjectLabel,
  type ProjectStage,
  type WebhookEventType,
} from "@school-os/contract";
import { sql } from "drizzle-orm";
import {
  type AnyPgColumn,
  boolean,
  check,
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
  /** The interface languages this school offers (pull request 113); with one, the language switch is hidden. */
  languages: language().array().$type<School["languages"]>().notNull().default(["en", "ar"]),
  /** The language for people who haven't chosen one; one of `languages`. */
  defaultLanguage: language("default_language").notNull().default("en"),
});

const schoolId = () =>
  text("school_id")
    .notNull()
    .references(() => school.id);

export const gradingPeriod = pgTable(
  "grading_period",
  {
    id: text().primaryKey(),
    schoolId: schoolId(),
    name: text().notNull(),
    startsOn: date("starts_on", { mode: "string" }).notNull(),
    endsOn: date("ends_on", { mode: "string" }).notNull(),
  },
  (t) => [check("grading_period_dates", sql`${t.startsOn} <= ${t.endsOn}`)],
);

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
    // shortcut: unused since staff_role (issue 380) and kept so the migration deletes nothing; drop it in a later release.
    legacyPermissions: adminPermission("permissions").array().notNull().default([]),
    title: text(),
    language: language(),
    // Left the school: can't sign in, and their sessions stop, but their records stay (privacy.md).
    disabled: boolean().notNull().default(false),
    // Set by a school-os edit of a field the import writes (name, grade, email, phone, title), so the next
    // import's preview flags it (#22). No such edit exists yet; language and permission changes don't count.
    updatedAt: timestamp("updated_at", { withTimezone: true, mode: "string" }),
    importedAt: timestamp("imported_at", { withTimezone: true, mode: "string" }),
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
  (t) => [
    primaryKey({ columns: [t.sectionId, t.personId] }),
    index().on(t.personId),
    check(
      "section_member_dates",
      sql`${t.startsOn} is null or ${t.endsOn} is null or ${t.startsOn} <= ${t.endsOn}`,
    ),
  ],
);

/** A substitute's access to one section's roster and register, both dates inclusive (issue 121). */
/** The roles a school gives its staff (issue 380). Every school starts with STARTER_ROLES. */
export const staffRole = pgTable(
  "staff_role",
  {
    id: text().primaryKey(),
    schoolId: schoolId(),
    name: text().notNull(),
    abilities: text().array().$type<Ability[]>().notNull().default([]),
    /** Allows everything, so its abilities aren't listed. */
    full: boolean().notNull().default(false),
  },
  (t) => [
    uniqueIndex("staff_role_name_unique").on(sql`lower(${t.name})`),
    uniqueIndex("staff_role_one_full")
      .on(t.full)
      .where(sql`${t.full}`),
  ],
);

/** Who holds which staff role, and where it counts. */
export const roleGrant = pgTable(
  "role_grant",
  {
    roleId: text("role_id")
      .notNull()
      .references(() => staffRole.id),
    personId: text("person_id")
      .$type<PersonId>()
      .notNull()
      .references(() => person.id),
    scope: jsonb().$type<RoleScope>().notNull(),
  },
  (t) => [primaryKey({ columns: [t.personId, t.roleId] })],
);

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
  (t) => [
    index().on(t.teacherId, t.startsOn),
    check("cover_grant_dates", sql`${t.startsOn} <= ${t.endsOn}`),
  ],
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
    fromSectionId: text("from_section_id")
      .$type<SectionId>()
      .references(() => section.id),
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
  (t) => [
    index().on(t.actorId, t.at),
    index().on(t.subjectId, t.at),
    index().on(t.at),
    index().on(t.action, t.at),
  ],
);

/** Where an imported record came from (#22): a re-run finds it by source and source ID and updates it. */
export const importRef = pgTable(
  "import_ref",
  {
    schoolId: schoolId(),
    kind: text().$type<ImportRef["kind"]>().notNull(),
    source: text().notNull(),
    sourceId: text("source_id").notNull(),
    recordId: text("record_id").notNull(),
  },
  (t) => [primaryKey({ columns: [t.kind, t.source, t.sourceId] })],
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
    category: text({ enum: ["broken", "confusing", "expected_other", "idea"] })
      .notNull()
      .default("idea"),
    status: text({ enum: ["open", "resolved"] })
      .notNull()
      .default("open"),
    // The incident the person was shown, if any.
    errorRef: text("error_ref"),
    appVersion: text("app_version"),
    language: language(),
    viewport: text({ enum: ["phone", "tablet", "desktop"] }),
  },
  (t) => [index().on(t.at)],
);

/**
 * Unexpected errors, for the host to find by the code a person was shown (issue 375). Never a
 * person, an error message or a query value: names, codes and stack frames only (docs/privacy.md).
 */
export const incident = pgTable(
  "incident",
  {
    id: text().primaryKey(),
    schoolId: schoolId(),
    ref: text().notNull(),
    at: timestamp({ withTimezone: true, mode: "string" }).notNull().defaultNow(),
    source: text({ enum: ["server", "client"] }).notNull(),
    procedure: text(),
    route: text().notNull(),
    errorName: text("error_name").notNull(),
    errorCode: text("error_code"),
    frames: jsonb().$type<string[]>().notNull().default([]),
    appVersion: text("app_version").notNull(),
  },
  (t) => [index().on(t.at), index().on(t.ref)],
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
    /** When its delivery job was queued; null until then (the outbox, issue 213). */
    queuedAt: timestamp("queued_at", { withTimezone: true, mode: "string" }),
  },
  (t) => [
    index().on(t.recipientId, t.createdAt),
    index("notice_unqueued_idx")
      .on(t.createdAt)
      .where(sql`${t.queuedAt} is null`),
  ],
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
export const pushSubscription = pgTable(
  "push_subscription",
  {
    endpoint: text().primaryKey(),
    personId: personId(),
    keys: jsonb().$type<{ p256dh: string; auth: string }>().notNull(),
  },
  (t) => [index().on(t.personId)],
);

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

export const authSession = pgTable(
  "auth_session",
  {
    id: text().primaryKey(),
    token: text().notNull().unique(),
    expiresAt: timestamp("expires_at").notNull(),
    ipAddress: text("ip_address"),
    userAgent: text("user_agent"),
    userId: text("user_id")
      .notNull()
      .references(() => authUser.id, { onDelete: "cascade" }),
    ...createdUpdated,
  },
  (t) => [index().on(t.userId, t.expiresAt)],
);

export const authAccount = pgTable(
  "auth_account",
  {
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
  },
  (t) => [index().on(t.userId)],
);

export const authVerification = pgTable(
  "auth_verification",
  {
    id: text().primaryKey(),
    identifier: text().notNull(),
    value: text().notNull(),
    expiresAt: timestamp("expires_at").notNull(),
    ...createdUpdated,
  },
  (t) => [index().on(t.identifier)],
);

/** Development only: the people the View as switch offers, in order. Only the seed writes it. */
export const devViewer = pgTable("dev_viewer", {
  personId: personId().primaryKey(),
  position: integer().notNull(),
});

// The gradebook (issue 128). Times are the contract's ISO strings in school time, kept as written.
export const category = pgTable(
  "category",
  {
    id: text().primaryKey(),
    schoolId: schoolId(),
    sectionId: text("section_id")
      .$type<SectionId>()
      .notNull()
      .references(() => section.id),
    name: text().notNull(),
    weight: doublePrecision().notNull(),
    dropLowest: integer("drop_lowest").notNull().default(0),
  },
  (t) => [
    index().on(t.sectionId),
    check("category_drop_lowest_not_negative", sql`${t.dropLowest} >= 0`),
  ],
);

/** A class's late and missing rules (issue 204); a class without a row has neither. */
export const gradingRules = pgTable(
  "grading_rules",
  {
    schoolId: schoolId(),
    sectionId: text("section_id")
      .$type<SectionId>()
      .primaryKey()
      .references(() => section.id),
    latePercentPerDay: doublePrecision("late_percent_per_day").notNull(),
    missingPercent: doublePrecision("missing_percent").notNull(),
  },
  (t) => [
    check(
      "grading_rules_percents_in_range",
      sql`${t.latePercentPerDay} between 0 and 100 and ${t.missingPercent} between 0 and 100`,
    ),
  ],
);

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
  // GIN: a file download finds the records linking its key without reading every row (issue 216).
  (t) => [
    index().on(t.sectionId, t.dueAt),
    index().on(t.sectionId, t.gradingPeriodId),
    index().using("gin", t.attachments.op("jsonb_path_ops")),
    check("line_item_points_positive", sql`${t.pointsPossible} > 0`),
  ],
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
    // Imported into a closed grading period: the grade procedures refuse to change it (#22).
    readOnly: boolean("read_only").notNull().default(false),
    /** Where an imported score came from and the score it brought (#22); null when entered here. */
    importSource: text("import_source").$type<"csv" | "classroom">(),
    importedScore: doublePrecision("imported_score"),
  },
  (t) => [
    unique().on(t.lineItemId, t.studentId),
    index().on(t.studentId),
    check("result_score_not_negative", sql`${t.score} is null or ${t.score} >= 0`),
  ],
);

/** A teacher's final grade for one student, class and grading period, shown in place of the calculated one (issue 203). */
export const finalGrade = pgTable(
  "final_grade",
  {
    schoolId: schoolId(),
    sectionId: text("section_id")
      .$type<SectionId>()
      .notNull()
      .references(() => section.id),
    studentId: text("student_id")
      .$type<PersonId>()
      .notNull()
      .references(() => person.id),
    gradingPeriodId: text("grading_period_id").notNull(),
    percent: doublePrecision().notNull(),
  },
  (t) => [
    primaryKey({ columns: [t.sectionId, t.studentId, t.gradingPeriodId] }),
    check("final_grade_percent_not_negative", sql`${t.percent} >= 0`),
  ],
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
  (t) => [
    primaryKey({ columns: [t.lineItemId, t.studentId] }),
    index().using("gin", t.attachments.op("jsonb_path_ops")),
  ],
);

/** A student's own due date for one assignment (issue 197); without a row, the class's applies. */
export const dueDate = pgTable(
  "due_date",
  {
    schoolId: schoolId(),
    lineItemId: text("line_item_id")
      .notNull()
      .references(() => lineItem.id),
    studentId: text("student_id")
      .$type<PersonId>()
      .notNull()
      .references(() => person.id),
    dueAt: text("due_at").notNull(),
  },
  (t) => [primaryKey({ columns: [t.lineItemId, t.studentId] })],
);

/** A class's unit (issue 193): its items in order, as the teacher saved them. */
export const unit = pgTable(
  "unit",
  {
    id: text().primaryKey(),
    schoolId: schoolId(),
    sectionId: text("section_id")
      .$type<SectionId>()
      .notNull()
      .references(() => section.id),
    /** Its place in the class's list; gaps are fine, ties are not. */
    position: integer().notNull(),
    title: text().notNull(),
    hidden: boolean().notNull(),
    items: jsonb().$type<UnitItem[]>().notNull(),
  },
  // GIN: a file download finds the units linking its key (access.ts: canReadFile).
  (t) => [unique().on(t.sectionId, t.position), index().using("gin", t.items.op("jsonb_path_ops"))],
);

/** A class's syllabus (issue 202); no row until the teacher writes one. */
export const syllabus = pgTable("syllabus", {
  sectionId: text("section_id")
    .$type<SectionId>()
    .primaryKey()
    .references(() => section.id),
  schoolId: schoolId(),
  body: jsonb().$type<RichText>().notNull(),
});

/** An assignment's rubric (issue 195); no row when it has none. */
export const rubric = pgTable("rubric", {
  lineItemId: text("line_item_id")
    .primaryKey()
    .references(() => lineItem.id),
  schoolId: schoolId(),
  criteria: jsonb().$type<RubricCriterion[]>().notNull(),
});

/** The levels a teacher picked for one student on a rubric; they go with the rubric. */
export const rubricPicks = pgTable(
  "rubric_picks",
  {
    lineItemId: text("line_item_id")
      .notNull()
      .references(() => rubric.lineItemId, { onDelete: "cascade" }),
    studentId: text("student_id")
      .$type<PersonId>()
      .notNull()
      .references(() => person.id),
    schoolId: schoolId(),
    picks: jsonb().$type<RubricPicks>().notNull(),
  },
  (t) => [primaryKey({ columns: [t.lineItemId, t.studentId] })],
);

/** A quiz's questions and settings (issue 194); its assignment is a line item handed in as "quiz". */
export const quiz = pgTable("quiz", {
  lineItemId: text("line_item_id")
    .primaryKey()
    .references(() => lineItem.id),
  schoolId: schoolId(),
  questions: jsonb().$type<QuizQuestion[]>().notNull(),
  attempts: integer().notNull(),
  timeLimit: integer("time_limit"),
  shuffle: boolean().notNull(),
  oneAtATime: boolean("one_at_a_time").notNull(),
  accessCode: text("access_code"),
  accommodations: jsonb().$type<QuizAccommodation[]>().notNull(),
});

/**
 * One student's attempt at a quiz: started (open) until `submittedAt` is set. It keeps the questions
 * and order it started with, so a teacher's edit mid-attempt can't shift its answers or marks.
 */
export const quizAttempt = pgTable(
  "quiz_attempt",
  {
    id: text().primaryKey(),
    schoolId: schoolId(),
    lineItemId: text("line_item_id")
      .notNull()
      .references(() => quiz.lineItemId),
    studentId: text("student_id")
      .$type<PersonId>()
      .notNull()
      .references(() => person.id),
    /** Its place in the student's list, from 0. Unique, so two starts at once make one attempt. */
    place: integer().notNull(),
    questions: jsonb().$type<QuizQuestion[]>().notNull(),
    layout: jsonb().$type<QuizLayout>().notNull(),
    /** Minutes, with this student's extra time; null for no limit. */
    timeLimit: integer("time_limit"),
    /** School-local wall time, as the contract has it. */
    startedAt: text("started_at").notNull(),
    /** The instant it started, which the time limit counts from. */
    started: timestamp({ withTimezone: true, mode: "date" }).notNull(),
    /** Null while open. */
    submittedAt: text("submitted_at"),
    /** In the teacher's question order; empty while open. */
    answers: jsonb().$type<QuizAnswer[]>().notNull(),
    score: doublePrecision(),
    right: jsonb().$type<(boolean | null)[]>().notNull(),
    points: jsonb().$type<(number | null)[]>().notNull(),
    /** Handed in after the time limit (issue 282). */
    late: boolean().notNull(),
    /** When the student left the tab (issue 308), and every entry ID seen, so a resent one counts once. */
    log: jsonb().$type<QuizLogEntry[]>().notNull(),
    logDropped: integer("log_dropped").notNull(),
    logIds: jsonb("log_ids").$type<string[]>().notNull(),
  },
  (t) => [unique().on(t.lineItemId, t.studentId, t.place)],
);

/**
 * The score a quiz last put on a student's result (issue 307). A different score there was typed in
 * the gradebook, and the quiz leaves it alone.
 */
export const quizScore = pgTable(
  "quiz_score",
  {
    lineItemId: text("line_item_id")
      .notNull()
      .references(() => quiz.lineItemId),
    studentId: text("student_id")
      .$type<PersonId>()
      .notNull()
      .references(() => person.id),
    schoolId: schoolId(),
    score: doublePrecision().notNull(),
  },
  (t) => [primaryKey({ columns: [t.lineItemId, t.studentId] })],
);

/** A class discussion (issue 196); a graded one is handed in through its assignment. */
export const discussion = pgTable(
  "discussion",
  {
    id: text().primaryKey(),
    schoolId: schoolId(),
    sectionId: text("section_id")
      .$type<SectionId>()
      .notNull()
      .references(() => section.id),
    authorId: text("author_id")
      .$type<PersonId>()
      .notNull()
      .references(() => person.id),
    title: text().notNull(),
    prompt: jsonb().$type<RichText>().notNull(),
    minWords: integer("min_words").notNull(),
    postFirst: boolean("post_first").notNull(),
    assignmentId: text("assignment_id").references(() => lineItem.id),
    /** School-local wall time, as the contract has it. */
    createdAt: text("created_at").notNull(),
  },
  (t) => [index().on(t.sectionId, t.createdAt)],
);

/** A reply to a discussion or, one level deep, to another reply in it. */
export const discussionReply = pgTable(
  "discussion_reply",
  {
    id: text().primaryKey(),
    schoolId: schoolId(),
    discussionId: text("discussion_id")
      .notNull()
      .references(() => discussion.id),
    parentId: text("parent_id").references((): AnyPgColumn => discussionReply.id),
    authorId: text("author_id")
      .$type<PersonId>()
      .notNull()
      .references(() => person.id),
    body: jsonb().$type<RichText>().notNull(),
    // shortcut: names, sizes and types only, as the contract has them; no bytes are stored until replies upload files.
    attachments: jsonb().$type<Attachment[]>().notNull(),
    createdAt: text("created_at").notNull(),
  },
  (t) => [index().on(t.discussionId, t.createdAt)],
);

/**
 * One parent–teacher conference time a teacher offers (issue 205), booked once `studentId` is set.
 * Times are school-local wall time, as the contract has them. Offers and bookings take advisory locks
 * (conferences.ts), so overlapping slots and double bookings can't slip in side by side.
 */
export const conferenceSlot = pgTable(
  "conference_slot",
  {
    id: text().primaryKey(),
    schoolId: schoolId(),
    teacherId: text("teacher_id")
      .$type<PersonId>()
      .notNull()
      .references(() => person.id),
    startsAt: text("starts_at").notNull(),
    endsAt: text("ends_at").notNull(),
    studentId: text("student_id")
      .$type<PersonId>()
      .references(() => person.id),
  },
  (t) => [
    index().on(t.teacherId, t.startsAt),
    index().on(t.studentId),
    check("conference_slot_times", sql`${t.startsAt} < ${t.endsAt}`),
  ],
);

/**
 * Staff work such as an event or a trip (#31), never student details. Each stage's positions are
 * 0..n-1; projects.ts renumbers them under a lock, and the unique key refuses a duplicate.
 */
export const project = pgTable(
  "project",
  {
    id: text().primaryKey(),
    schoolId: schoolId(),
    title: text().notNull(),
    description: text(),
    stage: text().$type<ProjectStage>().notNull(),
    waitingOn: text("waiting_on"),
    nextStep: text("next_step"),
    ownerId: text("owner_id")
      .$type<PersonId>()
      .notNull()
      .references(() => person.id),
    helperIds: jsonb("helper_ids").$type<PersonId[]>().notNull(),
    dueOn: text("due_on"),
    links: jsonb().$type<Project["links"]>().notNull(),
    comments: jsonb().$type<Project["comments"]>().notNull(),
    /** School-local wall time, as the contract has it. */
    changedAt: text("changed_at").notNull(),
    labels: jsonb().$type<ProjectLabel[]>().notNull(),
    position: integer().notNull(),
  },
  (t) => [
    unique().on(t.stage, t.position),
    check("project_stage", sql`${t.stage} in ('idea', 'doing', 'waiting', 'done')`),
    check("project_position", sql`${t.position} >= 0`),
  ],
);

/** An emergency text to every family (#23), with the per-family report of who it reached. */
export const alert = pgTable(
  "alert",
  {
    id: text().primaryKey(),
    schoolId: schoolId(),
    senderId: text("sender_id")
      .$type<PersonId>()
      .notNull()
      .references(() => person.id),
    template: text().$type<AlertTemplate>().notNull(),
    message: text().notNull(),
    /** School-local wall time, as the contract has it. */
    sentAt: text("sent_at").notNull(),
    test: boolean().notNull(),
    segments: integer().notNull(),
    report: jsonb().$type<Alert["report"]>().notNull(),
  },
  (t) => [index().on(t.test, t.sentAt)],
);

/** Where the school sends events (#34). The signing secret is sealed with the auth secret (auth.ts). */
export const webhookEndpoint = pgTable("webhook_endpoint", {
  id: text().primaryKey(),
  schoolId: schoolId(),
  url: text().notNull(),
  events: jsonb().$type<WebhookEventType[]>().notNull(),
  paused: boolean().notNull(),
  allowPrivate: boolean("allow_private").notNull(),
  sealedSecret: text("sealed_secret").notNull(),
  secretEnd: text("secret_end").notNull(),
  createdAt: text("created_at").notNull(),
});

/** One attempt to send an event, with the signed headers and the start of the receiver's answer. */
export const webhookDelivery = pgTable(
  "webhook_delivery",
  {
    id: text().primaryKey(),
    schoolId: schoolId(),
    endpointId: text("endpoint_id")
      .notNull()
      .references(() => webhookEndpoint.id, { onDelete: "cascade" }),
    event: text().$type<WebhookEventType>().notNull(),
    at: text().notNull(),
    test: boolean().notNull(),
    status: text().$type<"delivered" | "failed">().notNull(),
    responseCode: integer("response_code"),
    headers: jsonb().$type<Record<string, string>>().notNull(),
    body: text().notNull(),
    /** The first bytes of the receiver's answer, or why it couldn't be reached; never shown. */
    response: text().notNull(),
  },
  (t) => [
    index().on(t.at),
    check("webhook_delivery_status", sql`${t.status} in ('delivered', 'failed')`),
  ],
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
  (t) => [index().on(t.startsAt), check("calendar_event_dates", sql`${t.startsAt} <= ${t.endsAt}`)],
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
  (t) => [primaryKey({ columns: [t.personId, t.key] }), index().on(t.at)],
);
