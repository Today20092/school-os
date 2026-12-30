// Who may see and do what, in one place (issue 109, docs/privacy.md, ADR 0007). Procedures ask
// `can.*`, which throws FORBIDDEN; they never compare roles themselves. The signed-in person comes
// from the session (auth.ts); multi-role people (issue 119), guardianships (issue 120), dated enrolments and
// cover grants (issue 121) all count here.
import { implement, ORPCError } from "@orpc/server";
import {
  Ability,
  type Access,
  type Audience,
  audienceIncludes,
  contract,
  handsInOnline,
  hasRole,
  isSchoolEvent,
  holds,
  type Person,
  type PersonId,
  type RecordKind,
  type SectionId,
  type ViewerFacts,
} from "@school-os/contract";
import * as policy from "@school-os/contract";
import {
  and,
  asc,
  desc,
  eq,
  gt,
  inArray,
  isNull,
  lte,
  ne,
  or,
  gte,
  sql,
  type Column,
  type SQL,
  type SQLWrapper,
} from "drizzle-orm";
import { addDays, school as schoolRow, schoolToday, todayIn } from "./clock.ts";
import { schoolSchema as t, type SchoolDb } from "./db/index.ts";
import { batched, byId, shared } from "./db/share.ts";
import type { NewNotice } from "./notifications.ts";
import type { ServerFault } from "./server-errors.ts";

export type Context = {
  db: SchoolDb;
  schoolId: string;
  viewerId: PersonId | undefined;
  /** The request's origin, for links such as a calendar feed. */
  origin: string;
  /** Queues a notice for core notifications, sent once the request commits; unset where none are configured. */
  notify?: ((notice: NewNotice) => Promise<unknown>) | undefined;
  /** Stores notices in the caller's own transaction, so a change never commits without them. */
  storeNotices?: ((tx: SchoolDb, notices: NewNotice[]) => Promise<void>) | undefined;
  /** Queues the host's email about new feedback, once the request commits; unset where none is configured. */
  tellHost?: (() => Promise<unknown>) | undefined;
  /** Apply dependent access changes in the role transaction, then drop cached reads after commit. */
  schoolWideChanged?: ((tx: SchoolDb) => Promise<void>) | undefined;
  /** Invalidate active Staff Hub views only once a change commits. */
  staffChanged?: ((people: PersonId[], meta?: StaffChange) => void) | undefined;
  /** The signed-in person's row, when the session lookup already read it (auth.ts). */
  viewerRow?: PersonRow | undefined;
  /** Staff Hub calls: the viewer from the cached, current roster (staff-hub/access.ts). */
  staffViewer?:
    | ((
        c: { db: SchoolDb; schoolId: string },
        today: string,
        row: PersonRow,
      ) => Promise<{ viewer: Viewer | undefined; rosterStamp: RosterStamp }>)
    | undefined;
  /** The roster version signedIn read, for the request's first Staff Hub directory only. */
  rosterStamp?: RosterStamp | undefined;
  /** Keeps an unexpected error for the incident list, saved once the request is over; unset in some tests. */
  recordFault?: ((fault: ServerFault) => unknown) | undefined;
  /** The signed-in person's Google token for the Classroom import (auth.ts: googleToken); unset in tests. */
  googleToken?:
    | (() => Promise<{ token: string; scopes: string[] } | "notConnected" | "expired">)
    | undefined;
};
type PersonRow = typeof t.person.$inferSelect;
/** What a committed Staff Hub change touched, for live updates. Never any message text. */
export type StaffChange = {
  scope: "topic" | "directory" | "personal" | "policy" | "report";
  topicId?: string | null | undefined;
  channelId?: string | null | undefined;
  structural?: boolean | undefined;
  actorId?: PersonId | null | undefined;
  versionHint?: number | null | undefined;
};
/** hub_roster_stamp() as read on one connection; `used` once a directory has relied on it. */
export type RosterStamp = { db: SchoolDb; version: string; settled: boolean; used: boolean };
/** A person with their staff roles, which every ability check needs. */
export type Viewer = PersonRow & { access: Access[] };

/** Who is asking and the school's day, resolved once per request by `signedIn`. */
export type Viewing = { db: SchoolDb; viewer: Viewer; today: string };
export type SignedIn = Context & Viewing;

/** The implementer for the one procedure open without a session: View as's list. */
export const open = implement(contract).$context<Context>();

/** Turns the session's person into `context.viewer` and reads the school's day once (issue 149). */
export const signedIn = open.middleware(async ({ context, next, path }) => {
  const { db, viewerId } = context;
  if (!viewerId) throw new ORPCError("UNAUTHORIZED");
  // The session lookup reads the person in the same query; read it here only without one.
  const [row] =
    context.viewerRow?.id === viewerId
      ? [context.viewerRow]
      : await db.select().from(t.person).where(eq(t.person.id, viewerId));
  if (!row) throw new ORPCError("UNAUTHORIZED");
  const hot = await schoolWide(db, context.schoolId);
  const today = todayIn(hot.timeZone);
  // A Staff Hub call reads the roster's version anyway: when the cached roster is current and
  // holds this person, it already has their access.
  const fast =
    path[0] === "staffHub" ? await context.staffViewer?.(context, today, row) : undefined;
  const viewer = fast?.viewer ?? mustExist((await withAccess(db, [row], { hot, today }))[0]);
  // Staff with no role yet see no school data until the principal gives them one (issue 284).
  if (policy.refusedWithoutRole(viewer, path)) throw new ORPCError("FORBIDDEN");
  return next({ context: { viewer, today, rosterStamp: fast?.rosterStamp } });
});

type SchoolWide = {
  timeZone: string;
  roles: (typeof t.staffRole.$inferSelect)[];
  groups: (typeof t.staffGroup.$inferSelect)[];
};
// The school-wide rows every signed-in request reads (issue 449), per school ID so schools never mix.
// Nothing about one person is kept here. A request that changes roles or groups drops its school's
// entry once it commits (app.ts); the age limit covers `school-os setup` and other commands that
// write from another process.
const SCHOOL_WIDE_MS = 30_000;
const MAX_SCHOOLS = 64;
const schoolWideCache = new Map<string, { at: number; value: Promise<SchoolWide> }>();

// One after another: inside a request's transaction they share one connection.
async function loadSchoolWide(db: Pick<SchoolDb, "select">): Promise<SchoolWide> {
  const { timeZone } = await schoolRow(db);
  const roles = await db
    .select()
    .from(t.staffRole)
    .orderBy(desc(t.staffRole.full), asc(t.staffRole.name));
  const groups = await db.select().from(t.staffGroup);
  return { timeZone, roles, groups };
}

/** The school's time zone, staff roles and groups, from the cache when it is fresh. */
export function schoolWide(db: Pick<SchoolDb, "select">, schoolId: string) {
  const hit = schoolWideCache.get(schoolId);
  if (hit && Date.now() - hit.at < SCHOOL_WIDE_MS) return hit.value;
  const entry = { at: Date.now(), value: loadSchoolWide(db) };
  schoolWideCache.delete(schoolId);
  schoolWideCache.set(schoolId, entry);
  // A failed read is not kept, so the next request tries again.
  entry.value.catch(
    () => schoolWideCache.get(schoolId) === entry && schoolWideCache.delete(schoolId),
  );
  const oldest = schoolWideCache.keys().next().value;
  if (schoolWideCache.size > MAX_SCHOOLS && oldest !== undefined) schoolWideCache.delete(oldest);
  return entry.value;
}

/** Drops a school's cached roles, groups and time zone, so the next request reads them again. */
export const forgetSchoolWide = (schoolId: string) => void schoolWideCache.delete(schoolId);

/** The implementer every signed-in procedure is built on. */
export const authed = open.use(signedIn);

/** Everyone named in a group filled by hand: staff through it even with no staff role of their own. */
export const namedInGroups = (groups: Pick<policy.StaffGroup, "members">[]): PersonId[] =>
  groups.flatMap((g) => (g.members.kind === "people" ? g.members.personIds : []));

