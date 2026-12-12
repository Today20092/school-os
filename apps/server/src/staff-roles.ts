// Staff roles: making them, and giving them to people for the school, some grades or some classes
// (issue 380, the owner's decisions on issue 285). Every change locks the school's roles first, so two
// people changing access at once can't slip past a rule, and the actor's own rights are read again
// inside the transaction. Who may change what is the contract's permissions.ts.
import { ORPCError } from "@orpc/server";
import {
  beyondPrivacyTable,
  withNeeded,
  mayChangeAccessOf,
  mayManageRole,
  type PersonId,
  STARTER_ROLES,
} from "@school-os/contract";
import { and, eq, inArray, ne, sql } from "drizzle-orm";
import { authed, can, isStaffAdmin, mustExist, type SignedIn, withAccess } from "./access.ts";
import * as audit from "./audit.ts";
import { schoolSchema as t, type SchoolDb } from "./db/index.ts";

const os = authed;

/** The columns the contract's StaffRole has. */
export const STAFF_ROLE = {
  id: t.staffRole.id,
  name: t.staffRole.name,
  abilities: t.staffRole.abilities,
  full: t.staffRole.full,
};

/** Principal, Office and Billing, for a new school. */
export const addStarterRoles = (db: Pick<SchoolDb, "insert">, schoolId: string) =>
  db
    .insert(t.staffRole)
    .values(
      Object.values(STARTER_ROLES).map((r) => ({ ...r, abilities: [...r.abilities], schoolId })),
    );

const refuse = (message: string) => new ORPCError("BAD_REQUEST", { message });

/** Locks the roles, then reads them and the actor as they stand now. */
async function locked(tx: SchoolDb, context: SignedIn) {
  const roles = await tx.select(STAFF_ROLE).from(t.staffRole).for("update");
  const [row] = await tx.select().from(t.person).where(eq(t.person.id, context.viewer.id));
  const [actor] = await withAccess(tx, [mustExist(row)]);
  const roleOf = (id: string) => {
    const role = roles.find((r) => r.id === id);
    if (!role) throw new ORPCError("NOT_FOUND");
    if (!mayManageRole(mustExist(actor), role)) throw new ORPCError("FORBIDDEN");
    return role;
  };
  return { roles, actor: mustExist(actor), roleOf };
}

const grantOf = (roleId: string, personId: PersonId) =>
  and(eq(t.roleGrant.roleId, roleId), eq(t.roleGrant.personId, personId));

