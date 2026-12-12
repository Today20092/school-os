import * as z from "zod";
import { Id, IsoDate, IsoDateTime, SchoolScoped } from "./record.ts";
import { Ability } from "./abilities.ts";
import { RoleScope } from "./staff-roles.ts";
import { AttendanceStatus } from "./modules/attendance.ts";
import { FeedSettings } from "./modules/calendar.ts";
import { GradingSettings, ResultStatus } from "./modules/gradebook.ts";
import { AdminPermission, PersonId, ProjectStage, Role, SectionId } from "./schemas.ts";

// The core audit log (ADR 0007). It carries records several modules own, so it lives outside
// schemas.ts, which every module file imports (issue 314).

const AuditBase = SchoolScoped.extend({
  at: IsoDateTime,
  actorId: PersonId,
  subjectId: Id,
});

const GrantAudit = AuditBase.extend({ roleId: Id, roleName: z.string() });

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
  /** A staff role was made or changed; the subject is the role (issue 380). `before` is null for a new one. */
  AuditBase.extend({
    action: z.literal("staffRole.saved"),
    before: z.object({ name: z.string(), abilities: z.array(Ability) }).nullable(),
    after: z.object({ name: z.string(), abilities: z.array(Ability) }),
    /** Abilities the role has past docs/privacy.md's table, which the person confirmed. */
    beyondPrivacy: z.array(Ability),
  }),
  AuditBase.extend({ action: z.literal("staffRole.deleted"), roleName: z.string() }),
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
]);

export type AuditEntry = z.infer<typeof AuditEntry>;
/** The entries the Permissions page's log shows: who may do what, and who changed it. */
export const PERMISSION_LOG_ACTIONS = [
  "permissions.changed",
  "staffRole.saved",
  "staffRole.deleted",
  "staffRole.given",
  "staffRole.taken",
  "role.granted",
  "role.removed",
  "cover.granted",
] as const satisfies readonly AuditEntry["action"][];
