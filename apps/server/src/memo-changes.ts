// Changes to a memo that went out (issue 859). Each sent item keeps what its readers were last told.
// Everything else is worked out when asked: what is true now (the item, and its linked event as the
// calendar has it), who has it, and whether a notice is due. So a change and its way back, or ten
// quick edits, or a restarted job, can't send a second one.
import { isSchoolEvent, PersonId, type Audience, type MemoAudience } from "@school-os/contract";
import { and, eq, gte, inArray, sql } from "drizzle-orm";
import { reachOf, seesEvent, withAccess, type Viewer } from "./access.ts";
import { recipients } from "./announcements.ts";
import { record } from "./audit.ts";
import { addDays, now as instantNow, schoolNow } from "./clock.ts";
import { schoolSchema as t, type SchoolDb } from "./db/index.ts";
import type { MemoSeen, MemoTelling, MemoTiming, MemoTold } from "./db/school-schema.ts";
import { guardianLinks, type NewNotice } from "./notifications.ts";

type Row = typeof t.memoItem.$inferSelect;
type Reach = Awaited<ReturnType<typeof reachOf>>;
type Now = MemoTelling & { removed: boolean };

/** The actor on the audit entry of a notice the server sent. */
const SYSTEM = PersonId.parse("system");

/** The linked events these rows name that are still shared events. */
async function linkedEvents(db: SchoolDb, rows: Pick<Row, "when">[]) {
  const ids = rows.flatMap(({ when }) => (when?.kind === "event" ? [when.eventId] : []));
  const found = ids.length
    ? await db.select().from(t.calendarEvent).where(inArray(t.calendarEvent.id, ids))
    : [];
  return new Map(found.filter(isSchoolEvent).map((e) => [e.id, e]));
}
type Events = Awaited<ReturnType<typeof linkedEvents>>;

/** A day of the item's own is for everyone who gets the item: its audience is the only limit. */
const SCHOOL: Audience = { scope: "school" };

/**
 * May this reader see a day shown to `seenBy`? The calendar's own rule, so the page, the preview and
 * the notices can't disagree. Unknown: no.
 */
export const seesDay = (viewer: Viewer, reach: Reach, seenBy: Audience | undefined) =>
  seenBy !== undefined &&
  seesEvent(viewer, { id: "", ownerId: null, kind: "event", audience: seenBy }, reach);

/** The day and time a row has now: its own day, or its linked event's. None once it is taken out. */
function nowOf(row: Row, events: Events): Now {
  const { audience, when, removedAt } = row;
  const base = { audience, removed: Boolean(removedAt) };
  if (removedAt || !when) return { ...base, when: null };
  if (when.kind === "day")
    return {
      ...base,
      when: {
        start: `${when.day}T00:00:00`,
        end: `${when.day}T23:59:00`,
        allDay: true,
        seenBy: SCHOOL,
      },
    };
  const event = events.get(when.eventId);
  if (!event) return { ...base, when: null };
  const { startsAt: start, endsAt: end, allDay } = event;
  return { ...base, when: { start, end, allDay, seenBy: event.audience } };
}

/** Stored JSON comes back with its keys in another order, so values are compared key-sorted. */
const stable = (value: unknown) =>
  JSON.stringify(value, (_key, v: unknown) =>
    v && typeof v === "object" && !Array.isArray(v)
      ? Object.fromEntries(Object.entries(v).toSorted(([a], [b]) => a.localeCompare(b)))
      : v,
  ) ?? "";

/** Taken out is taken out, whoever it was for and whatever its day. */
const keyOf = (n: Now) => (n.removed ? "removed" : stable([n.audience, n.when]));

/** The day and time alone: a change of who may see it, with the same day, is not news. */
const timing = (w: MemoTiming | null) => w && `${w.start} ${w.end} ${w.allDay}`;

/** Who has the part with its day: its own readers, and those of the event it is linked to. */
const seenBy = (n: Now) => stable([n.audience, n.when?.seenBy]);

const toldAs = (told: MemoTold): Now => {
  const last = told.had.at(-1);
  return {
    audience: last?.audience ?? { scope: "staff" },
    removed: Boolean(told.removed),
    when: told.removed ? null : (last?.when ?? null),
  };
};

