import * as z from "zod";
import { apiErrors } from "../errors.ts";
import { BySection, ByStudent, api, postRead } from "../procedure.ts";
import { AuditEntry } from "../audit-entry.ts";
import { RoleGrant, RoleScope, StaffGroup, StaffRole } from "../staff-roles.ts";
import { Ability } from "../abilities.ts";
import { Id, IsoDate } from "../record.ts";
import {
  CoverGrant,
  Language,
  Notice,
  Person,
  PersonId,
  PushSubscription,
  School,
  Section,
  SectionId,
} from "../schemas.ts";
import { NewsDays, PrintSettings, QuietHours, SchoolHours } from "../school-settings.ts";

// A small fixed palette, so every tint has a token that passes contrast in both themes (ADR 0006).
export const ClassColor = z.enum(["blue", "teal", "green", "amber", "rose", "violet"]);

/**
 * A student on a class roster. `custody` tells staff to ask the office before releasing the child
 * or sharing details; the custody notes themselves stay with the office (docs/privacy.md).
 */
export const RosterEntry = Person.extend({
  custody: z.literal("askOffice").optional(),
  leaves: z.string().optional().describe("Last day, for a student whose leaving date is ahead."),
});

/** A palette search result and where it opens (issue 476). Names only: nothing else about a person. */
const SearchResult = z.discriminatedUnion("kind", [
  Person.pick({
    id: true,
    givenName: true,
    familyName: true,
    arabicName: true,
    gradeLevel: true,
  }).extend({
    kind: z.literal("student"),
    href: z.string(),
  }),
  z.object({ kind: z.literal("class"), id: SectionId, name: z.string(), href: z.string() }),
]);

/** Cover running today or still to come (issue 732). Names only: nothing else about either person. */
const CoverEntry = z.object({
  id: Id,
  sectionId: SectionId,
  courseName: z.string(),
  room: z.string(),
  teacher: Person.pick({ id: true, givenName: true, familyName: true, arabicName: true }),
  startsOn: IsoDate,
  endsOn: IsoDate,
  grantedBy: Person.pick({ givenName: true, familyName: true, arabicName: true }),
});

export type CoverEntry = z.infer<typeof CoverEntry>;
export type ClassColor = z.infer<typeof ClassColor>;
export type RosterEntry = z.infer<typeof RosterEntry>;

export const nameTarget = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("person"), id: PersonId }),
  z.object({ kind: z.literal("section"), id: SectionId }),
  z.object({ kind: z.literal("studentGroup"), id: Id }),
  z.object({ kind: z.literal("staffGroup"), id: Id }),
]);
export type NameTarget = z.infer<typeof nameTarget>;
export const nickname = z
  .string()
  .trim()
  .min(2)
  .max(80)
  .regex(/^[\p{Script=Arabic}\p{Script=Latin}\p{M}0-9 .'’-]+$/u)
  .refine((text) => (text.match(/\p{L}/gu)?.length ?? 0) >= 2);
const nameChange = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("add"), target: nameTarget, name: nickname }),
  z.object({ kind: z.literal("suggest"), target: nameTarget, name: nickname }),
  z.object({ kind: z.literal("approve"), id: Id }),
  z.object({ kind: z.literal("revoke"), id: Id }),
]);

// Remember identifiers only. A new search always decides whether the viewer may see a name.
export const recentRecord = z.object({
  kind: z.enum([
    "student",
    "staff",
    "class",
    "group",
    "staffGroup",
    "message",
    "thread",
    "document",
    "note",
    "announcement",
    "channel",
    "event",
    "project",
    "survey",
    "discussion",
    "meal",
    "decision",
  ]),
  id: Id.max(160),
});
export type RecentRecord = z.infer<typeof recentRecord>;

const searchQuery = z.object({
  query: z
    .string()
    .trim()
    .max(160)
    .regex(/^[^\p{Cc}]*$/u),
  sectionId: SectionId.optional(),
  recent: z.array(recentRecord).max(10).optional(),
  includeMap: z
    .boolean()
    .optional()
    .describe("Return a small School map for the records in this answer."),
});
const source = z.object({ title: z.string(), href: z.string() });
const meeting = z.object({
  days: z.array(z.int()),
  startsAt: z.int(),
  endsAt: z.int(),
  room: z.string().optional(),
});
const decision = z.object({
  summary: z.string().nullable(),
  resolver: z.string().nullable(),
  at: z.string(),
  reopenedAt: z.string().nullable(),
  sources: z.array(source),
});
const hit = source.extend({
  id: Id,
  kind: recentRecord.shape.kind,
  detail: z.string().optional(),
  nameTarget: nameTarget
    .optional()
    .describe("Present only if the caller may review nicknames for this result."),
  arabicName: z.string().optional(),
  gradeLevel: z.int().optional(),
  answer: z
    .discriminatedUnion("kind", [
      z.object({ kind: z.literal("teachers"), names: z.array(z.string()) }),
      z.object({ kind: z.literal("meeting"), meeting }),
      z.object({ kind: z.literal("decision"), decisions: z.array(decision) }),
    ])
    .optional(),
});
export type SchoolHit = z.infer<typeof hit>;
const map = z
  .array(
    z.object({
      kind: z.string(),
      terms: z.array(z.string()),
      meaning: z.string(),
      fields: z.record(z.string(), z.string()),
      links: z.array(z.object({ via: z.string(), to: z.string() })),
      guard: z.string(),
      names: z.array(z.string()),
    }),
  )
  .max(3)
  .optional();
