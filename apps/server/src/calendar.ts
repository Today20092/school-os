// The calendar with its iCal feeds (#36; loop 3 of the pilot, issue 131), served from PostgreSQL.
// The rules are docs/privacy.md's.
import { ORPCError } from "@orpc/server";
import {
  type CalendarEvent,
  type FeedEvent,
  hasNoRole,
  onOwnDueDates,
  type PersonId,
  SectionId,
  toICalendar,
} from "@school-os/contract";
import { and, asc, eq, gte, inArray, lt, or, sql } from "drizzle-orm";
import {
  type SignedIn,
  type Viewing,
  can,
  factsOf,
  inForceOn,
  mustExist,
  reachOf,
  seesEvent,
  authed,
  withAccess,
} from "./access.ts";
import * as audit from "./audit.ts";
import { addDays, school, schoolNow as stamp, schoolToday } from "./clock.ts";
import { conferenceMeetings } from "./conferences.ts";
import { peopleById, sectionsWhere } from "./core.ts";
import { schoolSchema as t, type SchoolDb } from "./db/index.ts";

const os = authed;
type PersonRow = typeof t.person.$inferSelect;
type EventRow = typeof t.calendarEvent.$inferSelect;

const toEvent = ({ public: _public, workKind, ownerId, ...e }: EventRow): CalendarEvent => ({
  ...e,
  ...(workKind && { workKind }),
  ...(ownerId && { ownerId }),
});

/** The assignment behind a work event: its id is "due-" or, for a test, "event-" and the assignment's. */
const lineItemIdOf = (e: { id: string; kind: string }) =>
  e.kind === "due" || e.kind === "exam" ? e.id.replace(/^(due|event)-/, "") : undefined;

/**
 * Calendar events the person sees on school dates from..to, both inclusive, each with the
 * children it is for when that is only some of them (see onOwnDueDates).
 */
async function datedFor(
  v: Viewing,
  from: string,
  to: string,
  studentId?: PersonId,
  includeOtherSections = false,
) {
  const { db, viewer: person } = v;
  if (includeOtherSections) can.seeOtherCalendarSections(person);
  const reach = await reachOf(v, studentId);
  const { teaches } = await factsOf(v);
  const studentIds = reach.students.map((s) => s.id);
  // Each child's work sits on their own due date, siblings in one class too (issues 197, 309).
  const dueDates = studentIds.length
    ? await db
        .select({
          lineItemId: t.dueDate.lineItemId,
          studentId: t.dueDate.studentId,
          dueAt: t.dueDate.dueAt,
        })
        .from(t.dueDate)
        .where(inArray(t.dueDate.studentId, studentIds))
    : [];
  const movedIds = [...new Set(dueDates.map((d) => d.lineItemId))];
  // Times are "YYYY-MM-DDTHH:MM:SS" text, so plain comparisons match whole days and use the index.
  const inWindow = and(
    gte(t.calendarEvent.endsAt, from),
    lt(t.calendarEvent.startsAt, addDays(to, 1)),
  );
  const rows = await db
    .select()
    .from(t.calendarEvent)
    .where(
      movedIds.length
        ? or(
            inWindow,
            inArray(
              t.calendarEvent.id,
              movedIds.flatMap((id) => [`due-${id}`, `event-${id}`]),
            ),
          )
        : inWindow,
    );
  const items = movedIds.length
    ? await db
        .select({ id: t.lineItem.id, dueAt: t.lineItem.dueAt, sectionId: t.lineItem.sectionId })
        .from(t.lineItem)
        .where(inArray(t.lineItem.id, movedIds))
    : [];
  const members = items.length
    ? await db
        .select({ personId: t.sectionMember.personId, sectionId: t.sectionMember.sectionId })
        .from(t.sectionMember)
        .where(
          and(
            inArray(t.sectionMember.personId, studentIds),
            inArray(
              t.sectionMember.sectionId,
              items.map((li) => li.sectionId),
            ),
            inForceOn(t.sectionMember.startsOn, t.sectionMember.endsOn, v.today),
          ),
        )
    : [];
  return rows
    .filter((e) => seesEvent(person, e, reach, studentId, includeOtherSections))
    .flatMap((row): { event: CalendarEvent; studentIds?: PersonId[] }[] => {
      const event = toEvent(row);
      const li = items.find((x) => x.id === lineItemIdOf(row));
      if (!li) return [{ event }];
      const ids = studentIds.filter((id) =>
        members.some((m) => m.personId === id && m.sectionId === li.sectionId),
      );
      // A teacher whose own child is in the class still sees the class's date.
      const classToo = !studentId && teaches.has(SectionId.parse(li.sectionId));
      return onOwnDueDates(event, li, ids, dueDates, classToo);
    })
    .filter(({ event: e }) => e.endsAt.slice(0, 10) >= from && e.startsAt.slice(0, 10) <= to)
    .concat((await conferenceMeetings(v, from, to, studentId)).map((event) => ({ event })))
    .sort((a, b) => a.event.startsAt.localeCompare(b.event.startsAt));
}