/** Records what a row says now as told, without a notice: it has just gone out. */
export async function initTold(db: SchoolDb, rows: Row[]) {
  const sent = rows.filter((r) => r.status === "published" && !r.told);
  const events = await linkedEvents(db, sent);
  const done = new Map<string, Row>();
  for (const row of sent) {
    const { audience, when } = nowOf(row, events);
    const told: MemoTold = { had: [{ audience, when }] };
    // oxlint-disable-next-line no-await-in-loop -- a memo has a handful of items
    await db.update(t.memoItem).set({ told }).where(eq(t.memoItem.id, row.id));
    done.set(row.id, { ...row, told });
  }
  return rows.map((r) => done.get(r.id) ?? r);
}

/** Who a set of parts reaches; students' guardians are resolved when the notices are stored. */
export async function reachOfParts(db: SchoolDb, rows: Pick<Row, "audience">[], today: string) {
  const staff = new Set<PersonId>();
  const students = new Set<PersonId>();
  const guardiansOf = new Set<PersonId>();
  const reached = await Promise.all(
    rows.map(async ({ audience }) => ({
      to: "to" in audience ? audience.to : "both",
      ...(await recipients(db, audience, today)),
    })),
  );
  for (const r of reached) {
    for (const id of r.staff) staff.add(id);
    if (r.to !== "parents") for (const id of r.students) students.add(id);
    if (r.to !== "students") for (const id of r.students) guardiansOf.add(id);
  }
  return { staff: [...staff], students: [...students], guardiansOf: [...guardiansOf] };
}

/** The people a part reaches: staff, students and the guardians who take notices. */
async function readers(db: SchoolDb, audience: MemoAudience, today: string) {
  const reach = await reachOfParts(db, [{ audience }], today);
  const links = await guardianLinks(db, reach.guardiansOf);
  return new Set<PersonId>([
    ...reach.staff,
    ...reach.students,
    ...links.filter((l) => l.receivesNotices).map((l) => l.id),
  ]);
}

/**
 * Which of these people may see a day shown to an audience. Their reach is worked out only when the
 * school as a whole wouldn't do.
 */
async function sight(db: SchoolDb, ids: PersonId[], days: (MemoSeen | null)[], today: string) {
  const narrow = days.some((d) => d?.seenBy && d.seenBy.scope !== "school");
  const viewers = new Map<PersonId, { viewer: Viewer; reach: Reach }>();
  if (narrow && ids.length) {
    const rows = await db.select().from(t.person).where(inArray(t.person.id, ids));
    await Promise.all(
      (await withAccess(db, rows, { today })).map(async (viewer) => {
        const reach = await reachOf({ db, viewer, today });
        viewers.set(viewer.id, { viewer, reach });
      }),
    );
  }
  /** The day as this person may know it. */
  return (id: PersonId, day: MemoSeen | null) => {
    const who = viewers.get(id);
    if (!day?.seenBy) return null;
    if (day.seenBy.scope === "school") return day;
    return who && seesDay(who.viewer, who.reach, day.seenBy) ? day : null;
  };
}

const over = (when: MemoTiming | null, at: string) =>
  !when || (when.allDay ? when.end.slice(0, 10) < at.slice(0, 10) : when.end < at);

const LOCALES = { en: "en-US", ar: "ar-u-nu-latn" } as const;
type Lang = keyof typeof LOCALES;

/** "Friday, December 18", with its times when it isn't all day; wall-clock text, so read as UTC. */
function said(when: MemoTiming, lang: Lang) {
  const at = (iso: string, options: Intl.DateTimeFormatOptions) =>
    new Intl.DateTimeFormat(LOCALES[lang], { ...options, timeZone: "UTC" }).format(
      new Date(`${iso}Z`),
    );
  const day = (iso: string) => at(iso, { weekday: "long", month: "long", day: "numeric" });
  const hour = (iso: string) => at(iso, { hour: "numeric", minute: "2-digit" });
  const first = day(when.start);
  const last = day(when.end);
  if (when.allDay) return first === last ? first : `${first} – ${last}`;
  return first === last
    ? `${first}, ${hour(when.start)} – ${hour(when.end)}`
    : `${first} ${hour(when.start)} – ${last} ${hour(when.end)}`;
}

