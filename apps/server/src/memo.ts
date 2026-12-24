// The weekly memo (issue 481): staff add items (all of them, or those the school chooses), a reviewer checks them, they go out
// at the school's time or by hand (memo-schedule.ts), and each reader gets only the published items
// whose audience reaches them (docs/privacy.md).
import { ORPCError } from "@orpc/server";
import {
  canAnnounce,
  holds,
  MemoSettings,
  PersonId,
  reachOf,
  type MemoAudience,
  type MemoItem,
  type MemoPlace,
  type MemoWhen,
} from "@school-os/contract";
import {
  and,
  asc,
  eq,
  inArray,
  isNotNull,
  isNull,
  ne,
  or,
  sql,
  type Column,
  type SQL,
  not,
} from "drizzle-orm";
import {
  authed,
  can,
  mustExist,
  reachOf as viewerReach,
  type SignedIn,
  type Viewer,
} from "./access.ts";
import { reachedBy, reachFilter } from "./announcements.ts";
import * as audit from "./audit.ts";
import { settingsOf } from "./groups.ts";
import { seenSchoolEvents } from "./calendar.ts";
import { addDays, school as schoolRow, schoolNow as stamp } from "./clock.ts";
import { peopleById } from "./core.ts";
import { schoolSchema as t, type SchoolDb } from "./db/index.ts";
import type { MemoSeen, MemoUndo } from "./db/school-schema.ts";
import { eatersOf } from "./lunch.ts";
import {
  addByAt,
  awaitingCheck,
  seenGroups,
  toldAbout,
  changeNotice,
  dateTrouble,
  lockMemo,
  mondayOf,
  movable,
  needsChange,
  noSchool,
  openWeek,
  readyIn,
  release,
  runs,
  sendsAt,
  weekRow,
  withinLate,
} from "./memo-schedule.ts";
import { initTold, noteChanges, reachOfParts, seesDay } from "./memo-changes.ts";
import { guardianLinks } from "./notifications.ts";
import { refuseStaleList } from "./versions.ts";

const os = authed;
type Row = typeof t.memoItem.$inferSelect;

const mayReview = (p: Viewer) => holds(p, "reviewMemo");

/**
 * A staff group is picked only by someone the school lets see the groups for this, and a group that
 * isn't a class only by who may post an announcement to it; a part that already goes to one keeps it.
 */
async function groupMustExist(
  { db, viewer }: SignedIn,
  audience: MemoAudience,
  saved?: MemoAudience,
) {
  if (audience.scope !== "staffGroup" && audience.scope !== "group") return;
  const kept = saved?.scope === audience.scope && saved.groupId === audience.groupId;
  if (audience.scope === "group") {
    // Kept even once the group is deleted, so a sent part's words can still be corrected.
    if (kept && saved.scope === "group" && saved.to === audience.to) return;
    // NOT_FOUND, not FORBIDDEN: nobody learns here that a private group exists.
    if (!canAnnounce(viewer, audience)) throw new ORPCError("NOT_FOUND");
  } else if (!kept && !mayReview(viewer) && !holds(viewer, "contributeToMemo"))
    throw new ORPCError("FORBIDDEN");
  const table = audience.scope === "group" ? t.studentGroup : t.staffGroup;
  const [group] = await db
    .select({ id: table.id })
    .from(table)
    .where(eq(table.id, audience.groupId));
  if (!group) throw new ORPCError("NOT_FOUND");
}

/** The rows of an audience column that name no group hidden from this person. Undefined: all. */
async function unhidden(context: SignedIn, a: Column | SQL) {
  const ids = await seenGroups(context);
  return (
    ids && or(sql`${a}->>'scope' is distinct from 'group'`, inArray(sql`${a}->>'groupId'`, ids))
  );
}

/** A new link must be to a shared event its writer sees; a kept one may since have gone. */
async function eventMustExist(context: SignedIn, when: MemoWhen | undefined, saved?: MemoWhen) {
  if (when?.kind !== "event") return;
  if (saved?.kind === "event" && saved.eventId === when.eventId) return;
  if (!(await seenSchoolEvents(context, [when.eventId])).has(when.eventId))
    throw new ORPCError("NOT_FOUND");
}

/** The pages a button may open for this person, by the same rules as the pages themselves. */
async function placesFor(context: SignedIn, children?: Viewer[]) {
  const places = new Set<MemoPlace>(["surveys", "calendar"]);
  const { viewer } = context;
  if (can.useConferences(viewer)) places.add("conferences");
  if ((await eatersOf(context, children)).length > 0) places.add("lunch");
  return places;
}

/** A removed item is there only to be put back. */
async function found(context: SignedIn, id: string, removed = false) {
  const [row] = await context.db.select().from(t.memoItem).where(eq(t.memoItem.id, id));
  if (!row || (row.removedAt && !removed)) throw new ORPCError("NOT_FOUND");
  const { audience, authorId } = row;
  if (audience.scope === "group" && authorId !== context.viewer.id) {
    const ids = await seenGroups(context);
    if (ids && !ids.includes(audience.groupId)) throw new ORPCError("NOT_FOUND");
  }
  return row;
}

