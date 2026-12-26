import * as z from "zod";
import { Ability } from "./abilities.ts";
import { Id, IsoDate, NoNul, SchoolScoped } from "./record.ts";
import { isPushServiceEndpoint } from "./endpoints.ts";
import {
  DEFAULT_PRINT_SETTINGS,
  PrintSettings,
  QuietHours,
  SchoolHours,
} from "./school-settings.ts";

/** IDs that are easy to mix up are branded, so a section ID can't go where a person ID belongs. */
export const PersonId = NoNul.brand<"PersonId">();
export type PersonId = z.infer<typeof PersonId>;
export const SectionId = NoNul.brand<"SectionId">();
export type SectionId = z.infer<typeof SectionId>;

export const Language = z.enum(["en", "ar"]);

export const School = z
  .object({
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
    /** The interface languages this school offers. With one, the language switch is hidden. */
    languages: z.array(Language).nonempty(),
    /** The language for people who haven't chosen one. Must be one of `languages`. */
    defaultLanguage: Language,
    print: PrintSettings.default(DEFAULT_PRINT_SETTINGS),
    staffAlerts: z.boolean(),
    /** The quiet hours of everyone who hasn't chosen their own (issue 759). */
    quietHours: QuietHours.default({ kind: "off" }),
    schoolHours: SchoolHours.default(null),
  })
  .refine((s) => s.languages.includes(s.defaultLanguage), {
    message: "defaultLanguage must be one of languages",
    path: ["defaultLanguage"],
  });

export const Role = z.enum(["parent", "student", "teacher", "admin"]);
/** The admin permission sets of #26, now the roles a school starts with (STARTER_ROLES, issue 380). */
export const AdminPermission = z.enum(["principal", "office", "billing"]);

/** One effective staff role (issue 380). */
export const Access = z.object({
  roleId: z.string().describe("Staff role identifier."),
  roleName: z.string().describe("School name for this role."),
  full: z.boolean().describe("Whether the role grants every ability."),
  abilities: z.array(Ability).describe("Abilities granted in this scope."),
  sectionIds: z
    .array(SectionId)
    .nullable()
    .describe("Covered classes, or null for the whole school."),
  gradeLevels: z.array(z.number().int()).describe("Grades covered in full."),
});

export const Person = SchoolScoped.extend({
  id: PersonId.describe("Person identifier."),
  givenName: z.string().describe("Given name on record."),
  familyName: z.string().describe("Family name on record."),
  arabicName: z.string().optional().describe("Full name in Arabic."),
  arabicGivenName: z
    .string()
    .optional()
    .describe("Arabic given name, keeping compound names whole."),
  email: z.string().optional().describe("Contact email when shared."),
  phone: z.string().optional().describe("Contact phone number when shared."),
  roles: z.array(Role).describe("Roles on one account, empty until assigned."),
  gradeLevel: z
    .number()
    .int()
    .min(0)
    .max(12)
    .optional()
    .describe("Student grade, with zero for kindergarten."),
  access: z
    .array(Access)
    .default([])
    .describe("Effective staff roles when supplied. Empty grants nothing."),
  title: z.string().optional().describe("Staff job title."),
  language: Language.optional().describe("Preferred interface language."),
});

/** Does this person hold this role? Someone can hold several (issue 119). */
export const hasRole = (
  person: { roles: readonly z.infer<typeof Role>[] } | undefined,
  role: z.infer<typeof Role>,
) => person?.roles.includes(role) ?? false;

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
  id: SectionId.describe("Class identifier."),
  courseName: z.string().describe("Class name."),
  subject: z.string().describe("Class subject."),
  gradeLevel: z.number().int().min(0).max(12).describe("Class grade, with zero for kindergarten."),
  teacherIds: z.array(PersonId).describe("Assigned teachers."),
  studentIds: z.array(PersonId).describe("Current and former students."),
  room: z.string().describe("Classroom."),
  startsAt: z.number().int().describe("Start in minutes after midnight in school time."),
  endsAt: z.number().int().describe("End in minutes after midnight in school time."),
  days: z.array(z.number().int().min(1).max(7)).describe("Meeting days, Monday (1) to Sunday (7)."),
  covering: z.literal(true).optional().describe("Viewer substitutes today (core.sections only)."),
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

// Module-owned records live in modules/<group>.ts (issue 314), and the audit log in audit-entry.ts.
// What stays below is shared by more than one module. ProjectStage stays too: modules/projects.ts
// carries the audit log, so the log can't import it from there without the two importing each other.

/** What kind of work a line item is, so screens can mark tests apart from homework. */
export const WorkKind = z.enum(["test", "quiz", "homework", "classwork"]);

/** Who a notice or an event is for: announcements and the calendar share it. */
export const Audience = z.discriminatedUnion("scope", [
  z.object({ scope: z.literal("school") }),
  z.object({ scope: z.literal("grade"), gradeLevel: z.number().int() }),
  z.object({ scope: z.literal("section"), sectionId: SectionId }),
]);

export const ProjectStage = z.enum(["idea", "doing", "waiting", "done"]);

/**
 * Formatted text from the editor: a Tiptap (ProseMirror) JSON document, never HTML.
 * Screens render it through the editor's schema, so unknown nodes and marks are dropped.
 * shortcut: images ride inside as data URLs and nothing caps the size; move them to file storage with the real server.
 */
export const RichText = z.looseObject({
  type: z.literal("doc"),
  content: z.array(z.unknown()).optional(),
});

export type RichText = z.infer<typeof RichText>;
export type School = z.infer<typeof School>;
export type ProjectStage = z.infer<typeof ProjectStage>;
export type Role = z.infer<typeof Role>;
export type AdminPermission = z.infer<typeof AdminPermission>;
export type Language = z.infer<typeof Language>;
export type Access = z.infer<typeof Access>;
export type Person = z.infer<typeof Person>;
export type Family = z.infer<typeof Family>;
export type Guardianship = z.infer<typeof Guardianship>;
export type Section = z.infer<typeof Section>;
export type Enrolment = z.infer<typeof Enrolment>;
export type CoverGrant = z.infer<typeof CoverGrant>;
export type WorkKind = z.infer<typeof WorkKind>;
export type Audience = z.infer<typeof Audience>;