type Line = Record<Lang, string>;

/** One change as one reader hears it, or nothing. `heading` is left out for one not to be named. */
function line(
  kind: "moved" | "added" | "dropped" | "back" | "out",
  heading: string | undefined,
  was: MemoTiming | null,
  now: MemoTiming | null,
): Line {
  const make = (lang: Lang) => {
    const a = was ? said(was, lang) : "";
    const b = now ? said(now, lang) : "";
    const en = {
      moved: `“${heading}” moved from ${a} to ${b}.`,
      added: `“${heading}” is now on ${b}.`,
      dropped: `“${heading}” is no longer on ${a}.`,
      back: `“${heading}” is back in the memo, on ${b}.`,
      out: heading
        ? `“${heading}” was taken out of the memo. It was on ${a}.`
        : `An item was taken out of your memo. It was on ${a}.`,
    };
    const ar = {
      moved: `انتقل «${heading}» من ${a} إلى ${b}.`,
      added: `صار موعد «${heading}» ${b}.`,
      dropped: `لم يعد «${heading}» في ${a}.`,
      back: `عاد «${heading}» إلى المذكرة، وموعده ${b}.`,
      out: heading
        ? `أُزيل «${heading}» من المذكرة. كان موعده ${a}.`
        : `أُزيل بند من مذكرتك. كان موعده ${a}.`,
    };
    return lang === "en" ? en[kind] : ar[kind];
  };
  return { en: make("en"), ar: make("ar") };
}

/**
 * What one settled change says to each person it concerns. Whether a day is over is judged when the
 * change began to wait (`judged`), so our own waiting never drops one.
 */
async function linesOf(
  db: SchoolDb,
  row: Row,
  told: MemoTold,
  now: Now,
  { judged, today }: { judged: string; today: string },
) {
  const before = toldAs(told);
  const had = await readers(db, before.audience, today);
  const addressed = await readers(db, now.audience, today);
  const has = now.removed ? new Set<PersonId>() : addressed;
  const known = await sight(db, [...new Set([...had, ...has])], [before.when, now.when], today);
  const lines = new Map<PersonId, Line>();
  // Someone who gains the part is new to it: nothing changed for them. Someone who had it, was told
  // it was taken out and has it again, is told it is back.
  const earlier = await Promise.all(
    told.had.slice(0, -1).map((h) => readers(db, h.audience, today)),
  );
  for (const id of new Set(earlier.flatMap((ids) => [...ids]))) {
    if (had.has(id) || !has.has(id)) continue;
    const is = known(id, now.when);
    if (is && !over(is, judged)) lines.set(id, line("back", row.heading, null, is));
  }
  for (const id of had) {
    const was = known(id, before.when);
    if (has.has(id)) {
      const is = known(id, now.when);
      if (timing(was) === timing(is) || (over(was, judged) && over(is, judged))) continue;
      const kind = !is ? "dropped" : was ? "moved" : told.removed ? "back" : "added";
      lines.set(id, line(kind, row.heading, was, is));
    } else if (was && !over(was, judged)) {
      // Taken out altogether: named unless the checker said not to. Narrowed away from this
      // reader: never named, so nothing written for others reaches them.
      const name = now.removed && addressed.has(id) && !told.hideHeading ? row.heading : undefined;
      lines.set(id, line("out", name, was, null));
    }
  }
  return lines;
}

/** A change waiting to be told, with the row it is on. */
type Pending = { row: Row; told: MemoTold; now: Now; next: NonNullable<MemoTold["next"]> };

/**
 * Notes which of these sent rows now differ from what their readers were told, and since when. Run
 * in the transaction that changes them or their event, so the moment is the change's own.
 */