/** Stored JSON comes back with its keys in another order than what was sent. */
const sorted = (value: object | null) =>
  value && Object.entries(value).toSorted(([a], [b]) => a.localeCompare(b));

/** What the item's form saves, which is its version: an older editor can't save over a newer one. */
const formOf = (i: {
  heading: string;
  body: string;
  audience: MemoAudience;
  when?: MemoWhen | null | undefined;
  button?: MemoPlace | null | undefined;
}) => [i.heading, i.body, sorted(i.audience), sorted(i.when ?? null), i.button ?? null];

/**
 * What its editor must have seen before saving over it: that it has gone out (a change reaches
 * readers as "Updated"), or was sent back (with a note).
 */
const newsOf = (status: Row["status"]) =>
  status === "published" ? "sent" : status === "returned" ? "back" : "";

const versionOfItem = (row: Parameters<typeof formOf>[0] & { status: Row["status"] }) =>
  newsOf(row.status) + JSON.stringify(formOf(row));

/** What undoes the change about to be made to `row`. */
const undoOf = (row: Row, by: PersonId, at: string): MemoUndo => ({
  token: crypto.randomUUID(),
  by,
  at,
  before: {
    weekOf: row.weekOf,
    heading: row.heading,
    body: row.body,
    audience: row.audience,
    when: row.when,
    button: row.button,
    status: row.status,
    note: row.note,
    editedAt: row.editedAt,
    movedFrom: row.movedFrom,
    writerTold: row.writerTold,
    removedAt: row.removedAt,
  },
});

/**
 * The items this person may undo the last action on: a checker any, a writer their own removal.
 * None once the memo it was in, or is in, went out or closed after the action.
 */
async function undoable(db: SchoolDb, rows: Row[], viewer: Viewer) {
  const theirs = rows.flatMap((row) => {
    const { undo, authorId } = row;
    const may = mayReview(viewer) || (undo?.by === viewer.id && authorId === viewer.id);
    // A sent one can only be put back after it was taken out, and only by a checker.
    const open = row.status !== "published" || (Boolean(row.removedAt) && mayReview(viewer));
    return undo && may && open ? [{ row, undo }] : [];
  });
  if (!theirs.length) return new Set<string>();
  const weeks = await db
    .select()
    .from(t.memoWeek)
    .where(
      inArray(
        t.memoWeek.weekOf,
        theirs.flatMap(({ row, undo }) => [row.weekOf, undo.before.weekOf]),
      ),
    );
  return new Set(
    theirs
      .filter(
        ({ row, undo }) =>
          row.status === "published" ||
          !weeks.some(
            (w) =>
              (w.weekOf === row.weekOf || w.weekOf === undo.before.weekOf) &&
              w.outcome &&
              w.at &&
              w.at >= undo.at,
          ),
      )
      .map(({ row }) => row.id),
  );
}

/** Only a reviewer handles an item that isn't their own; to anyone else it isn't there. */
async function reviewable(context: SignedIn, id: string) {
  const row = await found(context, id);
  if (!mayReview(context.viewer))
    throw new ORPCError(row.authorId === context.viewer.id ? "FORBIDDEN" : "NOT_FOUND");
  return row;
}

/** Who the rows are for: the signed-in person, or the reader a reviewer previews the memo as. */
type Reader = {
  viewer: Viewer;
  reach: () => ReturnType<typeof viewerReach>;
  /** The rows of an audience column that are theirs. Undefined: all of them. */
  reaches: (audience: Column | SQL) => Promise<SQL | undefined>;
  events: (ids: string[]) => ReturnType<typeof seenSchoolEvents>;
  places: () => Promise<Set<MemoPlace>>;
};

const signedInReader = (context: SignedIn): Reader => ({
  viewer: context.viewer,
  reach: () => viewerReach(context),
  reaches: (audience) => memoReaches(context, audience),
  events: (ids) => seenSchoolEvents(context, ids),
  places: () => placesFor(context),
});

/**
 * The one rule for a sent part's past, as this reader may know it. A telling counts only if they
 * were in its audience (writers: every one), and its day only if they may see that day too. A part
 * with no telling of theirs was never theirs. `day`: the last one they may be told of.
 */
async function pastOf(db: SchoolDb, reader: Reader, ids: string[]) {
  const past = new Map<string, { day?: MemoSeen }>();
  if (!ids.length) return past;
  const m = t.memoItem;
  const { viewer } = reader;
  const theirs = await reader.reaches(sql`had.value->'audience'`);
  const rows = await db
    .select({ id: m.id, when: sql<MemoSeen | null>`had.value->'when'` })
    .from(m)
    .innerJoin(
      sql`jsonb_array_elements(${m.told}->'had') with ordinality as had(value, n)`,
      sql`true`,
    )
    .where(
      and(
        inArray(m.id, ids),
        mayReview(viewer) ? undefined : theirs && or(eq(m.authorId, viewer.id), theirs),
      ),
    )
    .orderBy(sql`had.n`);
  const reach = rows.length ? await reader.reach() : undefined;
  for (const { id, when } of rows) {
    const known = past.get(id) ?? {};
    if (reach && when && seesDay(viewer, reach, when.seenBy)) known.day = when;
    past.set(id, known);
  }
  return past;
}

