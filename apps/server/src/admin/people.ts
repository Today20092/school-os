// The host's changes to a school's people: its first Principal, Principal access for a locked-out
// person, and locking out or letting back in someone who left. Each change is audited.
import { randomUUID } from "node:crypto";
import { PersonId } from "@school-os/contract";
import { and, eq, inArray, sql } from "drizzle-orm";
import * as z from "zod";
import { isStaffAdmin } from "../access.ts";
import { record } from "../audit.ts";
import { schoolSchema, type SchoolDb } from "../db/index.ts";
import { changeLeaving } from "../leaving.ts";
import { storeNotices } from "../notifications.ts";
import { freeSteps } from "../project-steps.ts";
import { AdminError, connect, HOST, logHostAccess } from "./context.ts";

/**
 * The first person of a new school: a Principal who signs in with this email (Google or an email
 * link) and imports everyone else. Running it again with the same email changes nothing.
 */
export async function addPrincipal(opts: {
  school: string;
  email: string;
  givenName: string;
  familyName: string;
}) {
  const { db, schoolId } = await connect(opts.school);
  const email = opts.email.trim().toLowerCase();
  if (!/^[^@\s]+@[^@\s]+$/.test(email))
    throw new AdminError(
      "bad_email",
      `${opts.email} is not an email address.`,
      "Check the address.",
    );
  const [existing] = await db
    .select({ id: schoolSchema.person.id })
    .from(schoolSchema.person)
    .where(eq(sql`lower(${schoolSchema.person.email})`, email));
  if (existing)
    return grantPrincipal({ school: opts.school, person: existing.id, reason: "add-principal" });
  const id = PersonId.parse(`p-${randomUUID()}`);
  // One transaction, so the Principal never exists without the audit entries that explain them.
  await db.transaction(async (tx) => {
    await tx.insert(schoolSchema.person).values({
      id,
      schoolId,
      givenName: opts.givenName,
      familyName: opts.familyName,
      email,
      roles: ["admin"],
    });
    await logHostAccess(tx, schoolId, "add-principal");
    await giveFullAccess(tx, schoolId, id);
  });
  return {
    // No name or email: with --idempotency-key this message is kept in the control database.
    message: `${id} is a Principal of ${schoolId} and can sign in with the email given.`,
    person: { id },
  };
}

/** Gives the school's full-access role, whatever the school calls it, and logs it as the host. */
async function giveFullAccess(tx: SchoolDb, schoolId: string, personId: PersonId) {
  const { staffRole, roleGrant } = schoolSchema;
  const [role] = await tx.select().from(staffRole).where(eq(staffRole.full, true));
  if (!role)
    throw new AdminError(
      "no_full_role",
      `${schoolId} has no full-access role.`,
      "Run `school-os migrate`, then try again.",
    );
  const [before] = await tx
    .select()
    .from(roleGrant)
    .where(and(eq(roleGrant.roleId, role.id), eq(roleGrant.personId, personId)));
  const scope = { kind: "school" as const };
  if (!before) await tx.insert(roleGrant).values({ roleId: role.id, personId, scope });
  await record(tx, {
    schoolId,
    actorId: HOST,
    subjectId: personId,
    action: "staffRole.given",
    roleId: role.id,
    roleName: role.name,
    before: before?.scope ?? null,
    after: scope,
  });
}

export async function grantPrincipal(opts: { school: string; person: string; reason: string }) {
  const { db, schoolId } = await connect(opts.school);
  // One transaction, so the change never lands without its audit trail; the row lock stops a
  // concurrent change from being overwritten.
  const id = await db.transaction(async (tx) => {
    const [row] = await tx
      .select()
      .from(schoolSchema.person)
      .where(eq(schoolSchema.person.id, PersonId.parse(opts.person)))
      .for("update");
    if (!row) {
      throw new AdminError(
        "unknown_person",
        `No person ${opts.person} in ${schoolId}.`,
        "Check the person's ID in the school's people list.",
      );
    }
    // Staff roles count only for people with the admin role (access.ts), so grant both.
    if (!isStaffAdmin(row))
      await tx
        .update(schoolSchema.person)
        .set({ roles: [...row.roles, "admin"] })
        .where(eq(schoolSchema.person.id, row.id));
    await logHostAccess(tx, schoolId, `grant-principal: ${opts.reason}`);
    await giveFullAccess(tx, schoolId, row.id);
    return row.id;
  });
  return { message: `${opts.person} is now a Principal of ${schoolId}.`, person: { id } };
}

