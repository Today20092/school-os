// Lunch orders (issue 487), the first part of the cafeteria module. The office sets each week's
// menu, deadline and any late-order time; families order for their children and staff for
// themselves until then; the office sees every order. Ordering only: no prices are charged here.
// Whether anyone orders, when ordering closes and who may order are the school's choice
// (lunch_settings): families and staff until Friday noon by default.
import { ORPCError } from "@orpc/server";
import {
  holds,
  lunchClosesAt,
  type LunchEater,
  LunchSettings,
  type LunchWeek,
  USUAL_LUNCH_CLOSING,
} from "@school-os/contract";
import { and, asc, eq, gt, gte, inArray, lt, ne, or, sql } from "drizzle-orm";
import {
  atSchool,
  authed,
  can,
  childrenOf,
  isAtSchool,
  lastDayOf,
  type SignedIn,
  type Viewer,
} from "./access.ts";
import * as audit from "./audit.ts";
import { addDays, schoolNow } from "./clock.ts";
import { excluded, schoolSchema as t, type SchoolDb } from "./db/index.ts";

import { contentsVersion, NONE, refuseStaleList } from "./versions.ts";
import { recordMatch, rankedText, type SearchTerms } from "./search-query.ts";
const os = authed;
const DEFAULTS: LunchSettings = {
  way: "orderAhead",
  closing: USUAL_LUNCH_CLOSING.week,
  orderers: ["families", "staff"],
};

/** Holds `key` until the transaction ends. */
const lock = (tx: Pick<SchoolDb, "execute">, key: string) =>
  tx.execute(sql`select pg_advisory_xact_lock(hashtext(${key}))`);

/** "2026-12-11T12:00" from a field, stored like every other wall time: "2026-12-11T12:00:00". */
const stored = (wallTime: string) => `${wallTime}:00`;
const shown = (wallTime: string) => wallTime.slice(0, 16);

/** How the school does lunch. */
async function lunchSettingsOf(db: Pick<SchoolDb, "select">): Promise<LunchSettings> {
  const [row] = await db.select().from(t.lunchSettings);
  return row ? LunchSettings.parse(row) : DEFAULTS;
}

/** The settings as their page shows them, with the orders a change would leave waiting. */
async function settingsView(db: SchoolDb, today: string) {
  const [settings, futureOrders] = await Promise.all([
    lunchSettingsOf(db),
    db.$count(t.lunchOrder, gte(t.lunchOrder.date, today)),
  ]);
  return { ...settings, futureOrders };
}

/**
 * Who this viewer may order for: themself as staff, their children as a parent, if the school allows
 * it. Nobody where the school only shows a menu.
 */
export async function eatersOf(v: SignedIn, children?: Viewer[]): Promise<LunchEater[]> {
  const { db, viewer } = v;
  const { way, orderers: allowed } = await lunchSettingsOf(db);
  if (way === "menuOnly") return [];
  const staff = allowed.includes("staff") && can.orderLunchForSelf(viewer) ? [viewer] : [];
  const kids =
    allowed.includes("families") && can.orderLunchForChildren(viewer)
      ? // No lunch is ordered for a child who left (issue 925).
        (children ?? (await childrenOf(db, viewer.id)).filter((k) => isAtSchool(k, v.today)))
      : [];
  return [...staff, ...kids].map((p) => ({
    personId: p.id,
    name: `${p.givenName} ${p.familyName}`,
    // A child who is leaving is ordered for up to their last day (issue 948).
    ...(p.leftOn && kids.includes(p) && { lastDay: lastDayOf(p.leftOn) }),
  }));
}

/** When a stored week closes, as the contract says it. */
function closingOf(week: typeof t.lunchWeek.$inferSelect) {
  const deadline = week.dayClosing ?? (week.deadline && shown(week.deadline));
  // The table's check keeps one of the two.
  if (!deadline) throw new ORPCError("INTERNAL_SERVER_ERROR");
  return { deadline, ...(week.reopenUntil !== null && { reopenUntil: shown(week.reopenUntil) }) };
}

const isOpen = (week: typeof t.lunchWeek.$inferSelect, date: string, now: string) =>
  date >= now.slice(0, 10) && now < lunchClosesAt(closingOf(week), date);

type Meal = { date: string; name: string; caterer: string; priceCents: number };