/**
 * Whether this reader already had each part before its last edit, and before the last told move of
 * its linked event: someone only just added sees nothing as changed. Writers had every one.
 */
async function hadBefore(db: SchoolDb, reader: Reader, ids: string[]) {
  if (!ids.length) return new Map<string, { edit: boolean; move: boolean }>();
  const m = t.memoItem;
  const [edit, move] = await Promise.all([
    reader.reaches(sql`(${m.told}->'editedFrom')`),
    reader.reaches(sql`(${m.told}->'movedFor')`),
  ]);
  const rows = await db
    .select({
      id: m.id,
      authorId: m.authorId,
      // No edit noted: changed before this was kept, so for everyone who has it.
      edit: sql<boolean>`coalesce(${m.told}->'editedFrom' is null or ${edit ?? sql`true`}, false)`,
      move: sql<boolean>`coalesce(${move ?? sql`true`}, false)`,
    })
    .from(m)
    .where(inArray(m.id, ids));
  const writer = (authorId: PersonId) => mayReview(reader.viewer) || authorId === reader.viewer.id;
  return new Map(
    rows.map((r) => [
      r.id,
      writer(r.authorId) ? { edit: true, move: true } : { edit: r.edit, move: r.move },
    ]),
  );
}

/** Rows as one person gets them: a linked event and a button only when they may use them. */
async function items(
  context: SignedIn,
  rows: Row[],
  reader = signedInReader(context),
): Promise<MemoItem[]> {
  const { db } = context;
  const { viewer } = reader;
  const authors = await peopleById(db, [...new Set(rows.map((r) => r.authorId))]);
  const groupIds = rows.flatMap((r) =>
    r.audience.scope === "staffGroup" ? [r.audience.groupId] : [],
  );
  const groups = groupIds.length
    ? await db
        .select({ id: t.staffGroup.id, name: t.staffGroup.name })
        .from(t.staffGroup)
        .where(inArray(t.staffGroup.id, groupIds))
    : [];
  const memberGroups = await groupsNamed(context, rows);
  const events = await reader.events(
    rows.flatMap((r) => (r.when?.kind === "event" ? [r.when.eventId] : [])),
  );
  const places = rows.some((r) => r.button) ? await reader.places() : new Set<MemoPlace>();
  const held = await heldOf(db, rows);
  const undos = await undoable(db, rows, viewer);
  const { memoSettings } = await schoolRow(db);
  const waits = memoSettings.check ? undefined : await awaitingCheck(db, rows, memoSettings);
  const past = await pastOf(
    db,
    reader,
    rows.map((r) => r.id),
  );
  const had = await hadBefore(
    db,
    reader,
    rows.map((r) => r.id),
  );
  return Promise.all(
    rows.map(async ({ note, editedAt, movedFrom, when, button, removedAt, undo, told, ...r }) => {
      const author = mustExist(authors.get(r.authorId));
      const groupId = r.audience.scope === "staffGroup" ? r.audience.groupId : undefined;
      const member = r.audience.scope === "group" ? memberGroups(r.audience.groupId) : undefined;
      const groupName = member ? member.name : groups.find((g) => g.id === groupId)?.name;
      const writer = mayReview(viewer) || r.authorId === viewer.id;
      const event = when?.kind === "event" ? events.get(when.eventId) : undefined;
      const usable = button ? places.has(button) : false;
      const shownWhen: MemoItem["when"] | null =
        when?.kind !== "event"
          ? when
          : event
            ? {
                ...when,
                event: { startsAt: event.startsAt, endsAt: event.endsAt, allDay: event.allDay },
              }
            : writer
              ? when
              : null;
      const dated = when?.kind === "day" || Boolean(event);
      const notOn = dated ? undefined : past.get(r.id)?.day?.start;
      // A told move of the linked event marks it changed, for those who see either of its days.
      const before = had.get(r.id);
      const changedAt = [
        before?.edit ? editedAt : undefined,
        before?.move && (dated || notOn) ? told?.movedAt : undefined,
      ]
        .flatMap((at) => at ?? [])
        .toSorted()
        .at(-1);
      return {
        id: r.id,
        schoolId: r.schoolId,
        weekOf: r.weekOf,
        authorId: r.authorId,
        author: {
          givenName: author.givenName,
          familyName: author.familyName,
          ...(author.arabicName && { arabicName: author.arabicName }),
        },
        heading: r.heading,
        body: r.body,
        audience: r.audience,
        status: r.status,
        ...(shownWhen && { when: shownWhen }),
        ...(button && (usable || writer) && { button: { place: button, usable } }),
        ...(groupName && { groupName }),
        ...(member?.private && { privateGroup: true as const }),
        // A reviewer's words to the writer: never a reader's to see.
        ...(note && writer && { note }),
        ...(changedAt && { editedAt: changedAt }),
        ...(notOn && { notOn }),
        ...(movedFrom && writer && { movedFrom }),
        ...(held.has(r.id) && writer && { held: held.get(r.id) }),
        ...(removedAt && { removed: true as const }),
        ...(undo &&
          undos.has(r.id) && {
            undo: undo.token,
            ...(undo.before.weekOf !== r.weekOf && { undoFrom: undo.before.weekOf }),
          }),
        ...(writer && waits?.has(r.id) && { mustCheck: true as const }),
        ...(writer && { version: versionOfItem({ ...r, when, button }) }),
      };
    }),
  );
}

