// Announcements (loop 3 of the pilot, issue 131), served from PostgreSQL. The rules are
// docs/privacy.md's.
import { ORPCError } from "@orpc/server";
import {
  type AnnouncementAudience,
  type AnnouncementCard,
  type PersonId,
  type SectionId,
  canAnnounce,
  canChangeAnnouncement,
  canMarkUrgent,
  isStaffNotice,
  holds,
  postedAs,
  runsGroup,
} from "@school-os/contract";
import {
  and,
  asc,
  desc,
  eq,
  gte,
  inArray,
  isNull,
  or,
  sql,
  type Column,
  type SQL,
} from "drizzle-orm";
import { alias } from "drizzle-orm/pg-core";
import {
  type SignedIn,
  type Viewer,
  type Viewing,
  factsOf,
  type StaffAudience,
  staffAudiencesOf,
  staffGroupRows,
  staffReached,
  withAccess,
  gradeStudents,
  atSchool,
  goneFrom,
  stillAtSchool,
  mustExist,
  reachOf,
  authed,
  can,
  stillStaff,
} from "./access.ts";
import { addDays, school, schoolNow as stamp } from "./clock.ts";
import { contentsVersion, refuseStaleList } from "./versions.ts";
import { peopleById, sectionsWhere } from "./core.ts";
import { shared } from "./db/share.ts";
import { inGroups, seenGroups, toldAbout } from "./groups.ts";
import { schoolSchema as t, type SchoolDb } from "./db/index.ts";

const os = authed;
/** The most announcements one list returns; `before` gets the older ones. */
const ANNOUNCEMENT_LIMIT = 200;

const isStaffAudience = (a: AnnouncementAudience): a is StaffAudience =>
  a.scope === "staff" || a.scope === "staffGroup";

/**
 * Who an audience reaches as it stands now: the students whose families get it, and the staff who
 * do. A group follows its members, so a changed member gets the next notice (issue 509). A student
 * who left the school is in no audience (issue 925).
 */
export async function recipients(db: SchoolDb, a: AnnouncementAudience, today: string) {
  const { students, staff } = await audienceMembers(db, a, today);
  return { students: await stillAtSchool(db, students, today), staff };
}

async function audienceMembers(db: SchoolDb, a: AnnouncementAudience, today: string) {
  const none: PersonId[] = [];
  if (isStaffAudience(a)) return { students: none, staff: await staffReached(db, a) };
  if (a.scope === "group") {
    const [group] = await db.select().from(t.studentGroup).where(eq(t.studentGroup.id, a.groupId));
    if (!group) return { students: none, staff: none };
    if (a.to === "families") return { students: group.studentIds, staff: none };
    // Staff who left the school, or are staff no more, get no more staff news, as with staffReached.
    return {
      students: none,
      staff: await stillStaff(db, [group.ownerId, ...group.staffIds]),
    };
  }
  if (a.scope === "section") {
    const [section] = await sectionsWhere(db, [a.sectionId], today);
    return { students: section?.studentIds ?? none, staff: none };
  }
  return {
    students: await gradeStudents(db, a.scope === "grade" ? a.gradeLevel : undefined),
    staff: none,
  };
}

/**
 * The groups whose notices this person gets (issue 509): a family notice for a group they, or
 * their child, are in, and every notice for a group they run. Seeing a student brings that
 * student's groups' family notices; a staff member's own group notices never show there.
 */
const groupRows = shared((db: SchoolDb) =>
  db
    .select({
      id: t.studentGroup.id,
      name: t.studentGroup.name,
      ownerId: t.studentGroup.ownerId,
      staffIds: t.studentGroup.staffIds,
      studentIds: t.studentGroup.studentIds,
    })
    .from(t.studentGroup),
);

