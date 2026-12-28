// One school's database (ADR 0004). Each table holds one contract record, and every record carries
// its school ID, so an export or audit never loses track of the school.
// After an edit, run `pnpm --filter @school-os/server db:generate` to write the migration.
import {
  type Ability,
  type ClassRules,
  type HubChannelSettings,
  type HubFile,
  type HubPolicy,
  type HubPoll,
  type HubPreferences,
  type HubSend,
  AdminPermission,
  type GroupMembers,
  type RoleScope,
  type StaffGroup,
  AttendanceStatus,
  type Attachment,
  Language,
  Role,
  type ImportRef,
  type LineItem,
  type LunchOrderer,
  type LeavingReason,
  type PersonId,
  DEFAULT_ABSENCE_REASONS,
  STARTER_DRILL_KINDS,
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
  type AnnouncementAudience,
  type MemoAudience,
  type MemoPlace,
  type MemoSettings,
  DEFAULT_MEMO_SETTINGS,
  type MemoStatus,
  type MemoWhen,
  type Audience,
  type CalendarEvent,
  type FeedSettings,
  type Alert,
  type AlertTemplate,
  type AlertTo,
  type Project,
  type ProjectLabel,
  type ProjectStage,
  type ProjectStep,
  type ProjectVisibility,
  DEFAULT_GROUP_KINDS,
  type GroupKind,
  type GroupSchedule,
  type WebhookEventType,
  type SurveyAnswer,
  type SurveyAudience,
  type SurveyQuestion,
  type SurveyRules,
  type ClosedGrades,
  DEFAULT_CLOSED_GRADES,
  DEFAULT_GRADE_CATEGORIES,
  DEFAULT_PRINT_SETTINGS,
  type PrintSettings,
  type QuietHours,
  type SchoolHours,
  type StandardCategories,
  type StandardSet,
} from "@school-os/contract";
import type { Cancelled, LeavingUndo } from "../leaving.ts";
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
  serial,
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
  /** The ready-made reasons parents pick from for an absence (issue 769); the school changes them. */
  absenceReasons: text("absence_reasons")
    .array()
    .notNull()
    .default([...DEFAULT_ABSENCE_REASONS]),
  /** Calendar feed switches (#36). The public feed starts off until an admin turns it on. */
  feedSettings: jsonb("feed_settings")
    .$type<FeedSettings>()
    .notNull()
    .default({ enabled: true, offForRoles: [], publicFeed: false }),
  /** The school's kinds of group that isn't a class (issue 483); a school changes them. */
  groupKinds: jsonb("group_kinds")
    .$type<GroupKind[]>()
    .notNull()
    .default([...DEFAULT_GROUP_KINDS]),
  /** May groups take attendance (issue 511)? Off until the school turns it on. */
  groupAttendance: boolean("group_attendance").notNull().default(false),
  /** May those who run an open group change its students (issue 963)? The owner's default: yes. */
  groupRunnersChange: boolean("group_runners_change").notNull().default(true),
  /** The interface languages this school offers (pull request 113); with one, the language switch is hidden. */
  languages: language().array().$type<School["languages"]>().notNull().default(["en", "ar"]),
  /** The language for people who haven't chosen one; one of `languages`. */
  defaultLanguage: language("default_language").notNull().default("en"),
  /** The drill and training kinds this school logs (issue 485); recording a new kind adds it. */
  drillKinds: text("drill_kinds")
    .array()
    .notNull()
    .default([...STARTER_DRILL_KINDS]),
  /** Which students may be surveyed, whether by name, and the smallest group results show for (issues 516, 594). */
  surveyRules: jsonb("survey_rules")
    .$type<SurveyRules>()
    .notNull()
    .default({ youngestGrade: null, minGroup: 5, namedStudents: false }),
  /** May staff mark themselves present at drills and training (issue 541)? The owner's default: yes. */
  drillSelfMark: boolean("drill_self_mark").notNull().default(true),
  /** Paper size and the confidentiality line on printouts (issue 672); the school changes them. */
  printSettings: jsonb("print_settings")
    .$type<PrintSettings>()
    .notNull()
    .default({ ...DEFAULT_PRINT_SETTINGS }),
  /** Do staff see emergency alerts in the app (issue 734)? Read when one is sent; the owner's default: yes. */
  staffAlerts: boolean("staff_alerts").notNull().default(true),
  /** The quiet hours of everyone who hasn't chosen their own (issue 759); off until the school sets them. */
  quietHours: jsonb("quiet_hours").$type<QuietHours>().notNull().default({ kind: "off" }),
  /** When the school is open, said to families who write to staff (issue 759). Null: not said. */
  schoolHours: jsonb("school_hours").$type<SchoolHours>(),
  /**
   * How the weekly memo goes out (issue 858). `since` is when sending by itself was last turned on
   * or moved, so a time already past then never fires. The migration leaves it off for schools that
   * were sending by hand.
   */
  memoSettings: jsonb("memo_settings")
    .$type<MemoSettings & { since?: string; from?: string }>()
    .notNull()
    .default({ ...DEFAULT_MEMO_SETTINGS }),
  /** The categories a new class starts with (issue 861); changing them leaves existing classes alone. */
  gradeCategories: jsonb("grade_categories")
    .$type<StandardCategories>()
    .notNull()
    .default([...DEFAULT_GRADE_CATEGORIES]),
  /** May teachers change the categories of their own classes (issue 861)? The owner's default: yes. */
  teachersChangeCategories: boolean("teachers_change_categories").notNull().default(true),
  /** What may still change after a grading period closes (issue 893); the school changes it. */
  closedGrades: jsonb("closed_grades")
    .$type<ClosedGrades>()
    .notNull()
    .default({ ...DEFAULT_CLOSED_GRADES }),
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
    // Off for people whose screen reader or speech input uses single letters (WCAG 2.1.4, issue 475).
    singleKeyShortcuts: boolean("single_key_shortcuts").notNull().default(true),
    // One choice for Messages and Staff Hub (issue 747).
    enterToSend: boolean("enter_to_send").notNull().default(true),
    // One choice for every notification and Staff Hub (issue 759). Null: the school's start.
    quietHours: jsonb("quiet_hours").$type<QuietHours>(),
    // Left the school: can't sign in, and their sessions stop, but their records stay (privacy.md).
    disabled: boolean().notNull().default(false),
    // A student's first day no longer at the school: no news from then (issue 925). Null: still here.
    leftOn: date("left_on", { mode: "string" }),
    // Set by a school-os edit of a field the import writes (name, grade, email, phone, title), so the next
    // import's preview flags it (#22). No such edit exists yet; language and permission changes don't count.
    updatedAt: timestamp("updated_at", { withTimezone: true, mode: "string" }),
    importedAt: timestamp("imported_at", { withTimezone: true, mode: "string" }),
  },
  // One person per email address: sign-in finds a person by email, so two rows would make it pick
  // one at random (an imported parent who is also staff, say).
  (t) => [
    uniqueIndex("person_email_unique").on(sql`lower(${t.email})`),
    index("person_search_sounds").using(
      "gin",
      sql`search_sounds(${t.givenName} || ' ' || ${t.familyName} || ' ' || coalesce(${t.arabicName}, '')) extensions.gin_trgm_ops`,
    ),
    index("person_search_name").using(
      "gin",
      sql`search_norm(${t.givenName} || ' ' || ${t.familyName} || ' ' || coalesce(${t.arabicName}, '')) extensions.gin_trgm_ops`,
    ),
    // The Staff Hub roster reads active people in name order.
    index("person_active_staff")
      .on(t.givenName, t.familyName, t.id)
      .where(sql`not ${t.disabled}`),
  ],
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