/** What the week's editor saves, without the meals' IDs, so a meal saved twice reads the same. */
const contentsOfWeek = (week: {
  deadline: LunchWeek["deadline"];
  reopenUntil?: string | undefined;
  options: readonly Meal[];
}) => [
  // Stored JSON comes back with its keys in another order.
  typeof week.deadline === "string" ? week.deadline : `${week.deadline.day} ${week.deadline.time}`,
  week.reopenUntil ?? null,
  week.options
    .map((o) => JSON.stringify([o.date, o.name, o.caterer, o.priceCents]))
    .toSorted((a, b) => a.localeCompare(b)),
];

/** With the IDs: a meal replaced by a like one still changes what an open editor may save. */
const versionOfWeek = (week: LunchWeek) =>
  contentsVersion([
    contentsOfWeek(week),
    week.options.map((o) => o.id).toSorted((a, b) => a.localeCompare(b)),
  ]);

/** Only for those who may save over it: ordering lunch doesn't change it. */
const withVersion = (week: LunchWeek): LunchWeek => ({ ...week, version: versionOfWeek(week) });

/** Weeks whose last day is today or later, soonest first, or the one starting on `startsOn`. */
async function weeksFrom(db: SchoolDb, today: string, startsOn?: string): Promise<LunchWeek[]> {
  const weeks = await db
    .select()
    .from(t.lunchWeek)
    .where(
      startsOn ? eq(t.lunchWeek.startsOn, startsOn) : gte(t.lunchWeek.startsOn, addDays(today, -6)),
    )
    .orderBy(asc(t.lunchWeek.startsOn));
  const options = weeks.length
    ? await db
        .select()
        .from(t.lunchOption)
        .where(
          inArray(
            t.lunchOption.startsOn,
            weeks.map((w) => w.startsOn),
          ),
        )
        .orderBy(asc(t.lunchOption.date), asc(t.lunchOption.name))
    : [];
  const [now, { way }] = await Promise.all([schoolNow(db), lunchSettingsOf(db)]);
  return weeks.map((w) => {
    const meals = options
      .filter((o) => o.startsOn === w.startsOn)
      .map(({ id, date, name, caterer, priceCents }) => ({ id, date, name, caterer, priceCents }));
    const days = way === "menuOnly" ? [] : [...new Set(meals.map((o) => o.date))];
    return {
      startsOn: w.startsOn,
      ...closingOf(w),
      openDays: days.filter((date) => isOpen(w, date, now)),
      options: meals,
    };
  });
}