/**
 * Which of these people are in each group today (issue 382). Students are never in one.
 * `soon` also counts teachers whose class hasn't started yet.
 */
export async function membersOf(
  db: Pick<SchoolDb, "select">,
  groups: Pick<policy.StaffGroup, "id" | "members">[],
  people: Pick<Person, "id" | "roles">[],
  { soon = false, today: known }: { soon?: boolean; today?: string | undefined } = {},
): Promise<Map<string, Set<PersonId>>> {
  const staff = people.filter((p) => !hasRole(p, "student"));
  const teachers = staff.filter((p) => hasRole(p, "teacher")).map((p) => p.id);
  const byGrade = groups.some((g) => g.members.kind === "gradeTeachers") && teachers.length > 0;
  const teaching = byGrade
    ? await (known === undefined ? schoolToday(db) : Promise.resolve(known)).then((today) =>
        Promise.all(teachers.map((id) => gradesTaughtBy(db, id, soon, today))),
      )
    : [];
  const ids = (members: policy.GroupMembers): PersonId[] => {
    switch (members.kind) {
      case "people":
        return staff.filter((p) => members.personIds.includes(p.id)).map((p) => p.id);
      case "teachers":
        return teachers;
      case "gradeTeachers":
        return teaching
          .flat()
          .filter((m) => members.gradeLevels.includes(m.gradeLevel))
          .map((m) => m.personId);
      default:
        return members satisfies never;
    }
  };
  return new Map(groups.map((g) => [g.id, new Set(ids(g.members))]));
}

const gradesTaughtBy = batched(
  async (db: Pick<SchoolDb, "select">, ids: PersonId[], soon: boolean, today: string) =>
    byId(
      await db
        .select({ personId: t.sectionMember.personId, gradeLevel: t.section.gradeLevel })
        .from(t.sectionMember)
        .innerJoin(t.section, eq(t.section.id, t.sectionMember.sectionId))
        .where(
          and(
            eq(t.sectionMember.kind, "teacher"),
            sql`${t.sectionMember.personId} = any(${sql.param(ids)}::text[])`,
            soon
              ? or(isNull(t.sectionMember.endsOn), gte(t.sectionMember.endsOn, today))
              : memberOn(today),
          ),
        ),
      (r) => r.personId,
    ),
);

/** Every staff group, one read for all who ask at once. */
export const staffGroupRows = shared((db: Pick<SchoolDb, "select">) =>
  db.select().from(t.staffGroup),
);
const staffRoleRows = shared((db: Pick<SchoolDb, "select">) =>
  db.select().from(t.staffRole).orderBy(desc(t.staffRole.full), asc(t.staffRole.name)),
);
const grantsOf = batched(async (db: Pick<SchoolDb, "select">, ids: PersonId[]) =>
  byId(
    await db
      .select()
      .from(t.roleGrant)
      .where(sql`${t.roleGrant.personId} = any(${sql.param(ids)}::text[])`),
    (g) => g.personId,
  ),
);

/** An announcement audience of staff (issue 492). */
export type StaffAudience = Extract<policy.AnnouncementAudience, { scope: "staff" | "staffGroup" }>;

/** Staff: teachers, admin staff and people a group filled by hand names. Never a student. */
const isStaffOrNamed = (p: Pick<Person, "id" | "roles">, named: PersonId[]) =>
  !hasRole(p, "student") && (hasRole(p, "teacher") || hasRole(p, "admin") || named.includes(p.id));

/** Which staff a staff audience reaches today (issue 492). A group follows its members as they change. */
export async function staffReached(db: SchoolDb, a: StaffAudience): Promise<PersonId[]> {
  const groups = await db.select().from(t.staffGroup);
  const named = namedInGroups(groups);
  // Staff who left the school get no more staff news.
  const people = (
    await db
      .select({ id: t.person.id, roles: t.person.roles })
      .from(t.person)
      .where(eq(t.person.disabled, false))
  ).filter((p) => isStaffOrNamed(p, named));
  if (a.scope === "staff") return people.map((p) => p.id);
  const group = groups.find((g) => g.id === a.groupId);
  if (!group) return [];
  return [...((await membersOf(db, [group], people)).get(group.id) ?? [])];
}

/** The staff audiences this person is in: all staff, and the groups they belong to today. */
export async function staffAudiencesOf(db: SchoolDb, person: Pick<Person, "id" | "roles">) {
  const groups = await staffGroupRows(db);
  if (!isStaffOrNamed(person, namedInGroups(groups))) return { staff: false, groupIds: [] };
  const members = await membersOf(db, groups, [person]);
  return {
    staff: true,
    groupIds: groups.filter((g) => members.get(g.id)?.has(person.id)).map((g) => g.id),
  };
}

/**
 * Adds each person's staff roles, their own and their groups', with grades turned into the classes
 * they hold now (issues 380 and 382). A role through a group makes someone admin staff while they
 * are in it, so it is worked out here and never stored. `soon` is as in `membersOf`.
 */
export async function withAccess<P extends Pick<Person, "id" | "roles">>(
  db: Pick<SchoolDb, "select">,
  people: P[],
  options: {
    soon?: boolean;
    today?: string | undefined;
    hot?: Pick<SchoolWide, "roles" | "groups">;
    memberships?: ReadonlyMap<string, ReadonlySet<PersonId>>;
  } = {},
): Promise<(P & { access: Access[] })[]> {
  if (people.length === 0) return [];
  const roles = options.hot?.roles ?? (await staffRoleRows(db));
  const own = (
    await Promise.all([...new Set(people.map((p) => p.id))].map((id) => grantsOf(db, id)))
  ).flat();
  const groups = options.hot?.groups ?? (await staffGroupRows(db));
  const members = options.memberships ?? (await membersOf(db, groups, people, options));
  const grants = [
    ...own,
    ...groups.flatMap((g) =>
      [...(members.get(g.id) ?? [])].flatMap((personId) =>
        g.roles.map((r) => ({ ...r, personId })),
      ),
    ),
  ];
  const levels = grants.flatMap((g) => (g.scope.kind === "grades" ? g.scope.gradeLevels : []));
  const sections = levels.length
    ? await db
        .select({ id: t.section.id, gradeLevel: t.section.gradeLevel })
        .from(t.section)
        .where(inArray(t.section.gradeLevel, levels))
    : [];
  const limits = (scope: policy.RoleScope): Pick<Access, "sectionIds" | "gradeLevels"> => {
    switch (scope.kind) {
      case "school":
        return { sectionIds: null, gradeLevels: [] };
      case "classes":
        return { sectionIds: scope.sectionIds, gradeLevels: [] };
      case "grades":
        return {
          sectionIds: sections
            .filter((s) => scope.gradeLevels.includes(s.gradeLevel))
            .map((s) => s.id),
          gradeLevels: scope.gradeLevels,
        };
      default:
        return scope satisfies never;
    }
  };
  // Index the grants once: a whole staff roster must not cost people x roles x grants.
  const byPerson = new Map<PersonId, Map<string, typeof grants>>();
  for (const g of grants) {
    const mine = byPerson.get(g.personId) ?? new Map<string, typeof grants>();
    byPerson.set(g.personId, mine);
    const list = mine.get(g.roleId);
    if (list) list.push(g);
    else mine.set(g.roleId, [g]);
  }
  const groupedIds = new Set(
    groups.flatMap((g) => (g.roles.length > 0 ? [...(members.get(g.id) ?? [])] : [])),
  );
  return people.map((p) => {
    const mine = byPerson.get(p.id);
    const access = roles.flatMap((role) =>
      (mine?.get(role.id) ?? []).map((g) => ({
        roleId: role.id,
        roleName: role.name,
        full: role.full,
        abilities: role.full ? [...Ability.options] : role.abilities,
        ...limits(g.scope),
      })),
    );
    const grouped = groupedIds.has(p.id);
    return {
      ...p,
      roles: grouped && !hasRole(p, "admin") ? [...p.roles, "admin" as const] : p.roles,
      access,
    };
  });
}