export async function noteChanges(db: SchoolDb, rows: Row[]) {
  const events = await linkedEvents(db, rows);
  const on = await schoolNow(db);
  const instant = instantNow().toISOString();
  const pending: Pending[] = [];
  for (const row of rows) {
    const { told } = row;
    if (!told) continue;
    const now = nowOf(row, events);
    const key = keyOf(now);
    const differs = key !== keyOf(toldAs(told));
    const next = differs
      ? told.next?.key === key
        ? told.next
        : { key, since: instant, first: told.next?.first ?? instant, on: told.next?.on ?? on }
      : undefined;
    if (next !== told.next)
      // oxlint-disable-next-line no-await-in-loop -- only items that changed
      await db
        .update(t.memoItem)
        .set({ told: { ...told, next } })
        .where(eq(t.memoItem.id, row.id));
    if (next) pending.push({ row, told: { ...told, next }, now, next });
  }
  return pending;
}

/** `noteChanges`, for the sent items linked to a calendar event that was just saved or deleted. */
export async function noteEventChange(db: SchoolDb, eventId: string) {
  // The sweep's own lock (memo-schedule.ts `lockMemo`), so the two never write `told` at once.
  await db.execute(sql`select pg_advisory_xact_lock(hashtext('memo'))`);
  await noteChanges(
    db,
    await db
      .select()
      .from(t.memoItem)
      .where(
        and(eq(t.memoItem.status, "published"), sql`${t.memoItem.when}->>'eventId' = ${eventId}`),
      ),
  );
}

/** No change waits longer than this for another one still being made. */
const LONGEST_WAIT = 60;
/** A day or time this close doesn't wait out the school's time, only long enough to bundle. */
const SOON_HOURS = 2;
const URGENT_WAIT = 2;
/** Today's part never waits longer than this, whatever the school chose. */
const TODAY_WAIT = 10;

/** The share of `when` that falls on `date`, to see whether a change touches it. */
function onDate(when: MemoTiming | null, date: string) {
  const [from, to] = [`${date}T00:00:00`, `${date}T23:59:00`];
  if (!when || when.start > to || when.end < from) return "";
  return `${when.start > from ? when.start : from} ${when.end < to ? when.end : to}`;
}

/**
 * Whether a change can't wait out the school's time: a start, old or new, is today or within two
 * hours, or today's part changed. Within an hour of a notice about the part, only a start still
 * ahead and within two hours does, so edit after edit doesn't send notice after notice.
 */
function urgent({ told, now, next }: Pending, at: string, recent: boolean) {
  const date = next.on.slice(0, 10);
  const soon = new Date(Date.parse(`${at}Z`) + SOON_HOURS * 3_600_000).toISOString().slice(0, 19);
  const [was, is] = [toldAs(told).when, now.when];
  const near = [was, is].some(
    (w) =>
      w &&
      !over(w, next.on) &&
      w.start <= soon &&
      (recent ? w.start > next.on : w.start >= `${date}T00:00:00`),
  );
  return near || (!recent && onDate(was, date) !== onDate(is, date));
}

/**
 * Which waiting changes go now. All of them once nothing has changed for `wait` minutes, or the
 * oldest has waited an hour. Before that, only those on today that have had their short wait, and the
 * urgent ones.
 */
function due(pending: Pending[], wait: number, at: string) {
  const elapsed = (instant: string) => (instantNow().getTime() - Date.parse(instant)) / 60_000;
  if (
    pending.every((p) => elapsed(p.next.since) >= wait) ||
    pending.some((p) => elapsed(p.next.first) >= Math.max(wait, LONGEST_WAIT))
  )
    return pending;
  const date = at.slice(0, 10);
  // Measured from the first change too, so edit after edit sends one notice each time, not none.
  const today = (p: Pending) =>
    [toldAs(p.told).when, p.now.when].some((w) => onDate(w, date)) &&
    (elapsed(p.next.since) >= Math.min(wait, TODAY_WAIT) || elapsed(p.next.first) >= TODAY_WAIT);
  return pending.filter(
    (p) =>
      today(p) ||
      (elapsed(p.next.since) >= Math.min(wait, URGENT_WAIT) &&
        urgent(p, at, Boolean(p.told.toldAt) && elapsed(p.told.toldAt ?? "") < LONGEST_WAIT)),
  );
}

/** A year: no item links further ahead. shortcut: widen it if a memo is ever sent that early. */
const WATCHED_DAYS = 366;