/**
 * "No school contact": the office closed conversations about this student to this guardian (issue 789).
 * A row is the restriction; none means none. `inConversation` (access.ts) reads it, only
 * no-contact.ts writes it. Kept apart from `guardianship`, so no list of guardians carries the reason.
 */
export const noSchoolContact = pgTable(
  "no_school_contact",
  {
    guardianId: text("guardian_id")
      .$type<PersonId>()
      .notNull()
      .references(() => person.id),
    studentId: text("student_id")
      .$type<PersonId>()
      .notNull()
      .references(() => person.id),
    schoolId: schoolId(),
    reason: text().notNull(),
  },
  (t) => [primaryKey({ columns: [t.guardianId, t.studentId] }), index().on(t.studentId)],
);

export const section = pgTable(
  "section",
  {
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
  },
  (t) => [
    index("section_search_name").using(
      "gin",
      sql`search_norm(${t.courseName}) extensions.gin_trgm_ops`,
    ),
  ],
);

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

/**
 * Staff who get the same roles together (issue 382). A school has a handful, read whole on each
 * request, so members and roles stay in the row; deleting a role checks here first.
 */
export const staffGroup = pgTable(
  "staff_group",
  {
    id: text().primaryKey(),
    schoolId: schoolId(),
    name: text().notNull(),
    members: jsonb().$type<GroupMembers>().notNull(),
    roles: jsonb().$type<StaffGroup["roles"]>().notNull(),
  },
  (t) => [
    uniqueIndex("staff_group_name_unique").on(sql`lower(${t.name})`),
    index("staff_group_search_name").using(
      "gin",
      sql`search_norm(${t.name}) extensions.gin_trgm_ops`,
    ),
  ],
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
 * The legal register (issue 130): one mark per student, day and class; `section_id` and `group_id`
 * both null is the daily register. The ID is `student:section-or-group-or-day:date`, so a resent mark
 * replaces itself.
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
    /**
     * A group's register (issue 511), apart from the daily one. No foreign key: the marks are kept,
     * as a class's are, when the group is deleted.
     */
    groupId: text("group_id"),
    /** The class whose mark set this daily row; null once the office set it. */
    fromSectionId: text("from_section_id")
      .$type<SectionId>()
      .references(() => section.id),
  },
  (t) => [index().on(t.date, t.sectionId), index().on(t.studentId, t.date)],
);

/**
 * Why a student was away, as one guardian told the office (issue 769): one row for each guardian and
 * day, so no one replaces another's words. Apart from `attendanceMark`, so a corrected mark keeps it
 * and it never changes a mark. Only absence-reasons.ts writes it.
 */