/**
 * Who gets news (issue 925, docs/privacy.md): people still at the school on `today`. A student who
 * has left gets none, and neither does anyone through them. This is the one rule: recipient lists,
 * the notice store and delivery, and what a family reads as news all ask it. `disabled` is someone
 * who left, or was locked out; `leftOn` a student's dated departure.
 */
export const atSchool = (today: string, person: { disabled: Column; leftOn: Column } = t.person) =>
  and(eq(person.disabled, false), or(isNull(person.leftOn), gt(person.leftOn, today)));

/** A student's last day at school: `leftOn` is the first day they are gone (issue 946). */
export const lastDayOf = (leftOn: string) => addDays(leftOn, -1);

/** `atSchool` for a row already read. */
export const isAtSchool = (p: { disabled: boolean; leftOn: string | null }, today: string) =>
  !p.disabled && (p.leftOn === null || p.leftOn > today);

/** Those of these people who are still at the school, in one query. */
export async function stillAtSchool(db: Pick<SchoolDb, "select">, ids: PersonId[], today: string) {
  if (!ids.length) return [];
  const rows = await db
    .select({ id: t.person.id })
    .from(t.person)
    .where(and(sql`${t.person.id} = any(${sql.param(ids)}::text[])`, atSchool(today)));
  const here = new Set(rows.map((r) => r.id));
  return ids.filter((id) => here.has(id));
}

/**
 * Who a list of `day` still has. A day already past goes by the leaving date alone: an account
 * disabled since was still on that day's list.
 */
const onListOn = (day: string, today: string) =>
  day < today ? or(isNull(t.person.leftOn), gt(t.person.leftOn, day)) : atSchool(day);

const awayRows = shared((db: Pick<SchoolDb, "select">, day: string, today: string) =>
  db
    .select({ id: t.person.id })
    .from(t.person)
    .where(sql`not (${onListOn(day, today)})`),
);

/**
 * Everyone `atSchool` leaves out on `day`, to take them off that day's lists of students (issue 947).
 * Membership rows stay, so clearing a leaving date puts the student back.
 */
export const awayOn = async (db: Pick<SchoolDb, "select">, day: string, today = day) =>
  new Set((await awayRows(db, day, today)).map((p) => p.id));

/**
 * A parent's children through their guardianships, youngest first, children who left included:
 * their records stay open to the parent. For news, filter with `isAtSchool`.
 */
export async function childrenOf(db: SchoolDb, guardianId: PersonId) {
  return (await childRows(db, guardianId)).map((r) => r.person);
}

const childRows = batched(async (db: SchoolDb, ids: PersonId[]) =>
  byId(
    await db
      .select({ guardianId: t.guardianship.guardianId, person: t.person })
      .from(t.guardianship)
      .innerJoin(t.person, eq(t.person.id, t.guardianship.studentId))
      .where(inArray(t.guardianship.guardianId, ids))
      .orderBy(asc(t.person.gradeLevel), asc(t.person.givenName)),
    (r) => r.guardianId,
  ),
);

/**
 * SQL: is this `person` (aliased `who`) staff, as `isStaff` sees them after `withAccess`? Beyond their
 * stored roles, only a group filled by hand that gives a role can make them so: every other group holds
 * only teachers (`membersOf`). shared-family.test.ts holds the two together.
 */
const whoIsStaff = sql`(who.roles && '{teacher,admin}' or ('student' <> all(who.roles) and exists (
  select 1 from ${t.staffGroup} grp
  where grp.members->>'kind' = 'people' and grp.members->'personIds' ? who.id and grp.roles <> '[]'
)))`;

/**
 * SQL: did the office set "No school contact" for this person and a child this `messageThread` is
 * about (issue 789)? Then it is closed to them, staff or not. A conversation from before every child
 * was kept may also be about someone it doesn't name: anyone who has been in its class counts, or, when
 * it names a child, only that child's family there, since a conversation never held two families.
 */
export const closedByOffice = (personId: SQL | PersonId) => sql<boolean>`exists (
  select 1 from ${t.noSchoolContact} closed
  where closed.guardian_id = ${personId} and (
    closed.student_id = any(array_prepend(${t.messageThread.studentId}, ${t.messageThread.otherStudentIds}))
    or ((${t.messageThread.studentId} is null or not ${t.messageThread.childrenKnown}) and exists (
      select 1 from ${t.sectionMember} was
      where was.section_id = ${t.messageThread.sectionId} and was.person_id = closed.student_id and was.kind = 'student'
        and (was.starts_on is null or was.starts_on <= (select (now() at time zone time_zone)::date from ${t.school}))
    ) and (
      ${t.messageThread.studentId} is null
      or exists (select 1 from ${t.guardianship} a join ${t.guardianship} b on b.guardian_id = a.guardian_id
        where a.student_id = closed.student_id and b.student_id = ${t.messageThread.studentId})
      or exists (select 1 from ${t.familyMember} a join ${t.familyMember} b on b.family_id = a.family_id
        where a.person_id = closed.student_id and b.person_id = ${t.messageThread.studentId})
    ))
  )
)`;

/**
 * SQL: is this `threadParticipant` still in the conversation? Query it with its `messageThread` (issue
 * 972). Who may read it, who a reply reaches and whose notices of it stand all ask this. Being in it
 * once isn't enough: for one about children, a person must be a parent of every one of them, as
 * `isOwnChild` sees it, or the staff member who started it. A disabled account is in none, nor is
 * someone the office closed it to.
 */
export const inConversation = sql<boolean>`exists (
  select 1 from ${t.person} who
  where who.id = ${t.threadParticipant.personId} and not who.disabled and not ${closedByOffice(sql`who.id`)} and (
    ${t.messageThread.studentId} is null
    -- startThreads, the only writer, puts the staff member who starts one first.
    or (${t.threadParticipant.position} = 0 and ${whoIsStaff})
    or not exists (
      select 1 from unnest(array_prepend(${t.messageThread.studentId}, ${t.messageThread.otherStudentIds})) child(id)
      where child.id <> who.id and not ('parent' = any(who.roles) and exists (
        select 1 from ${t.guardianship} link where link.guardian_id = who.id and link.student_id = child.id
      ))
    )
  )
)`;

/** A dated row is in force on `day`; a missing start or end date is open (issue 121). */
export const inForceOn = (startsOn: Column, endsOn: Column, day: string) =>
  and(or(isNull(startsOn), lte(startsOn, day)), or(isNull(endsOn), gte(endsOn, day)));

/**
 * SQL: does this person hold the teacher role now? Only that makes a class theirs to teach or cover.
 * Taking the role leaves the rows, so giving it back brings the classes back (issue 1089).
 */
export const holdsTeacherRole = (personId: Column) =>
  sql`exists (select 1 from ${t.person} where ${t.person.id} = ${personId} and ${t.person.roles} @> '{teacher}')`;

/**
 * The section_member rows that put someone on a class's lists on `day`: in force then, for a
 * student still at the school then (issue 947), and for a teacher holding the teacher role now.
 * Without a day, everyone ever, for records. Pass `today` with a day that may be past.
 */
export const memberOn = (day: string | undefined, today = day) =>
  day
    ? and(
        inForceOn(t.sectionMember.startsOn, t.sectionMember.endsOn, day),
        or(
          and(eq(t.sectionMember.kind, "teacher"), holdsTeacherRole(t.sectionMember.personId)),
          and(
            eq(t.sectionMember.kind, "student"),
            sql`exists (select 1 from ${t.person} where ${t.person.id} = ${t.sectionMember.personId} and ${onListOn(day, today ?? day)})`,
          ),
        ),
      )
    : undefined;

/** IDs of the sections a person is in, as teacher or student; only those in force on `day` if given. */
export async function sectionIdsOf(
  db: SchoolDb,
  personId: PersonId,
  kind?: "teacher" | "student",
  day?: string,
) {
  const rows = await memberships(db, personId, kind, day);
  return [...new Set(rows.map((r) => r.id))];
}

