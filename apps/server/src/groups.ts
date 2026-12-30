// Groups that aren't classes (issue 483): who sees which part of a group is groupFor's, in the
// contract; who may change them is access.ts's. Every change is logged with what it replaced.
import { ORPCError } from "@orpc/server";
import {
  type AnnouncementAudience,
  type CalendarEvent,
  canAnnounce,
  canSeeStudent,
  type ErrorData,
  type MemoAudience,
  GROUP_EVENT,
  type CallOff,
  groupFor,
  GroupPerson,
  holds,
  mayChangeStudents,
  mayManageGroups,
  meetsOn,
  nextMeeting,
  type PersonId,
  runsGroup,
  StudentGroup,
} from "@school-os/contract";
import {
  and,
  arrayContains,
  arrayOverlaps,
  asc,
  type Column,
  eq,
  gte,
  inArray,
  isNotNull,
  isNull,
  lte,
  or,
  sql,
  type SQL,
} from "drizzle-orm";
import {
  atSchool,
  authed,
  awayOn,
  memberOn,
  can,
  childrenAmong,
  factsOf,
  GROUP_ROLES,
  groupPlace,
  mustExist,
  namedInGroups,
  present,
  type SignedIn,
  type Viewing,
  goneFrom,
  stillAtSchool,
  stillStaff,
} from "./access.ts";
import * as audit from "./audit.ts";
import { addDays, noSchoolDays, now, schoolNow } from "./clock.ts";
import { shared } from "./db/share.ts";
import { schoolSchema as t, type SchoolConnection, type SchoolDb } from "./db/index.ts";
import { contentsVersion, refuseStaleList } from "./versions.ts";
import { noticeText } from "./notice-text.ts";
import { guardianLinks, type Notifications } from "./notifications.ts";

const os = authed;
const g = t.studentGroup;

// present drops nulls, and a group with no schedule keeps its null.
export const toGroup = (row: typeof g.$inferSelect) =>
  StudentGroup.parse({ ...present(row), schedule: row.schedule });
export const refuse = (reason: ErrorData["reason"], message: string) =>
  new ORPCError("BAD_REQUEST", { message, data: { reason } satisfies ErrorData });

const each = (list: readonly (string | number)[]) =>
  [...new Set(list)].map(String).toSorted((a, b) => a.localeCompare(b));

/**
 * What the group's editor saves is its version (issue 983): not the attendance switch, saved apart.
 * The students are a second part, after the dot: the editor leaves them out (they change with
 * changeStudents), and they are compared only for a save that sends them. `away` are the students
 * who left the school, whom no list shows and no save drops.
 */
const versionOfGroup = (
  group: Pick<StudentGroup, "name" | "kindId" | "ownerId" | "staffIds" | "schedule"> & {
    studentIds?: readonly PersonId[] | undefined;
  },
  away: ReadonlySet<PersonId> = new Set(),
) =>
  `${contentsVersion([
    group.name,
    group.kindId,
    group.ownerId,
    each(group.staffIds),
    group.schedule && { ...group.schedule, days: each(group.schedule.days) },
  ])}.${contentsVersion(each((group.studentIds ?? []).filter((id) => !away.has(id))))}`;

/**
 * The school's group settings. `lock` holds them until the change that reads them commits: "share"
 * to rely on them, "no key update" to change them (rows that name the school don't wait for that).
 * Lock them before any group's row.
 */
export async function settingsOf(db: SchoolDb, schoolId: string, lock?: "share" | "no key update") {
  const read = db
    .select({
      kinds: t.school.groupKinds,
      attendance: t.school.groupAttendance,
      runnersChange: t.school.groupRunnersChange,
    })
    .from(t.school)
    .where(eq(t.school.id, schoolId));
  const [school] = await (lock ? read.for(lock) : read);
  return mustExist(school);
}
const kindsOf = async (db: SchoolDb, schoolId: string) => (await settingsOf(db, schoolId)).kinds;

/** Each student's classes today, for canSeeStudent. */
export async function classesToday(db: SchoolDb, studentIds: PersonId[], today: string) {
  const rows = studentIds.length
    ? await db
        .select({ personId: t.sectionMember.personId, sectionId: t.sectionMember.sectionId })
        .from(t.sectionMember)
        .where(
          and(
            eq(t.sectionMember.kind, "student"),
            inArray(t.sectionMember.personId, studentIds),
            memberOn(today),
          ),
        )
    : [];
  const map = new Map<PersonId, (typeof rows)[number]["sectionId"][]>();
  for (const r of rows) map.set(r.personId, [...(map.get(r.personId) ?? []), r.sectionId]);
  return map;
}