export const lunch = {
  menus: os.lunch.menus.handler(async ({ context }) => {
    const { db, today } = context;
    const found = await weeksFrom(db, today);
    const weeks = holds(context.viewer, "manageLunch") ? found.map(withVersion) : found;
    const [{ way }, orderFor] = await Promise.all([lunchSettingsOf(db), eatersOf(context)]);
    const first = weeks[0]?.startsOn;
    const orders =
      first && orderFor.length
        ? await db
            .select({
              personId: t.lunchOrder.personId,
              date: t.lunchOrder.date,
              optionId: t.lunchOrder.optionId,
            })
            .from(t.lunchOrder)
            .where(
              and(
                inArray(
                  t.lunchOrder.personId,
                  orderFor.map((e) => e.personId),
                ),
                gte(t.lunchOrder.date, first),
              ),
            )
        : [];
    return { way, weeks, orderFor, orders };
  }),

  order: os.lunch.order.handler(async ({ context, input }) => {
    const { db, schoolId, viewer } = context;
    if (!(await eatersOf(context)).some((e) => e.personId === input.personId))
      throw new ORPCError("FORBIDDEN");
    const o = t.lunchOption;
    // The week this day's choice belongs to: the new option's, or the one being cleared.
    const [option] = input.optionId
      ? await db
          .select()
          .from(o)
          .where(and(eq(o.id, input.optionId), eq(o.date, input.date)))
      : await db
          .select({ startsOn: o.startsOn })
          .from(t.lunchOrder)
          .innerJoin(o, eq(o.id, t.lunchOrder.optionId))
          .where(and(eq(t.lunchOrder.personId, input.personId), eq(t.lunchOrder.date, input.date)));
    if (!option) {
      if (input.optionId) throw new ORPCError("NOT_FOUND");
      return { ok: true };
    }
    await db.transaction(async (tx) => {
      // Read with a share lock, before any other: a change to the last day waits for this order.
      const [eater] = await tx
        .select({ leftOn: t.person.leftOn })
        .from(t.person)
        .where(eq(t.person.id, input.personId))
        .for("share");
      if (input.optionId && eater?.leftOn && input.date >= eater.leftOn)
        throw new ORPCError("CONFLICT");
      // The same lock as saveWeek, so an option can't be removed while it is being ordered.
      await lock(tx, `lunch-week:${option.startsOn}`);
      const [week] = await tx
        .select()
        .from(t.lunchWeek)
        .where(eq(t.lunchWeek.startsOn, option.startsOn));
      if (!week || !isOpen(week, input.date, await schoolNow(tx))) throw new ORPCError("CONFLICT");
      const key = and(eq(t.lunchOrder.personId, input.personId), eq(t.lunchOrder.date, input.date));
      if (!input.optionId) {
        await tx.delete(t.lunchOrder).where(key);
        return;
      }
      // The option may have gone, or moved day, since it was read outside the lock.
      const [still] = await tx
        .select({ id: o.id })
        .from(o)
        .where(and(eq(o.id, input.optionId), eq(o.date, input.date)));
      if (!still) throw new ORPCError("NOT_FOUND");
      await tx
        .insert(t.lunchOrder)
        .values({
          personId: input.personId,
          date: input.date,
          schoolId,
          optionId: input.optionId,
          orderedBy: viewer.id,
        })
        .onConflictDoUpdate({
          target: [t.lunchOrder.personId, t.lunchOrder.date],
          set: { optionId: input.optionId, orderedBy: viewer.id },
        });
    });
    return { ok: true };
  }),

  saveWeek: os.lunch.saveWeek.handler(async ({ context, input }) => {
    const { db, schoolId, today } = context;
    can.manageLunch(context.viewer);
    const { startsOn, version } = input;
    const lastDay = addDays(startsOn, 6);
    if (input.options.some((x) => x.date < startsOn || x.date > lastDay))
      throw new ORPCError("BAD_REQUEST");
    const o = t.lunchOption;
    await db.transaction(async (tx) => {
      await lock(tx, "lunch-weeks");
      await lock(tx, `lunch-week:${startsOn}`);
      if (version !== undefined) {
        const [week] = await weeksFrom(tx, today, startsOn);
        const mine = contentsOfWeek(input);
        const theirs = week ? contentsOfWeek(week) : NONE;
        refuseStaleList(
          { version: week ? versionOfWeek(week) : NONE, contents: theirs },
          mine,
          version,
        );
        // Already holds this: writing again would give new meals new IDs for nothing.
        if (JSON.stringify(theirs) === JSON.stringify(mine)) return;
      }
      // Weeks never share a day, so each day has one menu and one deadline.
      const [overlap] = await tx
        .select({ startsOn: t.lunchWeek.startsOn })
        .from(t.lunchWeek)
        .where(
          and(
            ne(t.lunchWeek.startsOn, startsOn),
            gt(t.lunchWeek.startsOn, addDays(startsOn, -7)),
            lt(t.lunchWeek.startsOn, addDays(startsOn, 7)),
          ),
        )
        .limit(1);
      if (overlap) throw new ORPCError("CONFLICT");
      const week = {
        ...(typeof input.deadline === "string"
          ? { deadline: stored(input.deadline), dayClosing: null }
          : { deadline: null, dayClosing: input.deadline }),
        reopenUntil: input.reopenUntil ? stored(input.reopenUntil) : null,
      };
      await tx
        .insert(t.lunchWeek)
        .values({ startsOn, schoolId, ...week })
        .onConflictDoUpdate({ target: t.lunchWeek.startsOn, set: week });
      const before = await tx.select().from(o).where(eq(o.startsOn, startsOn));
      const ids = input.options.flatMap((x) => (x.id ? [x.id] : []));
      // An id sent twice would make the one upsert below fail.
      if (new Set(ids).size < ids.length) throw new ORPCError("BAD_REQUEST");
      const unknown = ids.filter((id) => !before.some((b) => b.id === id));
      if (unknown.length) {
        // With a version, an id no week has is a meal someone removed since: it is added again.
        const elsewhere =
          version === undefined ||
          (await tx.select({ id: o.id }).from(o).where(inArray(o.id, unknown)).limit(1)).length > 0;
        if (elsewhere) throw new ORPCError("BAD_REQUEST");
      }
      const options = input.options.map(({ id, ...meal }) =>
        id && !unknown.includes(id) ? { ...meal, id } : meal,
      );
      const kept = new Map(options.flatMap((x) => ("id" in x ? [[x.id, x]] : [])));
      // Removing an option, or moving it to another day, would lose or misplace someone's order.
      const touched = before.filter((b) => kept.get(b.id)?.date !== b.date).map((b) => b.id);
      if (touched.length) {
        const [ordered] = await tx
          .select({ id: t.lunchOrder.optionId })
          .from(t.lunchOrder)
          .where(inArray(t.lunchOrder.optionId, touched))
          .limit(1);
        if (ordered) throw new ORPCError("CONFLICT");
        const gone = before.filter((b) => !kept.has(b.id)).map((b) => b.id);
        if (gone.length) await tx.delete(o).where(inArray(o.id, gone));
      }
      // Every kept id belongs to this week (checked above), so one upsert updates or adds each.
      if (options.length)
        await tx
          .insert(o)
          .values(
            options.map((x) => ({
              id: "id" in x ? x.id : `lunch-${crypto.randomUUID()}`,
              schoolId,
              startsOn,
              date: x.date,
              name: x.name,
              caterer: x.caterer,
              priceCents: x.priceCents,
            })),
          )
          .onConflictDoUpdate({
            target: o.id,
            set: {
              date: excluded(o.date),
              name: excluded(o.name),
              caterer: excluded(o.caterer),
              priceCents: excluded(o.priceCents),
            },
          });
    });
    const [saved] = await weeksFrom(db, today, startsOn);
    if (!saved) throw new ORPCError("INTERNAL_SERVER_ERROR");
    return withVersion(saved);
  }),

  list: os.lunch.list.handler(async ({ context, input }) => {
    const { db } = context;
    can.manageLunch(context.viewer);
    const rows = await db
      .select({
        personId: t.lunchOrder.personId,
        date: t.lunchOrder.date,
        optionId: t.lunchOrder.optionId,
        meal: t.lunchOption.name,
        caterer: t.lunchOption.caterer,
        givenName: t.person.givenName,
        familyName: t.person.familyName,
        arabicName: t.person.arabicName,
        gradeLevel: t.person.gradeLevel,
      })
      .from(t.lunchOrder)
      .innerJoin(t.lunchOption, eq(t.lunchOption.id, t.lunchOrder.optionId))
      .innerJoin(t.person, eq(t.person.id, t.lunchOrder.personId))
      // Nobody cooks for someone who left; days already served stay on the list (issue 925).
      .where(
        and(
          eq(t.lunchOption.startsOn, input.startsOn),
          or(atSchool(context.today), lt(t.lunchOrder.date, context.today)),
        ),
      )
      .orderBy(asc(t.lunchOrder.date), asc(t.person.familyName), asc(t.person.givenName));
    return rows.map((r) => ({
      personId: r.personId,
      date: r.date,
      optionId: r.optionId,
      meal: r.meal,
      caterer: r.caterer,
      name: `${r.givenName} ${r.familyName}`,
      ...(r.arabicName && { arabicName: r.arabicName }),
      // Staff have no grade, so they list as staff.
      ...(r.gradeLevel !== null && { gradeLevel: r.gradeLevel }),
    }));
  }),

  settings: os.lunch.settings.handler(async ({ context }) => {
    can.manageLunch(context.viewer);
    return settingsView(context.db, context.today);
  }),

  saveSettings: os.lunch.saveSettings.handler(async ({ context, input }) => {
    const { db, schoolId, viewer, today } = context;
    can.manageLunch(viewer);
    await audit.change(db, async (tx) => {
      // Before the first save there is no row to lock.
      await lock(tx, "lunch-settings");
      const before = await lunchSettingsOf(tx);
      const next = LunchSettings.parse({ ...before, ...input });
      const after = { ...next, orderers: [...new Set(next.orderers)] };
      if (JSON.stringify(before) === JSON.stringify(after)) return { result: null, audit: null };
      await tx
        .insert(t.lunchSettings)
        .values({ schoolId, ...after })
        .onConflictDoUpdate({ target: t.lunchSettings.schoolId, set: after });
      return {
        result: null,
        audit: {
          schoolId,
          actorId: viewer.id,
          subjectId: schoolId,
          action: "lunchSettings.changed",
          before,
          after,
        },
      };
    });
    return settingsView(db, today);
  }),
};

/** Only menu choices the lunch page still shows this person. No orders, eaters or prices in results. */
export async function searchMeals(c: SignedIn, q: SearchTerms) {
  const meal = t.lunchOption;
  const rows = await c.db
    .select()
    .from(meal)
    .where(and(gte(meal.date, c.today), recordMatch(q, "meal", meal.id, meal.name, meal.caterer)))
    .orderBy(asc(meal.date), asc(meal.name));
  if (!rows.length) return [];
  // Everyone reads a menu nobody orders from.
  if ((await lunchSettingsOf(c.db)).way === "orderAhead" && !(await eatersOf(c)).length) return [];
  return rows.map((r) =>
    rankedText(
      q,
      { kind: "meal", id: r.id, title: r.name, href: "/lunch#meal-" + r.date },
      [r.date, r.caterer].filter(Boolean).join(" · "),
    ),
  );
}
