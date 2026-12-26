// Needs PostgreSQL: set CONTROL_DATABASE_URL (CI does). Issue 859: a part changed after the memo went
// out sends a notice only when its day or time differs from what its readers were last told. Each
// test uses a week of its own.
import { ORPCError } from "@orpc/client";
import { PersonId, type Audience, type MemoAudience, type MemoWhen } from "@school-os/contract";
import { DEMO } from "@school-os/fake-data";
import { and, eq, inArray } from "drizzle-orm";
import { afterAll, beforeAll, expect, it, vi } from "vitest";
import { describePostgres } from "./testing.ts";
import { FAKE_SCHOOL_NOW, serverAs, suiteDatabases } from "./test-databases.ts";

// The long chains below ask far more than one person could in a minute.
vi.mock("./request-guards.ts", async (original) => ({
  ...(await original<typeof import("./request-guards.ts")>()),
  rateLimit: () => () => true,
}));

describePostgres("changes to a memo that went out, on PostgreSQL", () => {
  let app: typeof import("./app.ts").app;
  let index: typeof import("./db/index.ts");
  let clock: typeof import("./clock.ts");
  let runMemo: () => Promise<void>;
  const dbs = suiteDatabases("memo_changes");
  const HOST = "localhost";

  beforeAll(async () => {
    process.env["CONTROL_DATABASE_URL"] = dbs.url("control");
    clock = await import("./clock.ts");
    clock.setNow(FAKE_SCHOOL_NOW);
    index = await import("./db/index.ts");
    const appModule = await import("./app.ts");
    app = appModule.app;
    const { createNotifications } = await import("./notifications.ts");
    const notifications = createNotifications({
      schoolFor: index.schoolById,
      enqueue: async () => {},
      email: async () => {},
      signInLink: async () => "link",
    });
    appModule.setNotifications(notifications);
    const { seed } = await import("./db/seed.ts");
    await seed({ hostname: HOST, databaseUrl: dbs.url("school") });
    const memoSchedule = await import("./memo-schedule.ts");
    runMemo = async () => {
      const school = await index.schoolForHost(HOST);
      await memoSchedule.runMemo(school!, notifications);
    };
    at("2026-10-26", "12:00");
    await as(DEMO.principal).memo.setSettings({ auto: false });
  }, 120_000);

  afterAll(async () => {
    await index.closeAll();
    await dbs.drop();
  }, 60_000);

  const as = serverAs(() => app, HOST);
  const code = (p: Promise<unknown>) =>
    p.then(
      () => "ok",
      (e: unknown) => (e instanceof ORPCError ? e.code : String(e)),
    );

  /** A wall time on the school's clock (New York, standard time from November). */
  const at = (date: string, time: string) => clock.setNow(`${date}T${time}:00-05:00`);
  const SCHOOL: MemoAudience = { scope: "school", to: "both" };
  const day = (value: string): MemoWhen => ({ kind: "day", day: value });

  /** A part of `weekOf`'s memo, sent: added and sent by the principal on the Monday at noon. */
  async function sent(weekOf: string, heading: string, when?: MemoWhen, audience = SCHOOL) {
    at(weekOf, "12:00");
    const principal = as(DEMO.principal);
    const item = await principal.memo.add({
      weekOf,
      heading,
      body: "Text.",
      audience,
      ...(when && { when }),
    });
    await principal.memo.publish({ weekOf });
    return item;
  }
  const change = (
    id: string,
    heading: string,
    when?: MemoWhen,
    audience: MemoAudience = SCHOOL,
    body = "Text.",
  ) => as(DEMO.principal).memo.edit({ id, heading, body, audience, ...(when && { when }) });

  /** This person's change notices about the week, oldest first. */
  const noticeRows = async (id: string, weekOf: string) => {
    const school = await index.schoolForHost(HOST);
    const { notice } = index.schoolSchema;
    const rows = await school!.db
      .select()
      .from(notice)
      .where(
        and(eq(notice.recipientId, PersonId.parse(id)), eq(notice.path, `/memo?week=${weekOf}`)),
      )
      .orderBy(notice.createdAt);
    return rows.filter((n) => /change|تغيير/i.test(n.title));
  };
  const notices = async (id: string, weekOf: string) =>
    (await noticeRows(id, weekOf)).map((n) => n.body);
  const item = async (id: string, weekOf: string, heading: string) =>
    (await as(id).memo.week({ weekOf })).items.find((i) => i.heading === heading);
  /** The sweep now, and again once ten quiet minutes have passed. */
  const settle = async (date: string, hour = "13") => {
    at(date, `${hour}:00`);
    await runMemo();
    at(date, `${hour}:11`);
    await runMemo();
  };

  it("sends one notice after ten quiet minutes, with the old and new day, in each reader's language", async () => {
    await as(DEMO.parent).core.setLanguage({ language: "ar" });
    const week = "2026-11-02";
    const part = await sent(week, "Trip", day("2026-11-05"));
    at("2026-11-02", "13:00");
    await change(part.id, "Trip", day("2026-11-06"));
    await runMemo();
    at("2026-11-02", "13:09");
    await change(part.id, "Trip", day("2026-11-07"));
    await runMemo();
    at("2026-11-02", "13:15"); // Ten minutes after the first edit, six after the last.
    await runMemo();
    expect(await notices(DEMO.student612, week)).toEqual([]);
    at("2026-11-02", "13:19");
    await Promise.all([runMemo(), runMemo(), runMemo()]);
    await runMemo();
    expect(await notices(DEMO.student612, week)).toEqual([
      "“Trip” moved from Thursday, November 5 to Saturday, November 7.",
    ]);
    const parent = await notices(DEMO.parent, week);
    expect(parent).toHaveLength(1);
    expect(parent[0]).toContain("انتقل «Trip»");
    expect(await item(DEMO.parent, week, "Trip")).toMatchObject({
      editedAt: "2026-11-02T13:09:00",
    });
    await as(DEMO.parent).core.setLanguage({ language: "en" });
  });

  it("sends nothing for a change taken back, or for other changes, which readers still see", async () => {
    const week = "2026-11-09";
    const part = await sent(week, "Meeting", day("2026-11-12"));
    at("2026-11-09", "13:00");
    await change(part.id, "Meeting", day("2026-11-13"));
    await runMemo();
    await change(part.id, "Meeting", day("2026-11-12"));
    await settle("2026-11-09", "14");
    expect(await notices(DEMO.parent, week)).toEqual([]);

    at("2026-11-09", "15:00");
    await change(part.id, "Meeting moved room", day("2026-11-12"), SCHOOL, "Room 2.");
    await settle("2026-11-09", "16");
    expect(await notices(DEMO.parent, week)).toEqual([]);
    expect(await item(DEMO.parent, week, "Meeting moved room")).toMatchObject({
      editedAt: "2026-11-09T15:00:00",
    });
  });

  it("lets only a checker change, take out or put back a part that went out", async () => {
    const week = "2026-11-16";
    at(week, "12:00");
    const author = as(DEMO.teacher);
    const fields = { heading: "Mine", body: "Text.", audience: SCHOOL };
    const mine = await author.memo.add({ weekOf: week, ...fields });
    await as(DEMO.principal).memo.review({ id: mine.id, decision: { kind: "approve" } });
    await as(DEMO.principal).memo.publish({ weekOf: week });
    // Its own writer is refused; anyone else is told there is no such item of theirs.
    for (const [id, refusal] of [
      [DEMO.teacher, "FORBIDDEN"],
      [DEMO.office, "NOT_FOUND"],
      [DEMO.parent, "NOT_FOUND"],
    ] as const) {
      expect(await code(as(id).memo.edit({ id: mine.id, ...fields, body: "Other." }))).toBe(
        refusal,
      );
      expect(await code(as(id).memo.remove({ id: mine.id }))).toBe(refusal);
    }
    const gone = await as(DEMO.principal).memo.remove({ id: mine.id });
    expect(await code(author.memo.undo({ id: mine.id, token: gone.undo ?? "" }))).toBe("FORBIDDEN");
    expect(await code(author.memo.edit({ id: mine.id, ...fields, body: "Back." }))).not.toBe("ok");
  });

  it("tells readers who lose a part without naming it, and tells newcomers nothing", async () => {
    const week = "2026-11-23";
    const part = await sent(week, "Picnic", day("2026-11-27"));
    at("2026-11-23", "13:00");
    await change(part.id, "Secret staff picnic", day("2026-11-27"), { scope: "staff" });
    await settle("2026-11-23");
    expect(await notices(DEMO.parent, week)).toEqual([
      "An item was taken out of your memo. It was on Friday, November 27.",
    ]);
    const view = await as(DEMO.parent).memo.week({ weekOf: week });
    expect(view.items).toEqual([]);
    expect(view.takenOut).toEqual([{ id: part.id }]);
    expect(JSON.stringify(view)).not.toContain("picnic");

    at("2026-11-23", "14:00");
    await change(part.id, "Picnic", day("2026-11-27"));
    await settle("2026-11-23", "15");
    expect((await notices(DEMO.parent, week)).slice(1)).toEqual([
      "“Picnic” is back in the memo, on Friday, November 27.",
    ]);
    expect((await as(DEMO.parent).memo.week({ weekOf: week })).takenOut).toEqual([]);

    // Narrowed and then taken out before anyone was told: its new words stay with its new readers.
    at("2026-11-23", "16:00");
    await change(part.id, "Secret staff picnic", day("2026-11-27"), { scope: "staff" });
    await as(DEMO.principal).memo.remove({ id: part.id });
    await settle("2026-11-23", "17");
    expect((await as(DEMO.parent).memo.week({ weekOf: week })).takenOut).toEqual([{ id: part.id }]);
    expect((await notices(DEMO.parent, week)).join()).not.toContain("picnic");
  });

  it("shows a taken-out part without its text, tells its readers once, and can put it back", async () => {
    const week = "2026-11-30";
    const named = await sent(week, "Bake sale", day("2026-12-03"));
    const principal = as(DEMO.principal);
    const hidden = await principal.memo.add({
      weekOf: "2026-12-07",
      heading: "Unused",
      body: "Text.",
      audience: SCHOOL,
    });
    expect(hidden.status).toBe("approved");
    at("2026-11-30", "13:00");
    const gone = await principal.memo.remove({ id: named.id });
    expect((await as(DEMO.parent).memo.week({ weekOf: week })).takenOut).toEqual([
      { id: named.id, heading: "Bake sale", on: "2026-12-03T00:00:00" },
    ]);
    await settle("2026-11-30", "14");
    await runMemo();
    expect(await notices(DEMO.parent, week)).toEqual([
      "“Bake sale” was taken out of the memo. It was on Thursday, December 3.",
    ]);
    at("2026-11-30", "15:00");
    await principal.memo.undo({ id: named.id, token: gone.undo ?? "" });
    await settle("2026-11-30", "16");
    expect(await notices(DEMO.parent, week)).toContain(
      "“Bake sale” is back in the memo, on Thursday, December 3.",
    );

    // With the heading hidden, neither the page nor the notice says what it was.
    at("2026-11-30", "17:00");
    await principal.memo.remove({ id: named.id, hideHeading: true });
    await settle("2026-11-30", "18");
    const view = await as(DEMO.parent).memo.week({ weekOf: week });
    expect(view.takenOut).toEqual([{ id: named.id, on: "2026-12-03T00:00:00" }]);
    expect(await notices(DEMO.parent, week)).toContain(
      "An item was taken out of your memo. It was on Thursday, December 3.",
    );
  });

  it("follows a linked event with one notice, and says when it is deleted", async () => {
    const week = "2026-12-07";
    const calendar = as(DEMO.principal).calendar;
    const fields = {
      title: "Concert",
      kind: "event" as const,
      allDay: true,
      audience: { scope: "school" as const },
    };
    at(week, "12:00");
    const event = await calendar.saveSchoolEvent({
      ...fields,
      startsAt: "2026-12-10T00:00:00",
      endsAt: "2026-12-10T23:59:00",
    });
    await sent(week, "Concert", { kind: "event", eventId: event.id });
    at(week, "13:00");
    await calendar.saveSchoolEvent({
      ...fields,
      id: event.id,
      startsAt: "2026-12-11T00:00:00",
      endsAt: "2026-12-11T23:59:00",
    });
    await settle(week, "14");
    expect(await notices(DEMO.parent, week)).toEqual([
      "“Concert” moved from Thursday, December 10 to Friday, December 11.",
    ]);
    expect(await item(DEMO.parent, week, "Concert")).toMatchObject({
      editedAt: "2026-12-07T13:00:00",
    });
    at(week, "15:00");
    await calendar.deleteEvent({ id: event.id });
    await settle(week, "16");
    expect(await notices(DEMO.parent, week)).toContain(
      "“Concert” is no longer on Friday, December 11.",
    );
    expect(await item(DEMO.parent, week, "Concert")).toMatchObject({
      notOn: "2026-12-11T00:00:00",
    });
  });

  it("sends nothing once the old and new day are both over", async () => {
    const week = "2026-12-14";
    const part = await sent(week, "Over", day("2026-12-15"));
    at("2027-01-05", "12:00");
    await change(part.id, "Over", day("2026-12-16"));
    await settle("2027-01-05", "13");
    expect(await notices(DEMO.parent, week)).toEqual([]);
  });

  it("waits as long as the school chose, and records who changed what and that readers were told", async () => {
    await as(DEMO.principal).memo.setSettings({ changeWait: 0 });
    const week = "2027-01-11";
    const part = await sent(week, "Fair", day("2027-01-14"));
    at(week, "13:00");
    await change(part.id, "Fair", day("2027-01-15"));
    await runMemo();
    expect(await notices(DEMO.parent, week)).toHaveLength(1);
    const { auditEntry } = index.schoolSchema;
    const school = await index.schoolForHost(HOST);
    const entries = await school!.db
      .select()
      .from(auditEntry)
      .where(
        and(
          eq(auditEntry.subjectId, part.id),
          inArray(auditEntry.action, ["memo.itemChanged", "memo.changeNotified"]),
        ),
      );
    expect(entries.map((e) => [e.action, e.actorId, e.details])).toEqual(
      expect.arrayContaining([
        ["memo.itemChanged", DEMO.principal, { weekOf: week, heading: "Fair", changed: ["date"] }],
        [
          "memo.changeNotified",
          "system",
          expect.objectContaining({
            before: "2027-01-14T00:00:00",
            after: "2027-01-15T00:00:00",
          }),
        ],
      ]),
    );
    await as(DEMO.principal).memo.setSettings({ changeWait: 10 });
  });

  const db = async () => (await index.schoolForHost(HOST))!.db;
  const calendar = () => as(DEMO.principal).calendar;
  const event = (date: string, audience: Audience, id?: string, times?: [string, string]) =>
    calendar().saveSchoolEvent({
      ...(id && { id }),
      title: "Exam",
      kind: "event",
      allDay: !times,
      audience,
      startsAt: `${date}T${times?.[0] ?? "00:00"}:00`,
      endsAt: `${date}T${times?.[1] ?? "23:59"}:00`,
    });
  const link = (eventId: string): MemoWhen => ({ kind: "event", eventId });
  const GRADE11: Audience = { scope: "grade", gradeLevel: 11 };

  /** A grade 11 student and one of their guardians: inside a grade 11 event's audience. */
  async function inside() {
    const { person, guardianship } = index.schoolSchema;
    const [row] = await (
      await db()
    )
      .select({ student: person.id, guardian: guardianship.guardianId })
      .from(person)
      .innerJoin(guardianship, eq(guardianship.studentId, person.id))
      .where(and(eq(person.gradeLevel, 11), eq(person.disabled, false)))
      .orderBy(person.id, guardianship.guardianId)
      .limit(1);
    return row!;
  }

  /** Everywhere this reader could meet `date` for the week: the page, Home and their notices. */
  async function metOn(id: string, weekOf: string, date: string) {
    const view = await as(id).memo.week({ weekOf });
    const found = JSON.stringify([view.items, view.takenOut, await as(id).memo.needs()]);
    // "February 18", as a notice says it, in either language.
    const said = new Date(`${date}T00:00:00Z`);
    const words = ["en-US", "ar-u-nu-latn"].map((lang) =>
      new Intl.DateTimeFormat(lang, { month: "long", day: "numeric", timeZone: "UTC" }).format(
        said,
      ),
    );
    const bodies = (await notices(id, weekOf)).join("\n");
    return [
      ...(found.includes(date) ? ["page"] : []),
      ...(words.some((w) => bodies.includes(w)) ? ["notice"] : []),
    ];
  }

  // A day only grade 11 may see, in every way it can appear, after each kind of change.
  const changes = {
    sent: async () => {},
    "taken out": async (id: string) => {
      await as(DEMO.principal).memo.remove({ id });
    },
    "event deleted": async (_: string, eventId: string) => {
      await calendar().deleteEvent({ id: eventId });
    },
    "link removed": async (id: string) => {
      await change(id, "Exam note");
    },
    "event deleted, then taken out": async (id: string, eventId: string) => {
      await calendar().deleteEvent({ id: eventId });
      await as(DEMO.principal).memo.remove({ id });
    },
  };
  const narrowed = {
    "narrowed, then deleted": changes["event deleted"],
    "narrowed, then taken out": changes["taken out"],
    "narrowed, then unlinked": changes["link removed"],
  };

  // One test per kind of change, each in a week of its own.
  it.each(
    [...Object.entries(changes), ...Object.entries(narrowed)].map(([name, act], week) => ({
      name,
      act,
      week,
    })),
  )(
    "never shows a restricted day to anyone who couldn't see it: $name",
    async ({ name, act, week }) => {
      const insiders = await inside();
      const monday = clock.addDays("2027-02-01", 7 * week);
      const publicDay = clock.addDays(monday, 2);
      const secret = clock.addDays(monday, 3);
      const later = name.startsWith("narrowed");
      at(monday, "12:00");
      const made = await event(later ? publicDay : secret, later ? { scope: "school" } : GRADE11);
      const part = await sent(monday, "Exam note", link(made.id));
      at(monday, "13:00");
      if (later) {
        // Narrowed and moved after it went: the day before was everyone's, the new one isn't.
        await event(secret, GRADE11, made.id);
        await settle(monday, "14");
        at(monday, "15:00");
      }
      const outside = async (stage: string) => ({
        name,
        stage,
        parent: await metOn(DEMO.parent, monday, secret),
        preview: JSON.stringify(
          await as(DEMO.principal).memo.preview({
            weekOf: monday,
            reader: "parent",
            gradeLevel: 7,
          }),
        ).includes(secret),
      });
      const nothing = (stage: string) => ({ name, stage, parent: [], preview: false });
      expect(await outside("before")).toEqual(nothing("before"));
      await act(part.id, made.id);
      expect(await outside("changed")).toEqual(nothing("changed"));
      await settle(monday, "16");
      expect(await outside("told")).toEqual(nothing("told"));
      // Whoever is in the event's audience still hears of it.
      expect({ name, met: (await metOn(insiders.guardian, monday, secret)).length > 0 }).toEqual({
        name,
        met: true,
      });
    },
  );

  it("previews no part that was taken out", async () => {
    const week = "2027-04-05";
    const part = await sent(week, "Withdrawn words", day("2027-04-08"));
    await as(DEMO.principal).memo.remove({ id: part.id });
    const preview = await as(DEMO.principal).memo.preview({ weekOf: week, reader: "staff" });
    expect(preview.items).toEqual([]);
  });

  it("tells staff about a linked class or grade event exactly when their page shows its day", async () => {
    const { sectionMember } = index.schoolSchema;
    const members = await (await db()).select().from(sectionMember);
    const theirs = members.find((m) => m.personId === DEMO.teacher && m.kind === "teacher")!;
    const staff = [DEMO.principal, DEMO.office, DEMO.teacher, DEMO.homeroomTeacher];
    const some: unknown = expect.any(Boolean);
    // Principal, office, the class's teacher, a teacher without that class.
    const audiences: [string, Audience, unknown[]][] = [
      ["2027-04-12", GRADE11, [true, true, some, some]],
      ["2027-04-19", { scope: "section", sectionId: theirs.sectionId }, [some, true, true, false]],
    ];
    for (const [week, audience, expected] of audiences) {
      at(week, "12:00");
      const made = await event(clock.addDays(week, 2), audience);
      await sent(week, "Class day", link(made.id), { scope: "staff" });
      at(week, "13:00");
      await event(clock.addDays(week, 3), audience, made.id);
      await settle(week, "14");
      const heard = await Promise.all(
        staff.map(async (id) => ({
          id,
          page: (await metOn(id, week, clock.addDays(week, 3))).includes("page"),
          notice: (await notices(id, week)).length > 0,
        })),
      );
      expect(heard.map((h) => h.notice)).toEqual(heard.map((h) => h.page));
      expect(heard.map((h) => h.notice)).toEqual(expected);
    }
  });

  it("lets an item still being edited delay another for an hour at most", async () => {
    const week = "2027-05-03";
    at(week, "12:00");
    const principal = as(DEMO.principal);
    const fields = { weekOf: week, body: "Text.", audience: SCHOOL, when: day("2027-05-07") };
    const busy = await principal.memo.add({ ...fields, heading: "Busy" });
    const still = await principal.memo.add({ ...fields, heading: "Still" });
    await principal.memo.publish({ weekOf: week });
    at(week, "13:00");
    await change(still.id, "Still", day("2027-05-06"));
    for (let minute = 0; minute <= 63; minute += 9) {
      at(week, `${13 + Math.floor(minute / 60)}:${String(minute % 60).padStart(2, "0")}`);
      await change(busy.id, "Busy", day(minute % 18 ? "2027-05-05" : "2027-05-06"));
      await runMemo();
    }
    at(week, "14:04");
    await runMemo();
    expect((await notices(DEMO.parent, week)).join()).toContain("“Still” moved");
  });

  it("doesn't keep back a change to something about to happen, or drop it for waiting", async () => {
    const cases: [string, string, string][] = [
      // Week, when the event is deleted, when the sweep next runs.
      ["2027-12-06", "13:55", "13:57"],
      ["2027-12-13", "14:59", "15:05"],
      ["2027-12-20", "13:59", "18:00"],
    ];
    for (const [week, deleted, swept] of cases) {
      at(week, "12:00");
      const made = await event(week, { scope: "school" }, undefined, ["14:00", "15:00"]);
      await sent(week, "Today", link(made.id));
      at(week, deleted);
      await calendar().deleteEvent({ id: made.id });
      at(week, swept);
      await runMemo();
      expect({ week, told: (await notices(DEMO.parent, week)).length }).toEqual({ week, told: 1 });
    }
  });

  it("measures the wait in real minutes across a clock change", async () => {
    const week = "2027-11-01";
    at(week, "12:00");
    const part = await sent(week, "Autumn", day("2027-11-12"));
    // 1:55 am before the clocks go back, then 1:06 am after: eleven real minutes.
    clock.setNow("2027-11-07T05:55:00Z");
    await change(part.id, "Autumn", day("2027-11-11"));
    await runMemo();
    clock.setNow("2027-11-07T06:06:00Z");
    await runMemo();
    expect(await notices(DEMO.parent, week)).toHaveLength(1);
  });

  it("gives a parent one notice with each child's own item, and leaves out who left", async () => {
    const { person } = index.schoolSchema;
    const conn = await db();
    const week = "2027-11-15";
    const grade = (gradeLevel: number): MemoAudience => ({
      scope: "grade",
      gradeLevel,
      to: "both",
    });
    at(week, "12:00");
    const principal = as(DEMO.principal);
    const add = (heading: string, audience: MemoAudience) =>
      principal.memo.add({
        weekOf: week,
        heading,
        body: "Text.",
        audience,
        when: day("2027-11-18"),
      });
    const young = await add("Young", grade(7));
    const old = await add("Old", grade(10));
    const all = await add("All staff", { scope: "staff" });
    await principal.memo.publish({ weekOf: week });
    const set = (id: string, values: Partial<typeof person.$inferInsert>) =>
      conn
        .update(person)
        .set(values)
        .where(eq(person.id, PersonId.parse(id)));
    // Since it went: one child left, and a member of staff too.
    await set(DEMO.student612, { disabled: true });
    await set(DEMO.office, { disabled: true });
    at(week, "13:00");
    await change(young.id, "Young", day("2027-11-19"), grade(7));
    await change(old.id, "Old", day("2027-11-19"), grade(10));
    await change(all.id, "All staff", day("2027-11-19"), { scope: "staff" });
    await settle(week, "14");
    const parent = await notices(DEMO.parent, week);
    // One child left and one stayed: the notice has the item of the one who stayed alone.
    expect(parent).toHaveLength(1);
    expect(parent[0]).toContain("“Old” moved");
    expect(parent[0]).not.toContain("“Young”");
    expect(parent[0]).not.toContain("All staff");
    expect(await notices((await inside()).guardian, week)).toEqual([]);
    expect(await notices(DEMO.student612, week)).toEqual([]);
    expect(await notices(DEMO.office, week)).toEqual([]);
    await set(DEMO.student612, { disabled: false });
    await set(DEMO.office, { disabled: false });
    // A child who moves up a grade since: the old grade's item is no longer theirs to hear about.
    await set(DEMO.studentHigh, { gradeLevel: 11 });
    at(week, "15:00");
    await change(old.id, "Old", day("2027-11-20"), grade(10));
    await settle(week, "16");
    expect(await notices(DEMO.studentHigh, week)).toHaveLength(1);
    await set(DEMO.studentHigh, { gradeLevel: 10 });
    // The taken-out lines follow the same rule: only the child who stayed brings them.
    await set(DEMO.student612, { disabled: true });
    await principal.memo.remove({ id: young.id });
    await principal.memo.remove({ id: old.id });
    const lines = (await as(DEMO.parent).memo.week({ weekOf: week })).takenOut;
    expect(lines.map((l) => l.id)).toEqual([old.id]);
    await settle(week, "17");
    await set(DEMO.student612, { disabled: false });
  });

  it("sends nothing early for a longer event already under way, unless today's part changes", async () => {
    const week = "2027-11-22";
    at(week, "12:00");
    const span = (end: string, id?: string) =>
      calendar().saveSchoolEvent({
        ...(id && { id }),
        title: "Fair week",
        kind: "event",
        allDay: true,
        audience: { scope: "school" },
        startsAt: "2027-11-22T00:00:00",
        endsAt: `${end}T23:59:00`,
      });
    const made = await span("2027-11-26");
    await sent(week, "Fair week", link(made.id));
    at("2027-11-24", "10:00");
    await span("2027-11-27", made.id);
    at("2027-11-24", "10:03");
    await runMemo();
    expect(await notices(DEMO.parent, week)).toEqual([]);
    at("2027-11-24", "10:11");
    await runMemo();
    expect(await notices(DEMO.parent, week)).toHaveLength(1);
    // Called off while under way: today's part is gone, so it goes at once.
    at("2027-11-24", "14:00");
    await calendar().deleteEvent({ id: made.id });
    at("2027-11-24", "14:03");
    await runMemo();
    expect(await notices(DEMO.parent, week)).toHaveLength(2);
  });

  it("sends one early notice about today's item, then waits as usual while it is still edited", async () => {
    const week = "2027-11-29";
    const part = await sent(week, "Busy day", day("2027-11-29"));
    const TO = ["2027-11-30", "2027-11-29", "2027-12-01", "2027-11-29", "2027-11-30"];
    for (let minute = 0; minute <= 12; minute += 1) {
      at(week, `13:${String(minute).padStart(2, "0")}`);
      if (minute % 3 === 0) await change(part.id, "Busy day", day(TO[minute / 3]!));
      await runMemo();
    }
    expect(await notices(DEMO.parent, week)).toHaveLength(1);
  });

  it("keeps a correction to something today ten minutes at most, whatever the school chose", async () => {
    await as(DEMO.principal).memo.setSettings({ changeWait: 60 });
    const week = "2028-01-10";
    const part = await sent(week, "Room change", day(week));
    const told = async () => (await notices(DEMO.parent, week)).length;
    const sweep = async (time: string) => {
      at(week, time);
      await runMemo();
    };
    at(week, "13:00");
    await change(part.id, "Room change", day("2028-01-11"));
    await sweep("13:03");
    expect(await told()).toBe(1);
    at(week, "13:05");
    await change(part.id, "Room change", day(week));
    await sweep("13:14");
    expect(await told()).toBe(1);
    await sweep("13:16");
    expect(await told()).toBe(2);
    // An evening event today, its time changed every three minutes for half an hour: a notice now
    // and then, not one per edit.
    const later = "2028-01-31";
    const made = await event(later, { scope: "school" }, undefined, ["18:00", "19:00"]);
    await sent(later, "Evening", link(made.id));
    const evening = async () => (await notices(DEMO.parent, later)).length;
    for (let minute = 20; minute <= 50; minute += 1) {
      at(later, `13:${minute}`);
      if (minute % 3 === 2)
        await event(later, { scope: "school" }, made.id, [`18:${minute}`, "19:00"]);
      await runMemo();
    }
    expect(await evening()).toBeGreaterThan(2);
    expect(await evening()).toBeLessThanOrEqual(4);
    await as(DEMO.principal).memo.setSettings({ changeWait: 10 });
  });

  it("tells people at once what they gained or lost today, and lets another day wait (issue 759)", async () => {
    const atOnce = async (week: string) =>
      (await noticeRows(DEMO.parent, week)).map((n) => n.atOnce);
    for (const [week, date, now] of [
      ["2028-11-27", "2028-11-27", true],
      ["2028-12-04", "2028-12-08", false],
    ] as const) {
      const part = await sent(week, "Bake sale", day(date));
      at(week, "13:00");
      await change(part.id, "Bake sale", day(date), { scope: "staff" });
      await settle(week);
      expect(await atOnce(week)).toEqual([now]);
      at(week, "15:00");
      await change(part.id, "Bake sale", day(date));
      await settle(week, "16");
      expect(await atOnce(week)).toEqual([now, now]);
    }
    const week = "2028-12-11";
    const part = await sent(week, "Bake sale", day(week));
    at(week, "13:00");
    await change(part.id, "Bake sale", day("2028-12-14"));
    await settle(week);
    expect(await atOnce(week)).toEqual([true]);

    // Today's linked event is kept to another grade, then opened again.
    const last = "2028-12-18";
    at(last, "12:00");
    const made = await event(last, { scope: "school" });
    await sent(last, "Exam", link(made.id));
    at(last, "13:00");
    await event(last, GRADE11, made.id);
    await settle(last);
    expect(await atOnce(last)).toEqual([true]);
    at(last, "15:00");
    await event(last, { scope: "school" }, made.id);
    await settle(last, "16");
    expect(await atOnce(last)).toEqual([true, true]);
  });

  it("marks a part changed only for someone who had it before the change", async () => {
    const week = "2028-01-17";
    const marked = async (id: string, heading: string) =>
      (await item(id, week, heading))?.editedAt !== undefined;
    const made = await event("2028-01-20", { scope: "school" });
    const typed = await sent(week, "Typed", day("2028-01-20"), { scope: "staff" });
    at(week, "12:00");
    const linked = await as(DEMO.principal).memo.add({
      weekOf: "2028-01-24",
      heading: "Linked",
      body: "Text.",
      audience: { scope: "staff" },
      when: link(made.id),
    });
    await as(DEMO.principal).memo.publish({ weekOf: "2028-01-24" });
    at(week, "13:00");
    await change(typed.id, "Typed", day("2028-01-21"), SCHOOL);
    expect(await marked(DEMO.parent, "Typed")).toBe(false);
    expect(await marked(DEMO.teacher, "Typed")).toBe(true);
    await settle(week, "14");
    expect(await marked(DEMO.parent, "Typed")).toBe(false);
    // Once they have it, the next change is marked for them too.
    at(week, "15:00");
    await change(typed.id, "Typed", day("2028-01-21"), SCHOOL, "Room 2.");
    expect(await marked(DEMO.parent, "Typed")).toBe(true);

    // The same for a linked event that moved before they were added.
    at(week, "16:00");
    await event("2028-01-21", { scope: "school" }, made.id);
    await settle(week, "16");
    at(week, "17:00");
    await change(linked.id, "Linked", link(made.id), SCHOOL);
    const seen = async (id: string) =>
      (await as(id).memo.week({ weekOf: "2028-01-24" })).items[0]?.editedAt;
    expect(await seen(DEMO.parent)).toBeUndefined();
    expect(await seen(DEMO.teacher)).toBe("2028-01-17T17:00:00");
  });

  it("previews the taken-out line a reader gets", async () => {
    const week = "2027-12-27";
    const part = await sent(week, "Called off", day("2027-12-30"));
    await as(DEMO.principal).memo.remove({ id: part.id });
    const preview = await as(DEMO.principal).memo.preview({
      weekOf: week,
      reader: "parent",
      gradeLevel: 7,
    });
    expect(preview.takenOut).toEqual((await as(DEMO.parent).memo.week({ weekOf: week })).takenOut);
    expect(preview.takenOut).toEqual([
      { id: part.id, heading: "Called off", on: "2027-12-30T00:00:00" },
    ]);
  });

  // Privacy of a part's past: nobody meets a day or a heading of a time they didn't have it.
  // The oracle knows every state the part was in, and learns who has what from the live page.
  type Who = { name: string; id?: string; preview?: ["parent" | "student" | "staff", number?] };
  const WHO: Who[] = [
    { name: "parent", id: DEMO.parent },
    { name: "grade 11 guardian" },
    { name: "student", id: DEMO.student612 },
    { name: "teacher", id: DEMO.teacher },
    { name: "homeroom teacher", id: DEMO.homeroomTeacher },
    { name: "preview parent 7", preview: ["parent", 7] },
    { name: "preview parent 11", preview: ["parent", 11] },
    { name: "preview student 10", preview: ["student", 10] },
    { name: "preview staff", preview: ["staff"] },
  ];
  const AUDIENCES = {
    school: SCHOOL,
    grade7: { scope: "grade", gradeLevel: 7, to: "both" },
    grade11: { scope: "grade", gradeLevel: 11, to: "both" },
    staff: { scope: "staff" },
    group: { scope: "staffGroup", groupId: "demo-grade-six" },
  } satisfies Record<string, MemoAudience>;
  type To = keyof typeof AUDIENCES;
  const EVENTS = { school: { scope: "school" }, grade11: GRADE11 } satisfies Record<
    string,
    Audience
  >;
  type Seen = keyof typeof EVENTS;

  /** What this reader's memo of the week holds now, and every notice about it. */
  async function held(who: Who, weekOf: string) {
    if (who.preview) {
      const [reader, gradeLevel] = who.preview;
      const view = await as(DEMO.principal).memo.preview({
        weekOf,
        reader,
        ...(gradeLevel && { gradeLevel }),
      });
      return { items: view.items, text: JSON.stringify([view.items, view.takenOut]), said: "" };
    }
    const id = who.id ?? (await inside()).guardian;
    const view = await as(id).memo.week({ weekOf });
    return {
      items: view.items,
      text: JSON.stringify([view.items, view.takenOut, await as(id).memo.needs()]),
      said: (await notices(id, weekOf)).join("\n"),
    };
  }

  /** Who has a part for each audience, and who sees each kind of day on it: asked of the page. */
  async function probe() {
    const week = "2027-12-27";
    const monday = clock.addDays(week, 7);
    at(monday, "12:00");
    const principal = as(DEMO.principal);
    const kinds = ["typed", "school", "grade11"] as const;
    const events = {
      school: await event(clock.addDays(monday, 2), EVENTS.school),
      grade11: await event(clock.addDays(monday, 2), EVENTS.grade11),
    };
    for (const [to, audience] of Object.entries(AUDIENCES))
      for (const kind of kinds)
        await principal.memo.add({
          weekOf: monday,
          heading: `${to} ${kind};`,
          body: "Text.",
          audience,
          when: kind === "typed" ? day(clock.addDays(monday, 2)) : link(events[kind].id),
        });
    await principal.memo.publish({ weekOf: monday });
    const sees = new Map<string, { has: boolean; day: boolean }>();
    for (const who of WHO) {
      const { items } = await held(who, monday);
      for (const to of Object.keys(AUDIENCES))
        for (const kind of kinds) {
          const found = items.find((i) => i.heading === `${to} ${kind};`);
          const dated =
            found?.when?.kind === "day" ||
            Boolean(found?.when?.kind === "event" && found.when.event);
          sees.set(`${who.name} ${to} ${kind}`, { has: Boolean(found), day: dated });
        }
    }
    return sees;
  }
  let probed: ReturnType<typeof probe> | undefined;
  const sight = () => (probed ??= probe());

  /** One part followed through changes; after each, no reader meets more than they ever had. */
  async function followed(monday: string, label: string, to: To, kind: "typed" | Seen) {
    const sees = await sight();
    const principal = as(DEMO.principal);
    let minutes = 0;
    const tick = (by: number) => {
      minutes += by;
      const clockTime = new Date(Date.parse(`${monday}T12:00:00Z`) + minutes * 60_000);
      at(monday, clockTime.toISOString().slice(11, 16));
    };
    tick(0);
    let used = 8;
    let renamed = 0;
    const nextDay = () => clock.addDays(monday, ++used);
    const nextName = () => `${label} n${++renamed};`;
    const days: string[] = [];
    const names: string[] = [];
    const newDay = () => {
      const d = nextDay();
      days.push(d);
      return d;
    };
    const first = newDay();
    const part = {
      to,
      heading: nextName(),
      // Its own day, a linked event, or neither.
      date: kind === "typed" ? { day: first } : { event: kind },
    } as { to: To; heading: string; date: { day: string } | { event: Seen } | null };
    let linked: { id: string; day: string; to: Seen; gone: boolean } | undefined;
    const relink = async (seenBy: Seen, d: string) => {
      const made = await event(d, EVENTS[seenBy]);
      linked = { id: made.id, day: d, to: seenBy, gone: false };
    };
    if (kind !== "typed") await relink(kind, first);
    const whenOf = (): MemoWhen | undefined => {
      if (!part.date) return undefined;
      if ("day" in part.date) return day(part.date.day);
      return linked && !linked.gone ? link(linked.id) : undefined;
    };
    const entitled = new Map(WHO.map((w) => [w.name, new Set<string>()]));
    let takenToken: string | undefined;
    /** Notes what the part is now, for whoever has it now. */
    const now = () => {
      names.push(part.heading);
      if (takenToken !== undefined) return;
      const dateKind = part.date && "event" in part.date ? linked?.to : "typed";
      const shown =
        part.date && "day" in part.date ? part.date.day : linked?.gone ? undefined : linked?.day;
      for (const who of WHO) {
        const own = entitled.get(who.name)!;
        if (!sees.get(`${who.name} ${part.to} typed`)!.has) continue;
        own.add(part.heading);
        if (part.date && shown && sees.get(`${who.name} ${part.to} ${dateKind}`)!.day)
          own.add(shown);
      }
    };
    const added = await principal.memo.add({
      weekOf: monday,
      heading: part.heading,
      body: "Text.",
      audience: AUDIENCES[part.to],
      ...(whenOf() && { when: whenOf() }),
    });
    await principal.memo.publish({ weekOf: monday });
    now();

    const met = { leaks: [] as string[], days: 0 };
    async function check(step: string) {
      for (const who of WHO) {
        const own = entitled.get(who.name)!;
        const { text, said } = await held(who, monday);
        for (const name of new Set(names))
          if (!own.has(name) && (text.includes(name) || said.includes(name)))
            met.leaks.push(`${step}: ${who.name} met ${name}`);
        for (const d of days) {
          const words = ["en-US", "ar-u-nu-latn"].map((lang) =>
            new Intl.DateTimeFormat(lang, {
              month: "long",
              day: "numeric",
              timeZone: "UTC",
            }).format(new Date(`${d}T00:00:00Z`)),
          );
          const found =
            text.includes(d) || words.some((w) => new RegExp(`(?<!\\d)${w}(?!\\d)`).test(said));
          if (found && !own.has(d)) met.leaks.push(`${step}: ${who.name} met ${d}`);
          if (found) met.days += 1;
        }
      }
    }
    const save = () =>
      change(added.id, part.heading, whenOf(), AUDIENCES[part.to]).then(() => now());
    const steps = {
      async audience(next: To) {
        tick(1);
        part.to = next;
        part.heading = nextName();
        await save();
      },
      /** One Save: the audience and the date together. */
      async both(next: To, date: "clear" | "change") {
        tick(1);
        part.to = next;
        part.heading = nextName();
        if (date === "clear") part.date = null;
        else if (part.date && "day" in part.date) part.date = { day: newDay() };
        else if (linked && !linked.gone) {
          // The event moves as the audience changes: before the Save, or after it.
          linked.day = newDay();
          await event(linked.day, EVENTS[linked.to], linked.id);
          now();
        }
        await save();
      },
      async typed() {
        tick(1);
        part.date = { day: newDay() };
        await save();
      },
      async linkTo(seenBy: Seen) {
        tick(1);
        await relink(seenBy, newDay());
        part.date = { event: seenBy };
        await save();
      },
      async clear() {
        tick(1);
        part.date = null;
        await save();
      },
      async takeOut() {
        tick(1);
        takenToken = (await principal.memo.remove({ id: added.id })).undo ?? "";
        now();
      },
      async putBack() {
        tick(1);
        await principal.memo.undo({ id: added.id, token: takenToken ?? "" });
        takenToken = undefined;
        now();
      },
      async eventMoves() {
        if (!linked || linked.gone) return;
        tick(1);
        linked.day = newDay();
        await event(linked.day, EVENTS[linked.to], linked.id);
        if (part.date && "event" in part.date) now();
      },
      async eventNarrows() {
        if (!linked || linked.gone) return;
        tick(1);
        linked.to = linked.to === "school" ? "grade11" : "school";
        await event(linked.day, EVENTS[linked.to], linked.id);
        if (part.date && "event" in part.date) now();
      },
      async eventGoes() {
        if (!linked || linked.gone) return;
        tick(1);
        linked.gone = true;
        await calendar().deleteEvent({ id: linked.id });
        if (part.date && "event" in part.date) now();
      },
      async sweep() {
        tick(11);
        await runMemo();
      },
    };
    return { steps, check, met, out: () => takenToken !== undefined };
  }

  it("never shows a part's past to someone who didn't have it then, for typed and linked days", async () => {
    const paths: [To, ...To[]][] = [
      ["staff", "school"],
      ["grade7", "grade11"],
      ["group", "school"],
      ["school", "grade7", "school"],
    ];
    const actions = ["cleared", "changed", "taken out", "put back"] as const;
    const leaks: string[] = [];
    let week = 0;
    let days = 0;
    for (const [from, ...rest] of paths)
      for (const action of actions)
        for (const kind of ["typed", "school"] as const) {
          const label = `${from} ${rest.join(" ")} ${action} ${kind}`;
          const run = await followed(
            clock.addDays("2028-02-07", 7 * week++),
            `c${week}`,
            from,
            kind,
          );
          for (const to of rest) {
            if (action === "cleared") await run.steps.both(to, "clear");
            else if (action === "changed") await run.steps.both(to, "change");
            else {
              await run.steps.audience(to);
              await run.steps.takeOut();
              if (action === "put back") await run.steps.putBack();
            }
            await run.check("untold");
            await run.steps.sweep();
            await run.check("told");
            if (run.out()) break;
          }
          leaks.push(...run.met.leaks.map((l) => `${label}: ${l}`));
          days += run.met.days;
        }
    expect(leaks).toEqual([]);
    // Not an empty win: those who did have it still meet its days.
    expect(days).toBeGreaterThan(100);
  }, 300_000);

  // MEMO_SEEDS=300 searches further; a failure names its seed. The suite keeps three that found a
  // leak before (issue 859).
  const far = Number(process.env["MEMO_SEEDS"] ?? 0);
  const SEEDS = far ? Array.from({ length: far }, (_, i) => i + 1) : [5, 8, 11];
  it(`never leaks a part's past through random chains of changes (${SEEDS.length} seeds)`, async () => {
    const tos: To[] = ["school", "grade7", "grade11", "staff", "group"];
    const leaks: string[] = [];
    for (const seed of SEEDS) {
      let state = seed;
      const roll = (n: number) => {
        // mulberry32: the same chain for the same seed, everywhere.
        state = (state + 0x6d2b79f5) | 0;
        let x = Math.imul(state ^ (state >>> 15), state | 1);
        x ^= x + Math.imul(x ^ (x >>> 7), x | 61);
        return (((x ^ (x >>> 14)) >>> 0) % 1_000_000) % n;
      };
      const pick = <T>(list: readonly T[]) => list[roll(list.length)]!;
      const run = await followed(
        clock.addDays("2029-01-01", 7 * seed),
        `s${seed}`,
        pick(tos),
        pick(["typed", "school", "grade11"] as const),
      );
      const { steps } = run;
      const moves = {
        audience: () => steps.audience(pick(tos)),
        clear: () => steps.both(pick(tos), "clear"),
        change: () => steps.both(pick(tos), "change"),
        typed: () => steps.typed(),
        link: () => steps.linkTo(pick(["school", "grade11"] as const)),
        unlink: () => steps.clear(),
        takeOut: () => steps.takeOut(),
        eventMoves: () => steps.eventMoves(),
        eventNarrows: () => steps.eventNarrows(),
        eventGoes: () => steps.eventGoes(),
        sweep: () => steps.sweep(),
      };
      const whileOut = ["putBack", "sweep", "eventMoves", "eventNarrows", "eventGoes"] as const;
      const chain: string[] = [];
      for (let i = 0; i < 8; i += 1) {
        if (run.out()) {
          const move = pick(whileOut);
          chain.push(move);
          await (move === "putBack" ? steps.putBack() : moves[move]());
        } else {
          const [name, move] = pick(Object.entries(moves));
          chain.push(name);
          await move();
        }
        await run.check(chain.join(" > "));
        if (run.met.leaks.length) break;
      }
      await steps.sweep();
      await run.check(`${chain.join(" > ")} > sweep`);
      leaks.push(...run.met.leaks.slice(0, 2).map((l) => `seed ${seed}: ${l}`));
    }
    expect(leaks).toEqual([]);
  }, 1_800_000);
});
