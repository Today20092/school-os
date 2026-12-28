import * as z from "zod";
import { Id, IsoDate, IsoDateTime, SchoolScoped } from "./record.ts";
import { MemoSettings } from "./modules/memo.ts";
import { Ability } from "./abilities.ts";
import { RoleScope, StaffGroup } from "./staff-roles.ts";
import { AttendanceStatus } from "./modules/attendance.ts";
import { FeedSettings, SchoolEventKind } from "./modules/calendar.ts";
import { SurveyRules } from "./modules/surveys.ts";
import { ClosedGrades, GradingSettings, ResultStatus } from "./modules/gradebook.ts";
import { GroupKind, StudentGroup } from "./modules/groups.ts";
import { ProjectStep, ProjectStepChange, ProjectVisibility } from "./projects.ts";
import { AdminPermission, Audience, PersonId, ProjectStage, Role, SectionId } from "./schemas.ts";

// The core audit log (ADR 0007). It carries records several modules own, so it lives outside
// schemas.ts, which every module file imports (issue 314).

const AuditBase = SchoolScoped.extend({
  at: IsoDateTime,
  actorId: PersonId,
  subjectId: Id,
});

/** What decides how a piece of work counts, as the audit log keeps it. */
const ClosedWork = z.object({
  gradingPeriodId: Id,
  categoryId: Id,
  pointsPossible: z.number(),
  dueAt: IsoDateTime,
  assignedAt: IsoDateTime,
  posted: z.boolean(),
});

/** A shared event as the audit log keeps it. */
const SchoolEventRecord = z.object({
  title: z.string(),
  place: z.string().optional(),
  note: z.string().optional(),
  kind: SchoolEventKind,
  startsAt: z.string(),
  endsAt: z.string(),
  allDay: z.boolean(),
  audience: Audience,
});

const GrantAudit = AuditBase.extend({ roleId: Id, roleName: z.string() });