/** One person's rows of section_member: the classes they are or were in. */
const memberships = batched(
  async (db: SchoolDb, ids: PersonId[], kind?: "teacher" | "student", day?: string) =>
    byId(
      await db
        .select({ id: t.sectionMember.sectionId, personId: t.sectionMember.personId })
        .from(t.sectionMember)
        .where(
          and(
            inArray(t.sectionMember.personId, ids),
            kind ? eq(t.sectionMember.kind, kind) : undefined,
            memberOn(day),
          ),
        ),
      (r) => r.personId,
    ),
);

const facts = new WeakMap<Viewing, Promise<ViewerFacts>>();

/** The viewer's facts for the shared access policy, read at most once per request (issue 150). */
export function factsOf(v: Viewing) {
  let f = facts.get(v);
  if (!f) {
    f = gatherFacts(v);
    facts.set(v, f);
  }
  return f;
}

const wardsOf = batched(async (db: SchoolDb, ids: PersonId[]) =>
  byId(
    await db
      .select({
        guardianId: t.guardianship.guardianId,
        studentId: t.guardianship.studentId,
        seesGrades: t.guardianship.seesGrades,
        disabled: t.person.disabled,
        leftOn: t.person.leftOn,
      })
      .from(t.guardianship)
      .innerJoin(t.person, eq(t.person.id, t.guardianship.studentId))
      .where(inArray(t.guardianship.guardianId, ids)),
    (r) => r.guardianId,
  ),
);

async function gatherFacts({ db, viewer, today }: Viewing): Promise<ViewerFacts> {
  const [teaches, covers, wards, staffGroups] = await Promise.all([
    sectionIdsOf(db, viewer.id, "teacher", today),
    hasRole(viewer, "teacher") ? coveredSectionIds(db, viewer.id, today) : [],
    wardsOf(db, viewer.id),
    // Being named in a group decides only for someone no role makes a student or staff.
    GROUP_ROLES.some((r) => hasRole(viewer, r)) ? [] : staffGroupRows(db),
  ]);
  const children = wards.map((ward) => ({
    studentId: ward.studentId,
    seesGrades: ward.seesGrades,
    ...(!isAtSchool(ward, today) && { left: true as const }),
  }));
  return {
    person: viewer,
    today,
    teaches: new Set(teaches),
    covers: new Set(covers),
    staff: groupPlace(viewer, new Set(namedInGroups(staffGroups))) === "staff",
    children,
  };
}

const canSeeStudent = async (v: Viewing, studentId: PersonId) =>
  policy.canSeeStudent(
    await factsOf(v),
    studentId,
    await sectionIdsOf(v.db, studentId, "student", v.today),
  );

const workView = async (v: Viewing, studentId: PersonId) => {
  const [mine, sectionIds] = await Promise.all([
    factsOf(v),
    sectionIdsOf(v.db, studentId, "student"),
  ]);
  return policy.workView(mine, studentId, sectionIds);
};

/** For screens and register counts; `can.markStudent` is what refuses the mark. */
export const isOwnChild = async (v: Viewing, studentId: PersonId) =>
  policy.isOwnChild(await factsOf(v), studentId);

/** Which of these people are a parent of which of these students, as `isOwnChild` sees it. */
export async function childrenAmong(
  db: Pick<SchoolDb, "select">,
  personIds: PersonId[],
  studentIds: PersonId[],
) {
  if (!personIds.length || !studentIds.length) return [];
  const links = await db
    .select({
      staffId: t.guardianship.guardianId,
      studentId: t.guardianship.studentId,
      roles: t.person.roles,
    })
    .from(t.guardianship)
    .innerJoin(t.person, eq(t.person.id, t.guardianship.guardianId))
    .where(
      and(
        inArray(t.guardianship.guardianId, personIds),
        inArray(t.guardianship.studentId, studentIds),
      ),
    );
  return links.filter((l) => l.roles.includes("parent"));
}

/** Sections a substitute covers on this day (issue 121). */
export async function coveredSectionIds(db: SchoolDb, teacherId: PersonId, day: string) {
  return (await coverRows(db, teacherId, day)).map((r) => r.id);
}

const coverRows = batched(async (db: SchoolDb, ids: PersonId[], day: string) =>
  byId(
    await db
      .select({ id: t.coverGrant.sectionId, teacherId: t.coverGrant.teacherId })
      .from(t.coverGrant)
      .where(
        and(
          inArray(t.coverGrant.teacherId, ids),
          holdsTeacherRole(t.coverGrant.teacherId),
          inForceOn(t.coverGrant.startsOn, t.coverGrant.endsOn, day),
        ),
      ),
    (r) => r.teacherId,
  ),
);

/**
 * SQL: may this person know of "No school contact" set about this student, and why (issue 789)? Only
 * those who may set it, and never about a child of their own, whichever parent it is set for.
 */
export const knowsNoContact = (
  viewer: Pick<Person, "id" | "roles" | "access">,
  studentId: Column,
) =>
  and(
    sql`${holds(viewer, "setNoContact")}::boolean`,
    sql`not exists (
      select 1 from ${t.guardianship} own where own.guardian_id = ${viewer.id} and own.student_id = ${studentId}
    )`,
  );

const allow = (ok: boolean) => {
  if (!ok) throw new ORPCError("FORBIDDEN");
};

/**
 * SQL: may this staff member read a reason this guardian gave for this student (issue 769)? What
 * another guardian said about the staff member's own child stays between that guardian and the school.
 */
export const knowsAbsenceReason = (viewerId: PersonId, guardianId: SQLWrapper, studentId: Column) =>
  sql`(${guardianId} = ${viewerId} or not exists (
    select 1 from ${t.guardianship} own where own.guardian_id = ${viewerId} and own.student_id = ${studentId}
  ))`;

/**
 * SQL: may this staff member know of the project with this ID (issue 843)? One for only the people on
 * it is known to its owner, its helpers and the Principal; being able to change other people's
 * projects isn't enough. Every way to a project asks this, and answers as if it weren't there.
 */
export const knowsProject = (
  viewer: Pick<Person, "id" | "roles" | "access">,
  projectId: SQLWrapper,
) =>
  sql`(${policy.hasFullAccess(viewer)}::boolean or not exists (
    select 1 from ${t.project} closed
    where closed.id = ${projectId} and closed.visibility = 'people' and closed.owner_id <> ${viewer.id}
      and not closed.helper_ids @> ${JSON.stringify([viewer.id])}::jsonb
  ))`;

/**
 * SQL: may this person know of this `calendarEvent`, if it is a project's due date? The date of a
 * deleted project is nobody's: what said who may know of it is gone.
 */
export const knowsProjectDate = (viewer: Pick<Person, "id" | "roles" | "access">) => {
  const projectId = sql`regexp_replace(${t.calendarEvent.id}, '^due-', '')`;
  return or(
    ne(t.calendarEvent.kind, "project"),
    and(
      sql`exists (select 1 from ${t.project} dated where dated.id = ${projectId})`,
      knowsProject(viewer, projectId),
    ),
  );
};

/** A row the database must have: one just written or read by key, or one a foreign key guarantees. None is a server bug. */
export function mustExist<T>(row: T | undefined): T {
  if (row === undefined) throw new ORPCError("INTERNAL_SERVER_ERROR");
  return row;
}

const teachesToday = async (v: Viewing, sectionId: SectionId) =>
  (await factsOf(v)).teaches.has(sectionId);

/**
 * May this person download this stored file? Only when a record links it: an assignment's file for
 * people who may read the class's work, its students enrolled today and their guardians who see
 * grades; a unit's file for people who may read that unit; a submission's file for people who may
 * see that student's work in that class.
 */
