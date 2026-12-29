import type { ProcedurePath } from "./index.ts";
import { hasFullAccess, holds } from "./abilities.ts";
import { hasRole, type Person, type Role } from "./schemas.ts";
import type { GroupMembers, StaffRole } from "./staff-roles.ts";

// The rules for changing what staff may do (#26, issue 380), used by the server.

type Who = Pick<Person, "id" | "roles" | "access">;

/**
 * May this person change this role, or give or take it? Full access may do anything. Anyone else
 * with `manageRoles` can't touch a role they hold, nor one that hands out role management or
 * everything, so they can't raise their own access or make anyone a principal.
 */
export const mayManageRole = (
  actor: Who,
  role: Pick<StaffRole, "full" | "abilities"> & { id?: string | undefined },
) =>
  hasFullAccess(actor) ||
  (holds(actor, "manageRoles") &&
    !role.full &&
    !role.abilities.includes("manageRoles") &&
    !actor.access.some((a) => a.roleId === role.id));

/** Nobody but full access changes what they themselves may do. */
export const mayChangeAccessOf = (actor: Who, personId: string) =>
  hasFullAccess(actor) || (holds(actor, "manageRoles") && actor.id !== personId);

/**
 * May this person make a group like this, or change it from this? Someone who only manages roles
 * can't touch a group they are in, nor one with a role they may not give.
 */
export const mayManageGroup = (
  actor: Who,
  roles: readonly (Pick<StaffRole, "full" | "abilities"> & { id: string })[],
  memberIds: ReadonlySet<string>,
) =>
  hasFullAccess(actor) ||
  (holds(actor, "manageRoles") &&
    !memberIds.has(actor.id) &&
    roles.every((r) => mayManageRole(actor, r)));

/**
 * May a group like this have this role? Full access goes to people one by one, so the school always
 * knows who has it. Managing roles needs a group filled by hand: whoever imports classes could
 * otherwise put themselves in it.
 */
export const groupMayHave = (
  members: Pick<GroupMembers, "kind">,
  role: Pick<StaffRole, "full" | "abilities">,
) => !role.full && (members.kind === "people" || !role.abilities.includes("manageRoles"));

/**
 * Who the principal can give or take the teacher role from: teachers, staff an import added with no
 * role yet (issue 284), and whoever it was taken from before (`taken`), whatever other role they
 * hold (issue 1090). Never a parent or office staff who never taught here, nor a student.
 */
export const mayHoldTeacherRole = (person: Pick<Person, "roles">, taken: boolean) =>
  person.roles.length === 0 || hasRole(person, "teacher") || (taken && !hasRole(person, "student"));

export type TeacherRoleChange =
  | { ok: true; before: Role[]; after: Role[]; changed: boolean }
  | { ok: false; code: "FORBIDDEN" | "NOT_FOUND" };

/** Gives or takes the teacher role. Principal only; the caller logs the change (issue 284) and says if the log has it `taken` before. */
export function planTeacherRole(
  actor: Who,
  person: Pick<Person, "id" | "roles"> | undefined,
  teacher: boolean,
  taken: boolean,
): TeacherRoleChange {
  if (!holds(actor, "manageRoles")) return { ok: false, code: "FORBIDDEN" };
  if (person && !mayChangeAccessOf(actor, person.id)) return { ok: false, code: "FORBIDDEN" };
  if (!person || !mayHoldTeacherRole(person, taken)) return { ok: false, code: "NOT_FOUND" };
  const before = [...person.roles];
  const after = teacher
    ? [...new Set([...before, "teacher" as const])]
    : before.filter((r) => r !== "teacher");
  return { ok: true, before, after, changed: before.length !== after.length };
}

/** Only the office or a principal adds people to the school, from an import or by hand (issue 284). */
export const mayCreatePeople = (actor: Who) => holds(actor, "managePeople");

/**
 * What a signed-in person with no role may still call: who they are, their language, and View as's
 * list, which the server serves without a session at all (issue 284).
 */
const OPEN_WITHOUT_ROLE: ReadonlySet<string> = new Set<ProcedurePath>([
  "core.me",
  "core.setLanguage",
  "core.viewers",
]);

/** Staff with no role yet: they see no school data, through any route (issue 284). */
export const hasNoRole = (person: Pick<Person, "roles">) => person.roles.length === 0;

/** Refuses a person with no role every procedure but those above, so they see no school data (issue 284). */
export const refusedWithoutRole = (person: Pick<Person, "roles">, path: readonly string[]) =>
  hasNoRole(person) && !OPEN_WITHOUT_ROLE.has(path.join("."));
