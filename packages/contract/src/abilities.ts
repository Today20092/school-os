import * as z from "zod";
import type { Access, AdminPermission, Person, SectionId } from "./schemas.ts";

/**
 * What a staff role can allow in some grades or classes, or the whole school (issue 285). What
 * teachers, parents and students may do comes from their classes and children instead (access.ts).
 */
export const CLASS_ABILITIES = [
  /** Class lists, registers and a student's classes. */
  "viewStudents",
  "takeAttendance",
  /** Assignments, grades, units and discussions, with held scores. */
  "viewWork",
  /** Set and grade work. */
  "changeGrades",
  /** Post notices; school-wide holders may also mark them urgent. */
  "sendAnnouncements",
  /** Start conversations with families. */
  "startConversations",
] as const;

/** What a staff role can allow only school-wide: a role limited to a class gives nothing here. */
export const SCHOOL_ABILITIES = [
  /** Every school and grade notice and calendar event. */
  "readNotices",
  /** The daily register: absences, corrections and its export. */
  "keepRegister",
  /** Change or remove notices other people posted. */
  "changeAnnouncements",
  /** Open other people's threads, with a recorded reason. */
  "overseeMessages",
  "grantCover",
  /** Add and import students, families, staff, classes and class lists. */
  "managePeople",
  /** Import grades, and any class from Google Classroom. */
  "importGrades",
  /** Change or delete projects other people own. */
  "manageProjects",
  "manageCalendarFeeds",
  "manageWebhooks",
  "manageRoles",
  "exportRecords",
  "readAudit",
  "readFeedback",
  "sendAlerts",
] as const;

export const Ability = z.enum([...CLASS_ABILITIES, ...SCHOOL_ABILITIES]);
export type Ability = z.infer<typeof Ability>;

/** The roles every school starts with. A school can rename or copy them; only Principal's abilities are fixed. */
export const STARTER_ROLES = {
  principal: { id: "role-principal", name: "Principal", full: true, abilities: [] },
  office: {
    id: "role-office",
    name: "Office",
    full: false,
    abilities: [
      "viewStudents",
      "takeAttendance",
      "viewWork",
      "sendAnnouncements",
      "startConversations",
      "readNotices",
      "keepRegister",
      "overseeMessages",
      "grantCover",
      "managePeople",
    ],
  },
  billing: { id: "role-billing", name: "Billing", full: false, abilities: ["readNotices"] },
} as const satisfies Record<
  AdminPermission,
  { id: string; name: string; full: boolean; abilities: Ability[] }
>;

/** What an ability can't work without: changing grades in a class means seeing its work and students. */
const NEEDS: Partial<Record<Ability, Ability>> = {
  takeAttendance: "viewStudents",
  viewWork: "viewStudents",
  changeGrades: "viewWork",
  startConversations: "viewStudents",
  keepRegister: "viewStudents",
  grantCover: "viewStudents",
};

/** These abilities and everything they need. */
export function withNeeded(abilities: readonly Ability[]): Ability[] {
  const all = new Set(abilities);
  // A set visits what is added while it is walked, so needs of needs are followed too.
  for (const a of all) {
    const needed = NEEDS[a];
    if (needed) all.add(needed);
  }
  return Ability.options.filter((a) => all.has(a));
}

/** These abilities without one of them, and without whatever can't work once it is gone. */
export const withoutAbility = (abilities: readonly Ability[], gone: Ability) =>
  abilities.filter((a) => !withNeeded([a]).includes(gone));

/** Does this ability count only for the whole school? */
export const isSchoolAbility = (ability: Ability) => SCHOOL_ABILITIES.some((a) => a === ability);

/** What a role really allows its holder: limited to some classes, its whole-school abilities do nothing. */
export const roleAllows = (
  role: { full: boolean; abilities: readonly Ability[] },
  scope: { kind: "school" | "grades" | "classes" },
): Ability[] =>
  (role.full ? Ability.options : role.abilities).filter(
    (a) => scope.kind === "school" || !isSchoolAbility(a),
  );

/** A starter role held for the whole school. */
export const starterAccess = (key: AdminPermission): Access => {
  const { id, name, full, abilities } = STARTER_ROLES[key];
  return {
    roleId: id,
    roleName: name,
    full,
    abilities: full ? [...Ability.options] : [...abilities],
    sectionIds: null,
    gradeLevels: [],
  };
};

/** Which starter role this is, while it still has its first name: screens translate that name. */
export const starterKey = (role: { id: string; name: string }) =>
  (["principal", "office", "billing"] as const).find(
    (key) => STARTER_ROLES[key].id === role.id && STARTER_ROLES[key].name === role.name,
  );

/** Only a Principal has these in docs/privacy.md, so adding one to another role asks first and is logged. */
export const beyondPrivacyTable = (abilities: readonly Ability[]) =>
  abilities.filter((a) => !STARTER_ROLES.office.abilities.some((o) => o === a));

type Staff = Pick<Person, "roles" | "access">;

const granting = (person: Staff, ability: Ability): Access[] =>
  person.roles.includes("admin") ? person.access.filter((a) => a.abilities.includes(ability)) : [];

/**
 * May this person do this: in the whole school, or with `sectionId` at least in that class? Roles
 * add up, and count only together with the admin role (issue 150).
 */
export const holds = (person: Staff, ability: Ability, sectionId?: SectionId) =>
  granting(person, ability).some(
    (a) => a.sectionIds === null || (sectionId !== undefined && a.sectionIds.includes(sectionId)),
  );

/** May this person do this for a whole grade? */
export const holdsForGrade = (person: Staff, ability: Ability, gradeLevel: number) =>
  granting(person, ability).some(
    (a) => a.sectionIds === null || a.gradeLevels.includes(gradeLevel),
  );

/** The classes a person's limited roles cover for this ability; a school-wide role isn't listed. */
export const sectionsHeld = (person: Staff, ability: Ability) =>
  granting(person, ability).flatMap((a) => a.sectionIds ?? []);

/** The one role that always allows everything: a school keeps at least one person with it. */
export const hasFullAccess = (person: Staff) =>
  person.roles.includes("admin") && person.access.some((a) => a.full);