async function canReadFile(v: Viewing, key: string) {
  const { db, viewer: viewing, today } = v;
  if (policy.hasNoRole(viewing)) return false;
  const linked = sql`@> ${JSON.stringify([{ key }])}::jsonb`;
  const items = await db
    .select({ sectionId: t.lineItem.sectionId })
    .from(t.lineItem)
    .where(sql`${t.lineItem.attachments} ${linked}`);
  const sectionIds = [...new Set(items.map((i) => i.sectionId))];
  if (sectionIds.length > 0) {
    if (sectionIds.some((id) => holds(viewing, "viewWork", id))) return true;
    const f = await factsOf(v);
    if (sectionIds.some((id) => f.teaches.has(id))) return true;
    const family = [
      ...(hasRole(viewing, "student") ? [viewing.id] : []),
      ...(hasRole(viewing, "parent")
        ? f.children.filter((c) => c.seesGrades).map((c) => c.studentId)
        : []),
    ];
    if (family.length > 0) {
      const enrolled = await db
        .select({ id: t.sectionMember.personId })
        .from(t.sectionMember)
        .where(
          and(
            inArray(t.sectionMember.sectionId, sectionIds),
            eq(t.sectionMember.kind, "student"),
            inArray(t.sectionMember.personId, family),
            // A child who left keeps the files of their record (issue 947).
            inForceOn(t.sectionMember.startsOn, t.sectionMember.endsOn, today),
          ),
        )
        .limit(1);
      if (enrolled.length > 0) return true;
    }
  }
  // A unit's file: for whoever reads that unit (hidden ones staff only).
  const units = await db
    .select({ sectionId: t.unit.sectionId, hidden: t.unit.hidden })
    .from(t.unit)
    .where(sql`${t.unit.items} @> ${JSON.stringify([{ attachment: { key } }])}::jsonb`);
  for (const u of units) {
    // oxlint-disable-next-line no-await-in-loop -- stops at the first unit that lets them read it
    const reader = await can.readClass(v, u.sectionId).catch((e: unknown) => {
      if (e instanceof ORPCError) return undefined;
      throw e;
    });
    if (reader && (reader.staff || !u.hidden)) return true;
  }
  const subs = await db
    .select({ studentId: t.submission.studentId, sectionId: t.lineItem.sectionId })
    .from(t.submission)
    .innerJoin(t.lineItem, eq(t.lineItem.id, t.submission.lineItemId))
    .where(sql`${t.submission.attachments} ${linked}`);
  for (const s of subs)
    // oxlint-disable-next-line no-await-in-loop -- stops at the first submission that lets them read it
    if ((await workView(v, s.studentId))?.sectionIds.includes(s.sectionId)) return true;
  return false;
}

/**
 * Every stored-file key a record links: the same records canReadFile looks in. A table that starts
 * linking files must be added here, or prune-files deletes its files.
 */
export async function linkedFileKeys(db: SchoolDb) {
  const rows = [
    ...(await db.select({ attachments: t.lineItem.attachments }).from(t.lineItem)),
    ...(await db.select({ attachments: t.submission.attachments }).from(t.submission)),
  ];
  const unitFiles = (await db.select({ items: t.unit.items }).from(t.unit)).flatMap((u) =>
    u.items.flatMap((i) =>
      i.kind === "attachment" && i.attachment.kind === "file" ? [i.attachment.key] : [],
    ),
  );
  // A held or redacted original still belongs to the record. Scheduled sends keep uploads alive too.
  const hubFiles = await db
    .select({ key: t.hubUpload.key })
    .from(t.hubUpload)
    .where(sql`${t.hubUpload.messageId} is not null`);
  const scheduled = await db
    .select({ send: t.hubScheduled.send })
    .from(t.hubScheduled)
    .where(sql`${t.hubScheduled.send} is not null`);
  return new Set([
    ...hubFiles.map((file) => file.key),
    ...scheduled.flatMap((row) => row.send?.files.map((file) => file.key) ?? []),
    ...rows.flatMap((r) => r.attachments.flatMap((a) => (a.kind === "file" ? [a.key] : []))),
    ...unitFiles,
  ]);
}

export type Reach = policy.Reach<PersonRow>;

/** Has the admin role: holds a staff role, or did. Giving someone their first staff role adds it. */
export const isStudent = (person: Pick<Person, "roles">) => hasRole(person, "student");
/** A parent who is also staff keeps staff news whatever their children do. */
export const keepsStaffNews = (p: Pick<Person, "roles">) =>
  hasRole(p, "teacher") || hasRole(p, "admin");
export const isStaffAdmin = (person: Pick<Person, "roles">) => hasRole(person, "admin");

/** The students a person acts for: a parent their children, a student themself, staff none. */
export const studentsOf = async (db: SchoolDb, person: PersonRow) =>
  hasRole(person, "parent")
    ? await childrenOf(db, person.id)
    : hasRole(person, "student")
      ? [person]
      : [];

/** The viewer and their children who left the school: they bring no more news (issue 925). */
export async function goneFrom(v: Viewing) {
  const { children } = await factsOf(v);
  const gone = new Set(children.flatMap((c) => (c.left ? [c.studentId] : [])));
  if (!isAtSchool(v.viewer, v.today)) gone.add(v.viewer.id);
  return gone;
}

/** Every student, or one grade's: who a school or grade notice reaches. */
export async function gradeStudents(db: SchoolDb, gradeLevel?: number) {
  const rows = await db
    .select({ id: t.person.id, roles: t.person.roles, gradeLevel: t.person.gradeLevel })
    .from(t.person);
  return rows
    .filter(
      (p) => hasRole(p, "student") && (gradeLevel === undefined || p.gradeLevel === gradeLevel),
    )
    .map((p) => p.id);
}

/** Whose work a request means when it names no student: a student's own; other viewers must name one. */
export const ownStudentId = (viewing: PersonRow) =>
  hasRole(viewing, "student") ? viewing.id : undefined;

/** The person with this ID, or none. */
export const personRow = batched(async (db: SchoolDb, ids: PersonId[]) =>
  byId(await db.select().from(t.person).where(inArray(t.person.id, ids)), (p) => p.id),
);

export async function reachOf(v: Viewing, studentId?: PersonId) {
  const { db, viewer: person, today } = v;
  if (studentId) await can.seeStudent(v, studentId);
  const all = studentId ? await personRow(db, studentId) : await studentsOf(db, person);
  // News comes only through students still at the school; with none left, a family gets no
  // school-wide news either (issue 925). Staff keep theirs whatever happens to their children.
  const students = all.filter((s) => isAtSchool(s, today));
  // School-wide news is the family's: one child's page doesn't decide it for their siblings.
  const family = isStaff(person) ? [] : studentId ? await studentsOf(db, person) : all;
  const familyGone =
    !isStaff(person) &&
    (!isAtSchool(person, today) ||
      (family.length > 0 && !family.some((s) => isAtSchool(s, today))));
  const classes = (
    await Promise.all(students.map((s) => memberships(db, s.id, undefined, today)))
  ).flat();
  const reach = policy.reachOf(
    await factsOf(v),
    students,
    classes.map((m) => m.id),
    Boolean(studentId),
  );
  return familyGone ? { ...reach, familyGone } : reach;
}

/**
 * Calendar events a person sees (docs/privacy.md): their own personal events, but not when asking
 * about a child; project due dates, staff only (#31); the office school and grade events, not every
 * class test; teachers may opt into section events across grades.
 */
/** Who changes, deletes and brings back a stored event: its owner, or for a shared one, the office. */
export const mayChangeEvent = (
  viewer: Viewer,
  e: { id: string; kind: string; ownerId: PersonId | null; workKind?: string | null },
) => (e.ownerId ? e.ownerId === viewer.id : isSchoolEvent(e) && holds(viewer, "manageCalendar"));

/** A teacher may see every class's calendar, to plan around it (issue 819: one event, too). */
export const seesEveryClass = (viewer: Viewer) => hasRole(viewer, "teacher");