/** Each group's meetings from `from` on that are called off and not put back, soonest first. */
export async function callOffs(db: Pick<SchoolDb, "select">, from: string) {
  const o = t.groupCallOff;
  const rows = await db
    .select({ groupId: o.groupId, date: o.date, reason: o.reason, changeId: o.changeId })
    .from(o)
    .where(and(isNull(o.putBackAt), gte(o.date, from)))
    .orderBy(asc(o.date));
  const byGroup = new Map<string, CallOff[]>();
  for (const { groupId, date, reason, changeId } of rows)
    byGroup.set(groupId, [
      ...(byGroup.get(groupId) ?? []),
      { date, changeId, ...(reason !== null && { reason }) },
    ]);
  return byGroup;
}

/** The days a group doesn't meet: the school's no-school days, and its own called-off ones. */
export const daysOff = (closed: ReadonlySet<string>, off: CallOff[] = []) =>
  off.length ? new Set([...closed, ...off.map((c) => c.date)]) : closed;

/** Minutes after midnight as "HH:MM:SS"; the end of the day stays on the same date. */
const clock = (minutes: number) => {
  const m = Math.min(minutes, 1439);
  return `${String(Math.floor(m / 60)).padStart(2, "0")}:${String(m % 60).padStart(2, "0")}:00`;
};

const scheduledGroups = shared((db: SchoolDb) => db.select().from(g).where(isNotNull(g.schedule)));

/**
 * Each meeting from..to of the groups the viewer runs, is in, or has a child in, or with
 * `studentId` only that student's (issue 510). Members, their families and the group's staff all
 * already see the student, so a private kind's group needs no more checks (groupFor).
 */
export async function groupMeetings(
  v: Viewing,
  from: string,
  to: string,
  studentId?: PersonId,
): Promise<CalendarEvent[]> {
  const { db, viewer } = v;
  // A child who left brings no more meetings (issue 925).
  const facts = await factsOf(v);
  const kids = new Set(facts.children.map((c) => c.studentId));
  const gone = await goneFrom(v);
  const rows = (await scheduledGroups(db)).map(toGroup);
  const mine = rows.flatMap((group) => {
    const s = group.schedule;
    const members = group.studentIds.filter((id) => !gone.has(id));
    const childIds = members.filter((id) => kids.has(id));
    const shown = studentId
      ? members.includes(studentId)
      : runsGroup(facts, group) || members.includes(viewer.id) || childIds.length > 0;
    return s && shown ? [{ group, s, childIds }] : [];
  });
  // Read the holidays only for someone with a group to show: most calendars have none.
  if (!mine.length) return [];
  const closed = await noSchoolDays(db, from, to);
  const off = await callOffs(db, from);
  return mine.flatMap(({ group, s, childIds }) => {
    const runsStaff = runsGroup(facts, group);
    const only = studentId ? [studentId] : runsStaff ? undefined : childIds;
    const title = s.room ? `${group.name} (${s.room})` : group.name;
    const events: CalendarEvent[] = [];
    for (let day = from; day <= to; day = addDays(day, 1))
      if (meetsOn(s, day, closed)) {
        const calledOff = off.get(group.id)?.find((c) => c.date === day);
        events.push({
          id: `${GROUP_EVENT}${group.id}-${day}`,
          schoolId: group.schoolId,
          title,
          ...(s.room && { place: s.room }),
          startsAt: `${day}T${clock(s.startsAt)}`,
          endsAt: `${day}T${clock(s.endsAt)}`,
          allDay: false,
          audience: { scope: "school" },
          kind: "meeting",
          ...(only?.length && { studentIds: only }),
          ...(calledOff && {
            calledOff: {
              group: group.name,
              ...(calledOff.reason !== undefined && { reason: calledOff.reason }),
            },
          }),
        });
      }
    return events;
  });
}

/** Does this person run any group, as its owner or one of its staff? */
export async function runsAnyGroup(db: Pick<SchoolDb, "select">, personId: PersonId) {
  const rows = await db
    .select({ id: g.id })
    .from(g)
    .where(or(eq(g.ownerId, personId), sql`${g.staffIds} ? ${personId}`))
    .limit(1);
  return rows.length > 0;
}