/** How each group these rows go to may be named to the signed-in person, and whether it is private. */
async function groupsNamed(context: SignedIn, rows: Pick<Row, "audience">[]) {
  const ids = rows.flatMap(({ audience }) =>
    audience.scope === "group" ? [audience.groupId] : [],
  );
  if (!ids.length) return () => undefined;
  const g = t.studentGroup;
  const groups = await context.db
    .select({ id: g.id, name: g.name, kindId: g.kindId })
    .from(g)
    .where(inArray(g.id, ids));
  const { kinds } = await settingsOf(context.db, context.schoolId);
  const told = await seenGroups(context);
  return (id: string) => {
    const group = groups.find((f) => f.id === id);
    return {
      name: !told || told.includes(id) ? group?.name : undefined,
      // A deleted group, or a kind since removed, counts as private.
      private: kinds.find((k) => k.id === group?.kindId)?.private !== false,
    };
  };
}

/** Which of these items are held from their memo now. One that is out never is. */
async function heldOf(db: SchoolDb, rows: Row[]) {
  const { memoSettings } = await schoolRow(db);
  return dateTrouble(
    db,
    rows.filter((r) => r.status !== "published"),
    memoSettings,
    await stamp(db),
  );
}

/** `weekOf`, or this week when it has passed: nothing unsent is put where nobody looks. */
const notPast = (weekOf: string, at: string) => {
  const thisWeek = mondayOf(at.slice(0, 10));
  return weekOf < thisWeek ? thisWeek : weekOf;
};

/**
 * The week an unsent item is in once it is approved or changed: its own, or the next open one when
 * that has closed or passed unsent. Held there, it shows under "Needs a change".
 */
async function settle(db: SchoolDb, row: Row) {
  const { memoSettings } = await schoolRow(db);
  const at = await stamp(db);
  const weekOf = await openWeek(db, notPast(row.weekOf, at), memoSettings, at);
  return weekOf === row.weekOf ? {} : { weekOf, movedFrom: null };
}

const one = async (context: SignedIn, row: Row | undefined) =>
  mustExist((await items(context, [mustExist(row)]))[0]);

/**
 * The announcements' rule for who an audience reaches, narrowed to the parents or the students when
 * a part is for only one of them. Undefined: everything, for someone who sees every notice.
 */
const forReaders = (viewer: Viewer, a: Column | SQL) =>
  or(
    // A group's "to" is families or staff, which the announcements rule has already applied.
    sql`${a}->>'scope' = 'group'`,
    inArray(sql`coalesce(${a}->>'to', 'both')`, ["both", ...can.memoReaderGroups(viewer)]),
  );

async function memoReaches(context: SignedIn, a: Column | SQL) {
  const reached = await reachedBy(context, a);
  // Someone who reads every notice still isn't told of a group hidden from them.
  return and(reached && and(reached, forReaders(context.viewer, a)), await unhidden(context, a));
}

/** The published audience, an author's own items and the review queue, removed ones too. */
async function readable(context: SignedIn) {
  const m = t.memoItem;
  const own = eq(m.authorId, context.viewer.id);
  if (mayReview(context.viewer)) {
    const shown = await unhidden(context, m.audience);
    return shown && or(own, shown);
  }
  return or(own, and(eq(m.status, "published"), await memoReaches(context, m.audience)));
}

/** What anyone finds by looking: never a removed item. Shared with search. */
export const readableMemo = async (context: SignedIn) =>
  and(isNull(t.memoItem.removedAt), await readable(context));

/**
 * The sent parts of a week that this reader had and no longer has: taken out, or narrowed away
 * from them. No text comes along. The day, and a heading if the remover chose to name it, only for
 * a removed part still addressed to them: one narrowed away may since say what isn't for them.
 */
async function takenOut(db: SchoolDb, weekOf: string, reader: Reader) {
  if (mayReview(reader.viewer)) return [];
  const m = t.memoItem;
  const has = await reader.reaches(m.audience);
  const rows = await db
    .select({
      id: m.id,
      heading: m.heading,
      removedAt: m.removedAt,
      told: m.told,
      still: sql<boolean>`${has ?? sql`true`}`,
    })
    .from(m)
    .where(
      and(
        eq(m.weekOf, weekOf),
        eq(m.status, "published"),
        ne(m.authorId, reader.viewer.id),
        or(isNotNull(m.removedAt), has ? not(has) : undefined),
      ),
    )
    .orderBy(asc(m.createdAt), asc(m.id));
  const past = await pastOf(
    db,
    reader,
    rows.map((r) => r.id),
  );
  return rows.flatMap(({ id, heading, removedAt, told, still }) => {
    const known = past.get(id);
    if (!known) return [];
    if (!removedAt || !still) return [{ id }];
    return [
      {
        id,
        ...(!told?.hideHeading && { heading }),
        ...(known.day && { on: known.day.start }),
      },
    ];
  });
}