/**
 * Records the day a student leaves (issue 925): from that day, the school's, neither they nor
 * anyone through them gets news, and conferences and lunches from then are cancelled, as on the
 * office's screen. It doesn't sign anyone out; `disable-person` does, and `enable-person` clears
 * the date.
 */
export async function setLeavingDate(opts: {
  school: string;
  person: string;
  on: string;
  reason: string;
}) {
  const on = z.iso.date().safeParse(opts.on);
  if (!on.success)
    throw new AdminError("bad_date", `Not a date: ${opts.on}.`, "Write it as YYYY-MM-DD.");
  const { db, schoolId } = await connect(opts.school);
  const personId = PersonId.parse(opts.person);
  await db.transaction(async (tx) => {
    // The same change as the office's screen: bookings from that day are cancelled too.
    const done = await changeLeaving(tx, { actorId: HOST, studentId: personId, leftOn: on.data });
    if (!done || done === "changed")
      throw new AdminError(
        "unknown_student",
        `No student ${opts.person} in ${schoolId}.`,
        "Only a student has a leaving date; lock anyone else out with disable-person.",
      );
    if (done.notices.length) await storeNotices({ schoolId, db: tx }, done.notices);
    await logHostAccess(tx, schoolId, `set-leaving-date ${on.data}: ${opts.reason}`);
  });
  return {
    message: `${opts.person} leaves ${schoolId} on ${on.data}: no news from that day.`,
    person: { id: personId, leftOn: on.data },
  };
}

/**
 * Locks out a person who left the school, or lets them back in. Their records stay; a disabled
 * person can't sign in, their sessions and calendar feed links end now (privacy.md), and nobody has
 * their project steps any more.
 */
export async function setPersonDisabled(opts: {
  school: string;
  person: string;
  reason: string;
  disabled: boolean;
}) {
  const { db, schoolId } = await connect(opts.school);
  const personId = PersonId.parse(opts.person);
  await db.transaction(async (tx) => {
    const [row] = await tx
      .update(schoolSchema.person)
      .set({ disabled: opts.disabled })
      .where(eq(schoolSchema.person.id, personId))
      .returning({ id: schoolSchema.person.id });
    if (!row)
      throw new AdminError(
        "unknown_person",
        `No person ${opts.person} in ${schoolId}.`,
        "Check the person's ID in the school's people list.",
      );
    // Coming back also ends a dated departure (issue 948: the same change as the screen's).
    if (!opts.disabled) {
      const done = await changeLeaving(tx, { actorId: HOST, studentId: personId, leftOn: null });
      if (done && done !== "changed" && done.notices.length)
        await storeNotices({ schoolId, db: tx }, done.notices);
    }
    if (opts.disabled) {
      const users = tx
        .select({ id: schoolSchema.authUser.id })
        .from(schoolSchema.authUser)
        .where(eq(schoolSchema.authUser.personId, personId));
      await tx
        .delete(schoolSchema.authSession)
        .where(inArray(schoolSchema.authSession.userId, users));
      await tx
        .delete(schoolSchema.calendarFeed)
        .where(eq(schoolSchema.calendarFeed.personId, personId));
      const notices = await freeSteps(tx, HOST);
      if (notices.length) await storeNotices({ schoolId, db: tx }, notices);
    }
    const command = opts.disabled ? "disable-person" : "enable-person";
    await logHostAccess(tx, schoolId, `${command}: ${opts.reason}`);
  });
  return {
    message: `${opts.person} ${opts.disabled ? "is disabled and signed out" : "can sign in again"} in ${schoolId}.`,
    person: { id: personId, disabled: opts.disabled },
  };
}