export function seesEvent(
  person: Viewer,
  e: {
    id: string;
    ownerId: PersonId | null;
    workKind?: string | null;
    kind: string;
    audience: Audience;
  },
  reach: Reach,
  studentId?: PersonId,
  includeOtherSections = false,
  otherSectionIds?: readonly SectionId[],
) {
  if (e.ownerId !== null) return e.ownerId === person.id && !studentId;
  if (e.kind === "project")
    return (hasRole(person, "teacher") || hasRole(person, "admin")) && !studentId;
  return (
    // Whoever manages shared events sees every one, so they can change a class's (issue 360).
    (isSchoolEvent(e) && holds(person, "manageCalendar") && !studentId) ||
    (includeOtherSections &&
      hasRole(person, "teacher") &&
      !studentId &&
      e.audience.scope === "section" &&
      (otherSectionIds === undefined ||
        (otherSectionIds.length > 0 && otherSectionIds.includes(e.audience.sectionId)))) ||
    (reach.everything && e.audience.scope !== "section") ||
    audienceIncludes(e.audience, reach)
  );
}

export const isStaff = (person: Pick<PersonRow, "roles">) =>
  hasRole(person, "teacher") || hasRole(person, "admin");

const GROUP_STAFF_ROLES = ["teacher", "admin"] as const;
/** The roles that give someone a place in a group by role alone (groupPlace), for SQL filters. */
export const GROUP_ROLES = ["student", ...GROUP_STAFF_ROLES] as const;

/**
 * Where someone can be in a group that isn't a class (issue 483): students as its members; staff, by
 * role or in a staff group filled by hand (`namedInGroups`), to own and run it.
 */
export const groupPlace = (
  person: Pick<Person, "id" | "roles">,
  inStaffGroups: ReadonlySet<PersonId>,
): "student" | "staff" | undefined =>
  hasRole(person, "student")
    ? "student"
    : GROUP_STAFF_ROLES.some((r) => hasRole(person, r)) || inStaffGroups.has(person.id)
      ? "staff"
      : undefined;

/**
 * Those of these people who are still staff and have not left the school. A group that isn't a class
 * keeps naming who ran it, but a former teacher or staff member runs it no more.
 */
export async function stillStaff(db: Pick<SchoolDb, "select">, ids: PersonId[]) {
  if (!ids.length) return [];
  const [people, groups] = await Promise.all([
    db
      .select({ id: t.person.id, roles: t.person.roles })
      .from(t.person)
      .where(and(inArray(t.person.id, ids), eq(t.person.disabled, false))),
    staffGroupRows(db),
  ]);
  const named = new Set(namedInGroups(groups));
  return people.filter((p) => groupPlace(p, named) === "staff").map((p) => p.id);
}

/** Resolve family access once for both the class reader and search. Siblings can
 * share a class. Prefer the viewer, then a child whose work the guardian may read. */
export async function familySections(v: Viewing, sectionId?: SectionId) {
  const { viewer, db, today } = v;
  const children = (await factsOf(v)).children.filter((c) => !c.left);
  const self = hasRole(viewer, "student") && isAtSchool(viewer, today);
  if (!self && !children.length) return new Map<SectionId, PersonId>();
  const family = [...(self ? [viewer.id] : []), ...children.map((c) => c.studentId)];
  const member = t.sectionMember;
  const rows = await db
    .select({ section: member.sectionId, id: member.personId })
    .from(member)
    .where(
      and(
        sectionId ? eq(member.sectionId, sectionId) : undefined,
        inArray(member.personId, family),
        eq(member.kind, "student"),
        memberOn(today),
      ),
    )
    .orderBy(member.personId);
  const readers = new Map<SectionId, PersonId>();
  for (const { section, id } of rows) {
    const reader = readers.get(section);
    if (reader === viewer.id) continue;
    if (!reader || id === viewer.id || children.some((c) => c.studentId === id && c.seesGrades))
      readers.set(section, id);
  }
  return readers;
}

/** Class discussion access, shared by the list, the reader and search. */
export async function discussionAccess(v: Viewing) {
  const { viewer, db, today } = v;
  const { teaches } = await factsOf(v);
  const classes =
    hasRole(viewer, "student") && isAtSchool(viewer, today)
      ? new Set(await sectionIdsOf(db, viewer.id, "student", today))
      : undefined;
  return (sectionId: SectionId) => {
    if (classes?.has(sectionId)) return { student: true };
    if (holds(viewer, "viewWork", sectionId) || teaches.has(sectionId)) return { student: false };
    return undefined;
  };
}
/**
 * Held to the end of a transaction by everything staff do to grades, and alone by a change to who may correct
 * closed ones: the school's choice (gradebook.ts) or anyone's roles (staff-roles.ts). So a save that waited
 * for such a change reads what it left (issue 893). Always the first lock taken, but for a quiz taker's own
 * and the import's. Students handing in don't take it: they correct nothing, and a class of them must
 * not hold up the change.
 */
const lockName = sql`893, 1`;
export const closedAccessLock = sql`pg_advisory_xact_lock_shared(${lockName})`;
export const lockClosedAccess = (tx: SchoolDb) => tx.execute(sql`select ${closedAccessLock}`);
export const lockClosedAccessToChange = (tx: SchoolDb) =>
  tx.execute(sql`select pg_advisory_xact_lock(${lockName})`);

/** The viewer with the roles they have now, read again in `tx`: the request's may be older than its locks. */
export async function viewingNow(tx: SchoolDb, { viewer, today }: Viewing): Promise<Viewing> {
  const [row] = await tx.select().from(t.person).where(eq(t.person.id, viewer.id));
  const [now] = await withAccess(tx, [mustExist(row)], { today });
  return { db: tx, viewer: mustExist(now), today };
}