export const eventsFor = async (
  v: Viewing,
  from: string,
  to: string,
  studentId?: PersonId,
  includeOtherSections = false,
) =>
  (await datedFor(v, from, to, studentId, includeOtherSections)).map(({ event, studentIds }) =>
    studentIds ? { ...event, studentIds } : event,
  );

/** sectionId "" is the person's own feed; each class feed has its own token and its own reset. */
async function feedTokenOf(db: SchoolDb, personId: PersonId, sectionId: string, reset: boolean) {
  const token = crypto.randomUUID().replaceAll("-", "") + crypto.randomUUID().replaceAll("-", "");
  if (reset) {
    await db
      .insert(t.calendarFeed)
      .values({ personId, sectionId, token })
      .onConflictDoUpdate({
        target: [t.calendarFeed.personId, t.calendarFeed.sectionId],
        set: { token, fetchCount: 0, lastUsedAt: null },
      });
    return token;
  }
  await db.insert(t.calendarFeed).values({ personId, sectionId, token }).onConflictDoNothing();
  const [row] = await db
    .select()
    .from(t.calendarFeed)
    .where(and(eq(t.calendarFeed.personId, personId), eq(t.calendarFeed.sectionId, sectionId)));
  return mustExist(row).token;
}

/** Private feeds are on unless the admin turned them off school-wide or for any of the person's roles. */
const feedsOnFor = async (db: SchoolDb, person: PersonRow) => {
  const { feedSettings: f } = await school(db);
  return f.enabled && !person.roles.some((r) => f.offForRoles.includes(r));
};

/** A class the person is in today, or NOT_FOUND / FORBIDDEN. */
async function classOf(v: Viewing, sectionId: SectionId) {
  const [section] = await sectionsWhere(v.db, [sectionId]);
  if (!section) throw new ORPCError("NOT_FOUND");
  if (!(await reachOf(v)).sectionIds.has(section.id)) throw new ORPCError("FORBIDDEN");
  return section;
}

async function feedLink(context: SignedIn, sectionId: SectionId | undefined, reset = false) {
  const { db } = context;
  const person = context.viewer;
  if (!(await feedsOnFor(db, person))) throw new ORPCError("FORBIDDEN");
  if (sectionId) await classOf(context, sectionId);
  const token = await feedTokenOf(db, person.id, sectionId ?? "", reset);
  return { schoolId: context.schoolId, url: `${context.origin}/calendar/feed/${token}.ics` };
}

const toFeed = (e: CalendarEvent | EventRow, title = e.title): FeedEvent => ({
  id: e.id,
  title,
  start: e.startsAt,
  end: e.endsAt,
  allDay: e.allDay,
});

async function buildFeed(db: SchoolDb, name: string, filename: string, events: FeedEvent[]) {
  const s = await school(db);
  return {
    name,
    filename,
    // shortcut: UIDs use the school ID as host, so they stay stable if the school moves host.
    ics: toICalendar({
      name,
      host: `${s.id}.school-os`,
      timeZone: s.timeZone,
      stamp: await stamp(db),
      events,
    }),
  };
}

/** Everything the person sees, a year ahead; a parent's class dates name the child. No grades, no notes. */
async function personalFeed(v: Viewing) {
  const { db, viewer: person, today } = v;
  const { students, sectionIds, forChildren } = await reachOf(v);
  const { teaches } = await factsOf(v);
  const sections = await sectionsWhere(db, [...sectionIds]);
  const dated = await datedFor(v, addDays(today, -30), addDays(today, 365));
  const events = dated.flatMap(({ event: e, studentIds: only }) => {
    const a = e.audience;
    const section = a.scope === "section" ? sections.find((s) => s.id === a.sectionId) : undefined;
    // A class the parent teaches shows as the teacher sees it, unless the date is their child's own.
    if (!forChildren || !section || (!only?.length && teaches.has(section.id))) return [toFeed(e)];
    return students
      .filter((st) => section.studentIds.includes(st.id))
      .filter((st) => !only || only.includes(st.id))
      .map((st) => ({ ...toFeed(e, `${st.givenName}: ${e.title}`), id: `${e.id}-${st.id}` }));
  });
  const s = await school(db);
  return buildFeed(
    db,
    `${s.shortName}: ${person.givenName} ${person.familyName}`,
    "my-school-calendar.ics",
    events,
  );
}

/** School events an admin marked public. Never class or personal events, so never a student's name. */
async function publicFeed(db: SchoolDb) {
  const rows = await db
    .select()
    .from(t.calendarEvent)
    .where(eq(t.calendarEvent.public, true))
    .orderBy(asc(t.calendarEvent.startsAt));
  return buildFeed(
    db,
    (await school(db)).name,
    "school-events.ics",
    rows.filter((e) => e.audience.scope === "school" && !e.ownerId).map((e) => toFeed(e)),
  );
}