export async function visibleGroups(context: Viewing & { schoolId: string }, where?: SQL) {
  const { db, schoolId, today } = context;
  const facts = await factsOf(context);
  const { kinds, attendance, runnersChange } = await settingsOf(db, schoolId);
  const away = await awayOn(db, today);
  // A student who left the school is off every group's list; the row keeps them (issue 947).
  const rows = (await db.select().from(g).where(where).orderBy(asc(g.name))).map((row) => {
    const group = toGroup(row);
    return { ...group, studentIds: group.studentIds.filter((id) => !away.has(id)) };
  });
  const classes = await classesToday(db, [...new Set(rows.flatMap((r) => r.studentIds))], today);
  const seen = new Map<PersonId, boolean>();
  const sees = (id: PersonId) => {
    let ok = seen.get(id);
    if (ok === undefined) seen.set(id, (ok = canSeeStudent(facts, id, classes.get(id) ?? [])));
    return ok;
  };
  const visible = rows.flatMap((row) => {
    const shown = groupFor(
      facts,
      row,
      kinds.find((k) => k.id === row.kindId),
      sees,
    );
    return shown ? [shown] : [];
  });
  return { visible, kinds, attendance, runnersChange };
}

/**
 * The students in each of these groups whom only the office may mark (issue 815): everyone who runs
 * the group is their parent. Someone who has left the school can't mark, so they don't count.
 */
export async function leftToOffice(db: SchoolDb, of: StudentGroup[]) {
  const staff = await stillStaff(db, [...new Set(of.flatMap((x) => [x.ownerId, ...x.staffIds]))]);
  const links = await childrenAmong(
    db,
    staff,
    of.flatMap((x) => x.studentIds),
  );
  return new Map(
    of.map((x) => {
      const runners = staff.filter((id) => runsGroup({ staff: true, person: { id } }, x));
      const left = x.studentIds.filter(
        (id) =>
          runners.length > 0 &&
          runners.every((s) => links.some((l) => l.staffId === s && l.studentId === id)),
      );
      return [x.id, left] as const;
    }),
  );
}

/** The groups the viewer may see (those matching `where`), with what their pages show. */
async function listed(context: SignedIn, where?: SQL) {
  const { db, viewer, today } = context;
  const { visible, kinds, attendance, runnersChange } = await visibleGroups(context, where);
  const named = new Set(visible.flatMap((v) => [v.ownerId, ...v.staffIds, ...v.studentIds]));
  const manages = mayManageGroups(viewer);
  const away = await awayOn(db, context.today);
  const staffGroups = manages ? await db.select().from(t.staffGroup) : [];
  const inStaffGroups = new Set(namedInGroups(staffGroups));
  // Someone who manages groups picks from every student and staff member; anyone else gets names only for what they see.
  const columns = {
    id: t.person.id,
    givenName: t.person.givenName,
    familyName: t.person.familyName,
    arabicName: t.person.arabicName,
    roles: t.person.roles,
    gradeLevel: t.person.gradeLevel,
    title: t.person.title,
  };
  // Same people as groupPlace: students, teachers, admins and staff groups' members, plus anyone named.
  const people = manages
    ? await db
        .select(columns)
        .from(t.person)
        .where(
          or(
            arrayOverlaps(t.person.roles, [...GROUP_ROLES]),
            inArray(t.person.id, [...named, ...inStaffGroups]),
          ),
        )
    : named.size
      ? await db
          .select(columns)
          .from(t.person)
          .where(inArray(t.person.id, [...named]))
      : [];
  const left = holds(viewer, "keepRegister")
    ? await leftToOffice(
        db,
        visible.filter((v) => attendance && v.takesAttendance),
      )
    : new Map<string, PersonId[]>();
  const facts = await factsOf(context);
  const mine = new Set<PersonId>(facts.children.map((c) => c.studentId));
  const classes = await classesToday(db, [...new Set(visible.flatMap((v) => v.studentIds))], today);
  const wallNow = await schoolNow(db);
  // Every no-school day from today on, in one query however many groups there are.
  const closed = await noSchoolDays(db, today, addDays(today, 800));
  const off = await callOffs(db, today);
  return {
    today,
    ...(manages && { kindsVersion: contentsVersion(kinds) }),
    groups: visible.map((v) => ({
      ...v,
      // Only for those who may save over it.
      ...(manages && { version: versionOfGroup(v) }),
      next: nextMeeting(v.schedule, wallNow, daysOff(closed, off.get(v.id))),
      // Only days it still meets: a day dropped from its schedule since shows nothing.
      calledOff: (off.get(v.id) ?? []).flatMap((c) => {
        const { schedule } = v;
        if (!schedule || !meetsOn(schedule, c.date, closed)) return [];
        const day = { ...schedule, startsOn: c.date, endsOn: c.date };
        return [{ ...c, over: nextMeeting(day, wallNow, closed) !== c.date }];
      }),
      yourChildren: v.studentIds.filter((id) => mine.has(id)),
      yourStudents: v.studentIds.filter((id) =>
        (classes.get(id) ?? []).some((section) => facts.teaches.has(section)),
      ),
      runs: runsGroup(facts, v),
      mayChangeStudents: mayChangeStudents(
        facts,
        v,
        kinds.find((k) => k.id === v.kindId),
        runnersChange,
      ),
    })),
    kinds,
    attendance,
    runnersChange,
    officeMarks: [...left].flatMap(([id, students]) => (students.length > 0 ? [id] : [])),
    people: people.filter((p) => !away.has(p.id)).map((p) => GroupPerson.parse(present(p))),
  };
}