export const can = {
  /** A student's classes: the student, their guardians, their teachers, Principal and Office. Billing can't (issue 26). */
  seeStudent: async (v: Viewing, studentId: PersonId) => allow(await canSeeStudent(v, studentId)),
  /** A class's pages (palette search, issue 476): taught or covered today, or a role that shows its students. */
  openClass: (f: ViewerFacts, sectionId: SectionId) =>
    holds(f.person, "viewStudents", sectionId) ||
    (hasRole(f.person, "teacher") && (f.teaches.has(sectionId) || f.covers.has(sectionId))),
  /**
   * The students a class's record names (docs/privacy.md, issue 875). The whole list is for whoever
   * opens the class and the students in it. A parent, or a teacher of one of its students in another
   * class, gets only the students they may see: their own children and the one they asked about.
   */
  classList: (
    f: ViewerFacts,
    section: { id: SectionId; studentIds: PersonId[] },
    asked?: PersonId,
  ) =>
    can.openClass(f, section.id) ||
    (hasRole(f.person, "student") && section.studentIds.includes(f.person.id))
      ? section.studentIds
      : section.studentIds.filter((id) => id === asked || policy.isOwnChild(f, id)),
  /**
   * Where palette search opens a student (issue 476), or undefined when the viewer may not see them:
   * a student's own Home, a parent's child's home, or a class of theirs the viewer may open.
   */
  studentPage: (f: ViewerFacts, studentId: PersonId, enrolledToday: readonly SectionId[]) => {
    if (!policy.canSeeStudent(f, studentId, enrolledToday)) return undefined;
    if (hasRole(f.person, "student") && studentId === f.person.id) return "/";
    if (policy.isOwnChild(f, studentId)) return `/?student=${encodeURIComponent(studentId)}`;
    const section = enrolledToday.find((id) => can.openClass(f, id));
    return section && `/classes/${encodeURIComponent(section)}/people`;
  },
  /** A class register: its teachers, a substitute covering it today, Principal and Office. */
  readRoster: async ({ db, viewer: viewing }: Viewing, sectionId: SectionId, today: string) =>
    allow(
      (await sectionIdsOf(db, viewing.id, "teacher", today)).includes(sectionId) ||
        (await coveredSectionIds(db, viewing.id, today)).includes(sectionId) ||
        holds(viewing, "viewStudents", sectionId),
    ),
  /** Taking a class's attendance: its teachers, a substitute covering it that day, and roles that allow it. */
  takeRegister: async ({ db, viewer: viewing }: Viewing, sectionId: SectionId, day: string) =>
    allow(
      (await sectionIdsOf(db, viewing.id, "teacher", day)).includes(sectionId) ||
        (await coveredSectionIds(db, viewing.id, day)).includes(sectionId) ||
        holds(viewing, "takeAttendance", sectionId),
    ),
  /** A student's grades and work, and which classes' and whether held scores show (see workView). */
  studentWork: async (v: Viewing, studentId: PersonId) => {
    const view = await workView(v, studentId);
    if (!view) throw new ORPCError("FORBIDDEN");
    return view;
  },
  /** What work a class has, with counts and no student's work: its teachers and roles that allow it. */
  readAssignments: async (v: Viewing, sectionId: SectionId) =>
    allow(holds(v.viewer, "viewAssignments", sectionId) || (await teachesToday(v, sectionId))),
  /** A class's work and results: its teachers, Principal and Office. Cover teachers don't (issue 121). */
  readWork: async (v: Viewing, sectionId: SectionId) =>
    allow(holds(v.viewer, "viewWork", sectionId) || (await teachesToday(v, sectionId))),
  /**
   * A class's units and syllabus (issues 193, 202): a student enrolled today and their parents read
   * them as family; otherwise staff who may read its assignments.
   */
  readClass: async (v: Viewing, sectionId: SectionId) => {
    const student = (await familySections(v, sectionId)).get(sectionId);
    // A student reads their own due dates; a parent the class's.
    if (student) return { staff: false, studentId: student === v.viewer.id ? student : undefined };
    await can.readAssignments(v, sectionId);
    return { staff: true, studentId: undefined };
  },
  /**
   * A class's discussions (issue 196): students enrolled today join them; its teachers, Principal
   * and Office read them, and those who grade its work reply. Parents and cover teachers don't.
   */
  discuss: async (v: Viewing, sectionId: SectionId) => {
    const access = (await discussionAccess(v))(sectionId);
    if (!access) throw new ORPCError("FORBIDDEN");
    return access;
  },
  /** Setting and grading a class's work: its teachers and the Principal; the office only reads. */
  gradeWork: async (v: Viewing, sectionId: SectionId, studentId?: PersonId) => {
    allow(await can.editsWork(v, sectionId));
    if (studentId) allow(!(await isOwnChild(v, studentId)));
  },
  /** Whether `gradeWork` would let this person change the class's work at all. */
  editsWork: async (v: Viewing, sectionId: SectionId): Promise<boolean> =>
    holds(v.viewer, "changeGrades", sectionId) || (await teachesToday(v, sectionId)),
  /**
   * Adding, renaming, weighting or removing a class's categories (issue 861): whoever `gradeWork`
   * allows, except that a school can keep it from teachers.
   */
  mayChangeCategories: async (v: Viewing, sectionId: SectionId) =>
    holds(v.viewer, "changeGrades", sectionId) ||
    ((await schoolRow(v.db)).teachersChangeCategories && (await teachesToday(v, sectionId))),
  /**
   * In which classes this person may change grades once their grading period has closed (issue 893):
   * no one's, those a role lets them correct, or also those they teach, as the school chose. The one
   * rule for every way a grade can change; gradebook.ts refuses the rest.
   */
  mayChangeClosedGrades: async (v: Viewing) => {
    const { scores } = (await schoolRow(v.db)).closedGrades;
    const { teaches } = await factsOf(v);
    return (sectionId: SectionId) =>
      scores !== "noOne" &&
      (holds(v.viewer, "changeClosedGrades", sectionId) ||
        (scores === "teachers" && teaches.has(sectionId)));
  },
  /** Showing section events from other grades in the teacher's calendar. */
  seeOtherCalendarSections: (viewing: PersonRow) => allow(hasRole(viewing, "teacher")),
  /** Handing in work online: students from grade 6 enrolled in the class today (issue 128). */
  handIn: async ({ db, viewer: viewing, today }: Viewing, sectionId: SectionId) =>
    allow(
      hasRole(viewing, "student") &&
        handsInOnline(viewing) &&
        (await sectionIdsOf(db, viewing.id, "student", today)).includes(sectionId),
    ),
  /** Downloading a stored file: only through a record that links it (see canReadFile). */
  readFile: canReadFile,
  /** Uploading a file: staff for their classes' work, students to hand in. Parents only read. */
  uploadFile: (person: PersonRow) =>
    hasRole(person, "teacher") || hasRole(person, "admin") || hasRole(person, "student"),
  /** Every class in the school: Principal and Office. Billing sees no class lists. */
  seeAllSections: (viewing: Viewer) => holds(viewing, "viewStudents"),
  /** Starting conversations with a class's families: its teachers, and roles that allow it. Others only reply. */
  messageClass: (viewing: Viewer, section: { id: SectionId; teacherIds: PersonId[] }) =>
    holds(viewing, "startConversations", section.id) ||
    (hasRole(viewing, "teacher") && section.teacherIds.includes(viewing.id)),
  /** Opening a thread they are not in, with a recorded reason: Principal and Office (docs/privacy.md). */
  overseeThreads: (viewing: Viewer) => allow(holds(viewing, "overseeMessages")),
  /** Shared calendar events: Principal and Office by default; a school gives it to any role (issue 360). */
  manageCalendar: (viewing: Viewer) => allow(holds(viewing, "manageCalendar")),
  /** Calendar feed switches are the principal's alone (#36). */
  setFeeds: (viewing: Viewer) => allow(holds(viewing, "manageCalendarFeeds")),
  /** Staff never mark or correct their own child's record (issue 119). */
  markStudent: async (v: Viewing, studentId: PersonId) => allow(!(await isOwnChild(v, studentId))),
  /**
   * Saying why a child is away (issue 769): a guardian whose own child it is, still at the school.
   * Never a student or staff, whatever roles they also hold.
   */
  giveAbsenceReason: async (v: Viewing, studentId: PersonId) => {
    const f = await factsOf(v);
    allow(
      policy.isOwnChild(f, studentId) &&
        !f.children.some((c) => c.studentId === studentId && c.left),
    );
  },
  /** The school's daily register: absences, corrections and export. Principal and Office. */
  keepRegister: (viewing: Viewer) => allow(holds(viewing, "keepRegister")),
  /** Granting substitute cover: Principal and Office. */
  grantCover: (actor: Viewer) => allow(holds(actor, "grantCover")),
  /** Adding students and families from a file: Principal and Office (issue 22). */
  importPeople: (actor: Viewer) => allow(holds(actor, "managePeople")),
  /** The Students list and each student's page (issue 946): those who manage people. */
  manageStudents: (viewing: Viewer) => allow(holds(viewing, "managePeople")),
  /**
   * "No school contact" for a guardian and a student (issue 789): whoever the school gives it to, but
   * never about their own child. `knowsNoContact` is the same rule in SQL.
   */
  maySetNoContact: async (v: Viewing, studentId: PersonId) =>
    holds(v.viewer, "setNoContact") &&
    !(await factsOf(v)).children.some((c) => c.studentId === studentId),
  setNoContact: async (v: Viewing, studentId: PersonId) =>
    allow(await can.maySetNoContact(v, studentId)),
  /** Whether an import may create people, not just match them: Principal and Office (issue 284). */
  createPeople: (actor: Viewer) => policy.mayCreatePeople(actor),
  /**
   * Office imports everything but grades; the principal imports grades; a teacher imports their own
   * Classroom class only into a section they teach (owner, 2026-12-10).
   */
  importRecords: async (v: Viewing, kind: RecordKind | "classroom", sectionId?: SectionId) =>
    allow(
      kind === "classroom"
        ? holds(v.viewer, "importGrades") ||
            (hasRole(v.viewer, "teacher") && !!sectionId && (await teachesToday(v, sectionId)))
        : kind === "grades"
          ? holds(v.viewer, "importGrades")
          : holds(v.viewer, "managePeople"),
    ),
  /** Listing their Classroom classes: the principal, or a teacher with a class here today. */
  browseClassroom: async (v: Viewing) =>
    allow(holds(v.viewer, "importGrades") || (await factsOf(v)).teaches.size > 0),
  /** Staff permissions and their audit log: Principal only. */
  readPermissions: (actor: Viewer) => allow(holds(actor, "manageRoles")),
  /** Bulk exports that send records outside the school: Principal only (docs/privacy.md). */
  exportRecords: (actor: Viewer) => allow(holds(actor, "exportRecords")),
  readFeedback: (actor: Viewer) => allow(holds(actor, "readFeedback")),
  /** Sending surveys and reading their counts (issue 484); anyone asked answers their own. */
  runSurveys: (actor: Viewer) => allow(holds(actor, "runSurveys")),
  runsSurveys: (actor: Viewer) => holds(actor, "runSurveys"),
  /** Lunch menus, who may order, and the order lists: Principal and Office (issue 487). */
  manageLunch: (actor: Viewer) => allow(holds(actor, "manageLunch")),
  /** Staff order their own lunch, parents their children's, when the school lets them (issue 487). */
  orderLunchForSelf: (person: PersonRow) => isStaff(person),
  orderLunchForChildren: (person: PersonRow) => hasRole(person, "parent"),
  /** Conferences (issue 205): teachers offer times and parents book them. */
  useConferences: (person: Viewer) => hasRole(person, "teacher") || hasRole(person, "parent"),
  /**
   * May add to the memo (issue 857): checkers, those the school gave the ability, and all staff where
   * it says so and checks every part, so nobody unchosen ever reaches readers unchecked.
   */
  contributeToMemo: (person: Viewer, s: { allStaff: boolean; check: boolean }) =>
    holds(person, "reviewMemo") ||
    holds(person, "contributeToMemo") ||
    (s.allStaff && s.check && isStaff(person)),
  /** Which of the memo's "parents only" and "students only" parts are theirs (issue 856). */
  memoReaderGroups: (person: Viewer): ("parents" | "students")[] => [
    ...(hasRole(person, "parent") ? (["parents"] as const) : []),
    ...(hasRole(person, "student") ? (["students"] as const) : []),
  ],
  /** The school's survey rules (issue 516): full access only, not a role manager, nor whoever runs surveys. */
  setSurveyRules: (actor: Viewer) => allow(policy.hasFullAccess(actor)),
  /** Granting admin permission sets: Principal only (#26). */
  setPermissions: (actor: Viewer) => allow(holds(actor, "manageRoles")),
  /** A class naming them is theirs only while they hold the teacher role (issue 1089). */
  teach: (person: Pick<Person, "roles">) => hasRole(person, "teacher"),
  /** Substitute cover goes only to teachers, so only teachers have covered classes. */
  cover: (person: PersonRow) => hasRole(person, "teacher"),
  /** Conference slots are a teacher's own times (issue 205). */
  offerConferences: (person: PersonRow) => allow(hasRole(person, "teacher")),
  /** Projects are staff work: parents and students never reach them (#31). */
  /** The classes a person's limited staff roles cover; a whole-school role is not listed here. */
  limitedSections: (person: Viewer) =>
    hasRole(person, "admin") ? person.access.flatMap((a) => a.sectionIds ?? []) : [],
  /** Who may have classes to write about at all; messageClass decides each class. */
  writeFirst: (person: PersonRow) => isStaff(person),
  workOnProjects: (person: PersonRow) => allow(isStaff(person)),
  /** Who can own a project: staff. */
  ownProjects: (person: PersonRow) => isStaff(person),
  /** Editing or moving a project: its owner, its helpers and the Principal. */
  editProject: (person: Viewer, project: { ownerId: string; helperIds: string[] }) =>
    allow(
      project.ownerId === person.id ||
        project.helperIds.includes(person.id) ||
        holds(person, "manageProjects"),
    ),
  /** Deleting a project: its owner and the Principal. */
  deleteProject: (person: Viewer, project: { ownerId: string }) =>
    allow(project.ownerId === person.id || holds(person, "manageProjects")),
  /** Staff links on the home page are for staff; families and students never see them (issue 486). */
  seeStaffLinks: (person: PersonRow) => allow(isStaff(person)),
  /** Adding and removing staff links: Principal and Office, or whoever the school gives it to. */
  shareLinks: (person: Viewer) => allow(holds(person, "shareLinks")),
  /** Groups that aren't classes and their kinds (issue 483): whoever the school gives manageGroups. */
  manageGroups: (person: Viewer) => allow(policy.mayManageGroups(person)),
  /**
   * A group's register (issue 511): only the staff who run the group, not those who manage groups;
   * and, for the students left to the office (`leftToOffice`), whoever keeps the register (issue 815).
   */
  takeGroupRegister: (f: ViewerFacts, group: policy.StudentGroup, left: readonly PersonId[]) =>
    allow(policy.runsGroup(f, group) || (left.length > 0 && holds(f.person, "keepRegister"))),
  /** Emergency texts to every family (#23): Principal only, as the contract says. */
  sendAlerts: (person: Viewer) => allow(holds(person, "sendAlerts")),
  /** The drills and training log (issue 485): whoever the school gives `recordDrills`. */
  recordDrills: (person: Viewer) => allow(holds(person, "recordDrills")),
  /**
   * An alert sent while the school kept alerts from staff (issue 734): families, and the staff who
   * may read every notice.
   */
  seeFamilyAlerts: (person: Viewer) =>
    hasRole(person, "parent") || hasRole(person, "student") || holds(person, "readNotices"),
  /** The School settings page (issue 672): the Principal, and whoever the school gives `changeSchoolSettings`. */
  changeSchoolSettings: (person: Viewer) => allow(holds(person, "changeSchoolSettings")),
  /** Curriculum standard sets (issue 606): the Principal, and whoever the school gives `manageStandards`. */
  manageStandards: (person: Viewer) => allow(holds(person, "manageStandards")),
  /** Staff mark themselves present at drills and add their follow-up action (issue 541). */
  attendDrills: (person: PersonRow) => allow(isStaff(person)),
  /** Webhooks send the school's events to outside systems (#34): Principal only. */
  manageWebhooks: (person: Viewer) => allow(holds(person, "manageWebhooks")),
  /** The audit log: the Principal reads all of it, other staff their own actions, families none. */
  readAudit: (viewing: Pick<Person, "roles" | "access">) =>
    holds(viewing, "readAudit")
      ? ("all" as const)
      : hasRole(viewing, "admin") || hasRole(viewing, "teacher")
        ? ("own" as const)
        : ("none" as const),
};