async function groupAudiencesOf(v: Viewing, studentId?: PersonId) {
  const me = v.viewer.id;
  // A child who left brings no group news (issue 925).
  const facts = await factsOf(v);
  const { children } = facts;
  const gone = await goneFrom(v);
  const kids = new Set<PersonId>(
    (studentId ? [studentId] : [me, ...children.map((c) => c.studentId)]).filter(
      (id) => !gone.has(id),
    ),
  );
  const rows = await groupRows(v.db);
  const runs = studentId ? [] : rows.filter((g) => runsGroup(facts, g)).map((g) => g.id);
  const inIt = rows.filter((g) => g.studentIds.some((id) => kids.has(id))).map((g) => g.id);
  return { families: [...new Set([...runs, ...inIt])], staff: runs };
}

async function groupsForPosting(db: SchoolDb, person: Viewer, audience: AnnouncementAudience) {
  return audience.scope === "staffGroup" &&
    !holds(person, "postAllStaff") &&
    holds(person, "postStaffChannel")
    ? (await staffAudiencesOf(db, person)).groupIds
    : [];
}

/**
 * Does the viewer get this staff notice today? The rule `recipients` applies, worked out for this
 * one person as the list does (issue 613), so it never reads every staff member.
 */
async function getsStaffNotice(v: Viewing, a: AnnouncementAudience) {
  if (isStaffAudience(a)) {
    const mine = await staffAudiencesOf(v.db, v.viewer);
    return a.scope === "staff" ? mine.staff : mine.groupIds.includes(a.groupId);
  }
  return a.scope === "group" && a.to === "staff"
    ? (await groupAudiencesOf(v)).staff.includes(a.groupId)
    : false;
}

async function postable(
  db: SchoolDb,
  person: Viewer,
  audience: AnnouncementAudience,
  today: string,
) {
  const section =
    audience.scope === "section"
      ? (await sectionsWhere(db, [audience.sectionId], today))[0]
      : undefined;
  if (audience.scope === "section" && !section) throw new ORPCError("FORBIDDEN");
  // Membership matters only to those who publish to their own groups, so it is read only for them.
  const mine = await groupsForPosting(db, person, audience);
  if (!canAnnounce(person, audience, section, mine)) throw new ORPCError("FORBIDDEN");
  if (audience.scope === "staffGroup" || audience.scope === "group") {
    const table = audience.scope === "group" ? t.studentGroup : t.staffGroup;
    const [group] = await db
      .select({ id: table.id })
      .from(table)
      .where(eq(table.id, audience.groupId));
    if (!group) throw new ORPCError("NOT_FOUND");
  }
}

async function changeable(context: SignedIn, id: string) {
  const actor = context.viewer;
  const [row] = await context.db.select().from(t.announcement).where(eq(t.announcement.id, id));
  // A hidden group's notice answers as one that isn't there, whatever else they may change.
  if (!row || !(await toldAbout(context, [row])).length) throw new ORPCError("NOT_FOUND");
  // Historical notices outlive a group. Creation requires a live target, management
  // requires a current grant. A dissolved group has no members to notify.
  const mine = await groupsForPosting(context.db, actor, row.audience);
  if (!canChangeAnnouncement(actor, row, mine)) throw new ORPCError("FORBIDDEN");
  return { actor, row };
}

type Text = { title: string; body: string; urgent: boolean };
const textOf = (a: Text) => [a.title, a.body, a.urgent];
/** What the edit form saves, in one order. No last day adds nothing, so older versions still match. */
const edited = (a: Text & { lastDay?: string | null | undefined }) => [
  ...textOf(a),
  ...(a.lastDay ? [a.lastDay] : []),
];
const versionOfText = (a: Parameters<typeof edited>[0]) => {
  const contents = edited(a);
  return { version: contentsVersion(contents), contents };
};

/** Gives who may change a notice the version its edit form opens with. */
async function withVersions({ db, viewer }: SignedIn, list: AnnouncementCard[]) {
  const mine = list.some((a) => a.audience.scope === "staffGroup")
    ? (await staffAudiencesOf(db, viewer)).groupIds
    : [];
  return list.map((a) =>
    canChangeAnnouncement(viewer, a, mine) ? { ...a, version: versionOfText(a).version } : a,
  );
}