/** How long a family's message waits, so that Undo straight after means no message. */
export const MESSAGE_WAIT_MS = 2 * 60_000;

const c = t.groupStudentChange;

/**
 * Remembers who `changeId` added and removed, so Undo can take back exactly that. A newly added
 * student's family is due a message after the wait; one already waiting keeps its time, so adding,
 * removing and adding again sends one.
 */
async function recordChange(
  tx: SchoolDb,
  schoolId: string,
  groupId: string,
  changeId: string,
  added: PersonId[],
  removed: PersonId[],
) {
  const at = now().toISOString();
  const due = new Date(now().getTime() + MESSAGE_WAIT_MS).toISOString();
  const row = (studentId: PersonId, notifyAt: string | null) => ({
    groupId,
    studentId,
    schoolId,
    changeId,
    notifyAt,
  });
  if (added.length)
    await tx
      .insert(c)
      .values(added.map((id) => row(id, due)))
      .onConflictDoUpdate({
        target: [c.groupId, c.studentId],
        set: {
          changeId,
          // Only a time still ahead: a student removed before it keeps a past one, which would send at once.
          notifyAt: sql`case when ${c.toldAt} is null and ${c.notifyAt} > ${at} then ${c.notifyAt} else excluded.notify_at end`,
          toldAt: null,
        },
      });
  if (removed.length)
    await tx
      .insert(c)
      .values(removed.map((id) => row(id, null)))
      .onConflictDoUpdate({ target: [c.groupId, c.studentId], set: { changeId } });
}

/** The groups whose items someone may be told of, for each half an item can go to. */
export type SeenGroups = { families: string[]; staff: string[] };

const toldOf = new WeakMap<Viewing, Promise<SeenGroups | undefined>>();

/**
 * The groups that aren't classes this person may be told of: all of them for those who could post to
 * one or manage groups, deleted ones too, and otherwise the open ones and those the Groups page shows
 * them. A private group shown only for their own child gives its families' items alone (docs/privacy.md).
 * Undefined: all of them. A deleted group is in no list, so it counts as private. Memo items and
 * announcements both ask here.
 */
export function seenGroups(context: Viewing & { schoolId: string }) {
  let seen = toldOf.get(context);
  if (!seen) {
    const all =
      mayManageGroups(context.viewer) ||
      (["families", "staff"] as const).some((to) =>
        canAnnounce(context.viewer, { scope: "group", groupId: "", to }),
      );
    seen = all ? Promise.resolve(undefined) : openAndVisible(context);
    toldOf.set(context, seen);
  }
  return seen;
}

async function openAndVisible(context: Viewing & { schoolId: string }): Promise<SeenGroups> {
  const { visible, kinds } = await visibleGroups(context);
  const open = await context.db
    .select({ id: g.id })
    .from(g)
    .where(
      inArray(
        g.kindId,
        kinds.filter((k) => !k.private).map((k) => k.id),
      ),
    );
  const facts = await factsOf(context);
  const own = new Set(facts.children.map((child) => child.studentId));
  // Theirs to run, or with a student in it who isn't their own child (issue 119).
  const asStaff = visible.filter(
    (x) => runsGroup(facts, x) || x.studentIds.some((id) => !own.has(id)),
  );
  const ids = (groups: { id: string }[]) => [...open, ...groups].map((x) => x.id);
  return { families: ids(visible), staff: ids(asStaff) };
}

/** The rows of an audience column that name no group outside `seen` (`seenGroups`). */
export const inGroups = (a: Column | SQL, seen: SeenGroups) =>
  or(
    sql`${a}->>'scope' is distinct from 'group'`,
    and(sql`${a}->>'to' = 'families'`, inArray(sql`${a}->>'groupId'`, seen.families)),
    and(sql`${a}->>'to' = 'staff'`, inArray(sql`${a}->>'groupId'`, seen.staff)),
  );

/** What this person may be told of: their own, and all but a hidden group's (`seenGroups`). */
export async function toldAbout<
  T extends { audience: MemoAudience | AnnouncementAudience; authorId: PersonId },
