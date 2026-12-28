// Staff roles: making them, and giving them to people for the school, some grades or some classes
// (issue 380, the owner's decisions on issue 285). Every change locks the school's roles first, so two
// people changing access at once can't slip past a rule, and the actor's own rights are read again
// inside the transaction. Who may change what is the contract's permissions.ts.
import { ORPCError } from "@orpc/server";
import {
  beyondPrivacyTable,
  groupMayHave,
  mayManageGroup,
  type RoleScope,
  type StaffGroup,
  withNeeded,
  mayChangeAccessOf,
  mayManageRole,
  type PersonId,
  STARTER_ROLES,
} from "@school-os/contract";
import { and, eq, inArray, ne, sql } from "drizzle-orm";
import {
  authed,
  can,
  isStaffAdmin,
  lockClosedAccessToChange,
  membersOf,
  mustExist,
  type SignedIn,
  withAccess,
} from "./access.ts";
import * as audit from "./audit.ts";
import { freeStepsOfFormerStaff } from "./project-steps.ts";
import { schoolSchema as t, type SchoolDb } from "./db/index.ts";
import { contentsVersion, refuseStaleList } from "./versions.ts";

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

/**
 * Locks the roles, then reads them and the actor. The actor's roles include those a class that
 * hasn't started will bring, so nobody can raise a role just before they get it.
 */
async function locked(tx: SchoolDb, context: SignedIn) {
  const roles = await tx.select(STAFF_ROLE).from(t.staffRole).for("update");
  const [row] = await tx.select().from(t.person).where(eq(t.person.id, context.viewer.id));
  const [actor] = await withAccess(tx, [mustExist(row)], { soon: true });
  const roleOf = (id: string) => {
    const role = roles.find((r) => r.id === id);
    if (!role) throw new ORPCError("NOT_FOUND");
    if (!mayManageRole(mustExist(actor), role)) throw new ORPCError("FORBIDDEN");
    return role;
  };
  return { roles, actor: mustExist(actor), roleOf };
}

/** Refuses limits that name a class the school doesn't have. */
async function checkClasses(tx: SchoolDb, scopes: RoleScope[]) {
  const ids = new Set(scopes.flatMap((s) => (s.kind === "classes" ? s.sectionIds : [])));
  if (ids.size === 0) return;
  const found = await tx
    .select({ id: t.section.id })
    .from(t.section)
    .where(inArray(t.section.id, [...ids]));
  if (found.length !== ids.size) throw refuse("No such class.");
}

const GROUP = {
  id: t.staffGroup.id,
  name: t.staffGroup.name,
  members: t.staffGroup.members,
  roles: t.staffGroup.roles,
};

/** What the group editor saves, in one order: a list picked again in another order is the same. */
const edited = ({ name, members, roles }: Omit<StaffGroup, "id">) => {
  const sorted = <T extends string | number>(list: readonly T[]) =>
    [...new Set(list)].toSorted((a, b) => String(a).localeCompare(String(b)));
  return [
    name,
    members.kind === "people"
      ? [members.kind, sorted(members.personIds)]
      : members.kind === "gradeTeachers"
        ? [members.kind, sorted(members.gradeLevels)]
        : [members.kind],
    roles
      .map(({ roleId, scope }) => [
        roleId,
        scope.kind === "grades"
          ? [scope.kind, sorted(scope.gradeLevels)]
          : scope.kind === "classes"
            ? [scope.kind, sorted(scope.sectionIds)]
            : [scope.kind],
      ])
      .toSorted(([a], [b]) => String(a).localeCompare(String(b))),
  ];
};
export const versionOfGroup = (group: Omit<StaffGroup, "id">) => {
  const contents = edited(group);
  return { version: contentsVersion(contents), contents };
};

/** Refuses someone who only manages roles a group they are in, or one with a role they can't give. */
async function checkGroup(
  tx: SchoolDb,
  { roles, actor }: Awaited<ReturnType<typeof locked>>,
  group: StaffGroup,
) {
  const given = roles.filter((r) => group.roles.some((g) => g.roleId === r.id));
  const members =
    (await membersOf(tx, [group], [actor], { soon: true })).get(group.id) ?? new Set();
  if (!mayManageGroup(actor, given, members)) throw new ORPCError("FORBIDDEN");
  return given;
}

const grantOf = (roleId: string, personId: PersonId) =>
  and(eq(t.roleGrant.roleId, roleId), eq(t.roleGrant.personId, personId));

/** Commit membership-dependent access changes under the same role locks as the grant.
 * A removal followed by a reappointment must still revoke outstanding invitations. */
function changeAccess<T>(context: SignedIn, write: Parameters<typeof audit.change<T>>[1]) {
  return audit.change(context.db, async (tx) => {
    await lockClosedAccessToChange(tx);
    const result = await write(tx);
    if (result.audit) {
      await context.schoolWideChanged?.(tx);
      await freeStepsOfFormerStaff(context, tx);
    }
    return result;
  });
}