export const staffRoles = {
  saveRole: os.core.saveRole.handler(async ({ context, input }) => {
    const { db, schoolId } = context;
    can.setPermissions(context.viewer);
    return audit.change(db, async (tx) => {
      const { roles, actor, roleOf } = await locked(tx, context);
      const before = input.id === undefined ? undefined : roleOf(input.id);
      const abilities = before?.full ? [] : withNeeded(input.abilities).sort();
      const role = {
        id: before?.id ?? `role-${crypto.randomUUID()}`,
        name: input.name,
        abilities,
        full: before?.full ?? false,
      };
      if (!mayManageRole(actor, role)) throw new ORPCError("FORBIDDEN");
      if (before?.full && input.abilities.length > 0)
        throw refuse("This role always allows everything. Only its name can change.");
      if (roles.some((r) => r.id !== role.id && r.name.toLowerCase() === role.name.toLowerCase()))
        throw refuse("Another role has that name.");
      // Only what this change adds needs a yes; abilities confirmed earlier don't ask again.
      const beyondPrivacy = beyondPrivacyTable(abilities);
      const added = beyondPrivacy.filter((a) => !before?.abilities.includes(a));
      if (added.length > 0 && !input.confirmed)
        throw refuse("This goes past the school's privacy limits. Confirm it first.");
      await tx
        .insert(t.staffRole)
        .values({ ...role, schoolId })
        .onConflictDoUpdate({
          target: t.staffRole.id,
          set: { name: role.name, abilities: role.abilities },
        });
      const same =
        before?.name === role.name && [...before.abilities].sort().join() === abilities.join();
      return {
        result: role,
        audit: same
          ? null
          : {
              schoolId,
              actorId: actor.id,
              subjectId: role.id,
              action: "staffRole.saved",
              before: before ? { name: before.name, abilities: before.abilities } : null,
              after: { name: role.name, abilities },
              beyondPrivacy,
            },
      };
    });
  }),

  deleteRole: os.core.deleteRole.handler(async ({ context, input }) => {
    const { db, schoolId } = context;
    can.setPermissions(context.viewer);
    return audit.change(db, async (tx) => {
      const { actor, roleOf } = await locked(tx, context);
      const role = roleOf(input.roleId);
      if (role.full) throw refuse("This role keeps the school from locking itself out.");
      const [held] = await tx
        .select({ id: t.roleGrant.personId })
        .from(t.roleGrant)
        .where(eq(t.roleGrant.roleId, role.id))
        .limit(1);
      if (held) throw refuse("People still have this role. Take it from them first.");
      await tx.delete(t.staffRole).where(eq(t.staffRole.id, role.id));
      return {
        result: { ok: true },
        audit: {
          schoolId,
          actorId: actor.id,
          subjectId: role.id,
          action: "staffRole.deleted",
          roleName: role.name,
        },
      };
    });
  }),

  giveRole: os.core.giveRole.handler(async ({ context, input }) => {
    const { db, schoolId } = context;
    const { personId, scope } = input;
    can.setPermissions(context.viewer);
    return audit.change(db, async (tx) => {
      const { actor, roleOf } = await locked(tx, context);
      const role = roleOf(input.roleId);
      if (!mayChangeAccessOf(actor, personId)) throw new ORPCError("FORBIDDEN");
      const [person] = await tx
        .select()
        .from(t.person)
        .where(eq(t.person.id, personId))
        .for("update");
      // Students never hold staff roles, so they are not found here.
      if (!person || person.roles.includes("student")) throw new ORPCError("NOT_FOUND");
      if (role.full && scope.kind !== "school")
        throw refuse("This role always covers the whole school.");
      if (scope.kind === "classes") {
        const found = await tx
          .select({ id: t.section.id })
          .from(t.section)
          .where(inArray(t.section.id, scope.sectionIds));
        if (found.length !== new Set(scope.sectionIds).size) throw refuse("No such class.");
      }
      const [before] = await tx.select().from(t.roleGrant).where(grantOf(role.id, personId));
      const grant = { roleId: role.id, personId, scope };
      await tx
        .insert(t.roleGrant)
        .values(grant)
        .onConflictDoUpdate({
          target: [t.roleGrant.personId, t.roleGrant.roleId],
          set: { scope },
        });
      // Staff roles count only with the admin role (issue 150).
      if (!isStaffAdmin(person))
        await tx
          .update(t.person)
          .set({ roles: [...person.roles, "admin"] })
          .where(eq(t.person.id, personId));
      return {
        result: grant,
        audit: {
          schoolId,
          actorId: actor.id,
          subjectId: personId,
          action: "staffRole.given",
          roleId: role.id,
          roleName: role.name,
          before: before?.scope ?? null,
          after: scope,
        },
      };
    });
  }),

  takeRole: os.core.takeRole.handler(async ({ context, input }) => {
    const { db, schoolId } = context;
    const { personId } = input;
    can.setPermissions(context.viewer);
    return audit.change(db, async (tx) => {
      const { actor, roleOf } = await locked(tx, context);
      const role = roleOf(input.roleId);
      if (!mayChangeAccessOf(actor, personId)) throw new ORPCError("FORBIDDEN");
      const [before] = await tx.select().from(t.roleGrant).where(grantOf(role.id, personId));
      if (!before) throw new ORPCError("NOT_FOUND");
      if (role.full) {
        // Someone locked out can't open the school again, so they don't count.
        const [other] = await tx
          .select({ id: t.person.id })
          .from(t.roleGrant)
          .innerJoin(t.person, eq(t.person.id, t.roleGrant.personId))
          .where(
            and(
              eq(t.roleGrant.roleId, role.id),
              ne(t.person.id, personId),
              eq(t.person.disabled, false),
              sql`'admin' = any(${t.person.roles})`,
            ),
          )
          .limit(1);
        if (!other) throw refuse("The school needs at least one person with full access.");
      }
      await tx.delete(t.roleGrant).where(grantOf(role.id, personId));
      const [left] = await tx
        .select({ id: t.roleGrant.roleId })
        .from(t.roleGrant)
        .where(eq(t.roleGrant.personId, personId))
        .limit(1);
      // With no staff role left they are no longer admin staff; a teacher or parent stays one.
      if (!left)
        await tx
          .update(t.person)
          .set({ roles: sql`array_remove(${t.person.roles}, 'admin')` })
          .where(eq(t.person.id, personId));
      return {
        result: { ok: true },
        audit: {
          schoolId,
          actorId: actor.id,
          subjectId: personId,
          action: "staffRole.taken",
          roleId: role.id,
          roleName: role.name,
          before: before.scope,
        },
      };
    });
  }),
};
