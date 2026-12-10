import { hasRole, isPrincipal, type AdminPermission, type Person } from "./schemas.ts";

// The rules for changing someone's admin permissions (#26), shared by the server and the fake server.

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
  if (!actor || !isPrincipal(actor)) return { ok: false, code: "FORBIDDEN" };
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