export const staffRoles = {
  saveRole: os.core.saveRole.handler(async ({ context, input }) => {
    const { schoolId } = context;
    can.setPermissions(context.viewer);
    return changeAccess(context, async (tx) => {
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
      const groups = await tx.select(GROUP).from(t.staffGroup);
      if (
        groups.some(
          (g) => g.roles.some((r) => r.roleId === role.id) && !groupMayHave(g.members, role),
        )
      )
        throw refuse("A group that fills itself has this role, so it can't manage roles.");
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
    const { schoolId } = context;
    can.setPermissions(context.viewer);
    return changeAccess(context, async (tx) => {
      const { actor, roleOf } = await locked(tx, context);
      const role = roleOf(input.roleId);
      if (role.full) throw refuse("This role keeps the school from locking itself out.");
      const [held] = await tx
        .select({ id: t.roleGrant.personId })
        .from(t.roleGrant)
        .where(eq(t.roleGrant.roleId, role.id))
        .limit(1);
      const groups = await tx.select().from(t.staffGroup);
      if (held || groups.some((g) => g.roles.some((r) => r.roleId === role.id)))
        throw refuse("People or groups still have this role. Take it from them first.");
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

  saveGroup: os.core.saveGroup.handler(async ({ context, input }) => {
    const { schoolId } = context;
    can.setPermissions(context.viewer);
    return changeAccess(context, async (tx) => {
      const lock = await locked(tx, context);
      const groups = await tx.select(GROUP).from(t.staffGroup);
      const before = groups.find((g) => g.id === input.id);
      if (input.id !== undefined && !before) throw new ORPCError("NOT_FOUND");
      if (before) await checkGroup(tx, lock, before);
      const { version, ...sent } = input;
      const group = { ...sent, id: before?.id ?? `group-${crypto.randomUUID()}` };
      const given = await checkGroup(tx, lock, group);
      // After both permission checks: the refusal names the version.
      if (before && version !== undefined)
        refuseStaleList(versionOfGroup(before), edited(group), version);
      if (new Set(group.roles.map((r) => r.roleId)).size !== group.roles.length)
        throw refuse("A group can have each role once.");
      if (given.length !== group.roles.length) throw new ORPCError("NOT_FOUND");
      if (!given.every((r) => groupMayHave(group.members, r)))
        throw refuse("This kind of group can't have that role.");
      if (
        groups.some((g) => g.id !== group.id && g.name.toLowerCase() === group.name.toLowerCase())
      )
        throw refuse("Another group has that name.");
      await checkClasses(
        tx,
        group.roles.map((r) => r.scope),
      );
      if (group.members.kind === "people") {
        const ids = [...new Set(group.members.personIds)];
        const people = ids.length
          ? await tx
              .select({ id: t.person.id, roles: t.person.roles })
              .from(t.person)
              .where(inArray(t.person.id, ids))
          : [];
        // Students never hold staff roles, so they are not found here.
        if (people.filter((p) => !p.roles.includes("student")).length !== ids.length)
          throw new ORPCError("NOT_FOUND");
        group.members = { kind: "people", personIds: ids };
      }
      const { id, ...values } = group;
      await tx
        .insert(t.staffGroup)
        .values({ ...group, schoolId })
        .onConflictDoUpdate({ target: t.staffGroup.id, set: values });
      return {
        result: group,
        audit: {
          schoolId,
          actorId: lock.actor.id,
          subjectId: id,
          action: "staffGroup.saved",
          before: before ?? null,
          after: group,
        },
      };
    });
  }),

  deleteGroup: os.core.deleteGroup.handler(async ({ context, input }) => {
    const { schoolId } = context;
    can.setPermissions(context.viewer);
    return changeAccess(context, async (tx) => {
      const lock = await locked(tx, context);
      const [before] = await tx
        .select(GROUP)
        .from(t.staffGroup)
        .where(eq(t.staffGroup.id, input.groupId));
      if (!before) throw new ORPCError("NOT_FOUND");
      await checkGroup(tx, lock, before);
      await tx.delete(t.staffGroup).where(eq(t.staffGroup.id, before.id));
      return {
        result: { ok: true },
        audit: {
          schoolId,
          actorId: lock.actor.id,
          subjectId: before.id,
          action: "staffGroup.deleted",
          before,
        },
      };
    });
  }),

  giveRole: os.core.giveRole.handler(async ({ context, input }) => {
    const { schoolId } = context;
    const { personId, scope } = input;
    can.setPermissions(context.viewer);
    return changeAccess(context, async (tx) => {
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
      await checkClasses(tx, [scope]);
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
    const { schoolId } = context;
    const { personId } = input;
    can.setPermissions(context.viewer);
    return changeAccess(context, async (tx) => {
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