/** A staff notice's sender sees who it reaches today, minus themselves, and who of them opened it. */
async function readMarks(context: SignedIn, id: string) {
  const { row } = await changeable(context, id);
  if (!isStaffNotice(row.audience)) throw new ORPCError("NOT_FOUND");
  const { staff } = await recipients(context.db, row.audience, context.today);
  const reached = staff.filter((p) => p !== row.authorId);
  const marks = await context.db
    .select({ personId: t.announcementRead.personId })
    .from(t.announcementRead)
    .where(eq(t.announcementRead.announcementId, row.id));
  const read = new Set(marks.map((m) => m.personId));
  return { row, reached, read };
}

const sectionRows = shared((db: SchoolDb, ids: SectionId[]) =>
  db.select().from(t.section).where(inArray(t.section.id, ids)),
);

async function cards(db: SchoolDb, rows: (typeof t.announcement.$inferSelect)[]) {
  const found = await peopleById(db, [...new Set(rows.map((r) => r.authorId))]);
  const authors = new Map((await withAccess(db, [...found.values()])).map((p) => [p.id, p]));
  const sectionIds = rows.flatMap((r) =>
    r.audience.scope === "section" ? [r.audience.sectionId] : [],
  );
  const sections = sectionIds.length ? await sectionRows(db, [...new Set(sectionIds)].sort()) : [];
  const groupIds = rows.flatMap((r) =>
    r.audience.scope === "staffGroup" || r.audience.scope === "group" ? [r.audience.groupId] : [],
  );
  // Staff group and group IDs come from different tables, but each is a unique random ID.
  const groups = groupIds.length
    ? [...(await staffGroupRows(db)), ...(await groupRows(db))].filter((g) =>
        groupIds.includes(g.id),
      )
    : [];
  return rows.map(({ editedAt, alertTo, lastDay, ...a }): AnnouncementCard => {
    const author = mustExist(authors.get(a.authorId));
    const signedAs = postedAs(author, a.audience);
    const sectionId = a.audience.scope === "section" ? a.audience.sectionId : undefined;
    const courseName = sections.find((s) => s.id === sectionId)?.courseName;
    const groupId =
      a.audience.scope === "staffGroup" || a.audience.scope === "group"
        ? a.audience.groupId
        : undefined;
    const groupName = groups.find((g) => g.id === groupId)?.name;
    return {
      ...a,
      ...(editedAt && { editedAt }),
      ...(alertTo && { alertTo }),
      ...(lastDay && { lastDay }),
      author: {
        givenName: author.givenName,
        familyName: author.familyName,
        ...(author.arabicName && { arabicName: author.arabicName }),
      },
      ...(signedAs && { postedAs: signedAs }),
      ...(courseName && { courseName }),
      ...(groupName && { groupName }),
    };
  });
}

const groupPosters = shared((db: SchoolDb) =>
  db
    .selectDistinct({ id: t.announcement.authorId })
    .from(t.announcement)
    .where(sql`${t.announcement.audience}->>'scope' = 'group'`),
);

/** What decides which announcements someone sees: plain values, so equal ones share a read. */
async function reachArgs(context: SignedIn, studentId?: PersonId) {
  const reach = await reachOf(context, studentId);
  // Staff notices are the person's own: never in what they see for a student.
  const staff = studentId
    ? { staff: false, groupIds: [] }
    : await staffAudiencesOf(context.db, context.viewer);
  const groups = await groupAudiencesOf(context, studentId);
  // Reading every notice still doesn't show a group hidden from them.
  const seen = reach.everything ? await seenGroups(context) : undefined;
  return {
    everything: reach.everything,
    ...(seen && { seen: { families: seen.families.toSorted(), staff: seen.staff.toSorted() } }),
    // Whoever posted to a group reads it, whatever roles they hold now. Set only for them, so
    // everyone else still shares a read.
    ...(!studentId &&
      (await groupPosters(context.db)).some((p) => p.id === context.viewer.id) && {
        author: context.viewer.id,
      }),
    // Only there when set, so a made-up reader (the memo preview) needs no say in it.
    ...(reach.familyGone && { noSchoolWide: true }),
    familyAlerts: can.seeFamilyAlerts(context.viewer),
    staff: staff.staff,
    staffGroupIds: staff.groupIds,
    families: groups.families,
    runs: groups.staff,
    gradeLevels: [...new Set(reach.students.flatMap((s) => s.gradeLevel ?? []))].sort(
      (a, b) => a - b,
    ),
    sectionIds: [...reach.sectionIds].sort(),
  };
}