>(context: Viewing & { schoolId: string }, items: T[]) {
  const seen = await seenGroups(context);
  return items.filter(
    ({ audience, authorId }) =>
      !seen ||
      authorId === context.viewer.id ||
      audience.scope !== "group" ||
      seen[audience.to].includes(audience.groupId),
  );
}

/** Someone who can't see the group gets the same answer as for one that doesn't exist. */
export async function cannotChange(context: SignedIn, id: string) {
  const { visible } = await visibleGroups(context, eq(g.id, id));
  return new ORPCError(visible.length ? "FORBIDDEN" : "NOT_FOUND");
}

/**
 * The group, locked until the change commits, if this person may change its students right now
 * (`mayChangeStudents`): a kind made private or a setting turned off a moment ago counts.
 */
async function changeable(context: SignedIn, tx: SchoolDb, id: string) {
  const { kinds, runnersChange } = await settingsOf(tx, context.schoolId, "share");
  const [row] = await tx.select().from(g).where(eq(g.id, id)).for("update");
  if (!row) throw new ORPCError("NOT_FOUND");
  const group = toGroup(row);
  const kind = kinds.find((k) => k.id === group.kindId);
  if (!mayChangeStudents(await factsOf({ ...context, db: tx }), group, kind, runnersChange))
    throw await cannotChange({ ...context, db: tx }, id);
  return group;
}

/**
 * The students this viewer may choose for a group, of `among` or of everyone: for who manages
 * groups every student at the school, for anyone else only those the school's rules already let
 * them see, so nothing about another student shows.
 */
async function choosable(context: SignedIn, among?: PersonId[]): Promise<Set<PersonId>> {
  const { db, viewer, today } = context;
  if (among && !among.length) return new Set();
  const rows = await db
    .select({ id: t.person.id })
    .from(t.person)
    .where(
      and(
        arrayContains(t.person.roles, ["student"]),
        atSchool(today),
        among && inArray(t.person.id, among),
      ),
    );
  const ids = rows.map((r) => r.id);
  if (mayManageGroups(viewer)) return new Set(ids);
  const facts = await factsOf(context);
  const classes = await classesToday(db, ids, today);
  return new Set(ids.filter((id) => canSeeStudent(facts, id, classes.get(id) ?? [])));
}

const studentsAudit = (
  context: SignedIn,
  group: StudentGroup,
  added: PersonId[],
  removed: PersonId[],
) =>
  added.length || removed.length
    ? ({
        schoolId: context.schoolId,
        actorId: context.viewer.id,
        subjectId: group.id,
        action: "group.students",
        name: group.name,
        added,
        removed,
      } as const)
    : null;

/**
 * Sends the messages that have waited long enough: one for each group to the parents who get the
 * notices of a student still in it. main.ts calls it every half minute; safe to call again.
 */
export async function sendGroupMessages(
  { schoolId, db }: SchoolConnection,
  notifications: Pick<Notifications, "store" | "enqueue">,
) {
  const ids = await db.transaction(async (tx) => {
    const at = now().toISOString();
    const due = await tx
      .select({ studentId: c.studentId, group: g })
      .from(c)
      .innerJoin(g, and(eq(g.id, c.groupId), sql`${g.studentIds} ? ${c.studentId}`))
      .where(and(lte(c.notifyAt, at), isNull(c.toldAt)))
      .for("update", { of: c, skipLocked: true });
    if (!due.length) return [];
    const kinds = await kindsOf(tx, schoolId);
    const links = (await guardianLinks(tx, [...new Set(due.map((d) => d.studentId))])).filter(
      (l) => l.receivesNotices,
    );
    const notices = [];
    for (const group of new Map(due.map((d) => [d.group.id, toGroup(d.group)])).values()) {
      const students = due.filter((d) => d.group.id === group.id).map((d) => d.studentId);
      const told = students.filter((id) => links.some((l) => l.studentId === id));
      const here = and(eq(c.groupId, group.id), inArray(c.studentId, students));
      // oxlint-disable-next-line no-await-in-loop -- a handful of groups at most
      await tx.update(c).set({ notifyAt: null }).where(here);
      if (!told.length) continue;
      // oxlint-disable-next-line no-await-in-loop -- as above
      await tx
        .update(c)
        .set({ toldAt: at })
        .where(and(here, inArray(c.studentId, told)));
      notices.push({
        ...noticeText.addedToGroup(
          group.name,
          group.schedule,
          kinds.find((k) => k.id === group.kindId)?.private !== false,
        ),
        path: `/groups/${encodeURIComponent(group.id)}`,
        people: [...new Set(links.filter((l) => told.includes(l.studentId)).map((l) => l.id))],
      });
    }
    return notices.length ? notifications.store({ schoolId, db: tx }, notices) : [];
  });
  await notifications.enqueue({ schoolId, db }, ids);
}

