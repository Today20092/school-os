// Needs PostgreSQL: set CONTROL_DATABASE_URL (CI does). Issue 964: who may call off one meeting of a
// group, who is told what, putting it back, and what the calendar, its feed and the register show.
import { ORPCError } from "@orpc/server";
import { z } from "zod";
import { PersonId } from "@school-os/contract";
import { eq, inArray } from "drizzle-orm";
import { DEMO, generateDataset } from "@school-os/fake-data";
import { afterAll, beforeAll, beforeEach, expect, it, vi } from "vitest";
import { describePostgres } from "./testing.ts";
import { serverAs, suiteDatabases } from "./test-databases.ts";

describePostgres("calling off a group's meeting on PostgreSQL", () => {
  let app: typeof import("./app.ts").app;
  let index: typeof import("./db/index.ts");
  let school: import("./db/index.ts").SchoolConnection;
  let setNow: (typeof import("./clock.ts"))["setNow"];
  const dbs = suiteDatabases("group_call_off");
  const data = generateDataset();
  const soccer = data.groups.find((g) => g.id === "group-soccer")!;
  const reading = data.groups.find((g) => g.id === "group-reading")!;
  const coach = DEMO.teacher;
  const emails: { to: string; subject: string; text: string }[] = [];
  // Wednesday, December 9, 10:00 in New York. Soccer meets Mondays and Wednesdays, 3:30 to 5.
  const NOW = new Date("2026-12-09T15:00:00Z");
  const today = "2026-12-09";
  const monday = "2026-12-14";
  const wednesday = "2026-12-16";

  beforeAll(async () => {
    // Before any import that loads the config: clock.ts does.
    process.env["CONTROL_DATABASE_URL"] = dbs.url("control");
    ({ setNow } = await import("./clock.ts"));
    setNow(NOW);
    index = await import("./db/index.ts");
    const appModule = await import("./app.ts");
    app = appModule.app;
    const { createNotifications } = await import("./notifications.ts");
    const notifications: import("./notifications.ts").Notifications = createNotifications({
      schoolFor: index.schoolById,
      enqueue: async (batch) => {
        for (const job of batch) await notifications.deliver(job);
      },
      email: async (mail) => void emails.push(mail),
      signInLink: async () => "link",
    });
    appModule.setNotifications(notifications);
    const { seed } = await import("./db/seed.ts");
    await seed({ hostname: "localhost", databaseUrl: dbs.url("a") });
    school = await index.schoolById(data.school.id);
  }, 120_000);

  afterAll(async () => {
    setNow(undefined);
    await index.closeAll();
    await dbs.drop();
  }, 60_000);

  const Refusal = z.object({ reason: z.string() });
  const as = serverAs(() => app);
  const code = (p: Promise<unknown>) =>
    p.then(
      () => "ok",
      (e: unknown) =>
        e instanceof ORPCError ? (Refusal.safeParse(e.data).data?.reason ?? e.code) : String(e),
    );
  const t = () => index.schoolSchema;
  let changes = 0;
  const off = (who: string, date: string, id: string = soccer.id, reason?: string) => {
    const changeId = `call-off-${++changes}`;
    return {
      changeId,
      done: as(who).groups.callOff({ id, changeId, date, ...(reason && { reason }) }),
    };
  };
  const on = (who: string, changeId: string, id: string = soccer.id) =>
    as(who).groups.putBack({ id, changeId });
  const listed = async (who: string, id: string = soccer.id) =>
    (await as(who).groups.get({ id })).groups[0]!;
  // Delivery runs after the answer, so old notices are passed over rather than deleted.
  const seen = new Set<string>();
  const notices = async () =>
    (await school.db.select().from(t().notice)).filter((n) => !seen.has(n.id));
  const forget = async () => {
    for (const n of await notices()) seen.add(n.id);
  };
  const to = async () => (await notices()).map((n) => String(n.recipientId)).sort();
  const parentsOf = (studentIds: string[]) =>
    data.guardianships
      .filter((g) => studentIds.includes(g.studentId) && g.receivesNotices)
      .map((g) => String(g.guardianId));
  const runners = [...new Set([soccer.ownerId, ...soccer.staffIds].map(String))];
  /** Everyone a soccer call-off should reach: students, their notice parents, the other runners. */
  const everyone = (students: string[] = soccer.studentIds, pressed: string = coach) =>
    [
      ...new Set([...students, ...parentsOf(students), ...runners.filter((r) => r !== pressed)]),
    ].sort();
  const event = async (who: string, date: string, id: string = soccer.id) =>
    (await as(who).calendar.events({ from: date, to: date })).find(
      (e) => e.id === `group-meeting-${id}-${date}`,
    );

  beforeEach(async () => {
    setNow(NOW);
    emails.length = 0;
    await school.db.delete(t().groupCallOff);
    await school.db.delete(t().attendanceMark).where(eq(t().attendanceMark.groupId, soccer.id));
    await forget();
    for (const g of [soccer, reading])
      await school.db
        .update(t().studentGroup)
        .set({ studentIds: g.studentIds, schedule: g.schedule })
        .where(eq(t().studentGroup.id, g.id));
  });

  it("tells people at once about a meeting today, and marks no other day so (issue 759)", async () => {
    for (const date of [today, monday]) {
      const { changeId, done } = off(coach, date);
      await done;
      await on(coach, changeId);
      const sent = await notices();
      expect(sent).toHaveLength(2 * everyone().length);
      expect(new Set(sent.map((n) => n.atOnce))).toEqual(new Set([date === today]));
      await forget();
    }
  });

  it("is for whoever runs the group or manages groups, a private group too", async () => {
    for (const who of [DEMO.parent, DEMO.student612, DEMO.office, "staff-homeroom-1"]) {
      expect(await code(off(who, monday).done)).toBe("FORBIDDEN");
      expect(await code(as(who).groups.callOffChoices({ id: soccer.id }))).toBe("FORBIDDEN");
    }
    // A private group doesn't admit it exists to someone who can't see it.
    for (const who of [DEMO.billing, DEMO.student612]) {
      expect(await code(off(who, "2026-12-15", reading.id).done)).toBe("NOT_FOUND");
      expect(await code(as(who).groups.callOffChoices({ id: reading.id }))).toBe("NOT_FOUND");
    }
    expect(await to()).toEqual([]);
    expect(await code(off(DEMO.homeroomTeacher, "2026-12-15", reading.id).done)).toBe("ok");
    expect(await code(off(coach, today).done)).toBe("ok");
    expect(await code(off(DEMO.principal, monday).done)).toBe("ok");
    const [first] = (await listed(coach)).calledOff;
    // Putting back is theirs alone too.
    expect(await code(on(DEMO.parent, first!.changeId))).toBe("FORBIDDEN");
  });

  it("tells the students and the parents who get notices, and nobody who left", async () => {
    const [gone, ...stay] = soccer.studentIds;
    await school.db
      .update(t().person)
      .set({ leftOn: "2026-12-01" })
      .where(eq(t().person.id, gone!));
    try {
      const choices = await as(coach).groups.callOffChoices({ id: soccer.id });
      expect(choices.meetings.slice(0, 3).map((m) => m.date)).toEqual([today, monday, wednesday]);
      await off(coach, today, soccer.id, "It is raining").done;
      expect(await to()).toEqual(everyone(stay));
      const sent = await notices();
      // Each family reads their own children's names, and no other student's.
      const names = new Map(data.people.map((p) => [String(p.id), p.givenName]));
      for (const n of sent) {
        expect(n.title).toBe("Soccer team is off on Wednesday, December 9");
        expect(n.body).toContain("Reason: It is raining");
        expect(n.path).toBe(`/groups/${soccer.id}`);
        // Neither a child's name nor what was typed reaches email or a lock screen.
        expect(n.outsideBody).toBe("Sign in to read it.");
        // A coach reads no names.
        const own = stay.filter((s) => parentsOf([s]).includes(n.recipientId));
        for (const s of stay) expect(n.body.includes(names.get(s)!)).toBe(own.includes(s));
      }
      await vi.waitFor(() => expect(emails.length).toBeGreaterThan(0));
      for (const mail of emails) expect(mail.text).not.toContain("raining");
    } finally {
      await school.db.update(t().person).set({ leftOn: null }).where(eq(t().person.id, gone!));
    }
  });

  it("sends one message naming both to a family with two children there", async () => {
    const receiving = data.guardianships.filter((g) => g.receivesNotices);
    const childrenOf = (id: string) =>
      receiving.filter((g) => g.guardianId === id).map((g) => g.studentId);
    const parent = receiving.find((g) => childrenOf(g.guardianId).length > 1)!.guardianId;
    const siblings = childrenOf(parent);
    await school.db
      .update(t().studentGroup)
      .set({ studentIds: siblings })
      .where(eq(t().studentGroup.id, soccer.id));
    await off(DEMO.principal, monday).done;
    const mine = (await notices()).filter((n) => n.recipientId === parent);
    expect(mine).toHaveLength(1);
    for (const s of siblings)
      expect(mine[0]!.body).toContain(data.people.find((p) => p.id === s)!.givenName);
  });

  it("gives a private group's email and lock screen nothing", async () => {
    await off(DEMO.homeroomTeacher, "2026-12-15", reading.id, "Teacher is away").done;
    const sent = await notices();
    expect(sent.length).toBeGreaterThan(0);
    for (const n of sent) {
      expect(n.outsideTitle).toBe("News from your school");
      expect(n.outsideBody).toBe("Sign in to read it.");
      expect(n.body).not.toMatch(/Support|support/);
    }
    await vi.waitFor(() => expect(emails.length).toBeGreaterThan(0));
    for (const mail of emails) expect(`${mail.subject} ${mail.text}`).not.toContain("Reading");
  });

  it("sends one message however often it is pressed, and puts back only for those told", async () => {
    const first = off(coach, monday, soccer.id, "Rain");
    const second = off(DEMO.principal, monday);
    const both = await Promise.all([first.done, second.done]);
    expect(both.map((r) => String(r.already)).sort((a, b) => a.localeCompare(b))).toEqual([
      "false",
      "true",
    ]);
    // Whichever of the two won the race hears nothing.
    const pressed = both[0].already ? DEMO.principal : coach;
    expect(await to()).toEqual(everyone(soccer.studentIds, pressed));
    // Sent again after a lost answer.
    const winner = (await listed(coach)).calledOff[0]!.changeId;
    await as(coach).groups.callOff({ id: soccer.id, changeId: winner, date: monday });
    expect(await to()).toEqual(everyone(soccer.studentIds, pressed));

    // Someone who joins after the call-off was told nothing, so hears nothing when it is put back.
    const newcomer = data.people.find(
      (p) => p.roles.includes("student") && !soccer.studentIds.includes(p.id),
    )!;
    await school.db
      .update(t().studentGroup)
      .set({ studentIds: [...soccer.studentIds, newcomer.id] })
      .where(eq(t().studentGroup.id, soccer.id));
    await forget();
    await on(DEMO.principal, winner);
    await on(coach, winner);
    // The coach hears of it, whether they were told it was off or called it off.
    expect(await to()).toEqual(everyone(soccer.studentIds, DEMO.principal));
    expect((await notices())[0]!.title).toContain("Soccer team is on after all");
    expect((await listed(coach)).calledOff).toEqual([]);

    // A late repeat of the first request calls nothing off again; a new one tells everyone anew.
    await forget();
    await as(coach).groups.callOff({ id: soccer.id, changeId: winner, date: monday });
    expect(await to()).toEqual([]);
    const again = off(coach, monday);
    await again.done;
    expect(await to()).toEqual(everyone([...soccer.studentIds, newcomer.id]));
    // Nor does the first put-back, arriving late, undo the new call-off.
    await on(coach, winner);
    expect((await listed(coach)).calledOff.map((c) => c.changeId)).toEqual([again.changeId]);
    const logged = await school.db
      .select({ action: t().auditEntry.action })
      .from(t().auditEntry)
      .where(inArray(t().auditEntry.action, ["group.calledOff", "group.putBack"]));
    expect(logged.map((l) => l.action).sort()).toContain("group.putBack");
  });

  it("tells the others who run it, not whoever pressed, and nobody who left", async () => {
    const [other, gone] = [DEMO.homeroomTeacher, "staff-homeroom-1"];
    const set = (staffIds: string[]) =>
      school.db
        .update(t().studentGroup)
        .set({ studentIds: [], staffIds: staffIds.map((id) => PersonId.parse(id)) })
        .where(eq(t().studentGroup.id, soccer.id));
    const left = (leftOn: string | null) =>
      school.db
        .update(t().person)
        .set({ leftOn })
        .where(eq(t().person.id, PersonId.parse(gone)));
    await set([coach, other, gone]);
    await left("2026-12-01");
    try {
      const first = off(DEMO.principal, monday);
      await first.done;
      expect(await to()).toEqual([coach, other].sort());
      await forget();
      await on(coach, first.changeId);
      expect(await to()).toEqual([other]);
      await forget();
      const second = off(coach, monday);
      await second.done;
      expect(await to()).toEqual([other]);
      await forget();
      await on(coach, second.changeId);
      expect(await to()).toEqual([other]);
    } finally {
      await left(null);
      await set(soccer.staffIds);
    }
  });

  it("offers no put back once the meeting is over", async () => {
    await off(coach, today).done;
    expect((await listed(coach)).calledOff).toMatchObject([{ date: today, over: false }]);
    setNow(new Date("2026-12-09T22:00:00Z"));
    expect((await listed(coach)).calledOff).toMatchObject([{ date: today, over: true }]);
  });

  it("refuses a day with no meeting left, by the school's clock", async () => {
    const refused = async (date: string) =>
      expect(await code(off(coach, date).done)).toBe("groupNotMeeting");
    await refused("2026-12-07"); // past
    await refused("2026-12-10"); // a Thursday
    await refused("2027-06-02"); // after the last day
    await refused("2028-01-03");
    await school.db.insert(t().calendarEvent).values({
      id: "event-test-holiday",
      schoolId: data.school.id,
      title: "No school",
      kind: "holiday",
      startsAt: "2026-12-21T00:00:00",
      endsAt: "2026-12-21T23:59:59",
      allDay: true,
      audience: { scope: "school" },
    });
    await refused("2026-12-21");
    await school.db.delete(t().calendarEvent).where(eq(t().calendarEvent.id, "event-test-holiday"));
    // 11:30 at night in New York is already tomorrow in UTC: the meeting of the 9th is over.
    setNow(new Date("2026-12-10T04:30:00Z"));
    await refused(today);
    expect((await as(coach).groups.callOffChoices({ id: soccer.id })).meetings[0]!.date).toBe(
      monday,
    );
    // 4 pm, while it is going on, it can still be called off; on Monday at 1 am UTC it is Sunday.
    setNow(new Date("2026-12-09T21:00:00Z"));
    const running = off(coach, today);
    await running.done;
    // Once it has ended there is nothing to put back.
    setNow(new Date("2026-12-09T22:30:00Z"));
    expect(await code(on(coach, running.changeId))).toBe("groupNotMeeting");
    setNow(new Date("2026-12-14T01:00:00Z"));
    expect((await as(coach).groups.callOffChoices({ id: soccer.id })).meetings[0]!.date).toBe(
      monday,
    );
  });

  it("shows the day called off on the group, the calendar and the feed", async () => {
    await off(coach, monday, soccer.id, "Rain").done;
    const group = await listed(DEMO.student612);
    expect(group.next).toBe(today);
    expect(group.calledOff).toMatchObject([{ date: monday, reason: "Rain" }]);
    for (const who of [coach, DEMO.student612])
      expect((await event(who, monday))?.calledOff).toEqual({
        group: "Soccer team",
        reason: "Rain",
      });
    expect((await event(coach, wednesday))?.calledOff).toBeUndefined();
    const { ics } = await as(DEMO.student612).calendar.feed({ scope: "me" });
    const events = ics.replace(/\r\n /g, "").split("BEGIN:VEVENT");
    const of = (date: string) =>
      events.find((e) => e.includes(`UID:group-meeting-${soccer.id}-${date}@`))!;
    expect(of(monday)).toContain("STATUS:CANCELLED");
    expect(of(monday)).toContain("SUMMARY:Called off: Soccer team");
    expect(of(wednesday)).not.toContain("CANCELLED");
  });

  it("follows the group when its days change afterwards", async () => {
    await off(coach, monday).done;
    const schedule = soccer.schedule!;
    const move = (days: number[]) =>
      school.db
        .update(t().studentGroup)
        .set({ schedule: { ...schedule, days } })
        .where(eq(t().studentGroup.id, soccer.id));
    // Mondays dropped for Tuesdays: the called-off Monday is gone, and hides no new meeting.
    await move([2, 3]);
    expect((await listed(coach)).calledOff).toEqual([]);
    expect((await listed(coach)).next).toBe(today);
    expect(await event(coach, monday)).toBeUndefined();
    expect((await event(coach, "2026-12-15"))?.calledOff).toBeUndefined();
    // With no set days it may meet any day, so an old call-off takes no register away.
    setNow(new Date("2026-12-14T15:00:00Z"));
    await as(DEMO.principal).groups.allowAttendance({ allowed: true });
    await school.db
      .update(t().studentGroup)
      .set({ schedule: null })
      .where(eq(t().studentGroup.id, soccer.id));
    expect((await as(coach).attendance.groupToday({ groupId: soccer.id })).meets).toBe(true);
    setNow(NOW);
    // Back again, families were told that Monday is off, and it still is.
    await move([1, 3]);
    expect((await listed(coach)).calledOff).toMatchObject([{ date: monday }]);
  });

  it("asks for no attendance on that day, and keeps marks already taken", async () => {
    await as(DEMO.principal).groups.allowAttendance({ allowed: true });
    const take = () =>
      as(coach).attendance.takeGroup({
        groupId: soccer.id,
        date: today,
        entries: [{ studentId: PersonId.parse(soccer.studentIds[0]), status: "absent" }],
      });
    const register = () => as(coach).attendance.groupToday({ groupId: soccer.id });
    const first = off(coach, today);
    await first.done;
    expect((await register()).meets).toBe(false);
    expect(await code(take())).toBe("BAD_REQUEST");
    await on(coach, first.changeId);
    await take();
    const choices = await as(coach).groups.callOffChoices({ id: soccer.id });
    expect(choices.meetings[0]).toEqual({ date: today, attendanceTaken: true });
    await off(coach, today).done;
    const kept = await register();
    expect(kept.meets).toBe(true);
    expect(kept.entries.some((e) => e.status === "absent")).toBe(true);
  });
});