/** Who changed what, for changes that must be traceable (ADR 0007, #26, #31). Append-only. */
export const AuditEntry = z.discriminatedUnion("action", [
  AuditBase.extend({
    action: z.literal("nickname.changed"),
    change: z.enum(["add", "suggest", "approve", "revoke"]),
    targetKind: z.enum(["person", "section", "studentGroup", "staffGroup"]),
    targetId: Id,
  }),
  AuditBase.extend({
    action: z.literal("permissions.changed"),
    before: z.array(AdminPermission),
    after: z.array(AdminPermission),
    /** Set when the change granted a role too, as a host's grant-principal does. */
    rolesBefore: z.array(Role).optional(),
    rolesAfter: z.array(Role).optional(),
  }),
  /** A staff role was made or changed; the subject is the role (issue 380). `before` is null for a new one. */
  AuditBase.extend({
    action: z.literal("staffRole.saved"),
    before: z.object({ name: z.string(), abilities: z.array(Ability) }).nullable(),
    after: z.object({ name: z.string(), abilities: z.array(Ability) }),
    /** Abilities the role has past docs/privacy.md's table, which the person confirmed. */
    beyondPrivacy: z.array(Ability),
  }),
  AuditBase.extend({ action: z.literal("staffRole.deleted"), roleName: z.string() }),
  /** A staff group was made or changed: its people, or the roles they get (issue 382). */
  AuditBase.extend({
    action: z.literal("staffGroup.saved"),
    before: StaffGroup.nullable(),
    after: StaffGroup,
  }),
  AuditBase.extend({ action: z.literal("staffGroup.deleted"), before: StaffGroup }),
  /** Someone got or lost a staff role, or its limits changed; the subject is the person. */
  GrantAudit.extend({
    action: z.literal("staffRole.given"),
    before: RoleScope.nullable(),
    after: RoleScope,
  }),
  GrantAudit.extend({ action: z.literal("staffRole.taken"), before: RoleScope }),
  /** The principal gave or took a role, today only the teacher role (issue 284). */
  AuditBase.extend({ action: z.literal("role.granted"), role: Role }),
  AuditBase.extend({ action: z.literal("role.removed"), role: Role }),
  AuditBase.extend({
    action: z.literal("project.moved"),
    title: z.string(),
    from: ProjectStage,
    to: ProjectStage,
  }),
  /** Who can see a project changed (issue 843): all staff, or only the people on it. */
  AuditBase.extend({
    action: z.literal("project.visibility"),
    title: z.string(),
    from: ProjectVisibility,
    to: ProjectVisibility,
  }),
  /** A project's steps changed (issue 842); undoing the last change names no one step. */
  AuditBase.extend({
    action: z.literal("project.step"),
    title: z.string(),
    change: ProjectStepChange,
    before: ProjectStep.nullable(),
    after: ProjectStep.nullable(),
  }),
  AuditBase.extend({
    action: z.literal("project.deleted"),
    title: z.string(),
    /** Set when only the people on it could see it: they, and the Principal, may read its entries. */
    people: z.array(PersonId).optional(),
  }),
  /** A group that isn't a class was made or changed (issue 483); `before` is null for a new one. */
  AuditBase.extend({
    action: z.literal("group.saved"),
    before: StudentGroup.nullable(),
    after: StudentGroup,
  }),
  AuditBase.extend({ action: z.literal("group.deleted"), before: StudentGroup }),
  /** Who was added to and removed from a group (issue 963); the subject is the group. */
  AuditBase.extend({
    action: z.literal("group.students"),
    name: z.string(),
    added: z.array(PersonId),
    removed: z.array(PersonId),
  }),
  AuditBase.extend({ action: z.literal("group.restored"), after: StudentGroup }),
  /** One meeting called off, or put back (issue 964); the subject is the group. */
  AuditBase.extend({
    action: z.literal("group.calledOff"),
    name: z.string(),
    date: z.string(),
    reason: z.string().optional(),
  }),
  AuditBase.extend({ action: z.literal("group.putBack"), name: z.string(), date: z.string() }),
  /** The school's switch for whether those who run an open group change its students. */
  AuditBase.extend({ action: z.literal("groupRunners.allowed"), allowed: z.boolean() }),
  /** The school's group kinds changed; the subject is the school. */
  AuditBase.extend({
    action: z.literal("groupKinds.saved"),
    before: z.array(GroupKind),
    after: z.array(GroupKind),
  }),
  /** The school let groups take attendance, or stopped them (issue 511); the subject is the school. */
  AuditBase.extend({ action: z.literal("groupAttendance.allowed"), allowed: z.boolean() }),
  /** `subjectId` is the cover teacher. */
  AuditBase.extend({
    action: z.literal("cover.granted"),
    sectionId: SectionId,
    startsOn: IsoDate,
    endsOn: IsoDate,
  }),
  /** Cover ended early or never started (issue 732); the days are the ones it was granted for. */
  AuditBase.extend({
    action: z.literal("cover.takenBack"),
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
    /** Present when marking a quiz changed which attempt counts, and so the hand-in a late penalty counts from. */
    submittedAt: z.object({ before: IsoDateTime.nullable(), after: IsoDateTime }).optional(),
  }),
  /** A teacher's final grade replaced the calculated one; `subjectId` is the student (issue 203). */
  AuditBase.extend({
    action: z.literal("grade.overridden"),
    sectionId: SectionId,
    gradingPeriodId: Id,
    before: z.number().nullable(),
    after: z.number().nullable(),
  }),
  /** One student's own due date changed, which moves their late penalty; `subjectId` is the student (issues 197, 152). */
  AuditBase.extend({
    action: z.literal("dueDate.changed"),
    assignmentId: Id,
    /** Null: the class's date. */
    before: IsoDateTime.nullable(),
    after: IsoDateTime.nullable(),
  }),
  /** A class's grading settings changed, which can change every grade in it; the subject is the class (issue 204). */
  AuditBase.extend({
    action: z.literal("gradingRules.changed"),
    before: GradingSettings,
    after: GradingSettings,
  }),
  /** What the school lets change after a grading period closes; the subject is the school (issue 893). */
  AuditBase.extend({
    action: z.literal("closedGrades.changed"),
    before: ClosedGrades,
    after: ClosedGrades,
  }),
  /** Work in a closed grading period was added or changed in a way that can move its averages; the subject is the work (issue 893). */
  AuditBase.extend({
    action: z.literal("closedWork.changed"),
    /** Null: added after the period closed. */
    before: ClosedWork.nullable(),
    after: ClosedWork,
  }),
  AuditBase.extend({
    action: z.literal("attendance.changed"),
    date: z.string(),
    before: AttendanceStatus.nullable(),
    after: AttendanceStatus.nullable(),
    sectionId: SectionId.nullable().optional(),
    /** The group whose register it is, when the office marked a student there (issue 815). */
    groupId: Id.optional(),
    reason: z.string().optional(),
  }),
  /**
   * A guardian said why their child is away, or changed it; the subject is the student (issue 769).
   * Staff never read one about their own child from another guardian (access.ts: knowsAbsenceReason).
   */
  AuditBase.extend({
    action: z.literal("absenceReason.given"),
    date: IsoDate,
    before: z.string().nullable(),
    after: z.string(),
  }),
  /** A hosting operator opened this school's data; the subject is the school (ADR 0007). */
  AuditBase.extend({ action: z.literal("host.accessed"), reason: z.string() }),
  /** Principal or Office opened a thread they are not in; the subject is the thread. */
  AuditBase.extend({ action: z.literal("thread.opened"), reason: z.string() }),
  /** School records left the school in a bulk export; the subject is the school (disclosure log, docs/privacy.md). */
  AuditBase.extend({
    action: z.literal("records.exported"),
    format: z.enum(["oneroster", "full"]),
    includes: z.array(z.enum(["email", "parents", "messages"])),
    /** The files a full export gave, one per kind of record. */
    files: z.array(z.string()).optional(),
    /** Why a full export included private messages. */
    reason: z.string().optional(),
  }),
  /** The calendar feed switches changed; the subject is the school. */
  AuditBase.extend({
    action: z.literal("feeds.changed"),
    before: FeedSettings,
    after: FeedSettings,
  }),
  /** A shared calendar event was added, changed or deleted; the subject is the event (issue 360). */
  AuditBase.extend({
    action: z.literal("calendarEvent.saved"),
    before: SchoolEventRecord.nullable(),
    after: SchoolEventRecord,
  }),
  AuditBase.extend({ action: z.literal("calendarEvent.deleted"), before: SchoolEventRecord }),
  AuditBase.extend({ action: z.literal("calendarEvent.restored"), after: SchoolEventRecord }),
  /** The school's survey rules changed (issue 516); the subject is the school. */
  AuditBase.extend({
    action: z.literal("surveyRules.changed"),
    before: SurveyRules,
    after: SurveyRules,
  }),
  /** How the weekly memo goes out changed (issue 858); the subject is the school. */
  AuditBase.extend({
    action: z.literal("memoSettings.changed"),
    // Entries written before issue 859 have no wait.
    before: MemoSettings.partial({ changeWait: true }),
    after: MemoSettings.partial({ changeWait: true }),
  }),
  /** A memo item was taken out, or put back; the subject is the item. */
  AuditBase.extend({
    action: z.literal("memo.itemRemoved"),
    weekOf: IsoDate,
    heading: z.string(),
  }),
  AuditBase.extend({
    action: z.literal("memo.itemRestored"),
    weekOf: IsoDate,
    heading: z.string(),
  }),
  /** A sent memo item was changed; the subject is the item. */
  AuditBase.extend({
    action: z.literal("memo.itemChanged"),
    weekOf: IsoDate,
    heading: z.string(),
    changed: z.array(z.enum(["heading", "text", "audience", "date", "button"])),
  }),
  /**
   * Readers were told that a sent item's day or time changed, or that it was taken out; the
   * subject is the item, and `before` and `after` are its start then and now.
   */
  AuditBase.extend({
    action: z.literal("memo.changeNotified"),
    weekOf: IsoDate,
    heading: z.string(),
    before: z.string().nullable(),
    after: z.string().nullable(),
    people: z.number().int(),
  }),
  /** A week's memo went out, by itself or by a reviewer's hand; the subject is the school. */
  AuditBase.extend({
    action: z.literal("memo.sent"),
    weekOf: IsoDate,
    parts: z.number().int(),
    byItself: z.boolean(),
  }),
  /**
   * The office or the host set, moved or cleared a student's last day; the subject is the student
   * (issue 948). Never the reason.
   */
  AuditBase.extend({
    action: z.literal("student.leaving"),
    before: IsoDate.nullable(),
    after: IsoDate.nullable(),
  }),
  /**
   * Messages between the school and this guardian about one child were stopped, or allowed again; the
   * subject is the student (issue 789). Read only by those who may set it (access.ts: knowsNoContact).
   */
  AuditBase.extend({
    action: z.literal("student.noContact"),
    guardianId: PersonId,
    on: z.boolean(),
    reason: z.string(),
  }),
  /** A students-and-families import; the subject is the school. */
  AuditBase.extend({
    action: z.literal("people.imported"),
    studentsAdded: z.number().int(),
    guardiansAdded: z.number().int(),
    guardiansReused: z.number().int(),
    familiesAdded: z.number().int(),
    studentsUpdated: z.number().int().optional(),
    rowsSkipped: z.number().int().optional(),
    source: z.literal("csv").optional(),
    fileName: z.string().optional(),
  }),
  /** A staff, sections, enrolment or grades import; the subject is the school, or the section for a Classroom import (#22). */
  AuditBase.extend({
    action: z.literal("records.imported"),
    kind: z.enum(["staff", "sections", "enrolment", "grades"]),
    source: z.enum(["csv", "classroom"]),
    fileName: z.string().optional(),
    courseId: z.string().optional(),
    created: z.number().int(),
    updated: z.number().int(),
    rowsSkipped: z.number().int(),
  }),
  /** A curriculum standard set was imported or updated; the subject is the set (issue 606). */
  AuditBase.extend({
    action: z.literal("standards.imported"),
    title: z.string(),
    source: z.enum(["link", "case", "csv"]),
    added: z.number().int(),
    changed: z.number().int(),
    returned: z.number().int(),
    retired: z.number().int(),
  }),
  /** A standard set was turned on or off; the subject is the set (issue 606). */
  AuditBase.extend({
    action: z.literal("standards.switched"),
    title: z.string(),
    active: z.boolean(),
  }),
]);

export type AuditEntry = z.infer<typeof AuditEntry>;
/** The entries the Permissions page's log shows: who may do what, and who changed it. */
export const PERMISSION_LOG_ACTIONS = [
  "permissions.changed",
  "staffRole.saved",
  "staffRole.deleted",
  "staffRole.given",
  "staffRole.taken",
  "staffGroup.saved",
  "staffGroup.deleted",
  "role.granted",
  "role.removed",
  "cover.granted",
  "cover.takenBack",
] as const satisfies readonly AuditEntry["action"][];