export const memo = {
  week: os.memo.week.handler(async ({ context, input }) => {
    const { db, viewer } = context;
    const weekOf = mondayOf(input.weekOf ?? context.today);
    const m = t.memoItem;
    // And the author's own parts that left this week's memo unsent, so they see where those went;
    // on this week's page, also every item that needs a change, any a past week left unsent, and the
    // author's own in weeks to come. And what left this week by an action that can be undone.
    const current = weekOf === mondayOf(context.today);
    const where = and(
      or(
        eq(m.weekOf, weekOf),
        and(eq(m.movedFrom, weekOf), eq(m.authorId, viewer.id), ne(m.status, "published")),
        current ? ne(m.status, "published") : undefined,
        sql`${m.undo}->'before'->>'weekOf' = ${weekOf}`,
      ),
      await readable(context),
    );
    const seen = await db.select().from(m).where(where).orderBy(asc(m.createdAt), asc(m.id));
    const held = await heldOf(db, seen);
    const undos = await undoable(db, seen, viewer);
    const rows = seen.filter((r) => {
      const left = undos.has(r.id) && r.undo?.before.weekOf === weekOf;
      const here = r.weekOf === weekOf || left;
      // A removed item is there to be put back, or to tell its writer that a checker took it out.
      if (r.removedAt) {
        const taken = r.authorId === viewer.id && r.undo?.by !== viewer.id;
        return (
          // A sent one stays on its own week's page, however long ago it went.
          (undos.has(r.id) && (here || (current && r.status !== "published"))) ||
          (taken && (r.weekOf === weekOf || (current && r.weekOf > weekOf)))
        );
      }
      return (
        here ||
        (r.movedFrom === weekOf && r.authorId === viewer.id) ||
        needsChange(r, held) ||
        // Only this week's query reaches past its week: sent by hand, or older than sending, nothing
        // moves an old item, and its writer looks here for one that waits for a later memo.
        (current && r.status !== "published" && (r.weekOf < weekOf || r.authorId === viewer.id))
      );
    });
    const { memoSettings } = await schoolRow(db);
    const contributor = can.contributeToMemo(viewer, memoSettings);
    const grades = contributor
      ? await db
          .selectDistinct({ level: t.section.gradeLevel })
          .from(t.section)
          .orderBy(asc(t.section.gradeLevel))
      : [];
    return {
      weekOf,
      items: await items(context, rows),
      mayContribute: contributor,
      mayReview: mayReview(viewer),
      thisWeek: mondayOf(context.today),
      today: context.today,
      takenOut: await takenOut(db, weekOf, signedInReader(context)),
      gradeLevels: grades.map((g) => g.level),
      ...(contributor && { schedule: await scheduleOf(db, weekOf, await stamp(db)) }),
    };
  }),
  add: os.memo.add.handler(async ({ context, input }) => {
    const { db, viewer } = context;
    const { memoSettings: settings } = await schoolRow(db);
    if (!can.contributeToMemo(viewer, settings)) throw new ORPCError("FORBIDDEN");
    await groupMustExist(context, input.audience);
    await eventMustExist(context, input.when);
    const now = await stamp(db);
    const row = await db.transaction(async (tx) => {
      await lockMemo(tx);
      // A closed week takes no more parts, and after the last time to add one a part waits for the
      // next memo. A reviewer may still add to one that isn't closed.
      const weekFor = async (from: string): Promise<string> => {
        const open = await openWeek(tx, from, settings, now);
        return !mayReview(viewer) && settings.auto && now >= addByAt(open, settings)
          ? weekFor(addDays(open, 7))
          : open;
      };
      const [added] = await tx
        .insert(t.memoItem)
        .values({
          id: `memo-${crypto.randomUUID()}`,
          schoolId: context.schoolId,
          weekOf: await weekFor(notPast(mondayOf(input.weekOf), now)),
          authorId: viewer.id,
          heading: input.heading,
          body: input.body,
          audience: input.audience,
          when: input.when,
          button: input.button,
          // A reviewer's own item needs no second look. Where the school checks none, others stay
          // "submitted" and go out anyway (readyIn), so turning checking on holds them again. One
          // whose writer may no longer add without a check waits for a checker (awaitingCheck).
          status: mayReview(viewer) ? "approved" : "submitted",
          createdAt: now,
        })
        .returning();
      return added;
    });
    return one(context, row);
  }),
  edit: os.memo.edit.handler(async ({ context, input }) => {
    const { db, viewer } = context;
    const reviewer = mayReview(viewer);
    const updated = await db.transaction(async (tx) => {
      await lockMemo(tx);
      const inTx = { ...context, db: tx };
      // Read under the lock: a memo going out may just have sent or moved it.
      const read = await found(inTx, input.id);
      if (!reviewer && read.authorId !== viewer.id) throw new ORPCError("NOT_FOUND");
      // What readers saw before this change, for an item sent before that was recorded.
      const [row = read] = await initTold(tx, [read]);
      const needed = needsChange(row, await heldOf(tx, [row]));
      // Once approved, only a reviewer changes it, so nothing reaches readers unreviewed, unless it
      // is held and so can't go anywhere; where the school checks nothing, its author changes it
      // until it goes out. An author whose role was taken away changes nothing.
      const { memoSettings } = await schoolRow(tx);
      const theirs =
        needed || row.status === "submitted" || (!memoSettings.check && row.status === "approved");
      if (!reviewer && (!can.contributeToMemo(viewer, memoSettings) || !theirs))
        throw new ORPCError("FORBIDDEN");
      // Gone out or sent back since it was opened: refused even unchanged, so its editor hears first.
      if (input.version !== undefined) {
        const unseen = !input.version.startsWith(newsOf(row.status));
        refuseStaleList(
          { version: versionOfItem(row), contents: [unseen, formOf(row)] },
          [false, formOf(input)],
          input.version,
        );
      }
      await groupMustExist(inTx, input.audience, row.audience);
      await eventMustExist(inTx, input.when, row.when ?? undefined);
      const was = formOf(row);
      const is = formOf(input);
      const changed = (["heading", "text", "audience", "date", "button"] as const).filter(
        (_, i) => JSON.stringify(was[i]) !== JSON.stringify(is[i]),
      );
      const change = {
        heading: input.heading,
        body: input.body,
        audience: input.audience,
        when: input.when ?? null,
        button: input.button ?? null,
        // The author's change goes back into the queue; a published item shows "Updated".
        ...(!reviewer && { status: "submitted" as const, note: null }),
        ...(row.status === "published" &&
          changed.length && {
            editedAt: await stamp(tx),
            ...(row.told && { told: { ...row.told, editedFrom: row.audience } }),
          }),
      };
      const unsent = row.status !== "published";
      // A checker's change can be undone; the writer's own clears what could undo an earlier one.
      const undo = reviewer && unsent ? undoOf(row, viewer.id, await stamp(tx)) : null;
      const [saved] = await tx
        .update(t.memoItem)
        .set({ ...change, ...(unsent && (await settle(tx, row))), undo })
        .where(eq(t.memoItem.id, row.id))
        .returning();
      if (saved) await noteChanges(tx, [saved]);
      if (!unsent && changed.length)
        await audit.record(tx, {
          schoolId: context.schoolId,
          actorId: viewer.id,
          subjectId: row.id,
          action: "memo.itemChanged",
          weekOf: row.weekOf,
          heading: input.heading,
          changed,
        });
      return saved;
    });
    return one(context, updated);
  }),
  review: os.memo.review.handler(async ({ context, input }) => {
    const { db } = context;
    const { decision } = input;
    const { memoSettings } = await schoolRow(db);
    const at = await stamp(db);
    const updated = await db.transaction(async (tx) => {
      await lockMemo(tx);
      // Read under the lock: a memo going out may just have moved it.
      const row = await reviewable({ ...context, db: tx }, input.id);
      // One that is out stays as it went.
      if (row.status === "published") throw new ORPCError("FORBIDDEN");
      const change = await (async () => {
        if (decision.kind === "sendBack") {
          // Said now, whatever the school's settings; the sweep doesn't say it twice.
          await context.storeNotices?.(tx, [changeNotice(row)]);
          return { status: "returned" as const, note: decision.note, writerTold: true };
        }
        // A held item is checked, and stays held.
        if (decision.kind === "approve")
          return { status: "approved" as const, note: null, ...(await settle(tx, row)) };
        // A week later than this one's, or than its own when that is still to come.
        const next = addDays(notPast(row.weekOf, at), 7);
        const weekOf = await openWeek(tx, next, memoSettings, at);
        return { weekOf, movedFrom: null };
      })();
      const [changed] = await tx
        .update(t.memoItem)
        .set({ ...change, undo: undoOf(row, context.viewer.id, at) })
        .where(eq(t.memoItem.id, row.id))
        .returning();
      return changed;
    });
    return one(context, updated);
  }),
  remove: os.memo.remove.handler(async ({ context, input }) => {
    const { db, viewer, schoolId } = context;
    const updated = await db.transaction(async (tx) => {
      // With sending's lock: a removed item never goes out, and one that went isn't removed.
      await lockMemo(tx);
      const read = await found({ ...context, db: tx }, input.id);
      if (!mayReview(viewer) && read.authorId !== viewer.id) throw new ORPCError("NOT_FOUND");
      // Families have read a sent one: only a checker takes it out.
      if (read.status === "published" && !mayReview(viewer)) throw new ORPCError("FORBIDDEN");
      const [row = read] = await initTold(tx, [read]);
      const at = await stamp(tx);
      const [changed] = await tx
        .update(t.memoItem)
        .set({
          removedAt: at,
          undo: undoOf(row, viewer.id, at),
          ...(row.told && { told: { ...row.told, hideHeading: input.hideHeading } }),
        })
        .where(eq(t.memoItem.id, row.id))
        .returning();
      await audit.record(tx, {
        schoolId,
        actorId: viewer.id,
        subjectId: row.id,
        action: "memo.itemRemoved",
        weekOf: row.weekOf,
        heading: row.heading,
      });
      if (changed) await noteChanges(tx, [changed]);
      return changed;
    });
    return one(context, updated);
  }),
  undo: os.memo.undo.handler(async ({ context, input }) => {
    const { db, viewer, schoolId } = context;
    const updated = await db.transaction(async (tx) => {
      await lockMemo(tx);
      const row = await found({ ...context, db: tx }, input.id, true);
      if (!mayReview(viewer) && row.authorId !== viewer.id) throw new ORPCError("NOT_FOUND");
      // Somebody changed it since, or its memo went out.
      if (row.undo?.token !== input.token || (row.status === "published" && !row.removedAt))
        throw new ORPCError("CONFLICT");
      if (!mayReview(viewer) && row.undo.by !== viewer.id) throw new ORPCError("FORBIDDEN");
      if (!(await undoable(tx, [row], viewer)).has(row.id)) throw new ORPCError("CONFLICT");
      const [changed] = await tx
        .update(t.memoItem)
        .set({ ...row.undo.before, undo: null })
        .where(eq(t.memoItem.id, row.id))
        .returning();
      if (row.removedAt)
        await audit.record(tx, {
          schoolId,
          actorId: viewer.id,
          subjectId: row.id,
          action: "memo.itemRestored",
          weekOf: row.weekOf,
          heading: row.heading,
        });
      if (changed) await noteChanges(tx, [changed]);
      return changed;
    });
    return one(context, updated);
  }),
  needs: os.memo.needs.handler(async ({ context }) => {
    const { db, viewer } = context;
    const { memoSettings } = await schoolRow(db);
    const m = t.memoItem;
    const checks = mayReview(viewer);
    const rows = await db
      .select()
      .from(m)
      .where(
        and(
          isNull(m.removedAt),
          await readable(context),
          or(
            and(eq(m.authorId, viewer.id), eq(m.status, "returned")),
            checks ? eq(m.status, "submitted") : sql`false`,
          ),
        ),
      )
      .orderBy(asc(m.weekOf), asc(m.createdAt), asc(m.id));
    // A held one has nothing to approve until it is changed.
    const held = await heldOf(db, rows);
    const unchecked = await awaitingCheck(db, rows, memoSettings);
    const waiting = rows.filter((r) => checks && unchecked.has(r.id) && !held.has(r.id));
    // Somebody who can no longer add can't fix a sent-back one, so nothing waits on them.
    const fixes = can.contributeToMemo(viewer, memoSettings);
    const thisWeek = mondayOf(context.today);
    const first = waiting[0]?.weekOf;
    return {
      toCheck: waiting.length,
      ...(first && { checkWeekOf: first < thisWeek ? thisWeek : first }),
      sentBack: await items(
        context,
        rows.filter((r) => fixes && r.authorId === viewer.id && r.status === "returned"),
      ),
    };
  }),
  publish: os.memo.publish.handler(async ({ context, input }) => {
    const { db, viewer, schoolId, today } = context;
    if (!mayReview(viewer)) throw new ORPCError("FORBIDDEN");
    const weekOf = mondayOf(input.weekOf);
    const { memoSettings: settings } = await schoolRow(db);
    const at = await stamp(db);
    return db.transaction(async (tx) => {
      await lockMemo(tx);
      const ready = await tx.$count(t.memoItem, await readyIn(tx, weekOf, settings, at));
      // Nothing checked: send nothing and leave the parts where they are.
      if (!ready) {
        if ((await weekRow(tx, weekOf))?.outcome === "sent") throw new ORPCError("CONFLICT");
        return { published: 0, moved: 0 };
      }
      const done = await release(tx, weekOf, { schoolId, settings, by: viewer.id }, { at, today });
      if (!done) throw new ORPCError("CONFLICT");
      // With the week's claim: it is never left sent with nobody told.
      await context.storeNotices?.(tx, done.notices);
      // Counted as this person sees them: a private group's item isn't in the numbers.
      const [published, moved] = await Promise.all([
        toldAbout({ ...context, db: tx }, done.published),
        toldAbout({ ...context, db: tx }, done.moved),
      ]);
      return { published: published.length, moved: moved.length };
    });
  }),
  sendPlan: os.memo.sendPlan.handler(async ({ context, input }) => {
    const { db } = context;
    if (!mayReview(context.viewer)) throw new ORPCError("FORBIDDEN");
    const weekOf = mondayOf(input.weekOf);
    const { memoSettings } = await schoolRow(db);
    const at = await stamp(db);
    const ready = mustExist(await readyIn(db, weekOf, memoSettings, at));
    // The numbers are only of what this person may be told of; sending takes the hidden ones too.
    const shown = await unhidden(context, t.memoItem.audience);
    const rows = await db.select().from(t.memoItem).where(and(ready, shown));
    const unchecked = await db.$count(
      t.memoItem,
      and(await movable(db, weekOf, memoSettings, at), not(ready), shown),
    );
    const reach = await reachOfParts(db, rows, context.today);
    const links = await guardianLinks(db, reach.guardiansOf);
    return {
      parts: rows.length,
      unchecked,
      parents: new Set(links.filter((l) => l.receivesNotices).map((l) => l.id)).size,
      students: reach.students.length,
      staff: reach.staff.length,
    };
  }),
  preview: os.memo.preview.handler(async ({ context, input }) => {
    const { db, viewer, today } = context;
    if (!mayReview(viewer)) throw new ORPCError("FORBIDDEN");
    const kind = input.reader;
    const { memoSettings } = await schoolRow(db);
    // A made-up reader of that kind, never a real family: the audience and event rules below are the
    // ones a real reader's memo goes through.
    const person: Viewer = {
      ...viewer,
      id: PersonId.parse("memo-preview"),
      roles: [kind === "staff" ? "teacher" : kind],
      gradeLevel: input.gradeLevel ?? null,
      access: [],
    };
    const child: Viewer = { ...person, roles: ["student"] };
    const reach = reachOf(
      { person, today, teaches: new Set(), covers: new Set(), children: [] },
      kind === "staff" ? [] : [child],
      [],
      false,
    );
    const theirs = (audience: Column | SQL) =>
      and(
        reachFilter(audience, {
          everything: false,
          familyAlerts: false,
          staff: kind === "staff",
          staffGroupIds: [],
          families: [],
          runs: [],
          gradeLevels: reach.students.flatMap((s) => s.gradeLevel ?? []),
          sectionIds: [],
        }),
        forReaders(person, audience),
      );
    const weekOf = mondayOf(input.weekOf);
    const m = t.memoItem;
    const rows = await db
      .select()
      .from(m)
      .where(
        and(
          eq(m.weekOf, weekOf),
          // One taken out after it went is nobody's to get.
          isNull(m.removedAt),
          or(await readyIn(db, weekOf, memoSettings, await stamp(db)), eq(m.status, "published")),
          theirs(m.audience),
        ),
      )
      .orderBy(asc(m.createdAt), asc(m.id));
    const as = { ...context, viewer: person };
    const reader: Reader = {
      viewer: person,
      reach: () => Promise.resolve(reach),
      reaches: (audience) => Promise.resolve(theirs(audience)),
      events: (ids) => seenSchoolEvents(as, ids, reach),
      places: () => placesFor(as, kind === "parent" ? [child] : []),
    };
    return {
      items: await items(context, rows, reader),
      takenOut: await takenOut(db, weekOf, reader),
    };
  }),
  settings: os.memo.settings.handler(async ({ context }) => {
    can.changeSchoolSettings(context.viewer);
    return settingsView(context.db);
  }),
  setSettings: os.memo.setSettings.handler(async ({ context, input }) => {
    const { db, viewer, schoolId } = context;
    can.changeSchoolSettings(viewer);
    await audit.change(db, async (tx) => {
      const [row] = await tx.select().from(t.school).for("update");
      const stored = mustExist(row).memoSettings;
      const before = MemoSettings.parse(stored);
      const after = MemoSettings.parse({ ...before, ...input });
      if (MemoSettings.keyof().options.every((k) => before[k] === after[k]))
        return { result: after, audit: null };
      // A time already past when sending is turned on or moved never fires by itself.
      const moved =
        after.auto && (!before.auto || before.day !== after.day || before.time !== after.time);
      const now = await stamp(tx);
      const since = moved ? now : stored.since;
      // Turning it on starts with this week; earlier ones are left as they are.
      const from = after.auto && !before.auto ? mondayOf(now.slice(0, 10)) : stored.from;
      await tx
        .update(t.school)
        .set({ memoSettings: { ...after, ...(since && { since }), ...(from && { from }) } });
      return {
        result: after,
        audit: {
          schoolId,
          actorId: viewer.id,
          subjectId: schoolId,
          action: "memoSettings.changed",
          before,
          after,
        },
      };
    });
    return settingsView(db);
  }),
};

