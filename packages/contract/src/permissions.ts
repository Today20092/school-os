import type { ProcedurePath } from "./index.ts";
import { holds } from "./abilities.ts";
import { hasRole, isPrincipal, type AdminPermission, type Person, type Role } from "./schemas.ts";

// The rules for changing someone's admin permissions (#26), used by the server.

type Who = Pick<Person, "id" | "roles" | "permissions">;

export type PermissionChange =
  | { ok: true; before: AdminPermission[]; after: AdminPermission[]; changed: boolean }
  | { ok: false; code: "FORBIDDEN" | "NOT_FOUND" | "BAD_REQUEST"; message?: string };

/**
 * Checks a change against everyone with the admin role, read where the change will be written (inside the
 * transaction on the server), so the actor's own rights and the last-principal rule hold at that moment.
 */
export function planPermissionChange(
  admins: Who[],
  actorId: string,
  personId: string,
  requested: AdminPermission[],
): PermissionChange {
  const actor = admins.find((p) => p.id === actorId);
  if (!actor || !holds(actor, "manageRoles")) return { ok: false, code: "FORBIDDEN" };
  const person = admins.find((p) => p.id === personId);
  // Admin permissions need the admin role; anyone else is not found here.
  if (!person || !hasRole(person, "admin")) return { ok: false, code: "NOT_FOUND" };
  const before = [...person.permissions].sort();
  const after = [...new Set(requested)].sort();
  if (
    isPrincipal(person) &&
    !after.includes("principal") &&
    admins.filter(isPrincipal).length === 1
  )
    return { ok: false, code: "BAD_REQUEST", message: "The school needs at least one principal." };
  return { ok: true, before, after, changed: before.join() !== after.join() };
}

/** Who the principal can give or take the teacher role from: teachers, and staff an import added with no role yet (issue 284). */
export const mayHoldTeacherRole = (person: Pick<Person, "roles">) =>
  person.roles.length === 0 || hasRole(person, "teacher");

export type TeacherRoleChange =
  | { ok: true; before: Role[]; after: Role[]; changed: boolean }
  | { ok: false; code: "FORBIDDEN" | "NOT_FOUND" };

/** Gives or takes the teacher role. Principal only; the caller logs the change (issue 284). */
export function planTeacherRole(
  actor: Who,
  person: Who | undefined,
  teacher: boolean,
): TeacherRoleChange {
  if (!holds(actor, "manageRoles")) return { ok: false, code: "FORBIDDEN" };
  if (!person || !mayHoldTeacherRole(person)) return { ok: false, code: "NOT_FOUND" };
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