// The contract's optional fields are absent, never null.
export const present = (row: object) =>
  Object.fromEntries(Object.entries(row).filter(([, v]) => v !== null));

/** The school's wall-clock time, written like the contract's times ("2026-12-09T08:30:00"). */
export async function schoolNow(db: SchoolDb) {
  const [school] = await db.select({ timeZone: t.school.timeZone }).from(t.school);
  if (!school) throw new ORPCError("INTERNAL_SERVER_ERROR", { message: "School not seeded." });
  return new Intl.DateTimeFormat("sv-SE", {
    timeZone: school.timeZone,
    dateStyle: "short",
    timeStyle: "medium",
  })
    .format(new Date())
    .replace(" ", "T");
}

export async function sectionOf(db: SchoolDb, id: SectionId) {
  const [row] = await db.select().from(t.section).where(eq(t.section.id, id));
  if (!row) throw new ORPCError("NOT_FOUND");
  const members = await db.select().from(t.sectionMember).where(eq(t.sectionMember.sectionId, id));
  const of = (kind: "teacher" | "student") =>
    members.filter((m) => m.kind === kind).map((m) => m.personId);
  return { ...row, teacherIds: of("teacher"), studentIds: of("student") };
}

export const isStudentOf = async (db: SchoolDb, sectionId: SectionId, studentId: PersonId) =>
  (
    await db
      .select({ id: t.sectionMember.personId })
      .from(t.sectionMember)
      .where(
        and(
          eq(t.sectionMember.sectionId, sectionId),
          eq(t.sectionMember.personId, studentId),
          eq(t.sectionMember.kind, "student"),
        ),
      )
  ).length > 0;