export function reachFilter(
  a: Column | SQL,
  f: Awaited<ReturnType<typeof reachArgs>>,
): SQL | undefined {
  return f.everything
    ? undefined
    : or(
        f.staff ? sql`${a}->>'scope' = 'staff'` : undefined,
        and(sql`${a}->>'scope' = 'staffGroup'`, inArray(sql`${a}->>'groupId'`, f.staffGroupIds)),
        and(
          sql`${a}->>'scope' = 'group'`,
          sql`${a}->>'to' = 'families'`,
          inArray(sql`${a}->>'groupId'`, f.families),
        ),
        and(
          sql`${a}->>'scope' = 'group'`,
          sql`${a}->>'to' = 'staff'`,
          inArray(sql`${a}->>'groupId'`, f.runs),
        ),
        f.noSchoolWide ? undefined : sql`${a}->>'scope' = 'school'`,
        and(sql`${a}->>'scope' = 'grade'`, inArray(sql`(${a}->>'gradeLevel')::int`, f.gradeLevels)),
        and(sql`${a}->>'scope' = 'section'`, inArray(sql`${a}->>'sectionId'`, f.sectionIds)),
      );
}

/**
 * Which rows of an audience column reach the viewer, or one of their students: the same rule as
 * audienceIncludes, in SQL, so the database returns only what this person gets. Undefined: all of them.
 */
export const reachedBy = async (context: SignedIn, a: Column | SQL, studentId?: PersonId) =>
  reachFilter(a, await reachArgs(context, studentId));

/**
 * The announcements `f` shows: the audience in reach, less any group hidden from someone who reads
 * every notice, and a group notice to whoever posted it.
 */
function shownFilter(f: Awaited<ReturnType<typeof reachArgs>>): SQL | undefined {
  const a = t.announcement.audience;
  const own = f.author ? eq(t.announcement.authorId, f.author) : undefined;
  const reached = reachFilter(a, f);
  if (reached) return or(reached, own && and(sql`${a}->>'scope' = 'group'`, own));
  if (!f.seen) return undefined;
  const families = [...f.seen.families, ...f.families];
  return or(inGroups(a, { families, staff: [...f.seen.staff, ...f.runs] }), own);
}

/** The newest announcements in reach that also meet `also`, applied before the limit. */
const reachedRows = (
  db: SchoolDb,
  f: Awaited<ReturnType<typeof reachArgs>>,
  also?: SQL,
  limit = ANNOUNCEMENT_LIMIT,
) =>
  db
    .select()
    .from(t.announcement)
    .where(
      and(
        shownFilter(f),
        f.familyAlerts ? undefined : sql`${t.announcement.alertTo} is distinct from 'families'`,
        also,
      ),
    )
    .orderBy(desc(t.announcement.publishedAt), desc(t.announcement.id))
    .limit(limit);

/** What is on Home on that day, for a school that keeps news there since `since`. */
type OnHome = { today: string; since: string };
const onHome = ({ today, since }: OnHome) =>
  or(
    gte(t.announcement.lastDay, today),
    and(isNull(t.announcement.lastDay), gte(t.announcement.publishedAt, since)),
  );

const newest = shared(
  (db: SchoolDb, f: Awaited<ReturnType<typeof reachArgs>>, home: OnHome | null) =>
    reachedRows(db, f, home ? onHome(home) : undefined),
);

/** A last day on Home that is already over would take the notice off Home as it is posted. */
function refusePastDay(lastDay: string | null | undefined, today: string) {
  if (lastDay && lastDay < today)
    throw new ORPCError("BAD_REQUEST", { message: "The last day on Home is over." });
}