/** The stored settings, and where this week's items go once its send time passed with no outcome. */
async function settingsView(db: SchoolDb) {
  const { memoSettings: s } = await schoolRow(db);
  const at = await stamp(db);
  const week = mondayOf(at.slice(0, 10));
  const passed = runs(week, s) && sendsAt(week, s) <= at && !(await weekRow(db, week))?.outcome;
  return {
    ...MemoSettings.parse(s),
    ...(passed && { nextWeekOf: await openWeek(db, week, s, at) }),
  };
}

/** Where a week's memo stands: when it went or goes out, and the last time to add to it. */
async function scheduleOf(db: SchoolDb, weekOf: string, at: string) {
  const { memoSettings: s } = await schoolRow(db);
  const row = await weekRow(db, weekOf);
  const due = sendsAt(weekOf, s);
  const on = runs(weekOf, s);
  const passed = on && due <= at;
  // Inside its late window the sweep is about to send it; otherwise a passed week never goes.
  const never = passed && ((s.since !== undefined && due <= s.since) || !withinLate(due, at));
  return {
    checked: s.check,
    state: row?.outcome ?? (never ? ("missed" as const) : ("waiting" as const)),
    ...(row?.outcome && row.at && { at: row.at }),
    // Only a time still to come: a past one is never offered as when it goes out.
    ...(on && !passed && { sendsAt: due, addBy: addByAt(weekOf, s) }),
    noSchool: s.skipNoSchool && (await noSchool(db, weekOf)),
    changeWait: s.changeWait,
  };
}