export const absenceReason = pgTable(
  "absence_reason",
  {
    studentId: text("student_id")
      .$type<PersonId>()
      .notNull()
      .references(() => person.id),
    date: date({ mode: "string" }).notNull(),
    guardianId: text("guardian_id")
      .$type<PersonId>()
      .notNull()
      .references(() => person.id),
    schoolId: schoolId(),
    reason: text().notNull(),
    /** The school's wall-clock time it was last changed. */
    at: text().notNull(),
  },
  (t) => [primaryKey({ columns: [t.studentId, t.date, t.guardianId] }), index().on(t.date)],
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
    /** About something today: its email and push don't wait for quiet hours (issue 759). */
    atOnce: boolean("at_once").notNull().default(false),
    /** The app page its email link opens; null is the home page (issue 790). */
    path: text(),
    /** What leaves the app (email, push) instead of the title and body, so a lock screen says nothing (issue 963). */
    outsideTitle: text("outside_title"),
    outsideBody: text("outside_body"),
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
    /** The order people put them in; the ID decides between equal ones. */
    position: integer().notNull().default(0),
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

/**
 * The rules a class had when a grading period closed, kept from the first change after that (issue 897).
 * A closed period without a row counts by the class's current rules, which haven't changed since.
 */
export const closedGradingRules = pgTable(
  "closed_grading_rules",
  {
    schoolId: schoolId(),
    sectionId: text("section_id")
      .$type<SectionId>()
      .notNull()
      .references(() => section.id),
    gradingPeriodId: text("grading_period_id")
      .notNull()
      .references(() => gradingPeriod.id),
    rules: jsonb().$type<ClassRules>().notNull(),
  },
  (t) => [primaryKey({ columns: [t.sectionId, t.gradingPeriodId] })],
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
    /** Curriculum standards (issue 607), as `inOrder` in standard-tags.ts sorts them. They are never deleted. */
    standardIds: text("standard_ids").array().notNull().default([]),
    /** Raised by a trigger when what the assignment form saves changes (versions.ts). */
    revision: integer().notNull().default(0),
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
    /**
     * The student handed work in after this score or mark was given: missing work then waits for the teacher,
     * not the student (issue 893). Kept under the result's lock, so it is the order things happened in; the
     * two times are whole seconds and can be equal.
     */
    handedInSince: boolean("handed_in_since").notNull().default(false),
    comment: text(),
    /** Who wrote the comment; null when nobody knows (an import, or saved before this was kept). */
    commentBy: text("comment_by")
      .$type<PersonId>()
      .references(() => person.id),
    // No longer used: the school's `closedGrades` decides who changes a closed period (issue 893). Drop it later.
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
    gradingPeriodId: text("grading_period_id")
      .notNull()
      .references(() => gradingPeriod.id),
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
    index("submission_search_names")
      .using("gin", sql`search_norm(attachment_names(${t.attachments})) extensions.gin_trgm_ops`)
      .where(sql`jsonb_array_length(${t.attachments})>0`),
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
    /** Curriculum standards (issue 607), as `inOrder` in standard-tags.ts sorts them. They are never deleted. */
    standardIds: text("standard_ids").array().notNull().default([]),
    /** Raised by a trigger when what the unit editor saves changes (versions.ts). */
    revision: integer().notNull().default(0),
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
 * What goes with a student's last day (`person.leftOn`, issue 948): the office's reason, what a save
 * cancelled and can put back, and the one change Undo can take back (leaving.ts). Not exported.
 */
export const studentLeaving = pgTable("student_leaving", {
  studentId: text("student_id")
    .$type<PersonId>()
    .primaryKey()
    .references(() => person.id),
  schoolId: schoolId(),
  reason: text().$type<LeavingReason>(),
  cancelled: jsonb().$type<Cancelled[]>().notNull(),
  undo: jsonb().$type<LeavingUndo>(),
});

/** Who may order lunch (issue 487). No row means the defaults: families and staff. */
export const lunchSettings = pgTable("lunch_settings", {
  schoolId: schoolId().primaryKey(),
  orderers: text().array().$type<LunchOrderer[]>().notNull(),
});

/** A week's lunch menu: seven days from `startsOn`. Times are school-local wall time. */
export const lunchWeek = pgTable("lunch_week", {
  startsOn: date("starts_on", { mode: "string" }).primaryKey(),
  schoolId: schoolId(),
  deadline: text().notNull(),
  reopenUntil: text("reopen_until"),
});

/** One meal on one day; the week's date range holds `date` (lunch.ts). */
export const lunchOption = pgTable(
  "lunch_option",
  {
    id: text().primaryKey(),
    schoolId: schoolId(),
    startsOn: date("starts_on", { mode: "string" })
      .notNull()
      .references(() => lunchWeek.startsOn),
    date: date({ mode: "string" }).notNull(),
    name: text().notNull(),
    caterer: text().notNull().default(""),
    priceCents: integer("price_cents").notNull(),
  },
  (t) => [index().on(t.startsOn)],
);

/** One person's lunch on one day; changing it replaces the row, clearing it deletes it. */
export const lunchOrder = pgTable(
  "lunch_order",
  {
    personId: personId(),
    date: date({ mode: "string" }).notNull(),
    schoolId: schoolId(),
    // No cascade: lunch.ts refuses to remove an option someone ordered.
    optionId: text("option_id")
      .notNull()
      .references(() => lunchOption.id),
    orderedBy: text("ordered_by")
      .$type<PersonId>()
      .notNull()
      .references(() => person.id),
  },
  (t) => [primaryKey({ columns: [t.personId, t.date] }), index().on(t.optionId)],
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
    /** In order; a school has tens of projects with a few steps each, so they stay in the row. */
    steps: jsonb().$type<ProjectStep[]>().notNull().default([]),
    /** What Undo puts back: the steps and helpers before the last change, and the place it started from. */
    stepUndo: jsonb("step_undo").$type<{
      id: string;
      steps: ProjectStep[];
      helperIds: PersonId[];
      /** Set when the change started the project: its place among those not started. */
      startedFrom?: number;
    }>(),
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
    /** All staff, or only its owner and helpers (issue 843). `knowsProject` in access.ts reads it. */
    visibility: text().$type<ProjectVisibility>().notNull().default("staff"),
    position: integer().notNull(),
  },
  (t) => [
    unique().on(t.stage, t.position),
    check("project_stage", sql`${t.stage} in ('idea', 'doing', 'waiting', 'done')`),
    check("project_position", sql`${t.position} >= 0`),
    check("project_visibility", sql`${t.visibility} in ('staff', 'people')`),
  ],
);

/**
 * A group that isn't a class (issue 483). A school has tens, read whole on each request, so its
 * members and schedule stay in the row, as a staff group's do.
 */
export const studentGroup = pgTable(
  "student_group",
  {
    id: text().primaryKey(),
    schoolId: schoolId(),
    name: text().notNull(),
    kindId: text("kind_id").notNull(),
    ownerId: text("owner_id")
      .$type<PersonId>()
      .notNull()
      .references(() => person.id),
    studentIds: jsonb("student_ids").$type<PersonId[]>().notNull(),
    staffIds: jsonb("staff_ids").$type<PersonId[]>().notNull(),
    schedule: jsonb().$type<GroupSchedule>(),
    /** Does this group take attendance (issue 511)? Needs the school's groupAttendance too. */
    takesAttendance: boolean("takes_attendance").notNull().default(false),
  },
  (t) => [
    index("student_group_search_name").using(
      "gin",
      sql`search_norm(${t.name}) extensions.gin_trgm_ops`,
    ),
  ],
);

/**
 * The last change to one student's place in one group (issue 963): Undo reverts only a change nobody
 * has made over since, and the message to a new family waits until `notifyAt`. No foreign key: it
 * outlives a deleted group, which Undo brings back.
 */
export const groupStudentChange = pgTable(
  "group_student_change",
  {
    groupId: text("group_id").notNull(),
    studentId: text("student_id")
      .$type<PersonId>()
      .notNull()
      .references(() => person.id),
    schoolId: schoolId(),
    changeId: text("change_id").notNull(),
    /** When the family's message goes; null when none waits. */
    notifyAt: timestamp("notify_at", { withTimezone: true, mode: "string" }),
    /** When it went; null until then. */
    toldAt: timestamp("told_at", { withTimezone: true, mode: "string" }),
  },
  (t) => [primaryKey({ columns: [t.groupId, t.studentId] }), index().on(t.notifyAt)],
);

/**
 * One meeting of a group called off (issue 964), and who was told, so putting it back tells only
 * them. A request sent again finds its own row by `changeId`. No foreign key to the group: it
 * outlives a deleted group, which Undo brings back.
 */
export const groupCallOff = pgTable(
  "group_call_off",
  {
    groupId: text("group_id").notNull(),
    changeId: text("change_id").notNull(),
    schoolId: schoolId(),
    /** The meeting's school date, "YYYY-MM-DD". */
    date: text().notNull(),
    reason: text(),
    told: jsonb().$type<PersonId[]>().notNull(),
    /** Set once it is on after all; the row stays. */
    putBackAt: timestamp("put_back_at", { withTimezone: true, mode: "string" }),
  },
  (t) => [
    primaryKey({ columns: [t.groupId, t.changeId] }),
    uniqueIndex()
      .on(t.groupId, t.date)
      .where(sql`${t.putBackAt} is null`),
  ],
);

/** A deleted group as it was, with its nicknames, so Undo brings it back exactly (issue 963). */
export const deletedGroup = pgTable("deleted_group", {
  id: text().primaryKey(),
  schoolId: schoolId(),
  group: jsonb().$type<typeof studentGroup.$inferSelect>().notNull(),
  aliases: jsonb().$type<Record<string, unknown>[]>().notNull(),
  deletedAt: timestamp("deleted_at", { withTimezone: true, mode: "string" }).notNull().defaultNow(),
});

/** A nickname never grants access. Only an approved, current name participates in lookup. */
export const nameAlias = pgTable(
  "name_alias",
  {
    id: text().primaryKey(),
    schoolId: schoolId(),
    name: text().notNull(),
    script: text({ enum: ["Arabic", "Latin"] }).notNull(),
    personId: text("person_id")
      .$type<PersonId>()
      .references(() => person.id),
    sectionId: text("section_id")
      .$type<SectionId>()
      .references(() => section.id),
    studentGroupId: text("student_group_id").references(() => studentGroup.id, {
      onDelete: "cascade",
    }),
    staffGroupId: text("staff_group_id").references(() => staffGroup.id, { onDelete: "cascade" }),
    addedBy: text("added_by")
      .$type<PersonId>()
      .notNull()
      .references(() => person.id),
    addedAt: text("added_at").notNull(),
    approvedBy: text("approved_by")
      .$type<PersonId>()
      .references(() => person.id),
    approvedAt: text("approved_at"),
    revokedBy: text("revoked_by")
      .$type<PersonId>()
      .references(() => person.id),
    revokedAt: text("revoked_at"),
  },
  (t) => [
    check(
      "alias_one_target",
      sql`num_nonnulls(${t.personId},${t.sectionId},${t.studentGroupId},${t.staffGroupId})=1`,
    ),
    index("alias_search_name")
      .using("gin", sql`search_norm(${t.name}) extensions.gin_trgm_ops`)
      .where(sql`${t.approvedAt} is not null and ${t.revokedAt} is null`),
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

/** A safety drill or staff training the school held (issue 485). */
export const drill = pgTable(
  "drill",
  {
    id: text().primaryKey(),
    schoolId: schoolId(),
    kind: text().notNull(),
    heldOn: date("held_on", { mode: "string" }).notNull(),
    /** School-local "HH:MM". */
    startsAt: text("starts_at").notNull(),
    ledBy: text("led_by").notNull(),
    minutes: integer().notNull(),
    notes: text().notNull(),
    recordedById: text("recorded_by_id")
      .$type<PersonId>()
      .notNull()
      .references(() => person.id),
    recordedAt: timestamp("recorded_at", { withTimezone: true, mode: "string" })
      .notNull()
      .defaultNow(),
    /** Set when staff remove a drill recorded by mistake: hidden, with its attendance, until the purge job. */
    removedAt: timestamp("removed_at", { withTimezone: true, mode: "string" }),
    removedById: text("removed_by_id")
      .$type<PersonId>()
      .references(() => person.id),
  },
  (t) => [index().on(t.heldOn), check("drill_minutes", sql`${t.minutes} between 1 and 600`)],
);

/**
 * A staff member's mark at a drill or training, and their one follow-up action (issue 541). Taking a mark
 * back sets `present` false and keeps the row, so who marked it and the follow-up stay on record.
 */
export const drillAttendance = pgTable(
  "drill_attendance",
  {
    drillId: text("drill_id")
      .notNull()
      .references(() => drill.id),
    personId: text("person_id")
      .$type<PersonId>()
      .notNull()
      .references(() => person.id),
    present: boolean().notNull(),
    /** Empty until they add one. */
    followUp: text("follow_up").notNull().default(""),
    markedById: text("marked_by_id")
      .$type<PersonId>()
      .notNull()
      .references(() => person.id),
    markedAt: timestamp("marked_at", { withTimezone: true, mode: "string" }).notNull().defaultNow(),
  },
  (t) => [primaryKey({ columns: [t.drillId, t.personId] })],
);

/** A set of curriculum standards the school imported (issue 606). Never deleted, only turned off. */
export const standardSet = pgTable("standard_set", {
  id: text().primaryKey(),
  schoolId: schoolId(),
  title: text().notNull(),
  source: text().$type<StandardSet["source"]>().notNull(),
  /** The CASE document's GUID, which finds the set again on a re-import; null for a spreadsheet. */
  sourceId: text("source_id").unique(),
  url: text(),
  notice: text(),
  active: boolean().notNull().default(true),
  importedAt: timestamp("imported_at", { withTimezone: true, mode: "string" }).notNull(),
});

/** One standard, or a heading above some. A re-import updates it in place or retires it, and never deletes it. */
export const standard = pgTable(
  "standard",
  {
    id: text().primaryKey(),
    schoolId: schoolId(),
    setId: text("set_id")
      .notNull()
      .references(() => standardSet.id),
    /** The permanent ID a re-import matches on. */
    sourceId: text("source_id").notNull(),
    code: text(),
    text: text().notNull(),
    subject: text(),
    grades: integer().array().notNull(),
    type: text(),
    parentId: text("parent_id").references((): AnyPgColumn => standard.id),
    position: integer().notNull(),
    retired: boolean().notNull().default(false),
  },
  (t) => [unique().on(t.setId, t.sourceId), index().on(t.parentId)],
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
    /** A shared event's place and short note (issue 820). */
    place: text(),
    note: text(),
  },
  (t) => [index().on(t.startsAt), check("calendar_event_dates", sql`${t.startsAt} <= ${t.endsAt}`)],
);

/** A deleted event as it was, so Undo brings back the same one, with its ID and feed UID (issue 819). */
export const deletedCalendarEvent = pgTable("deleted_calendar_event", {
  id: text().primaryKey(),
  schoolId: schoolId(),
  event: jsonb().$type<typeof calendarEvent.$inferSelect>().notNull(),
  deletedAt: timestamp("deleted_at", { withTimezone: true, mode: "string" }).notNull().defaultNow(),
});

export const announcement = pgTable(
  "announcement",
  {
    id: text().primaryKey(),
    schoolId: schoolId(),
    authorId: text("author_id")
      .$type<PersonId>()
      .notNull()
      .references(() => person.id),
    audience: jsonb().$type<AnnouncementAudience>().notNull(),
    title: text().notNull(),
    body: text().notNull(),
    publishedAt: text("published_at").notNull(),
    editedAt: text("edited_at"),
    urgent: boolean().notNull(),
    /** Set only on an emergency alert's notice, when it is sent: who it was for (issue 734). */
    alertTo: text("alert_to").$type<AlertTo>(),
  },
  (t) => [index().on(t.publishedAt)],
);

/** Links to forms, folders and tools on the staff home page (issue 486). */
export const staffLink = pgTable(
  "staff_link",
  {
    id: text().primaryKey(),
    schoolId: schoolId(),
    title: text().notNull(),
    url: text().notNull(),
    note: text(),
    /** Null for all staff. Deleting the group removes its links, so none falls back to everyone. */
    groupId: text("group_id").references(() => staffGroup.id, { onDelete: "cascade" }),
    endsOn: date("ends_on", { mode: "string" }),
    addedById: text("added_by_id")
      .$type<PersonId>()
      .notNull()
      .references(() => person.id),
    addedAt: text("added_at").notNull(),
  },
  (t) => [index().on(t.endsOn)],
);

/** Who pinned which link for themself. */
export const staffLinkPin = pgTable(
  "staff_link_pin",
  {
    linkId: text("link_id")
      .notNull()
      .references(() => staffLink.id, { onDelete: "cascade" }),
    personId: text("person_id")
      .$type<PersonId>()
      .notNull()
      .references(() => person.id, { onDelete: "cascade" }),
  },
  (t) => [primaryKey({ columns: [t.personId, t.linkId] })],
);

/** A staff member opened a staff notice (issue 470), so its sender sees who hasn't. Staff notices only. */
export const announcementRead = pgTable(
  "announcement_read",
  {
    announcementId: text("announcement_id")
      .notNull()
      .references(() => announcement.id, { onDelete: "cascade" }),
    personId: text("person_id")
      .$type<PersonId>()
      .notNull()
      .references(() => person.id),
    readAt: text("read_at").notNull(),
  },
  (t) => [primaryKey({ columns: [t.announcementId, t.personId] })],
);

/** A memo part's day or time on the school's clock, linked or typed. */
export type MemoTiming = { start: string; end: string; allDay: boolean };

/** A day as readers were told it, with who could see it then. Unknown means nobody. */
export type MemoSeen = MemoTiming & { seenBy?: Audience | undefined };

/** One thing readers were told: who had the part then, and its day. */
export type MemoTelling = { audience: MemoAudience; when: MemoSeen | null };

/** What a sent memo part's readers were told (issue 859). */
export type MemoTold = {
  /** Every telling, oldest first; the last is current. Taking the part out adds none. */
  had: MemoTelling[];
  removed?: boolean | undefined;
  /** Whoever took it out chose not to name it to readers. */
  hideHeading?: boolean | undefined;
  /** When a move of its linked event was last told: the part itself wasn't edited. */
  movedAt?: string | undefined;
  /** Who had the part before that move, and before its last edit: only to them is it "changed". */
  movedFor?: MemoAudience | undefined;
  editedFrom?: MemoAudience | undefined;
  /** The instant of the last notice about it. */
  toldAt?: string | undefined;
  /**
   * A change not told yet. `since` and `first` are instants: when it last changed, and when it began
   * to wait. `on` is the school's clock at `first`, which decides whether its day was already over.
   */
  next?: { key: string; since: string; first: string; on: string } | undefined;
};

/** One item of a week's memo (issue 481): its author writes it, a reviewer approves and publishes it. */
/** What an item was before a checking action or removal, and what takes it back. */
export type MemoUndo = {
  token: string;
  by: PersonId;
  /** The school's wall-clock time of the action. */
  at: string;
  before: {
    weekOf: string;
    heading: string;
    body: string;
    audience: MemoAudience;
    when: MemoWhen | null;
    button: MemoPlace | null;
    status: MemoStatus;
    note: string | null;
    editedAt: string | null;
    movedFrom: string | null;
    writerTold: boolean;
    removedAt: string | null;
  };
};

export const memoItem = pgTable(
  "memo_item",
  {
    id: text().primaryKey(),
    schoolId: schoolId(),
    /** The Monday of the memo's week. */
    weekOf: text("week_of").notNull(),
    authorId: text("author_id")
      .$type<PersonId>()
      .notNull()
      .references(() => person.id),
    heading: text().notNull(),
    body: text().notNull(),
    audience: jsonb().$type<MemoAudience>().notNull(),
    /** Its day, or the calendar event whose day it shows. */
    when: jsonb().$type<MemoWhen>(),
    button: text().$type<MemoPlace>(),
    status: text().$type<MemoStatus>().notNull(),
    /** The reviewer's reason for sending it back; cleared once it is approved. */
    note: text(),
    createdAt: text("created_at").notNull(),
    editedAt: text("edited_at"),
    /** The week it left unsent: a label only. */
    movedFrom: text("moved_from"),
    /** Its writer has heard that it needs a change; stops a second notice, and nothing else. */
    writerTold: boolean("writer_told").notNull().default(false),
    /** Set while it is taken out; its row stays, so it can be put back and stays on record. */
    removedAt: text("removed_at"),
    /** Cleared by any later change, so undoing never overwrites one. */
    undo: jsonb().$type<MemoUndo>(),
    /** Once it has gone out: what its readers were last told (memo-changes.ts). */
    told: jsonb().$type<MemoTold>(),
  },
  (t) => [index().on(t.weekOf)],
);

/** One week's memo going out (issue 858). Its row is the claim that lets it go out only once. */
export const memoWeek = pgTable("memo_week", {
  weekOf: text("week_of").primaryKey(),
  outcome: text().$type<"sent" | "nothing" | "skipped" | "missed">(),
  /** The school's wall-clock time of the outcome. */
  at: text(),
  /** The day-before reminder to the checkers went out. */
  reminded: boolean().notNull().default(false),
});

export const messageThread = pgTable("message_thread", {
  id: text().primaryKey(),
  schoolId: schoolId(),
  subject: text().notNull(),
  /** The child it is about, if any; the first one when it is about several. */
  studentId: text("student_id")
    .$type<PersonId>()
    .references(() => person.id),
  /** The brothers and sisters it is also about (issue 972). Empty in rows from before that was kept. */
  otherStudentIds: text("other_student_ids").array().$type<PersonId[]>().notNull().default([]),
  /** False in rows from before every child was kept: it may be about others in its class too (issue 789). */
  childrenKnown: boolean("children_known").notNull().default(false),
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

// Staff Hub (ADR 0014). Keep these separate from household membership and from full exports.
// Times are canonical UTC ISO strings. An increasing sequence orders simultaneous messages.
export const hubPolicy = pgTable("hub_policy", {
  schoolId: schoolId().primaryKey(),
  policy: jsonb().$type<HubPolicy>().notNull(),
});
export const hubProfile = pgTable("hub_profile", {
  personId: personId().primaryKey(),
  preferences: jsonb().$type<HubPreferences>(),
  version: integer().notNull().default(0),
});
export const hubChannel = pgTable("hub_channel", {
  id: text().primaryKey(),
  schoolId: schoolId(),
  name: text().notNull(),
  kind: text().$type<"staff" | "group" | "managed" | "open">().notNull(),
  owner: text()
    .$type<PersonId>()
    .references(() => person.id),
  settings: jsonb().$type<HubChannelSettings>().notNull(),
  // Admission order in the same sequence as topic creation, including clock ties.
  // Automatic membership always comes from current core records.
  joined: jsonb().$type<Record<string, number>>().notNull().default({}),
});
// One counter per channel, raised in the transaction of a change, so a post in All Staff
// writes one row instead of one per colleague. Not a foreign key: "staff" and "group:<id>"
// channels have no hub_channel row.
export const hubChannelVersion = pgTable("hub_channel_version", {
  channelId: text("channel_id").primaryKey(),
  version: integer().notNull().default(0),
});
const staffId = (name: string) =>
  text(name)
    .$type<PersonId>()
    .references(() => person.id);
const receiptRefs = () =>
  jsonb("receipts").$type<{ messageId: string; editedAt: string | null }[]>().notNull().default([]);
export const hubTopic = pgTable(
  "hub_topic",
  {
    id: text().primaryKey(),
    schoolId: schoolId(),
    channelId: text("channel_id"),
    participants: text().array().$type<PersonId[]>().notNull().default([]),
    directKey: text("direct_key").unique(),
    title: text().notNull(),
    // Generated titles follow their source even when earlier messages are merged in.
    titleSource: text("title_source"),
    createdBy: staffId("created_by").notNull(),
    createdAt: text("created_at").notNull(),
    opened: serial().notNull(),
    lastSeq: integer("last_seq").notNull().default(0),
    // The sender of the message at last_seq when it is readable by everyone in the topic
    // (not removed, not a forward), else null. Lets unread counts skip a message scan.
    lastSenderId: text("last_sender_id").$type<PersonId>(),
    lastAt: text("last_at").notNull(),
    pinned: boolean().notNull().default(false),
    locked: boolean().notNull().default(false),
    resolvedAt: text("resolved_at"),
    resolvedBy: staffId("resolved_by"),
    summary: text(),
    receipts: receiptRefs(),
    closesAt: text("closes_at"),
    mergedInto: text("merged_into"),
    related: text().array().notNull().default([]),
  },
  (t) => [
    index().on(t.channelId, t.lastSeq),
    index().using("gin", t.participants),
    index().on(t.lastSeq),
    index("hub_topic_active_pin_seq")
      .on(t.pinned.desc(), t.lastSeq.desc())
      .where(sql`${t.mergedInto} is null`),
    index("hub_topic_active_channel_seq")
      .on(t.channelId, t.lastSeq.desc())
      .where(sql`${t.mergedInto} is null`),
    // Topic search. hub_norm is defined in migration 0054.
    index("hub_topic_search_trgm")
      .using(
        "gin",
        sql`hub_norm(${t.title} || ' ' || coalesce(${t.summary}, '')) extensions.gin_trgm_ops`,
      )
      .where(sql`${t.mergedInto} is null`),
    check("hub_destination", sql`(${t.channelId} is null) = (cardinality(${t.participants}) > 0)`),
  ],
);
const hubTopicId = () =>
  text("topic_id")
    .notNull()
    .references(() => hubTopic.id);
/** Decisions are visible only through their current topic. The audit log contains no message text. */
export const hubResolution = pgTable(
  "hub_resolution",
  {
    id: serial().primaryKey(),
    topicId: hubTopicId(),
    resolvedAt: text("resolved_at").notNull(),
    resolvedBy: staffId("resolved_by"),
    summary: text(),
    receipts: receiptRefs(),
    reopenedBy: staffId("reopened_by").notNull(),
    reopenedAt: text("reopened_at").notNull(),
  },
  (t) => [
    index().on(t.topicId, t.id),
    index("hub_resolution_summary_trgm")
      .using("gin", sql`hub_norm(${t.summary}) extensions.gin_trgm_ops`)
      .where(sql`${t.summary} is not null`),
  ],
);
export const hubState = pgTable(
  "hub_state",
  {
    personId: personId(),
    topicId: hubTopicId(),
    readSeq: integer("read_seq").notNull().default(0),
    /** "No reply needed": mentions and direct messages up to here no longer wait (issue 748). */
    doneSeq: integer("done_seq").notNull().default(0),
    /** Carried by a split or merge (issue 848): a mention waits until a post after `keptAfter`,
     * a reply until read. */
    keptSeqs: integer("kept_seqs").array().notNull().default([]),
    keptAfter: integer("kept_after").notNull().default(0),
    pinned: boolean().notNull().default(false),
    muted: boolean().notNull().default(false),
    following: boolean().notNull().default(false),
  },
  (t) => [
    primaryKey({ columns: [t.personId, t.topicId] }),
    index().on(t.topicId),
    index("hub_state_person_pinned")
      .on(t.personId, t.topicId)
      .where(sql`${t.pinned}`),
    index("hub_state_topic_following")
      .on(t.topicId, t.personId)
      .where(sql`${t.following}`),
  ],
);
export const hubMessage = pgTable(
  "hub_message",
  {
    seq: serial().primaryKey(),
    id: text().notNull().unique(),
    topicId: hubTopicId(),
    authorId: staffId("author_id").notNull(),
    senderId: staffId("sender_id").notNull(),
    clientId: text("client_id").notNull(),
    body: text().notNull(),
    sentAt: text("sent_at").notNull(),
    files: jsonb().$type<HubFile[]>().notNull().default([]),
    quote: jsonb().$type<HubSend["quote"]>(),
    // A forward never owns a second copy. Hydrate the original with today's access rules.
    forwardedFrom: text("forwarded_from"),
    mentions: text().array().$type<PersonId[]>().notNull().default([]),
    everyone: boolean().notNull().default(false),
    pinned: boolean().notNull().default(false),
    editedAt: text("edited_at"),
    deleted: boolean().notNull().default(false),
    held: boolean().notNull().default(false),
    poll: jsonb().$type<HubPoll & { minimum?: number }>(),
    closed: boolean().notNull().default(false),
  },
  (t) => [
    unique().on(t.senderId, t.clientId),
    // Covers unread counts, which need only these columns: an index-only scan per topic.
    index("hub_message_topic_seq_cov").on(
      t.topicId,
      t.seq.desc(),
      t.senderId,
      t.deleted,
      t.forwardedFrom,
    ),
    index().on(t.topicId, t.sentAt),
    index().on(t.authorId, t.seq),
    index().using("gin", t.mentions),
    index("hub_message_media")
      .on(t.seq)
      .where(sql`jsonb_array_length(${t.files})>0 or ${t.poll} is not null`),
    index("hub_message_text").using(
      "gin",
      sql`to_tsvector('simple', translate(${t.body}, 'أإآٱىيـًٌٍَُِّْ', 'اااايي'))`,
    ),
    // Trigram prefilters for search; the functions are defined in migration 0054.
    index("hub_message_phrase_trgm").using(
      "gin",
      sql`hub_phrase_norm(${t.body}) extensions.gin_trgm_ops`,
    ),
    index("hub_message_media_trgm")
      .using("gin", sql`hub_norm(hub_media_text(${t.files}, ${t.poll})) extensions.gin_trgm_ops`)
      .where(sql`jsonb_array_length(${t.files})>0 or ${t.poll} is not null`),
  ],
);
const hubMessageId = () =>
  text("message_id")
    .notNull()
    .references(() => hubMessage.id);
export const hubMark = pgTable(
  "hub_mark",
  {
    messageId: hubMessageId(),
    personId: personId(),
    reactions: text().array().notNull().default([]),
    saved: boolean().notNull().default(false),
    reminder: text(),
  },
  (t) => [
    primaryKey({ columns: [t.messageId, t.personId] }),
    index().on(t.personId, t.saved),
    index().on(t.personId, t.reminder),
  ],
);
// No person on an anonymous ballot. Separate participation allows a voter to replace their own.
export const hubBallot = pgTable(
  "hub_ballot",
  {
    id: text().primaryKey(),
    messageId: hubMessageId(),
    choices: integer().array().notNull(),
  },
  (t) => [index().on(t.messageId)],
);
export const hubVoter = pgTable(
  "hub_voter",
  {
    messageId: hubMessageId(),
    personId: personId(),
    ballotId: text("ballot_id")
      .notNull()
      .unique()
      .references(() => hubBallot.id),
  },
  (t) => [primaryKey({ columns: [t.messageId, t.personId] })],
);
// A derived index. A match conveys no access, including to the uploader. Search always
// joins back through the live owning record and its visibility checks.
export const fileText = pgTable(
  "file_text",
  { key: text().primaryKey(), content: text(), timeouts: integer().notNull().default(0) },
  (t) => [
    index("file_text_search").using("gin", sql`search_norm(${t.content}) extensions.gin_trgm_ops`),
  ],
);

export const hubUpload = pgTable("hub_upload", {
  key: text().primaryKey(),
  personId: personId(),
  type: text().notNull(),
  at: text().notNull(),
  expiredAt: text("expired_at"),
  messageId: text("message_id").references(() => hubMessage.id),
});
export const hubScheduled = pgTable(
  "hub_scheduled",
  {
    personId: personId(),
    clientId: text("client_id").notNull(),
    at: text().notNull(),
    send: jsonb().$type<HubSend>(),
    failed: boolean().notNull().default(false),
  },
  (t) => [
    primaryKey({ columns: [t.personId, t.clientId] }),
    index()
      .on(t.at)
      .where(sql`${t.send} is not null and not ${t.failed}`),
  ],
);
export const hubReport = pgTable(
  "hub_report",
  {
    id: text().primaryKey(),
    messageId: hubMessageId(),
    reporter: staffId("reporter").notNull(),
    // Preserve evidence for the assigned case even if someone withdraws a reaction or a forward.
    evidence: jsonb().$type<{
      forwardedText: string | null;
      reactions: { emoji: string; personId: PersonId }[];
    }>(),
    reportedAt: text("reported_at").notNull(),
    reason: text().notNull(),
    reviewed: boolean().notNull().default(false),
  },
  (t) => [index().on(t.messageId), index().on(t.reportedAt, t.id)],
);
// Private revision bodies never go in the general audit log, notifications or analytics.
export const hubRevision = pgTable(
  "hub_revision",
  {
    seq: serial().primaryKey(),
    messageId: hubMessageId(),
    body: text().notNull(),
    at: text().notNull(),
  },
  (t) => [index().on(t.messageId)],
);
export const hubAudit = pgTable(
  "hub_audit",
  {
    seq: serial().primaryKey(),
    schoolId: schoolId(),
    actorId: staffId("actor_id").notNull(),
    at: text().notNull(),
    target: text().notNull(),
    action: text().notNull(),
    reason: text(),
  },
  (t) => [index().on(t.target, t.seq)],
);
export const hubAlert = pgTable(
  "hub_alert",
  {
    messageId: hubMessageId(),
    personId: personId(),
    kind: text().$type<"mention" | "group" | "reply" | "direct" | "follow">().notNull(),
  },
  (t) => [primaryKey({ columns: [t.personId, t.messageId] })],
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

/** Surveys (issue 484), anonymous unless `named`. The questions never change once sent: answers are stored by their place. */
export const survey = pgTable("survey", {
  id: text().primaryKey(),
  schoolId: schoolId(),
  authorId: text("author_id")
    .$type<PersonId>()
    .notNull()
    .references(() => person.id),
  title: text().notNull(),
  audience: jsonb().$type<SurveyAudience>().notNull(),
  questions: jsonb().$type<SurveyQuestion[]>().notNull(),
  /** The last day to answer, in the school's time zone. */
  closesOn: date("closes_on", { mode: "string" }).notNull(),
  closedEarly: boolean("closed_early").notNull().default(false),
  /** The school's minimum group when sent: changing the rule later can't uncover a closed survey's small groups. */
  minGroup: integer("min_group").notNull().default(5),
  /** Answers keep who gave them (issue 594). Set when sent and never changed: people are told before they answer. */
  named: boolean().notNull().default(false),
  createdAt: timestamp("created_at", { withTimezone: true, mode: "string" }).notNull().defaultNow(),
});

/** Who was asked and whether they answered: the response rate, and one answer each. Never what they answered. */
export const surveyInvite = pgTable(
  "survey_invite",
  {
    surveyId: text("survey_id")
      .notNull()
      .references(() => survey.id, { onDelete: "cascade" }),
    personId: personId(),
    answered: boolean().notNull().default(false),
  },
  (t) => [primaryKey({ columns: [t.surveyId, t.personId] }), index().on(t.personId)],
);

/**
 * One person's answers, with no time or order. In an anonymous survey `personId` stays null, so
 * only a random ID is left and nothing ties a row to an invite (docs/privacy.md, Surveys).
 */
export const surveyResponse = pgTable(
  "survey_response",
  {
    id: text().primaryKey(),
    schoolId: schoolId(),
    surveyId: text("survey_id")
      .notNull()
      .references(() => survey.id, { onDelete: "cascade" }),
    /** Who answered, only when the survey is named (issue 594). */
    personId: text("person_id")
      .$type<PersonId>()
      .references(() => person.id),
    answers: jsonb().$type<SurveyAnswer[]>().notNull(),
  },
  (t) => [index().on(t.surveyId)],
);