const schoolResults = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("FOUND"), map, items: z.array(hit) }),
  z.object({ kind: z.literal("AMBIGUOUS"), map, items: z.array(hit), next: z.literal("choose") }),
  z.object({ kind: z.literal("NOT_FOUND"), items: z.tuple([]), next: z.literal("refine") }),
  z.object({ kind: z.literal("INVALID_FILTER"), items: z.tuple([]), next: z.literal("edit") }),
]);
export type SchoolResults = z.infer<typeof schoolResults>;

export const coreProcedures = {
  // POST keeps names and search terms out of URLs and access logs.
  find: postRead
    .route({ method: "POST", path: "/me/find", summary: "Find records I may open" })
    .input(searchQuery)
    .output(schoolResults),
  answer: postRead
    .route({
      method: "POST",
      path: "/me/answer",
      summary: "Answer a question with readable school records",
    })
    .input(searchQuery)
    .output(schoolResults),
  names: postRead
    .route({ method: "POST", path: "/me/names", summary: "Review nicknames for a record" })
    .input(nameTarget)
    .output(z.array(z.object({ id: Id, name: z.string(), approved: z.boolean() }))),
  changeName: api
    .route({
      method: "POST",
      path: "/me/names/change",
      summary: "Add, approve or withdraw a nickname",
    })
    .input(nameChange)
    .output(z.object({ id: Id })),
  me: api
    .route({
      method: "GET",
      path: "/me/context",
      summary: "Who is signed in, their school, and the students they can see",
    })
    .output(
      z.object({
        /** `runsGroup`: they run a group and their roles alone don't show Groups, for the menu. */
        person: Person.extend({ runsGroup: z.literal(true).optional() }),
        school: School,
        /** A parent's children, or the student themself. Empty for staff. */
        /** `left`: the student no longer attends; past records stay, class pages are closed. */
        students: z.array(
          Person.extend({ left: z.literal(true).optional(), lastDay: z.string().optional() }),
        ),
        /** The day the school is on, YYYY-MM-DD. Screens treat it as today. */
        today: z.string(),
        /** Whether `?` and the `g` sequences work for this person (WCAG 2.1.4, issue 475). */
        singleKeyShortcuts: z.boolean(),
        /** Whether Enter alone sends in Messages and Staff Hub, on a physical keyboard (issue 747). */
        enterToSend: z.boolean(),
        /** When email and phone notifications wait: their own choice, or the school's start (issue 759). */
        quietHours: QuietHours,
      }),
    ),
  viewers: api
    .route({
      method: "GET",
      path: "/dev/viewers",
      summary: "Development only: the people the View as switch offers",
    })
    .output(z.array(Person)),
  setLanguage: api
    .route({
      method: "PUT",
      path: "/me/language",
      summary:
        "Save the signed-in person's language on their account (#25). Only a language the school offers",
    })
    .input(z.object({ language: Language }))
    .errors({ BAD_REQUEST: apiErrors.BAD_REQUEST })
    .output(z.object({ ok: z.boolean() })),
  setSingleKeyShortcuts: api
    .route({
      method: "PUT",
      path: "/me/single-key-shortcuts",
      summary:
        "Turn the signed-in person's single-key shortcuts (`?` and the `g` sequences) on or off (issue 475)",
    })
    .input(z.object({ on: z.boolean() }))
    .output(z.object({ ok: z.boolean() })),
  setEnterToSend: api
    .route({
      method: "PUT",
      path: "/me/enter-to-send",
      summary: "Choose whether Enter alone sends the signed-in person's messages (issue 747)",
    })
    .input(z.object({ on: z.boolean() }))
    .output(z.object({ ok: z.boolean() })),
  setQuietHours: api
    .route({
      method: "PUT",
      path: "/me/quiet-hours",
      summary:
        "Choose when the signed-in person's email and phone notifications wait, or turn that off (issue 759)",
    })
    .input(QuietHours)
    .output(z.object({ ok: z.boolean() })),
  setHours: api
    .route({
      method: "PUT",
      path: "/school/hours",
      summary:
        "The school's hours, and the quiet hours of everyone who hasn't chosen their own (issue 759). Needs changeSchoolSettings",
    })
    .errors({ FORBIDDEN: {} })
    // Only what changed, so two people saving at once don't undo each other.
    .input(z.object({ quietHours: QuietHours, schoolHours: SchoolHours }).partial())
    .output(z.void()),
  setPrintSettings: api
    .route({
      method: "PUT",
      path: "/school/print-settings",
      summary:
        "The school's paper size and whether printouts with student details say so (issue 672)",
    })
    .errors({ FORBIDDEN: {} })
    // Only the settings that changed, so two people saving at once don't undo each other.
    .input(PrintSettings.partial())
    .output(z.void()),
  setNewsDays: api
    .route({
      method: "PUT",
      path: "/school/news-days",
      summary:
        "For how many days news stays on Home, unless its sender picked a last day (issue 771). Needs changeSchoolSettings",
    })
    .errors({ FORBIDDEN: {} })
    .input(z.object({ days: NewsDays }))
    .output(z.void()),
  setStaffAlerts: api
    .route({
      method: "PUT",
      path: "/school/staff-alerts",
      summary:
        "Whether staff see emergency alerts in the app, from the next alert on (issue 734). Needs changeSchoolSettings",
    })
    .errors({ FORBIDDEN: {} })
    .input(z.object({ on: z.boolean() }))
    .output(z.void()),
  permissions: api
    .route({
      method: "GET",
      path: "/admin/permissions",
      summary:
        "Staff roles, who holds each, teachers and staff with no role yet, and the log of permission changes and cover grants newest first. Needs manageRoles",
    })
    .errors({ FORBIDDEN: {} })
    .output(
      z.object({
        roles: z.array(StaffRole),
        grants: z.array(RoleGrant),
        /** Staff groups, with who is in each today. */
        /** `version` only on the groups the viewer may change: send it with a save. */
        groups: z.array(
          StaffGroup.extend({ memberIds: z.array(PersonId), version: z.string().optional() }),
        ),
        /** Every class, to limit a role to some of them. */
        sections: z.array(
          Section.pick({ id: true, courseName: true, gradeLevel: true, room: true }),
        ),
        /** Everyone with the admin role: the people who hold staff roles. */
        admins: z.array(Person),
        /** Teachers, and staff an import added with no role yet: who can be given or lose the teacher role (issue 284). */
        staff: z.array(Person),
        /** No longer teachers, but with another role, such as parent: who can be given the role back (issue 1090). */
        formerTeachers: z.array(Person),
        log: z.array(AuditEntry),
      }),
    ),
  setTeacher: api
    .route({
      method: "PUT",
      path: "/admin/permissions/{personId}/teacher",
      summary:
        "Give or take the teacher role: a teacher, staff with no role yet, or someone it was taken from. Principal only; logged (issue 284)",
    })
    .errors({ FORBIDDEN: {}, NOT_FOUND: {} })
    .input(z.object({ personId: PersonId, teacher: z.boolean() }))
    .output(Person),
  saveRole: api
    .route({
      method: "POST",
      path: "/admin/roles",
      summary:
        "Make a staff role, or change one by its id. Abilities past the privacy table need `confirmed`. Needs manageRoles; logged (issue 380)",
    })
    .errors({ FORBIDDEN: {}, NOT_FOUND: {}, BAD_REQUEST: apiErrors.BAD_REQUEST })
    .input(
      z.object({
        id: z.string().optional(),
        name: StaffRole.shape.name,
        abilities: z.array(Ability),
        confirmed: z.boolean().default(false),
      }),
    )
    .output(StaffRole),
  deleteRole: api
    .route({
      method: "DELETE",
      path: "/admin/roles/{roleId}",
      summary: "Delete a staff role nobody holds. Needs manageRoles; logged (issue 380)",
    })
    .errors({ FORBIDDEN: {}, NOT_FOUND: {}, BAD_REQUEST: apiErrors.BAD_REQUEST })
    .input(z.object({ roleId: z.string() }))
    .output(z.object({ ok: z.boolean() })),
  saveGroup: api
    .route({
      method: "POST",
      path: "/admin/groups",
      summary:
        "Make a staff group, or change one by its id: who is in it and the roles they get. Needs manageRoles; logged (issue 382)",
    })
    .errors({ FORBIDDEN: {}, NOT_FOUND: {}, BAD_REQUEST: apiErrors.BAD_REQUEST })
    .input(StaffGroup.partial({ id: true }).extend({ version: z.string().optional() }))
    .output(StaffGroup),
  deleteGroup: api
    .route({
      method: "DELETE",
      path: "/admin/groups/{groupId}",
      summary:
        "Delete a staff group; its people lose the roles they had through it. Needs manageRoles; logged (issue 382)",
    })
    .errors({ FORBIDDEN: {}, NOT_FOUND: {}, BAD_REQUEST: apiErrors.BAD_REQUEST })
    .input(z.object({ groupId: z.string() }))
    .output(z.object({ ok: z.boolean() })),
  giveRole: api
    .route({
      method: "PUT",
      path: "/admin/roles/{roleId}/people/{personId}",
      summary:
        "Give someone a staff role for the school, some grades or some classes, or change those limits. Needs manageRoles; logged (issue 380)",
    })
    .errors({ FORBIDDEN: {}, NOT_FOUND: {}, BAD_REQUEST: apiErrors.BAD_REQUEST })
    .input(z.object({ roleId: z.string(), personId: PersonId, scope: RoleScope }))
    .output(RoleGrant),
  takeRole: api
    .route({
      method: "DELETE",
      path: "/admin/roles/{roleId}/people/{personId}",
      summary:
        "Take a staff role from someone. The last person with full access keeps it. Needs manageRoles; logged (issue 380)",
    })
    .errors({ FORBIDDEN: {}, NOT_FOUND: {}, BAD_REQUEST: apiErrors.BAD_REQUEST })
    .input(z.object({ roleId: z.string(), personId: PersonId }))
    .output(z.object({ ok: z.boolean() })),
  sections: api
    .route({
      method: "GET",
      path: "/me/sections",
      summary: "Classes the signed-in person may see: their own, or one child's",
    })
    .errors({ FORBIDDEN: {} })
    .input(ByStudent.partial())
    .output(z.array(Section)),
  roster: api
    .route({
      method: "GET",
      path: "/sections/{sectionId}/roster",
      summary: "Students in a class, for its teachers, the principal and the office",
    })
    .errors({ FORBIDDEN: {}, NOT_FOUND: {} })
    .input(BySection)
    .output(z.array(RosterEntry)),
  departed: api
    .route({
      method: "GET",
      path: "/sections/{sectionId}/departed",
      summary:
        "Students who were in a class until they left the school, for who may see its roster",
    })
    .errors({ FORBIDDEN: {}, NOT_FOUND: {} })
    .input(BySection)
    .output(z.array(Person.extend({ lastDay: z.string().optional() }))),
  grantCover: api
    .route({
      method: "POST",
      path: "/sections/{sectionId}/cover",
      summary:
        "Let a substitute see the roster and take the register in a class on these dates. Principal and office; logged",
    })
    .errors({ FORBIDDEN: {}, NOT_FOUND: {}, BAD_REQUEST: apiErrors.BAD_REQUEST })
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
  covers: api
    .route({
      method: "GET",
      path: "/cover",
      summary: "Cover running today or still to come, soonest first. Principal and office",
    })
    .errors({ FORBIDDEN: {} })
    .output(z.array(CoverEntry)),
  takeCoverBack: api
    .route({
      method: "DELETE",
      path: "/cover/{id}",
      summary:
        "Take cover back: the substitute loses the class from the next request. Principal and office; logged (issue 732)",
    })
    .errors({ FORBIDDEN: {} })
    .input(z.object({ id: Id }))
    .output(
      z.object({
        takenBack: z
          .boolean()
          .describe("False when it had already ended or been taken back: nothing changed."),
      }),
    ),
  teachers: api
    .route({
      method: "GET",
      path: "/teachers",
      summary: "Every teacher, to choose a substitute for cover. Principal and office",
    })
    .errors({ FORBIDDEN: {} })
    .output(z.array(Person)),
  inbox: api
    .route({
      method: "GET",
      path: "/me/inbox",
      summary: "The signed-in person's notices, newest first (issue 124)",
    })
    .output(z.array(Notice)),
  savePushSubscription: api
    .route({
      method: "PUT",
      path: "/me/push-subscription",
      summary: "Save this device's Web Push subscription for the signed-in person (issue 124)",
    })
    .input(PushSubscription)
    .output(z.object({ ok: z.boolean() })),
  search: postRead
    .route({
      // POST, so the search text stays out of URLs and the logs that keep them (docs/privacy.md).
      method: "POST",
      path: "/me/search",
      summary:
        "Students and classes the signed-in person may already open, whose name matches, at most 10 (issue 476)",
    })
    .input(z.object({ query: z.string().trim().min(2).max(100) }))
    .output(z.array(SearchResult)),
};