/** The feed behind a secret link, counting the fetch so a leaked link can be spotted; undefined if unknown. */
export async function feedForToken(db: SchoolDb, token: string) {
  const [row] = await db
    .update(t.calendarFeed)
    .set({ fetchCount: sql`${t.calendarFeed.fetchCount} + 1`, lastUsedAt: sql`now()` })
    .where(eq(t.calendarFeed.token, token))
    .returning();
  if (!row) return undefined;
  const found = (await peopleById(db, [row.personId])).get(row.personId);
  const [person] = found ? await withAccess(db, [found]) : [];
  if (!person || hasNoRole(person) || !(await feedsOnFor(db, person))) return undefined;
  // No session here: the feed's token stands in for the signed-in person.
  const viewing = { db, viewer: person, today: await schoolToday(db) };
  if (!row.sectionId) return personalFeed(viewing);
  // Leaving the class stops its feed.
  const section = await classOf(viewing, SectionId.parse(row.sectionId)).catch(() => undefined);
  return section && classFeed(db, section);
}

/** The public school feed, or undefined until an admin turns it on (#36). */
export async function publicFeedIfOn(db: SchoolDb) {
  return (await school(db)).feedSettings.publicFeed ? publicFeed(db) : undefined;
}

/** One class's events, over the same window as the personal feed. */
async function classFeed(db: SchoolDb, section: Awaited<ReturnType<typeof classOf>>) {
  const today = (await stamp(db)).slice(0, 10);
  const a = t.calendarEvent.audience;
  const rows = await db
    .select()
    .from(t.calendarEvent)
    .where(
      and(
        sql`${a}->>'scope' = 'section'`,
        sql`${a}->>'sectionId' = ${section.id}`,
        gte(t.calendarEvent.endsAt, addDays(today, -30)),
        lt(t.calendarEvent.startsAt, addDays(today, 366)),
      ),
    )
    .orderBy(asc(t.calendarEvent.startsAt));
  return buildFeed(
    db,
    section.courseName,
    `${section.id}.ics`,
    rows.map((e) => toFeed(e)),
  );
}

export const calendar = {
  events: os.calendar.events.handler(async ({ context, input }) =>
    eventsFor(context, input.from, input.to, input.studentId, input.includeOtherSections),
  ),
  sections: os.calendar.sections.handler(async ({ context }) => {
    const { students, sectionIds } = await reachOf(context);
    const sections = await sectionsWhere(context.db, [...sectionIds]);
    return sections.map((s) => ({
      id: s.id,
      courseName: s.courseName,
      gradeLevel: s.gradeLevel,
      studentIds: students.filter((st) => s.studentIds.includes(st.id)).map((st) => st.id),
    }));
  }),
  createPersonal: os.calendar.createPersonal.handler(async ({ context, input }) => {
    const startsAt = `${input.date}T${input.time ?? "00:00"}:00`;
    const [row] = await context.db
      .insert(t.calendarEvent)
      .values({
        id: `event-personal-${crypto.randomUUID()}`,
        schoolId: context.schoolId,
        title: input.title,
        startsAt,
        endsAt: input.time ? startsAt : `${input.date}T23:59:00`,
        allDay: !input.time,
        audience: { scope: "school" },
        kind: "personal",
        ownerId: context.viewer.id,
      })
      .returning();
    return toEvent(mustExist(row));
  }),
  feed: os.calendar.feed.handler(async ({ context, input }) => {
    const { db } = context;
    if (input.scope === "public") return publicFeed(db);
    if (input.scope === "me") return personalFeed(context);
    if (!input.sectionId) throw new ORPCError("NOT_FOUND");
    return classFeed(db, await classOf(context, input.sectionId));
  }),
  feedLink: os.calendar.feedLink.handler(({ context, input }) =>
    feedLink(context, input?.sectionId),
  ),
  resetFeed: os.calendar.resetFeed.handler(({ context, input }) =>
    feedLink(context, input?.sectionId, true),
  ),
  feedSettings: os.calendar.feedSettings.handler(async ({ context }) => {
    can.setFeeds(context.viewer);
    return (await school(context.db)).feedSettings;
  }),
  setFeedSettings: os.calendar.setFeedSettings.handler(async ({ context, input }) => {
    const actor = context.viewer;
    can.setFeeds(actor);
    const { schoolId } = context;
    await audit.change(context.db, async (tx) => {
      const [before] = await tx
        .select({ feedSettings: t.school.feedSettings })
        .from(t.school)
        .where(eq(t.school.id, schoolId))
        .for("update");
      await tx.update(t.school).set({ feedSettings: input }).where(eq(t.school.id, schoolId));
      return {
        result: null,
        audit: {
          schoolId,
          actorId: actor.id,
          subjectId: schoolId,
          action: "feeds.changed",
          before: mustExist(before).feedSettings,
          after: input,
        },
      };
    });
    return input;
  }),
};
