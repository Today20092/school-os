// Needs PostgreSQL: set CONTROL_DATABASE_URL (CI does). Issue 609: a memo item to a group's families
// or its staff. Who may pick a group, who gets it, and who is never told of a private one.
import { ORPCError } from "@orpc/client";
import { PersonId, type MemoAudience } from "@school-os/contract";
import { DEMO, generateDataset } from "@school-os/fake-data";
import { afterAll, beforeAll, expect, it } from "vitest";
import { describePostgres } from "./testing.ts";
import { serverAs, suiteDatabases } from "./test-databases.ts";

describePostgres("memo items for a group on PostgreSQL", () => {
  let app: typeof import("./app.ts").app;
  let index: typeof import("./db/index.ts");
  let setNow: (typeof import("./clock.ts"))["setNow"];
  const dbs = suiteDatabases("memo_groups");
  const data = generateDataset();
  const reading = data.groups.find((g) => g.id === "group-reading")!;
  // A parent, and only a parent, whose one child in any group is in the reading group.
  const inGroups = (id: string) => data.groups.filter((g) => g.studentIds.some((s) => s === id));
  const { guardianId: otherParent, studentId: otherChild } = data.guardianships.find(
    (g) =>
      g.guardianId !== DEMO.parent &&
      data.people.find((p) => p.id === g.guardianId)?.roles.join() === "parent" &&
      data.guardianships
        .filter((x) => x.guardianId === g.guardianId)
        .flatMap((x) => inGroups(x.studentId)).length === 1 &&
      inGroups(g.studentId)[0] === reading,
  )!;
  const families = { scope: "group", groupId: reading.id, to: "families" } as const;
  const staff = { scope: "group", groupId: reading.id, to: "staff" } as const;

  beforeAll(async () => {
    // Before any import that loads the config: clock.ts does.
    process.env["CONTROL_DATABASE_URL"] = dbs.url("control");
    ({ setNow } = await import("./clock.ts"));
    setNow("2026-12-07T15:00:00Z");
    index = await import("./db/index.ts");
    const appModule = await import("./app.ts");
    app = appModule.app;
    const { createNotifications } = await import("./notifications.ts");
    appModule.setNotifications(
      createNotifications({
        schoolFor: index.schoolById,
        enqueue: async () => {},
        email: async () => {},
        signInLink: async () => "link",
      }),
    );
    const { seed } = await import("./db/seed.ts");
    await seed({ hostname: "localhost", databaseUrl: dbs.url("a") });
  }, 120_000);

  afterAll(async () => {
    setNow(undefined);
    await index.closeAll();
    await dbs.drop();
  }, 60_000);

  const as = serverAs(() => app);
  const code = (p: Promise<unknown>) =>
    p.then(
      () => "ok",
      (e: unknown) => (e instanceof ORPCError ? e.code : String(e)),
    );
  const add = (who: string, weekOf: string, heading: string, audience: MemoAudience) =>
    as(who).memo.add({ weekOf, heading, body: "Text.", audience });
  const titles = async (who: string, weekOf: string) =>
    (await as(who).memo.week({ weekOf })).items.map((i) => i.heading).toSorted();
  const send = (weekOf: string) => as(DEMO.principal).memo.publish({ weekOf });
  const inbox = async (who: string) =>
    (await as(who).core.inbox()).map((n) => `${n.title} ${n.body}`);
  const found = async (who: string, text: string) =>
    (await as(who).core.find({ query: text })).items?.some((h) => h.title.includes(text)) ?? false;

  it("lets only those who may announce to a group pick it, and shows it to nobody else", async () => {
    for (const who of [DEMO.teacher, DEMO.homeroomTeacher])
      for (const audience of [families, staff, { ...families, groupId: "group-none" }])
        expect(await code(add(who, "2027-03-01", "x", audience))).toBe("NOT_FOUND");
    expect(
      await code(add(DEMO.principal, "2027-03-01", "x", { ...families, groupId: "group-none" })),
    ).toBe("NOT_FOUND");
    const made = await add(DEMO.office, "2027-03-01", "Office for readers", families);
    expect(made).toMatchObject({ groupName: reading.name, privateGroup: true });
    // The office can't check the memo; the principal's item is approved as it is added.
    await add(DEMO.principal, "2027-03-01", "Readers families", families);
    await add(DEMO.principal, "2027-03-01", "Readers staff", staff);
    await as(DEMO.principal).memo.review({ id: made.id, decision: { kind: "approve" } });

    const plan = await as(DEMO.principal).memo.sendPlan({ weekOf: "2027-03-01" });
    expect(plan.students).toBe(reading.studentIds.length);
    await send("2027-03-01");

    const sent = ["Office for readers", "Readers families"];
    for (const who of [DEMO.parent, otherParent, DEMO.studentK5])
      expect(await titles(who, "2027-03-01")).toEqual(sent);
    expect(await titles(DEMO.homeroomTeacher, "2027-03-01")).toEqual(
      [...sent, "Readers staff"].toSorted(),
    );
    // Another group's teacher, another student, and Billing, who reads every notice.
    for (const who of [DEMO.teacher, DEMO.student612, DEMO.billing]) {
      expect(await titles(who, "2027-03-01")).toEqual([]);
      expect((await as(who).memo.week({ weekOf: "2027-03-01" })).takenOut).toEqual([]);
      expect(await found(who, "Readers")).toBe(false);
    }
    expect(await found(otherParent, "Readers")).toBe(true);
    const preview = await as(DEMO.principal).memo.preview({
      weekOf: "2027-03-01",
      reader: "parent",
      gradeLevel: 1,
    });
    expect(preview.items).toEqual([]);

    // The notice says the memo is out, and never the group's name.
    expect((await inbox(otherParent)).some((n) => n.includes("2027-03-01"))).toBe(true);
    for (const who of [DEMO.parent, otherParent, DEMO.homeroomTeacher])
      expect((await inbox(who)).join()).not.toContain(reading.name);
    expect((await inbox(DEMO.teacher)).some((n) => n.includes("2027-03-01"))).toBe(false);
  });

  it("hides a private group's items from a checker who may not see the group", async () => {
    const principal = as(DEMO.principal);
    const role = await principal.core.saveRole({
      name: "Memo checker",
      abilities: ["reviewMemo"],
      confirmed: true,
    });
    await principal.core.giveRole({
      roleId: role.id,
      personId: DEMO.billing,
      scope: { kind: "school" },
    });
    const week = "2027-03-08";
    const toCheck = async () => (await as(DEMO.billing).memo.needs()).toCheck;
    const before = await toCheck();
    const hidden = await add(DEMO.office, week, "Private readers", families);
    const open = await add(DEMO.office, week, "Open hifdh", {
      scope: "group",
      groupId: "group-hifdh",
      to: "families",
    });
    const checker = as(DEMO.billing);
    expect(await titles(DEMO.billing, week)).toEqual(["Open hifdh"]);
    expect((await toCheck()) - before).toBe(1);
    expect(await found(DEMO.billing, "Private readers")).toBe(false);
    for (const call of [
      () => checker.memo.review({ id: hidden.id, decision: { kind: "approve" } }),
      () => checker.memo.edit({ id: hidden.id, heading: "x", body: "y", audience: families }),
      () => checker.memo.remove({ id: hidden.id }),
    ])
      expect(await code(call())).toBe("NOT_FOUND");
    // They keep the audience of an item they see, and may not move it to a group or its other half.
    const edit = { id: open.id, heading: "Open hifdh", body: "New." };
    expect(await code(checker.memo.edit({ ...edit, audience: open.audience }))).toBe("ok");
    for (const audience of [
      families,
      { ...families, groupId: "group-hifdh", to: "staff" } as const,
    ])
      expect(await code(checker.memo.edit({ ...edit, audience }))).toBe("NOT_FOUND");

    // The kind is made private between writing and sending: the checker loses the item.
    const { kinds } = await principal.groups.list();
    await principal.groups.saveKinds({
      kinds: kinds.map((k) => (k.id === "programme" ? { ...k, private: true } : k)),
    });
    expect(await titles(DEMO.billing, week)).toEqual([]);
    await principal.groups.saveKinds({ kinds });
  });

  it("sends to whoever is in the group then, and holds an item whose group is gone", async () => {
    const principal = as(DEMO.principal);
    const week = "2027-03-15";
    await add(DEMO.principal, week, "Later readers", families);
    await principal.groups.changeStudents({
      id: reading.id,
      changeId: "memo-groups-1",
      add: [PersonId.parse(DEMO.student612)],
      remove: [PersonId.parse(otherChild)],
    });
    await principal.groups.delete({ id: reading.id });
    const [held] = (await principal.memo.week({ weekOf: week })).items.filter(
      (i) => i.heading === "Later readers",
    );
    expect(held).toMatchObject({ held: "groupGone", privateGroup: true });
    expect(held).not.toHaveProperty("groupName");
    expect(await send(week)).toEqual({ published: 0, moved: 0 });
    // A sent part of the deleted group can still have its words corrected.
    const old = (await principal.memo.week({ weekOf: "2027-03-01" })).items.find(
      (i) => i.heading === "Readers families",
    )!;
    expect(
      await code(
        principal.memo.edit({
          id: old.id,
          heading: old.heading,
          body: "Fixed.",
          audience: families,
        }),
      ),
    ).toBe("ok");
    await principal.groups.restore({ id: reading.id });

    await send(week);
    expect(await titles(DEMO.student612, week)).toContain("Later readers");
    expect(await titles(otherParent, week)).toEqual([]);
  });

  it("counts for each checker only the items they may be told of", async () => {
    const principal = as(DEMO.principal);
    const checker = as(DEMO.billing);
    const hifdh = { scope: "group", groupId: "group-hifdh", to: "families" } as const;
    const { runMemo } = await import("./memo-schedule.ts");
    const { createNotifications } = await import("./notifications.ts");
    const notifications = createNotifications({
      schoolFor: index.schoolById,
      enqueue: async () => {},
      email: async () => {},
      signInLink: async () => "link",
    });
    const sweep = async (instant: string) => {
      setNow(instant);
      await runMemo((await index.schoolForHost("localhost"))!, notifications);
    };
    /** Their notices that name this date, without the memo itself. */
    const notices = async (who: string, date: string) =>
      (await as(who).core.inbox())
        .filter((n) => `${n.title} ${n.body}`.includes(date) && !n.title.startsWith("Memo, week"))
        .map((n) => n.title);
    // Starts sending by itself from now.
    await sweep("2026-12-07T15:00:00Z");
    // What the seed and earlier tests left unsent moves into April: clear it.
    await sweep("2027-04-05T13:00:00Z");
    for (const weekOf of ["2027-04-05", "2027-04-12"])
      for (const item of (await principal.memo.week({ weekOf })).items)
        if (item.status !== "published") await principal.memo.remove({ id: item.id });

    // Two weeks: an item of each kind, and only a private group's.
    const week = "2027-04-05";
    const hidden = await add(DEMO.office, week, "April private", families);
    const open = await add(DEMO.office, week, "April open", hifdh);
    await add(DEMO.office, "2027-04-12", "Only private", families);
    await sweep("2027-04-08T20:30:00Z"); // The day before, 4:30 pm in New York.
    expect(await notices(DEMO.billing, "2027-04-09")).toEqual(["Memo items to check: 1"]);
    expect(await notices(DEMO.principal, "2027-04-09")).toEqual(["Memo items to check: 2"]);
    for (const { id } of [hidden, open]) await principal.memo.remove({ id });
    await sweep("2027-04-15T20:30:00Z");
    expect(await notices(DEMO.billing, "2027-04-16")).toEqual([]);
    expect(await notices(DEMO.principal, "2027-04-16")).toEqual(["Memo items to check: 1"]);

    const next = "2027-04-19";
    for (const [heading, audience] of [
      ["Ready private", families],
      ["Ready open", hifdh],
    ] as const) {
      const made = await add(DEMO.office, next, heading, audience);
      await principal.memo.review({ id: made.id, decision: { kind: "approve" } });
    }
    await add(DEMO.office, next, "Waiting private", families);
    expect(await checker.memo.sendPlan({ weekOf: next })).toMatchObject({
      parts: 1,
      unchecked: 0,
    });
    expect(await principal.memo.sendPlan({ weekOf: next })).toMatchObject({
      parts: 2,
      unchecked: 1,
    });
    expect(await checker.memo.publish({ weekOf: next })).toEqual({ published: 1, moved: 0 });
    // The hidden items went out and moved all the same.
    expect(await titles(DEMO.parent, next)).toEqual(["Ready open", "Ready private"]);
    expect(await notices(DEMO.billing, next)).toEqual([]);
    expect(await notices(DEMO.principal, next)).toEqual([`Memo items moved: 1, week of ${next}`]);
    setNow("2026-12-07T15:00:00Z");
  });
});