/** Announcements the viewer, or one of their students, receives, newest first. */
export async function announcementsFor(
  context: SignedIn,
  input: {
    studentId?: PersonId | undefined;
    announcementId?: string | undefined;
    onHome?: boolean | undefined;
    before?: { id: string; publishedAt: string } | undefined;
    limit?: number | undefined;
  },
  match?: SQL,
) {
  const { db, today } = context;
  const a = t.announcement;
  const reach = await reachArgs(context, input.studentId);
  const only = input.announcementId ? eq(a.id, input.announcementId) : undefined;
  const older = input.before
    ? sql`(${a.publishedAt}, ${a.id}) < (${input.before.publishedAt}, ${input.before.id})`
    : undefined;
  // The day it was posted is the first of the school's days.
  const home = input.onHome
    ? { today, since: addDays(today, 1 - (await school(db)).newsDays) }
    : null;
  // A search, one notice or a page asks its own question; a plain list is shared with others who see it.
  const rows =
    match || only || older
      ? await reachedRows(
          db,
          reach,
          and(match, only, older, home ? onHome(home) : undefined),
          input.limit,
        )
      : (await newest(db, reach, home)).slice(0, input.limit);
  return cards(db, rows);
}

export const announcements = {
  staffGroups: os.announcements.staffGroups.handler(async ({ context }) => {
    const v = context.viewer;
    // Memo contributors pick a staff group too (issue 481).
    const every =
      holds(v, "postAllStaff") || holds(v, "contributeToMemo") || holds(v, "reviewMemo");
    if (!every && !holds(v, "postStaffChannel")) throw new ORPCError("FORBIDDEN");
    const { groupIds } = await staffAudiencesOf(context.db, v);
    const groups = await context.db
      .select({ id: t.staffGroup.id, name: t.staffGroup.name })
      .from(t.staffGroup)
      .orderBy(asc(t.staffGroup.name));
    return groups
      .map((g) => ({ ...g, member: groupIds.includes(g.id) }))
      .filter((g) => every || g.member);
  }),
  groups: os.announcements.groups.handler(async ({ context }) => {
    const v = context.viewer;
    if (!holds(v, "sendAnnouncements") && !holds(v, "postAllStaff"))
      throw new ORPCError("FORBIDDEN");
    return context.db
      .select({ id: t.studentGroup.id, name: t.studentGroup.name })
      .from(t.studentGroup)
      .orderBy(asc(t.studentGroup.name));
  }),
  list: os.announcements.list.handler(async ({ context, input }) =>
    withVersions(context, await announcementsFor(context, input)),
  ),
  reach: os.announcements.reach.handler(async ({ context, input }) => {
    const { db } = context;
    await postable(db, context.viewer, input.audience, context.today);
    const { students, staff } = await recipients(db, input.audience, context.today);
    if (students.length === 0) return { families: 0, staff: staff.length };
    // A family counts only while one of its guardians is still at the school (issue 537); students
    // who left are already out of `students` (issue 925).
    const guardian = alias(t.familyMember, "guardian");
    const rows = await db
      .selectDistinct({ id: t.familyMember.familyId })
      .from(t.familyMember)
      .innerJoin(
        guardian,
        and(eq(guardian.familyId, t.familyMember.familyId), eq(guardian.kind, "guardian")),
      )
      .innerJoin(t.person, and(eq(t.person.id, guardian.personId), atSchool(context.today)))
      .where(and(eq(t.familyMember.kind, "student"), inArray(t.familyMember.personId, students)));
    return { families: rows.length, staff: 0 };
  }),
  create: os.announcements.create.handler(async ({ context, input }) => {
    const { db, schoolId } = context;
    const author = context.viewer;
    await postable(db, author, input.audience, context.today);
    if (input.urgent && !canMarkUrgent(author)) throw new ORPCError("FORBIDDEN");
    refusePastDay(input.lastDay, context.today);
    const [row] = await db
      .insert(t.announcement)
      .values({
        id: `announcement-${crypto.randomUUID()}`,
        schoolId,
        authorId: author.id,
        audience: input.audience,
        title: input.title,
        body: input.body,
        publishedAt: await stamp(db),
        urgent: input.urgent,
        lastDay: input.lastDay,
      })
      .returning();
    // Families by inbox and email, students in their inbox; staff notices to those staff only.
    const { students, staff } = await recipients(db, input.audience, context.today);
    await context.notify?.({
      title: input.title,
      body: input.body,
      people: [...students, ...staff],
      guardiansOf: students,
    });
    return mustExist((await cards(db, [mustExist(row)]))[0]);
  }),
  update: os.announcements.update.handler(async ({ context, input }) => {
    const { actor, row } = await changeable(context, input.id);
    const updated = await context.db.transaction(async (tx) => {
      const [now] = await tx
        .select()
        .from(t.announcement)
        .where(eq(t.announcement.id, row.id))
        .for("update");
      if (!now) throw new ORPCError("NOT_FOUND");
      const lastDay = input.lastDay === undefined ? now.lastDay : input.lastDay;
      if (input.version !== undefined)
        refuseStaleList(versionOfText(now), edited({ ...input, lastDay }), input.version);
      if (lastDay !== now.lastDay) refusePastDay(lastDay, context.today);
      // Against what is stored now: someone may have taken the mark off meanwhile.
      if (input.urgent && !now.urgent && !canMarkUrgent(actor)) throw new ORPCError("FORBIDDEN");
      // Another last day on Home changes nothing readers read: no "edited", and read marks stay.
      const sameText = textOf(now).join("\0") === textOf(input).join("\0");
      const [saved] = await tx
        .update(t.announcement)
        .set({
          title: input.title,
          body: input.body,
          urgent: input.urgent,
          lastDay,
          ...(!sameText && { editedAt: await stamp(tx) }),
        })
        .where(eq(t.announcement.id, row.id))
        .returning();
      // A read mark is for the text someone read: after a correction, everyone counts as unread again.
      if (!sameText)
        await tx.delete(t.announcementRead).where(eq(t.announcementRead.announcementId, row.id));
      return mustExist(saved);
    });
    const card = mustExist((await cards(context.db, [updated]))[0]);
    return { ...card, version: versionOfText(updated).version };
  }),
  markRead: os.announcements.markRead.handler(async ({ context, input }) => {
    const { db } = context;
    const [row] = await db.select().from(t.announcement).where(eq(t.announcement.id, input.id));
    // Only a staff notice this person receives today; anything else is as if it weren't there.
    if (!row || !isStaffNotice(row.audience) || !(await getsStaffNotice(context, row.audience)))
      throw new ORPCError("NOT_FOUND");
    await db
      .insert(t.announcementRead)
      .values({ announcementId: row.id, personId: context.viewer.id, readAt: await stamp(db) })
      .onConflictDoNothing();
    return { ok: true };
  }),
  readers: os.announcements.readers.handler(async ({ context, input }) => {
    const { reached, read } = await readMarks(context, input.id);
    const people = await peopleById(context.db, reached);
    const named = (ids: PersonId[]) =>
      ids
        .flatMap((id) => people.get(id) ?? [])
        .map((p) => ({
          id: p.id,
          givenName: p.givenName,
          familyName: p.familyName,
          ...(p.arabicName && { arabicName: p.arabicName }),
        }))
        .sort((a, b) => a.familyName.localeCompare(b.familyName));
    return {
      read: named(reached.filter((p) => read.has(p))),
      unread: named(reached.filter((p) => !read.has(p))),
    };
  }),
  remind: os.announcements.remind.handler(async ({ context, input }) => {
    const { row, reached, read } = await readMarks(context, input.id);
    const unread = reached.filter((p) => !read.has(p));
    if (unread.length > 0)
      await context.notify?.({ title: row.title, body: row.body, people: unread });
    return { reminded: unread.length };
  }),
  delete: os.announcements.delete.handler(async ({ context, input }) => {
    const { row } = await changeable(context, input.id);
    await context.db.delete(t.announcement).where(eq(t.announcement.id, row.id));
    return { ok: true };
  }),
};