/**
 * The server's sweep: the notices due for sent items that changed, one per person and memo week.
 * Changes made together make one notice; see `due` for how long they wait.
 */
export async function tellChanges(
  tx: SchoolDb,
  { schoolId, wait }: { schoolId: string; wait: number },
  at: string,
): Promise<NewNotice[]> {
  const since = addDays(at.slice(0, 10), -WATCHED_DAYS);
  const rows = await initTold(
    tx,
    await tx
      .select()
      .from(t.memoItem)
      .where(and(eq(t.memoItem.status, "published"), gte(t.memoItem.weekOf, since))),
  );
  const sending = due(await noteChanges(tx, rows), wait, at);
  if (!sending.length) return [];

  const people = new Map<string, Map<PersonId, Line[]>>();
  // Who hears that they gained or lost something today, by memo week: they don't wait for quiet hours.
  const date = at.slice(0, 10);
  const atOnce = new Set<string>();
  for (const { row, told, now, next: waiting } of sending) {
    // oxlint-disable-next-line no-await-in-loop -- only items that changed
    const lines = await linesOf(tx, row, told, now, {
      judged: waiting.on,
      today: date,
    });
    const week = people.get(row.weekOf) ?? new Map<PersonId, Line[]>();
    people.set(row.weekOf, week);
    const was = toldAs(told);
    const isToday = onDate(now.when, date);
    const touchesToday =
      onDate(was.when, date) !== isToday || (isToday !== "" && seenBy(was) !== seenBy(now));
    for (const [id, text] of lines) {
      week.set(id, [...(week.get(id) ?? []), text]);
      if (touchesToday) atOnce.add(`${row.weekOf} ${id}`);
    }
    const last = told.had.at(-1);
    const telling: MemoTelling = { audience: now.audience, when: now.when };
    // A moved event changes what readers see without an edit: the item still says so. A day of its
    // own only changes by an edit, which has said when.
    const moved =
      !now.removed && row.when?.kind === "event" && timing(last?.when ?? null) !== timing(now.when);
    const next: MemoTold = {
      had: now.removed || stable(last) === stable(telling) ? told.had : [...told.had, telling],
      removed: now.removed,
      hideHeading: told.hideHeading,
      movedAt: moved ? waiting.on : told.movedAt,
      movedFor: moved ? last?.audience : told.movedFor,
      editedFrom: told.editedFrom,
      toldAt: lines.size ? instantNow().toISOString() : told.toldAt,
    };
    // oxlint-disable-next-line no-await-in-loop -- only items that changed
    await tx.update(t.memoItem).set({ told: next }).where(eq(t.memoItem.id, row.id));
    if (lines.size)
      // oxlint-disable-next-line no-await-in-loop -- one entry per changed item
      await record(tx, {
        schoolId,
        actorId: SYSTEM,
        subjectId: row.id,
        action: "memo.changeNotified",
        weekOf: row.weekOf,
        heading: row.heading,
        before: last?.when?.start ?? null,
        after: now.when?.start ?? null,
        people: lines.size,
      });
  }

  // People who hear the same thing share one notice.
  return [...people].flatMap(([weekOf, readersOf]) => {
    const same = new Map<string, { lines: Line[]; ids: PersonId[]; now: boolean }>();
    for (const [id, lines] of readersOf) {
      const now = atOnce.has(`${weekOf} ${id}`);
      const key = stable([lines, now]);
      const group = same.get(key) ?? { lines, ids: [], now };
      group.ids.push(id);
      same.set(key, group);
    }
    const week = (lang: Lang) =>
      said({ start: `${weekOf}T00:00:00`, end: `${weekOf}T00:00:00`, allDay: true }, lang);
    return [...same.values()].map(({ lines, ids, now }) => ({
      title: `Memo change, week of ${week("en")}`,
      body: lines.map((l) => l.en).join("\n"),
      translations: {
        ar: {
          title: `تغيير في مذكرة أسبوع ${week("ar")}`,
          body: lines.map((l) => l.ar).join("\n"),
        },
      },
      path: `/memo?week=${weekOf}`,
      people: ids,
      atOnce: now,
    }));
  });
}