export const groups = {
  list: os.groups.list.handler(({ context }) => listed(context)),

  get: os.groups.get.handler(async ({ context, input }) => {
    const found = await listed(context, eq(g.id, input.id));
    // One they may not see answers as one that doesn't exist.
    if (found.groups.length === 0) throw new ORPCError("NOT_FOUND");
    return found;
  }),

  save: os.groups.save.handler(async ({ context, input }) => {
    const { db, schoolId, viewer } = context;
    can.manageGroups(viewer);
    return audit.change(db, async (tx) => {
      const { newId, studentIds: asked, id: given, version, ...fields } = input;
      const id = given ?? `group-${newId ?? crypto.randomUUID()}`;
      const kinds = await settingsOf(tx, schoolId, "share");
      const [before] = await tx.select().from(g).where(eq(g.id, id)).for("update");
      if (given && !before) throw new ORPCError("NOT_FOUND");
      if (!kinds.kinds.some((k) => k.id === fields.kindId))
        throw refuse("groupKindUnknown", "Choose one of the school's kinds.");
      // The editor never saw members who left the school; an edit keeps them (issue 947).
      const away = await awayOn(tx, context.today);
      const had = before?.studentIds ?? [];
      // A new group sent again (`newId`) has no version yet, so it is never refused.
      if (before && version !== undefined) {
        const held = versionOfGroup(toGroup(before), away);
        const mine = versionOfGroup({ ...fields, studentIds: asked }, away);
        // Without students in the save, only the first part counts.
        const cut = (v: string) => (asked ? v : v.split(".")[0]);
        if (cut(version) !== cut(held))
          refuseStaleList({ version: held, contents: cut(held) }, cut(mine), version);
      }
      const group: StudentGroup = {
        ...fields,
        id,
        schoolId,
        studentIds: asked ? [...new Set([...asked, ...had.filter((s) => away.has(s))])] : had,
        staffIds: [...new Set(fields.staffIds)],
        takesAttendance: before?.takesAttendance ?? false,
      };
      const added = group.studentIds.filter((s) => !had.includes(s));
      const removed = had.filter((s) => !group.studentIds.includes(s));
      const ids = [...new Set([group.ownerId, ...group.staffIds, ...added])];
      const people = await tx
        .select({ id: t.person.id, roles: t.person.roles })
        .from(t.person)
        .where(inArray(t.person.id, ids));
      const staffGroups = await tx.select({ members: t.staffGroup.members }).from(t.staffGroup);
      const named = new Set(namedInGroups(staffGroups));
      const place = new Map(people.map((p) => [p.id, groupPlace(p, named)]));
      const staff = (personId: PersonId) => place.get(personId) === "staff";
      if (
        !added.every((s) => place.get(s) === "student") ||
        (await stillAtSchool(tx, added, context.today)).length !== added.length
      )
        throw refuse("groupStudentsOnly", "Only students at the school can join a group.");
      if (!staff(group.ownerId) || !group.staffIds.every(staff))
        throw refuse("groupStaffOnly", "A group's owner and the people who run it must be staff.");
      // The attendance switch is setAttendance's alone, so an edit never writes back a stale value.
      const { id: _id, takesAttendance: _, ...values } = group;
      await tx.insert(g).values(group).onConflictDoUpdate({ target: g.id, set: values });
      await recordChange(tx, schoolId, id, `save-${crypto.randomUUID()}`, added, removed);
      return {
        result: group,
        audit: {
          schoolId,
          actorId: viewer.id,
          subjectId: id,
          action: "group.saved",
          before: before ? toGroup(before) : null,
          after: group,
        },
      };
    });
  }),

  delete: os.groups.delete.handler(async ({ context, input }) => {
    const { db, schoolId, viewer } = context;
    can.manageGroups(viewer);
    return audit.change(db, async (tx) => {
      const [before] = await tx.select().from(g).where(eq(g.id, input.id)).for("update");
      if (!before) throw new ORPCError("NOT_FOUND");
      const aliases = await tx
        .select()
        .from(t.nameAlias)
        .where(eq(t.nameAlias.studentGroupId, before.id));
      const kept = { schoolId, group: before, aliases, deletedAt: now().toISOString() };
      await tx
        .insert(t.deletedGroup)
        .values({ id: before.id, ...kept })
        .onConflictDoUpdate({ target: t.deletedGroup.id, set: kept });
      await tx.delete(g).where(eq(g.id, before.id));
      return {
        result: { ok: true },
        audit: {
          schoolId,
          actorId: viewer.id,
          subjectId: before.id,
          action: "group.deleted",
          before: toGroup(before),
        },
      };
    });
  }),

  restore: os.groups.restore.handler(async ({ context, input }) => {
    const { db, schoolId, viewer } = context;
    can.manageGroups(viewer);
    return audit.change(db, async (tx) => {
      const [kept] = await tx
        .select()
        .from(t.deletedGroup)
        .where(eq(t.deletedGroup.id, input.id))
        .for("update");
      if (!kept) {
        // Sent again after a lost answer: it is back already.
        const [back] = await tx.select({ id: g.id }).from(g).where(eq(g.id, input.id));
        if (!back) throw new ORPCError("NOT_FOUND");
        return { result: { ok: true }, audit: null };
      }
      const { kinds } = await settingsOf(tx, schoolId, "share");
      if (!kinds.some((k) => k.id === kept.group.kindId))
        throw refuse("groupKindUnknown", "That kind of group has been removed.");
      await tx.insert(g).values(kept.group);
      if (kept.aliases.length)
        // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- the rows this server kept
        await tx.insert(t.nameAlias).values(kept.aliases as (typeof t.nameAlias.$inferInsert)[]);
      await tx.delete(t.deletedGroup).where(eq(t.deletedGroup.id, kept.id));
      return {
        result: { ok: true },
        audit: {
          schoolId,
          actorId: viewer.id,
          subjectId: kept.id,
          action: "group.restored",
          after: toGroup(kept.group),
        },
      };
    });
  }),

  candidates: os.groups.candidates.handler(async ({ context, input }) => {
    const { db, schoolId } = context;
    const [row] = await db.select().from(g).where(eq(g.id, input.id));
    if (!row) throw new ORPCError("NOT_FOUND");
    const group = toGroup(row);
    const { kinds, runnersChange } = await settingsOf(db, schoolId);
    const kind = kinds.find((k) => k.id === group.kindId);
    if (!mayChangeStudents(await factsOf(context), group, kind, runnersChange))
      throw await cannotChange(context, group.id);
    const allowed = await choosable(context);
    const students = allowed.size
      ? await db
          .select({
            id: t.person.id,
            givenName: t.person.givenName,
            familyName: t.person.familyName,
            arabicName: t.person.arabicName,
            roles: t.person.roles,
            gradeLevel: t.person.gradeLevel,
            title: t.person.title,
          })
          .from(t.person)
          .where(inArray(t.person.id, [...allowed]))
      : [];
    return {
      students: students.map((p) => GroupPerson.parse(present(p))),
      inGroup: group.studentIds.filter((id) => allowed.has(id)),
    };
  }),

  changeStudents: os.groups.changeStudents.handler(async ({ context, input }) => {
    const { db, schoolId } = context;
    return audit.change(db, async (tx) => {
      const inTx = { ...context, db: tx };
      const group = await changeable(inTx, tx, input.id);
      // Checked before membership, so the answer is the same whether or not they are in it.
      const named = [...new Set([...input.add, ...input.remove])];
      const allowed = await choosable(inTx, named);
      const manages = mayManageGroups(context.viewer);
      // Who manages groups may also remove a student who has left, though no screen lists one.
      if (!(manages ? input.add : named).every((id) => allowed.has(id)))
        throw refuse("groupStudentNotYours", "You can't add or remove one of these students.");
      const had = new Set(group.studentIds);
      const removed = [...new Set(input.remove)].filter((id) => had.has(id));
      const added = [...new Set(input.add)].filter(
        (id) => !had.has(id) && !input.remove.includes(id),
      );
      const studentIds = [...group.studentIds.filter((id) => !removed.includes(id)), ...added];
      await tx.update(g).set({ studentIds }).where(eq(g.id, group.id));
      await recordChange(tx, schoolId, group.id, input.changeId, added, removed);
      return {
        result: { added: added.length, removed: removed.length },
        audit: studentsAudit(context, group, added, removed),
      };
    });
  }),

  undoStudents: os.groups.undoStudents.handler(async ({ context, input }) => {
    const { db } = context;
    return audit.change(db, async (tx) => {
      const group = await changeable(context, tx, input.id);
      // "undone:" keeps a repeated Undo answering the same; no sender can name it (ChangeId).
      const done = `undone:${input.changeId}`;
      // Locked, so a sweep sending right now finishes first and messageSent is true.
      const rows = await tx
        .select()
        .from(c)
        .where(and(eq(c.groupId, group.id), inArray(c.changeId, [input.changeId, done])))
        .for("update");
      const mine = rows.filter((r) => r.changeId === input.changeId).map((r) => r.studentId);
      const had = new Set(group.studentIds);
      const removed = mine.filter((id) => had.has(id));
      const added = await stillAtSchool(
        tx,
        mine.filter((id) => !had.has(id)),
        context.today,
      );
      const studentIds = [...group.studentIds.filter((id) => !removed.includes(id)), ...added];
      if (mine.length) {
        const these = (ids: PersonId[]) => and(eq(c.groupId, group.id), inArray(c.studentId, ids));
        await tx.update(g).set({ studentIds }).where(eq(g.id, group.id));
        if (removed.length)
          await tx
            .update(c)
            .set({ notifyAt: null })
            .where(and(these(removed), isNull(c.toldAt)));
        await tx.update(c).set({ changeId: done }).where(these(mine));
      }
      const after = new Set(studentIds);
      return {
        result: { messageSent: rows.some((r) => r.toldAt !== null && !after.has(r.studentId)) },
        audit: studentsAudit(context, group, added, removed),
      };
    });
  }),

  allowRunners: os.groups.allowRunners.handler(async ({ context, input }) => {
    const { db, schoolId, viewer } = context;
    can.manageGroups(viewer);
    return audit.change(db, async (tx) => {
      await tx
        .update(t.school)
        .set({ groupRunnersChange: input.allowed })
        .where(eq(t.school.id, schoolId));
      return {
        result: input,
        audit: {
          schoolId,
          actorId: viewer.id,
          subjectId: schoolId,
          action: "groupRunners.allowed",
          allowed: input.allowed,
        },
      };
    });
  }),

  saveKinds: os.groups.saveKinds.handler(async ({ context, input }) => {
    const { db, schoolId, viewer } = context;
    can.manageGroups(viewer);
    const { kinds, version } = input;
    if (new Set(kinds.map((k) => k.id)).size !== kinds.length)
      throw refuse("groupKindNames", "Each kind needs its own ID.");
    if (new Set(kinds.map((k) => k.name.toLowerCase())).size !== kinds.length)
      throw refuse("groupKindNames", "Each kind needs its own name.");
    return audit.change(db, async (tx) => {
      // Saves of the list take turns, and wait for changes that rely on it.
      const { kinds: before } = await settingsOf(tx, schoolId, "no key update");
      const mine = contentsVersion(kinds);
      if (version !== undefined) {
        const held = contentsVersion(before);
        refuseStaleList({ version: held, contents: held }, mine, version);
      }
      const used = await tx.selectDistinct({ kindId: g.kindId }).from(g);
      if (used.some((u) => !kinds.some((k) => k.id === u.kindId)))
        throw refuse("groupKindInUse", "A kind that groups still use can't be removed.");
      await tx.update(t.school).set({ groupKinds: kinds }).where(eq(t.school.id, schoolId));
      return {
        result: { kinds, version: mine },
        audit: {
          schoolId,
          actorId: viewer.id,
          subjectId: schoolId,
          action: "groupKinds.saved",
          before,
          after: kinds,
        },
      };
    });
  }),

  allowAttendance: os.groups.allowAttendance.handler(async ({ context, input }) => {
    const { db, schoolId, viewer } = context;
    can.manageGroups(viewer);
    return audit.change(db, async (tx) => {
      await tx
        .update(t.school)
        .set({ groupAttendance: input.allowed })
        .where(eq(t.school.id, schoolId));
      return {
        result: input,
        audit: {
          schoolId,
          actorId: viewer.id,
          subjectId: schoolId,
          action: "groupAttendance.allowed",
          allowed: input.allowed,
        },
      };
    });
  }),

  setAttendance: os.groups.setAttendance.handler(async ({ context, input }) => {
    const { db, schoolId, viewer } = context;
    return audit.change(db, async (tx) => {
      const [row] = await tx.select().from(g).where(eq(g.id, input.id)).for("update");
      if (!row) throw new ORPCError("NOT_FOUND");
      const before = toGroup(row);
      // Its owner while they are staff, as the owner decided (issue 511), or whoever manages groups.
      const runs = runsGroup(await factsOf({ ...context, db: tx }), before);
      if (!runs || before.ownerId !== viewer.id) can.manageGroups(viewer);
      if (input.on && !(await settingsOf(tx, schoolId)).attendance)
        throw refuse("groupAttendanceOff", "The school hasn't let groups take attendance.");
      await tx.update(g).set({ takesAttendance: input.on }).where(eq(g.id, row.id));
      const after = { ...before, takesAttendance: input.on };
      return {
        result: after,
        audit: {
          schoolId,
          actorId: viewer.id,
          subjectId: row.id,
          action: "group.saved",
          before,
          after,
        },
      };
    });
  }),
};
