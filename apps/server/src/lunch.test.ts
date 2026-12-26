// Needs PostgreSQL: set CONTROL_DATABASE_URL (CI does). Lunch orders (issue 487): families order for
// their own children and staff for themselves until the deadline; only the office sets menus and
// sees every order; the school chooses who may order.
import { ORPCError } from "@orpc/client";
import { DEMO } from "@school-os/fake-data";
import { afterAll, beforeAll, expect, it } from "vitest";
import { describePostgres } from "./testing.ts";
import { FAKE_SCHOOL_NOW, serverAs, suiteDatabases } from "./test-databases.ts";

describePostgres("lunch orders on PostgreSQL", () => {
  let app: typeof import("./app.ts").app;
  let index: typeof import("./db/index.ts");
  let clock: typeof import("./clock.ts");
  const dbs = suiteDatabases("lunch");

  beforeAll(async () => {
    process.env["CONTROL_DATABASE_URL"] = dbs.url("control");
    clock = await import("./clock.ts");
    clock.setNow(FAKE_SCHOOL_NOW);
    index = await import("./db/index.ts");
    ({ app } = await import("./app.ts"));
    const { seed } = await import("./db/seed.ts");
    await seed({ hostname: "localhost", databaseUrl: dbs.url("a") });
  }, 120_000);

  afterAll(async () => {
    clock.setNow(undefined);
    await index.closeAll();
    await dbs.drop();
  }, 60_000);

  const as = serverAs(() => app);
  const code = (p: Promise<unknown>) =>
    p.then(
      () => "ok",
      (e: unknown) => (e instanceof ORPCError ? e.code : String(e)),
    );
  // The seeded week starts on Monday 2026-12-14 and closes Friday 2026-12-11 at noon.
  const monday = "2026-12-14";

  it("a parent orders and changes only for their own children; staff for themselves; a student not at all", async () => {
    const parent = as(DEMO.parent);
    const menus = await parent.lunch.menus();
    expect(menus.weeks.map((w) => [w.startsOn, w.openDays.length])).toEqual([[monday, 5]]);
    expect(menus.orderFor.map((e) => e.personId)).toContain(DEMO.studentK5);
    expect(menus.orderFor.map((e) => e.personId)).not.toContain(DEMO.parent);
    expect(menus.orders).toEqual([
      { personId: DEMO.studentK5, date: monday, optionId: "lunch-1-1" },
    ]);

    await parent.lunch.order({ personId: DEMO.studentK5, date: monday, optionId: "lunch-1-2" });
    await parent.lunch.order({
      personId: DEMO.studentK5,
      date: "2026-12-15",
      optionId: "lunch-2-1",
    });
    await parent.lunch.order({ personId: DEMO.studentK5, date: "2026-12-15", optionId: null });
    expect((await parent.lunch.menus()).orders).toEqual([
      { personId: DEMO.studentK5, date: monday, optionId: "lunch-1-2" },
    ]);
    // An option belongs to its own day.
    expect(
      await code(
        parent.lunch.order({ personId: DEMO.studentK5, date: monday, optionId: "lunch-2-1" }),
      ),
    ).toBe("NOT_FOUND");
    // Another family's child, and the teacher's own lunch.
    const mine = new Set(menus.orderFor.map((e) => e.personId));
    const people = await index.schoolDb(dbs.url("a")).select().from(index.schoolSchema.person);
    const other = people.find((p) => p.roles.includes("student") && !mine.has(p.id))!;
    for (const personId of [other.id, DEMO.teacher])
      expect(
        await code(parent.lunch.order({ personId, date: monday, optionId: "lunch-1-1" })),
      ).toBe("FORBIDDEN");

    const teacher = as(DEMO.teacher);
    expect((await teacher.lunch.menus()).orderFor.map((e) => e.personId)).toEqual([DEMO.teacher]);
    expect(
      await code(
        teacher.lunch.order({ personId: DEMO.studentK5, date: monday, optionId: "lunch-1-1" }),
      ),
    ).toBe("FORBIDDEN");

    const student = as(DEMO.studentHigh);
    expect((await student.lunch.menus()).orderFor).toEqual([]);
    expect(
      await code(
        student.lunch.order({ personId: DEMO.studentHigh, date: monday, optionId: "lunch-1-1" }),
      ),
    ).toBe("FORBIDDEN");
  });

  it("closes at the deadline, and the office can reopen it for a set time", async () => {
    const office = as(DEMO.office);
    const parent = as(DEMO.parent);
    const order = () =>
      code(
        parent.lunch.order({ personId: DEMO.studentK5, date: "2026-12-16", optionId: "lunch-3-1" }),
      );
    // Friday 2026-12-11 at 1 pm in the school's time zone (New York), an hour past the deadline.
    clock.setNow("2026-12-11T18:00:00Z");
    const { timeZone } = await clock.school(index.schoolDb(dbs.url("a")));
    try {
      expect(clock.wallTimeIn(timeZone).slice(0, 13)).toBe("2026-12-11T13");
      expect((await parent.lunch.menus()).weeks[0]?.openDays).toEqual([]);
      expect(await order()).toBe("CONFLICT");
      const [week] = (await office.lunch.menus()).weeks;
      await office.lunch.saveWeek({ ...week!, reopenUntil: "2026-12-11T15:00" });
      expect(await order()).toBe("ok");
    } finally {
      clock.setNow(FAKE_SCHOOL_NOW);
    }
  });

  it("only people who manage lunch set menus and see the list, and an ordered option can't be removed", async () => {
    const office = as(DEMO.office);
    for (const who of [DEMO.teacher, DEMO.billing, DEMO.parent]) {
      expect(await code(as(who).lunch.list({ startsOn: monday }))).toBe("FORBIDDEN");
      expect(await code(as(who).lunch.settings())).toBe("FORBIDDEN");
      expect(
        await code(
          as(who).lunch.saveWeek({
            startsOn: "2026-12-21",
            deadline: "2026-12-18T12:00",
            options: [],
          }),
        ),
      ).toBe("FORBIDDEN");
    }

    const list = await office.lunch.list({ startsOn: monday });
    const kid = list.find((r) => r.personId === DEMO.studentK5 && r.date === monday);
    expect(kid?.gradeLevel).toEqual(expect.any(Number));
    expect(list.find((r) => r.personId === DEMO.teacher)?.gradeLevel).toBeUndefined();
    // Each row carries its meal as saved now, so a printout never names it from an older menu.
    const [menu] = (await office.lunch.menus()).weeks;
    const ordered = menu!.options.find((o) => o.id === kid!.optionId);
    expect(kid).toMatchObject({ meal: ordered!.name, caterer: ordered!.caterer });

    const [week] = (await office.lunch.menus()).weeks;
    const withoutOrdered = { ...week!, options: week!.options.filter((o) => o.id !== "lunch-1-2") };
    expect(await code(office.lunch.saveWeek(withoutOrdered))).toBe("CONFLICT");
    const moved = week!.options.map((o) =>
      o.id === "lunch-1-2" ? { ...o, date: "2026-12-17" } : o,
    );
    expect(await code(office.lunch.saveWeek({ ...week!, options: moved }))).toBe("CONFLICT");
    const twice = [...week!.options, week!.options[0]!];
    expect(await code(office.lunch.saveWeek({ ...week!, options: twice }))).toBe("BAD_REQUEST");
    // An option nobody ordered goes; a new one comes in.
    const kept = week!.options.filter((o) => o.id !== "lunch-5-2");
    const saved = await office.lunch.saveWeek({
      ...week!,
      options: [
        ...kept,
        { date: "2026-12-18", name: "Falafel plate", caterer: "Cedar Deli", priceCents: 700 },
      ],
    });
    expect(
      saved.options
        .filter((o) => o.date === "2026-12-18")
        .map((o) => o.name)
        .toSorted(),
    ).toEqual(["Chicken wrap", "Falafel plate"]);

    // Weeks never share a day, and a week's options stay inside it.
    const next = { deadline: "2026-12-18T12:00", options: [] };
    expect(await code(office.lunch.saveWeek({ startsOn: "2026-12-17", ...next }))).toBe("CONFLICT");
    expect(
      await code(
        office.lunch.saveWeek({
          startsOn: "2026-12-21",
          ...next,
          options: [{ date: "2026-12-28", name: "Soup", caterer: "", priceCents: 300 }],
        }),
      ),
    ).toBe("BAD_REQUEST");
    expect(await code(office.lunch.saveWeek({ startsOn: "2026-12-21", ...next }))).toBe("ok");
  });

  it("follows the school's choice of who may order", async () => {
    const office = as(DEMO.office);
    expect(await office.lunch.settings()).toMatchObject({
      way: "orderAhead",
      closing: { kind: "week", weekday: 5, time: "12:00" },
      orderers: ["families", "staff"],
    });
    await office.lunch.saveSettings({ orderers: ["families"] });
    try {
      const teacher = as(DEMO.teacher);
      expect((await teacher.lunch.menus()).orderFor).toEqual([]);
      expect(
        await code(
          teacher.lunch.order({ personId: DEMO.teacher, date: monday, optionId: "lunch-1-1" }),
        ),
      ).toBe("FORBIDDEN");
      expect((await as(DEMO.parent).lunch.menus()).orderFor.length).toBeGreaterThan(0);
    } finally {
      await office.lunch.saveSettings({ orderers: ["families", "staff"] });
    }
  });

  it("closes each day by itself when a week says so (issue 831)", async () => {
    const office = as(DEMO.office);
    const parent = as(DEMO.parent);
    const [before] = (await office.lunch.menus()).weeks;
    const order = (day: number) =>
      code(
        parent.lunch.order({
          personId: DEMO.studentK5,
          date: `2026-12-${13 + day}`,
          optionId: `lunch-${day}-1`,
        }),
      );
    const openDays = async () => (await parent.lunch.menus()).weeks[0]?.openDays;
    const close = async (day: "same" | "before", reopenUntil?: string) => {
      const deadline = { kind: "day", day, time: "08:30" } as const;
      const saved = await office.lunch.saveWeek({
        ...before!,
        version: undefined,
        deadline,
        reopenUntil,
      });
      expect(saved.deadline).toEqual(deadline);
      // The same closing saved again is no newer version (stored JSON reorders its keys).
      expect(await office.lunch.saveWeek(saved)).toEqual(saved);
    };
    try {
      await close("same");
      // Tuesday 2026-12-15 at 8:29, then 8:30, in New York.
      clock.setNow("2026-12-15T13:29:00Z");
      expect(await openDays()).toEqual(["2026-12-15", "2026-12-16", "2026-12-17", "2026-12-18"]);
      expect(await order(2)).toBe("ok");
      clock.setNow("2026-12-15T13:30:00Z");
      expect(await openDays()).toEqual(["2026-12-16", "2026-12-17", "2026-12-18"]);
      expect(await order(2)).toBe("CONFLICT");
      // Clearing is a change too.
      const clear = { personId: DEMO.studentK5, date: "2026-12-15", optionId: null };
      expect(await code(parent.lunch.order(clear))).toBe("CONFLICT");
      expect(await order(3)).toBe("ok");
      await close("before");
      expect(await order(3)).toBe("CONFLICT");
      expect(await order(4)).toBe("ok");
      // Late orders reopen the days still to come, never one that has passed.
      await close("before", "2026-12-15T10:00");
      expect(await order(2)).toBe("ok");
      expect(await order(1)).toBe("CONFLICT");
    } finally {
      clock.setNow(FAKE_SCHOOL_NOW);
      await office.lunch.saveWeek({ ...before!, version: undefined });
    }
  });

  it("shows only a menu when the school picks that, and keeps every order (issue 831)", async () => {
    const office = as(DEMO.office);
    const parent = as(DEMO.parent);
    const before = await parent.lunch.menus();
    const list = await office.lunch.list({ startsOn: monday });
    expect(before.orders.length).toBeGreaterThan(0);
    expect((await office.lunch.settings()).futureOrders).toBe(list.length);
    const student = as(DEMO.studentHigh);
    const meals = async (who: typeof student) =>
      (await who.core.find({ query: "type:meal chicken wrap" })).items.length;
    expect((await student.core.me()).person.readsLunch).toBeUndefined();
    expect(await meals(student)).toBe(0);

    await office.lunch.saveSettings({ way: "menuOnly" });
    try {
      for (const who of [DEMO.parent, DEMO.teacher, DEMO.studentHigh]) {
        const menus = await as(who).lunch.menus();
        expect(menus).toMatchObject({ way: "menuOnly", orderFor: [], orders: [] });
        expect(menus.weeks[0]?.openDays).toEqual([]);
        expect(menus.weeks[0]?.options).toEqual(before.weeks[0]?.options);
      }
      for (const [who, personId] of [
        [DEMO.parent, DEMO.studentK5],
        [DEMO.teacher, DEMO.teacher],
        [DEMO.studentHigh, DEMO.studentHigh],
      ] as const)
        for (const optionId of ["lunch-1-1", null])
          expect(await code(as(who).lunch.order({ personId, date: monday, optionId }))).toBe(
            "FORBIDDEN",
          );
      expect((await student.core.me()).person.readsLunch).toBe(true);
      expect(await meals(student)).toBeGreaterThan(0);
      expect(await office.lunch.list({ startsOn: monday })).toEqual(list);
    } finally {
      await office.lunch.saveSettings({ way: "orderAhead" });
    }
    expect((await parent.lunch.menus()).orders).toEqual(before.orders);
  });

  it("logs what changed, changes only what was sent, and leaves existing weeks alone (issue 831)", async () => {
    const office = as(DEMO.office);
    const { auditEntry } = index.schoolSchema;
    const entries = async () =>
      (await index.schoolDb(dbs.url("a")).select().from(auditEntry)).filter(
        (e) => e.action === "lunchSettings.changed",
      );
    const { futureOrders: _, ...before } = await office.lunch.settings();
    const { weeks } = await office.lunch.menus();
    const logged = (await entries()).length;
    const closing = { kind: "day", day: "before", time: "15:00" } as const;
    expect(await office.lunch.saveSettings({ closing })).toMatchObject({ ...before, closing });
    try {
      // The same again changes nothing.
      await office.lunch.saveSettings({ closing });
      const written = await entries();
      expect(written).toHaveLength(logged + 1);
      expect(written.map((e) => e.details)).toContainEqual({
        before,
        after: { ...before, closing },
      });
      expect((await office.lunch.menus()).weeks).toEqual(weeks);
      expect(await code(as(DEMO.teacher).lunch.saveSettings({ way: "menuOnly" }))).toBe(
        "FORBIDDEN",
      );
    } finally {
      await office.lunch.saveSettings({ closing: before.closing });
    }
  });

  it("finishes more orders at once than the pool has connections (issue 745)", async () => {
    const parent = as(DEMO.parent);
    const orders = Array.from({ length: index.POOL_LIMITS.max + 4 }, () =>
      code(parent.lunch.order({ personId: DEMO.studentK5, date: monday, optionId: "lunch-1-1" })),
    );
    expect(await Promise.all(orders)).toEqual(orders.map(() => "ok"));
  }, 60_000);
});
