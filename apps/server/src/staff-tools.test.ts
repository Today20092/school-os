// Projects (#31), emergency alerts (#23) and webhooks (#34). The alert sender's choice runs anywhere;
// the rest needs PostgreSQL: set CONTROL_DATABASE_URL (CI does). It serves the seeded school and
// refuses what access.ts forbids. Nothing is texted: tests use the dry-run sender, and webhooks
// go only to a server on this machine.
import { ORPCError } from "@orpc/client";
import { alertNoticeId, type PersonId } from "@school-os/contract";
import { DEMO } from "@school-os/fake-data";
import { eq, sql } from "drizzle-orm";
import { createServer, type IncomingHttpHeaders, type Server } from "node:http";
import { afterAll, beforeAll, expect, it, onTestFinished, vi } from "vitest";
import { describePostgres } from "./testing.ts";
import { FAKE_SCHOOL_NOW, serverAs, suiteDatabases } from "./test-databases.ts";

describePostgres("projects, alerts and webhooks on PostgreSQL", () => {
  let app: typeof import("./app.ts").app;
  let index: typeof import("./db/index.ts");
  let signedHeaders: typeof import("./webhooks.ts").signedHeaders;
  let config: typeof import("./config.ts").config;
  const dbs = suiteDatabases("staff");
  const hits: { headers: IncomingHttpHeaders; body: string }[] = [];
  let receiver: Server;
  let hook = "";

  beforeAll(async () => {
    process.env["CONTROL_DATABASE_URL"] = dbs.url("control");
    ({ signedHeaders } = await import("./webhooks.ts"));
    ({ config } = await import("./config.ts"));
    (await import("./clock.ts")).setNow(FAKE_SCHOOL_NOW);
    index = await import("./db/index.ts");
    ({ app } = await import("./app.ts"));
    const { seed } = await import("./db/seed.ts");
    await seed({ hostname: "localhost", databaseUrl: dbs.url("school") });
    receiver = createServer((req, res) => {
      let body = "";
      req.on("data", (c: Buffer) => (body += c.toString()));
      req.on("end", () => {
        hits.push({ headers: req.headers, body });
        res.writeHead(200).end("thanks");
      });
    });
    await new Promise<void>((resolve) => receiver.listen(0, "127.0.0.1", resolve));
    hook = `http://127.0.0.1:${Reflect.get(receiver.address() ?? {}, "port")}/hook`;
  }, 120_000);

  afterAll(async () => {
    await new Promise<void>((resolve) => receiver.close(() => resolve()));
    await index.closeAll();
    await dbs.drop();
  }, 60_000);

  const as = serverAs(() => app);
  const code = (p: Promise<unknown>) =>
    p.then(
      () => "ok",
      (e: unknown) => (e instanceof ORPCError ? e.code : String(e)),
    );
  const board = async () =>
    (await as(DEMO.principal).projects.list()).projects.map((p) => [p.id, p.stage, p.position]);
  /** Each stage's positions are 0..n-1, in order. */
  const tidy = (rows: (string | number)[][]) =>
    ["idea", "doing", "waiting", "done"].every((stage) =>
      rows.filter((r) => r[1] === stage).every((r, i) => r[2] === i),
    );

  it("projects: staff see the seeded board; families are refused", async () => {
    expect(await board()).toEqual([
      ["project-winter-concert", "doing", 0],
      ["project-accreditation", "doing", 1],
      ["project-open-house-flyers", "doing", 2],
      ["project-math-night", "doing", 3],
      ["project-fundraiser", "done", 0],
      ["project-science-fair", "idea", 0],
      ["project-quran-judges", "idea", 1],
      ["project-library-move", "idea", 2],
      ["project-field-trip", "waiting", 0],
      ["project-masjid-hall", "waiting", 1],
    ]);
    const { staff } = await as(DEMO.teacher).projects.list();
    expect(staff.map((p) => p.id)).toContain(DEMO.office);
    expect(staff.map((p) => p.id)).not.toContain(DEMO.parent);
    expect(await code(as(DEMO.parent).projects.list())).toBe("FORBIDDEN");
    expect(await code(as(DEMO.student612).projects.list())).toBe("FORBIDDEN");
    expect(
      await code(as(DEMO.parent).projects.comment({ id: "project-science-fair", body: "x" })),
    ).toBe("FORBIDDEN");
  });

  it("projects: create, edit, comment, move and delete keep each stage's places", async () => {
    const teacher = as(DEMO.teacher);
    expect(await code(teacher.projects.create({ title: "x", ownerId: DEMO.parent }))).toBe(
      "BAD_REQUEST",
    );
    const ideas = (await board()).filter((r) => r[1] === "idea").length;
    const made = await teacher.projects.create({ title: "Bake sale", ownerId: DEMO.teacher });
    expect([made.stage, made.position]).toEqual(["idea", ideas]);
    // The office isn't involved, so it comments but can't edit or move.
    expect(await code(as(DEMO.office).projects.update({ id: made.id, title: "y" }))).toBe(
      "FORBIDDEN",
    );
    expect(await code(as(DEMO.office).projects.move({ id: made.id, stage: "done" }))).toBe(
      "FORBIDDEN",
    );
    const commented = await as(DEMO.office).projects.comment({ id: made.id, body: "Count me in" });
    expect(commented.comments).toMatchObject([{ authorId: DEMO.office, body: "Count me in" }]);
    const edited = await teacher.projects.update({
      id: made.id,
      dueOn: "2026-12-20",
      labels: ["event"],
    });
    expect([edited.dueOn, edited.labels]).toEqual(["2026-12-20", ["event"]]);
    expect((await teacher.projects.update({ id: made.id, dueOn: null })).dueOn).toBeUndefined();

    expect(await code(teacher.projects.move({ id: made.id, stage: "doing" }))).toBe("BAD_REQUEST");
    const moved = await teacher.projects.move({
      id: made.id,
      stage: "doing",
      position: 0,
      firstStep: "Ask families",
    });
    expect([moved.stage, moved.position, moved.steps]).toMatchObject([
      "doing",
      0,
      [{ title: "Ask families", personId: DEMO.teacher, done: false }],
    ]);
    expect(tidy(await board())).toBe(true);
    const { log } = await teacher.projects.list();
    expect(log.find((e) => e.action === "project.moved")).toMatchObject({
      subjectId: made.id,
      from: "idea",
      to: "doing",
    });

    // Many moves at once still leave every stage numbered 0..n-1.
    const mine = (await board()).filter((r) => r[0] !== made.id).map((r) => String(r[0]));
    const stages = ["idea", "waiting", "done"] as const;
    await Promise.all(
      mine.map((id, i) =>
        as(DEMO.principal).projects.move({
          id,
          stage: stages[i % 3] ?? "idea",
          position: i % 2,
          waitingOn: "The board",
        }),
      ),
    );
    expect(tidy(await board())).toBe(true);

    expect(await code(as(DEMO.office).projects.delete({ id: made.id }))).toBe("FORBIDDEN");
    expect(await teacher.projects.delete({ id: made.id })).toEqual({ ok: true });
    expect(tidy(await board())).toBe(true);
    expect((await teacher.projects.list()).log[0]).toMatchObject({
      action: "project.deleted",
      subjectId: made.id,
    });
    expect(await code(teacher.projects.delete({ id: made.id }))).toBe("NOT_FOUND");
  });

  it("projects: one for only the people on it is closed to everyone else, by every way in (issue 843)", async () => {
    const principal = as(DEMO.principal);
    const helper = as(DEMO.homeroomTeacher);
    const id = "project-winter-concert";
    // Another teacher who may do all a school can hand out about projects, records and the log.
    const role = await principal.core.saveRole({
      name: "Records and projects",
      abilities: ["manageProjects", "exportRecords", "readAudit"],
      confirmed: true,
    });
    const scope = { kind: "school" } as const;
    await principal.core.giveRole({ roleId: role.id, personId: DEMO.teacher, scope });
    const other = as(DEMO.teacher);
    // An older entry from when all staff saw it, which names it too.
    await principal.projects.move({ id, stage: "waiting", waitingOn: "The hall", position: 0 });
    await principal.projects.move({ id, stage: "doing", position: 0 });

    const project = (await principal.projects.list()).projects.find((p) => p.id === id);
    if (!project?.dueOn) throw new Error("the concert has a due date");
    const { title, dueOn } = project;
    expect(project.visibility).toBe("staff"); // What the school had stays open to all staff.
    const day = { from: dueOn, to: dueOn };
    const recent = [{ kind: "project", id } as const];
    /** Everywhere this person's answers name the project. */
    const found = async (who: ReturnType<typeof as>) => {
      const { projects, log } = await who.projects.list();
      const ways = {
        list: projects,
        log,
        search: (await who.core.find({ query: "type:project Winter concert" })).items,
        reopened: (await who.core.find({ query: "", recent })).items,
        calendar: await who.calendar.events(day),
        feed: await who.calendar.feed({ scope: "me" }),
      };
      return Object.entries(ways).flatMap(([way, answer]) =>
        JSON.stringify(answer).includes(title) ? [way] : [],
      );
    };
    const everyWay = ["list", "log", "search", "reopened", "calendar", "feed"];
    expect(await found(other)).toEqual(everyWay);

    // A helper closes it, which the log keeps.
    expect((await helper.projects.update({ id, visibility: "people" })).visibility).toBe("people");
    expect((await principal.projects.list()).log[0]).toMatchObject({
      action: "project.visibility",
      actorId: DEMO.homeroomTeacher,
      subjectId: id,
      from: "staff",
      to: "people",
    });
    expect(await found(helper)).toEqual(everyWay);
    expect(await found(principal)).toEqual(everyWay);
    expect(await found(other)).toEqual([]);
    expect(await found(as(DEMO.teacherParent))).toEqual([]);

    // A direct link or call answers as for a project that was never there, name and all.
    const refusal = (p: Promise<unknown>) =>
      p.then(
        () => "ok",
        (e: unknown) => (e instanceof ORPCError ? JSON.stringify(e.toJSON()) : String(e)),
      );
    const calls = (at: string) => [
      other.projects.update({ id: at, visibility: "staff" }),
      other.projects.move({ id: at, stage: "done" }),
      other.projects.comment({ id: at, body: "x" }),
      other.projects.delete({ id: at }),
      other.calendar.event({ id: `due-${at}` }),
    ];
    const refused = await Promise.all(calls(id).map(refusal));
    expect(refused).toEqual(await Promise.all(calls("project-none").map(refusal)));
    expect(refused.every((r) => r.includes("NOT_FOUND"))).toBe(true);

    // The exports and the activity log: whole for the principal, without it for the other teacher.
    const exported = async (who: ReturnType<typeof as>) => {
      const files = await who.exports.full();
      return ["project", "calendar_event", "audit_entry"].filter((name) =>
        files[`${name}.json`]?.includes(`"${title}"`),
      );
    };
    expect(await exported(principal)).toEqual(["project", "calendar_event", "audit_entry"]);
    expect(await exported(other)).toEqual([]);
    const { read } = await import("./audit.ts");
    const { withAccess } = await import("./access.ts");
    const db = index.schoolDb(dbs.url("school"));
    const activity = async (personId: PersonId) => {
      const { person } = index.schoolSchema;
      const [row] = await withAccess(
        db,
        await db.select().from(person).where(eq(person.id, personId)),
      );
      return JSON.stringify(await read(db, row!));
    };
    expect(await activity(DEMO.principal)).toContain(title);
    const theirLog = await activity(DEMO.teacher);
    expect(theirLog).toContain("staffRole.given");
    expect(theirLog).not.toContain(title);

    // Places leave no gap where it is, and a card lands where the person who can't see it dropped it.
    for (const next of ["project-science-fair", "project-library-move"])
      await principal.projects.move({ id: next, stage: "doing", firstStep: "Start" });
    const doing = async (who: ReturnType<typeof as>) =>
      (await who.projects.list()).projects.filter((p) => p.stage === "doing");
    const [first, second] = await doing(other);
    if (!first || !second) throw new Error("two more projects are going on");
    expect((await doing(principal))[0]?.id).toBe(id);
    expect((await doing(other)).map((p) => p.position)).toEqual(
      (await doing(other)).map((_, i) => i),
    );
    const dropped = await other.projects.move({ id: first.id, stage: "doing", position: 1 });
    expect(dropped.position).toBe(1);
    expect((await doing(other)).slice(0, 2).map((p) => p.id)).toEqual([second.id, first.id]);
    expect(tidy(await board())).toBe(true);

    // Open again, all staff find it, and it is logged that way round too.
    await principal.projects.update({ id, visibility: "staff" });
    expect(await found(other)).toEqual(everyWay);
    expect((await other.projects.list()).log[0]).toMatchObject({ from: "people", to: "staff" });

    // A comment or change that waits while the project is closed is refused as well.
    const projectTable = index.schoolSchema.project;
    const waiting = async () => {
      const locks = await db.execute<{ n: number }>(
        sql`select count(distinct pid)::int as n from pg_locks where not granted and pid in (select pid from pg_stat_activity where datname = current_database())`,
      );
      return locks.rows[0]?.n;
    };
    const late = await db.transaction(async (tx) => {
      await tx.update(projectTable).set({ visibility: "people" }).where(eq(projectTable.id, id));
      const answers = [
        other.projects.comment({ id, body: "x" }),
        other.projects.update({ id, title: "x" }),
      ].map(refusal);
      await expect.poll(waiting, { timeout: 4_000 }).toBe(2);
      return { answers };
    });
    for (const answer of await Promise.all(late.answers)) expect(answer).toContain("NOT_FOUND");

    // Deleted while closed, it leaves its due date to nobody.
    await principal.projects.delete({ id });
    expect(await found(other)).toEqual([]);
    expect(await code(other.calendar.event({ id: `due-${id}` }))).toBe("NOT_FOUND");
    expect(await exported(other)).toEqual([]);

    // Made closed and then deleted: its last words stay with the people who were on it.
    const secret = await helper.projects.create({
      title: "A quiet surprise",
      ownerId: DEMO.homeroomTeacher,
      visibility: "people",
    });
    expect(secret.visibility).toBe("people");
    await helper.projects.move({ id: secret.id, stage: "done" });
    await helper.projects.delete({ id: secret.id });
    const logOf = async (who: ReturnType<typeof as>) =>
      (await who.projects.list()).log.filter((e) => e.subjectId === secret.id).length;
    expect(await Promise.all([helper, principal, other].map(logOf))).toEqual([2, 2, 0]);
    expect(await activity(DEMO.teacher)).not.toContain("A quiet surprise");
    expect((await other.exports.full())["audit_entry.json"]).not.toContain("A quiet surprise");
    await principal.core.takeRole({ roleId: role.id, personId: DEMO.teacher });
  });

  it("alerts: Principal only; the audience matches the fake school and texts go nowhere", async () => {
    const principal = as(DEMO.principal);
    for (const who of [DEMO.office, DEMO.teacher, DEMO.parent])
      expect(await code(as(who).alerts.audience())).toBe("FORBIDDEN");
    expect(
      await code(as(DEMO.office).alerts.send({ template: "custom", message: "x", test: false })),
    ).toBe("FORBIDDEN");
    const audience = await principal.alerts.audience();
    // The seeded school's families, mobile numbers, and those with no mobile.
    expect([audience.families, audience.phones, audience.noMobile]).toEqual([37, 63, 1]);
    expect(await principal.alerts.latest()).toBeNull();

    // A test goes only to the sender, who has no phone in the fake school.
    const test = await principal.alerts.send({ template: "weather", message: "Test", test: true });
    expect(test.report).toMatchObject({ sent: 0, noMobile: 1 });
    expect(await principal.alerts.latest()).toBeNull();

    const message = "School is closed today. Stay safe.";
    const sent = await principal.alerts.send({ template: "closure", message, test: false });
    expect(sent.report.notReached.map((f) => f.reason)).toEqual(
      Array(audience.noMobile).fill("noMobile"),
    );
    expect(sent.report.delivered).toBe(sent.report.sent);
    expect(await principal.alerts.latest()).toEqual(sent);
    const news = await as(DEMO.parent).announcements.list({});
    expect(news.find((a) => a.id === `announcement-${sent.id}`)).toMatchObject({
      title: "School is closed today",
      urgent: true,
    });
  });

  it("alerts: staff see them when the school says so at the moment of sending (issue 734)", async () => {
    const principal = as(DEMO.principal);
    const { schoolSchema: t } = index;
    const db = index.schoolDb(dbs.url("school"));
    /** What this person's notices say about an alert: who it was for, or "none". */
    const seen = async (who: string, alertId: string) => {
      const mine = await as(who).announcements.list({});
      return mine.filter((a) => a.id === alertNoticeId(alertId)).map((a) => a.alertTo);
    };
    const send = (template: "closure" | "allClear", message: string, test = false) =>
      principal.alerts.send({ template, message, test });
    const family = [DEMO.parent, DEMO.studentHigh];
    // Teachers, a teacher who is also a parent, a class assistant, billing, the office and the sender.
    const mayReadAll = [DEMO.billing, DEMO.office, DEMO.principal];
    const otherStaff = [DEMO.teacher, DEMO.homeroomTeacher, DEMO.assistant];
    const everyone = [...family, ...mayReadAll, ...otherStaff, DEMO.teacherParent];

    // On by default. A test reaches nobody, the sender's own Home included.
    expect((await principal.alerts.audience()).staff).toBe(true);
    const test = await send("closure", "Only a test.", true);
    expect(test.report.inApp).toBeUndefined();
    for (const who of everyone) expect(await seen(who, test.id)).toEqual([]);

    // The alert and its all clear each reach everyone once.
    const on = await send("closure", "Closed for a burst pipe.");
    const clear = await send("allClear", "The pipe is fixed.");
    for (const { id, report } of [on, clear]) {
      expect(report.inApp).toBe("familiesAndStaff");
      for (const who of everyone) expect(await seen(who, id)).toEqual(["familiesAndStaff"]);
    }
    // Staff get the text, and nothing about families or delivery.
    const card = (await as(DEMO.teacher).announcements.list({})).find(
      (a) => a.id === alertNoticeId(on.id),
    );
    expect(Object.keys(card ?? {}).toSorted()).toEqual([
      "alertTo",
      "audience",
      "author",
      "authorId",
      "body",
      "id",
      "postedAs",
      "publishedAt",
      "schoolId",
      "title",
      "urgent",
    ]);
    // Staff with no role yet, and staff who left, see nothing at all.
    expect(await code(as(DEMO.newStaff).announcements.list({}))).toBe("FORBIDDEN");
    const billing = eq(t.person.id, DEMO.billing);
    await db.update(t.person).set({ disabled: true }).where(billing);
    expect(await code(as(DEMO.billing).announcements.list({}))).toBe("UNAUTHORIZED");
    await db.update(t.person).set({ disabled: false }).where(billing);

    // Only whoever may change school settings turns it off.
    for (const who of [DEMO.office, DEMO.teacher, DEMO.parent])
      expect(await code(as(who).core.setStaffAlerts({ on: false }))).toBe("FORBIDDEN");
    await principal.core.setStaffAlerts({ on: false });
    expect((await principal.core.me()).school.staffAlerts).toBe(false);
    const reach = await principal.alerts.audience();
    expect([reach.staff, reach.families, reach.phones]).toEqual([false, 37, 63]);
    const off = await send("closure", "Closed for snow.");
    expect(off.report).toMatchObject({ inApp: "families", delivered: on.report.delivered });
    const whileOff = async () => {
      // A staff member who is a parent gets it as a parent; readNotices still reads every notice.
      for (const who of [...family, ...mayReadAll, DEMO.teacherParent])
        expect(await seen(who, off.id)).toEqual(["families"]);
      for (const who of otherStaff) {
        expect(await seen(who, off.id)).toEqual([]);
        // Nor by its link, nor in search.
        const link = { announcementId: alertNoticeId(off.id) };
        expect(await as(who).announcements.list(link)).toEqual([]);
        expect((await as(who).core.find({ query: "Closed for snow" })).items).toEqual([]);
      }
      // The earlier alert stays with those it was sent to.
      for (const who of everyone) expect(await seen(who, on.id)).toEqual(["familiesAndStaff"]);
    };
    await whileOff();
    // Switching later changes no earlier alert.
    await principal.core.setStaffAlerts({ on: true });
    await whileOff();
  });

  it("alerts: once the texts are out, a failure is reported and never answers with an error (issue 734)", async () => {
    const principal = as(DEMO.principal);
    const { schoolSchema: t } = index;
    const db = index.schoolDb(dbs.url("school"));
    const logged = vi.spyOn(process.stderr, "write").mockImplementation(() => true);
    onTestFinished(() => logged.mockRestore());
    const broken = {
      notice: [
        sql`alter table announcement add constraint broken check (alert_to is null) not valid`,
        sql`alter table announcement drop constraint broken`,
      ],
      record: [
        sql`alter table alert add constraint broken check (false) not valid`,
        sql`alter table alert drop constraint broken`,
      ],
      webhooks: [
        sql`alter table webhook_endpoint rename to webhook_endpoint_gone`,
        sql`alter table webhook_endpoint_gone rename to webhook_endpoint`,
      ],
    } as const;
    const cases = [["notice"], ["record"], ["notice", "record"], ["webhooks"]] as const;
    for (const steps of cases)
      // Plain, as the app sends it, and with a key, where all of it runs in one outer transaction.
      for (const key of [undefined, `alert-${steps.join("-")}`]) {
        const failed = (step: string) => steps.some((s) => s === step);
        const message = `Closed: ${steps.join(" and ")} broken, ${key ?? "no key"}.`;
        logged.mockClear();
        for (const step of steps) await db.execute(broken[step][0]);
        const sent = await as(DEMO.principal, key ? { "idempotency-key": key } : {})
          .alerts.send({ template: "closure", message, test: false })
          .finally(async () => {
            for (const step of steps) await db.execute(broken[step][1]);
          });
        expect(sent.report).toMatchObject({ inApp: "familiesAndStaff", sent: 63, delivered: 63 });
        expect(sent.report.noticeFailed).toBe(failed("notice") || undefined);
        expect(sent.report.recordFailed).toBe(failed("record") || undefined);
        // What could be saved is, and only once.
        const records = await db.select().from(t.alert).where(eq(t.alert.message, message));
        expect(records).toEqual(failed("record") ? [] : [sent]);
        const notices = (await as(DEMO.teacher).announcements.list({})).filter(
          (a) => a.body === message,
        );
        expect(notices).toHaveLength(failed("notice") ? 0 : 1);
        // Each failure is logged by the alert's ID, without its text.
        const lines = logged.mock.calls.map(([line]) => String(line));
        for (const step of steps)
          expect(lines.some((l) => l.includes(`"step":"${step}"`) && l.includes(sent.id))).toBe(
            true,
          );
        expect(lines.join("")).not.toContain(message);
      }
    expect(await principal.alerts.latest()).not.toBeNull();
  });

  it("drills: recordDrills only; a new kind joins the school's list", async () => {
    const principal = as(DEMO.principal);
    const drill = {
      kind: "fire",
      heldOn: "2026-12-01",
      startsAt: "10:15",
      ledBy: "Fire marshal",
      minutes: 12,
      notes: "",
    };
    for (const who of [DEMO.office, DEMO.teacher, DEMO.parent]) {
      expect(await code(as(who).drills.list())).toBe("FORBIDDEN");
      expect(await code(as(who).drills.record(drill))).toBe("FORBIDDEN");
    }
    expect((await principal.drills.list()).kinds).toEqual([
      "fire",
      "lockdown",
      "weather",
      "training",
    ]);

    const fire = await principal.drills.record(drill);
    expect(fire).toMatchObject({ ...drill, recordedById: DEMO.principal });
    await principal.drills.record({ ...drill, kind: "Bus evacuation", heldOn: "2026-12-02" });
    await principal.drills.record({ ...drill, kind: "Bus evacuation", heldOn: "2026-12-03" });
    const { kinds, drills } = await principal.drills.list();
    expect(kinds).toEqual(["fire", "lockdown", "weather", "training", "Bus evacuation"]);
    expect(drills.map((d) => d.heldOn)).toEqual(["2026-12-03", "2026-12-02", "2026-12-01"]);
    expect(await code(principal.drills.record({ ...drill, minutes: 0 }))).toBe("BAD_REQUEST");
    // FAKE_SCHOOL_NOW is in December 2026: a drill next year hasn't happened.
    expect(await code(principal.drills.record({ ...drill, heldOn: "2027-06-01" }))).toBe(
      "BAD_REQUEST",
    );
  });

  it("drill attendance: staff mark themselves when allowed, add one follow-up; the organiser sees who missed", async () => {
    const principal = as(DEMO.principal);
    const teacher = as(DEMO.teacher);
    const training = await principal.drills.record({
      kind: "training",
      heldOn: "2026-12-04",
      startsAt: "15:00",
      ledBy: "Nurse",
      minutes: 45,
      notes: "",
    });
    const drillId = training.id;
    expect(await code(as(DEMO.parent).drills.mine())).toBe("FORBIDDEN");
    expect(
      await code(as(DEMO.parent).drills.mark({ drillId, personId: DEMO.parent, present: true })),
    ).toBe("FORBIDDEN");
    // Self-marking is on by default; marking someone else needs recordDrills.
    await teacher.drills.mark({ drillId, personId: DEMO.teacher, present: true });
    expect(await code(teacher.drills.mark({ drillId, personId: DEMO.office, present: true }))).toBe(
      "FORBIDDEN",
    );
    await teacher.drills.followUp({ drillId, followUp: "Restock the first-aid kit in room 4" });
    expect(await code(as(DEMO.office).drills.followUp({ drillId, followUp: "x" }))).toBe(
      "BAD_REQUEST",
    );
    const mine = (await teacher.drills.mine()).drills.find((d) => d.id === drillId);
    expect(mine).toMatchObject({ present: true, followUp: "Restock the first-aid kit in room 4" });
    // Staff see when and what, not the organiser's notes or who ran it.
    expect(Object.keys(mine ?? {}).toSorted()).toEqual([
      "followUp",
      "heldOn",
      "id",
      "kind",
      "present",
      "startsAt",
    ]);

    await principal.drills.mark({ drillId, personId: DEMO.office, present: true });
    expect(
      await code(principal.drills.mark({ drillId, personId: DEMO.parent, present: true })),
    ).toBe("BAD_REQUEST");
    expect(
      await code(
        principal.drills.mark({ drillId: "drill-none", personId: DEMO.office, present: true }),
      ),
    ).toBe("NOT_FOUND");
    const list = await principal.drills.list();
    const marked = list.drills.find((d) => d.id === drillId)?.attendance;
    expect(marked).toEqual(
      expect.arrayContaining([
        { personId: DEMO.teacher, followUp: "Restock the first-aid kit in room 4" },
        { personId: DEMO.office, followUp: "" },
      ]),
    );
    expect(marked).toHaveLength(2);
    // Who missed: every current staff member not marked.
    const staffIds = list.staff.map((s) => s.id);
    expect(staffIds).toEqual(expect.arrayContaining([DEMO.principal, DEMO.teacher, DEMO.office]));
    expect(staffIds).not.toContain(DEMO.parent);

    // The school turns self-marking off: the teacher can't change their own mark any more.
    expect(await code(teacher.drills.setSelfMark({ allowed: false }))).toBe("FORBIDDEN");
    await principal.drills.setSelfMark({ allowed: false });
    expect((await teacher.drills.mine()).selfMark).toBe(false);
    expect(
      await code(teacher.drills.mark({ drillId, personId: DEMO.teacher, present: false })),
    ).toBe("FORBIDDEN");
    await principal.drills.mark({ drillId, personId: DEMO.teacher, present: false });
    expect((await teacher.drills.mine()).drills.find((d) => d.id === drillId)?.present).toBe(false);
    // The mark is kept as not present, so the follow-up stays on record but no longer counts.
    expect(await code(teacher.drills.followUp({ drillId, followUp: "y" }))).toBe("BAD_REQUEST");
    expect(
      (await principal.drills.list()).drills
        .find((d) => d.id === drillId)
        ?.attendance.map((a) => a.personId),
    ).toEqual([DEMO.office]);
    await principal.drills.setSelfMark({ allowed: true });
  });

  it("print settings: each save changes only what it names, and only changeSchoolSettings may (issue 672)", async () => {
    const principal = as(DEMO.principal);
    expect(await code(as(DEMO.office).core.setPrintSettings({ paperSize: "a4" }))).toBe(
      "FORBIDDEN",
    );
    // Two people save different settings from the same old page: both changes stay.
    await principal.core.setPrintSettings({ paperSize: "a4" });
    await principal.core.setPrintSettings({ confidentialLine: false });
    expect((await principal.core.me()).school.print).toEqual({
      paperSize: "a4",
      confidentialLine: false,
    });
    await principal.core.setPrintSettings({ paperSize: "letter", confidentialLine: true });
  });

  it("drills: recordDrills fixes or removes a drill, and renames or removes kinds", async () => {
    const principal = as(DEMO.principal);
    const teacher = as(DEMO.teacher);
    const drill = {
      kind: "weather",
      heldOn: "2026-12-05",
      startsAt: "09:00",
      ledBy: "Office",
      minutes: 10,
      notes: "",
    };
    const { id: drillId } = await principal.drills.record(drill);
    await teacher.drills.mark({ drillId, personId: DEMO.teacher, present: true });
    for (const call of [
      () => teacher.drills.change({ ...drill, drillId }),
      () => teacher.drills.remove({ drillId }),
      () => teacher.drills.renameKind({ kind: "weather", to: "Storm" }),
      () => teacher.drills.removeKind({ kind: "weather" }),
    ])
      expect(await code(call())).toBe("FORBIDDEN");

    // Fixing a drill can give it a new kind, which joins the list.
    const fixed = await principal.drills.change({
      ...drill,
      drillId,
      kind: "Tornado",
      minutes: 15,
    });
    expect(fixed).toMatchObject({ id: drillId, kind: "Tornado", minutes: 15 });
    expect((await principal.drills.list()).kinds).toContain("Tornado");
    expect(await code(principal.drills.change({ ...drill, drillId, heldOn: "2027-06-01" }))).toBe(
      "BAD_REQUEST",
    );
    expect(await code(principal.drills.change({ ...drill, drillId: "drill-none" }))).toBe(
      "NOT_FOUND",
    );

    // Renaming a kind renames its past drills; renaming onto an existing kind merges the two.
    await principal.drills.renameKind({ kind: "Tornado", to: "Tornado drill" });
    await principal.drills.renameKind({ kind: "Tornado drill", to: "weather" });
    let list = await principal.drills.list();
    expect(list.kinds.filter((k) => k === "weather")).toHaveLength(1);
    expect(list.kinds).not.toContain("Tornado drill");
    expect(list.drills.find((d) => d.id === drillId)?.kind).toBe("weather");
    expect(await code(principal.drills.renameKind({ kind: "none", to: "x" }))).toBe("NOT_FOUND");

    // A removed kind leaves the list; its past drills keep it.
    await principal.drills.removeKind({ kind: "weather" });
    list = await principal.drills.list();
    expect(list.kinds).not.toContain("weather");
    expect(list.drills.find((d) => d.id === drillId)?.kind).toBe("weather");
    // Fixing such a drill without changing its kind doesn't bring the kind back.
    await principal.drills.change({ ...drill, drillId, kind: "weather", minutes: 11 });
    expect((await principal.drills.list()).kinds).not.toContain("weather");

    // A removed drill is hidden from everyone and can't be marked; its attendance stays on record.
    await principal.drills.remove({ drillId });
    expect((await principal.drills.list()).drills.map((d) => d.id)).not.toContain(drillId);
    expect((await teacher.drills.mine()).drills.map((d) => d.id)).not.toContain(drillId);
    expect(await code(principal.drills.remove({ drillId }))).toBe("NOT_FOUND");
    expect(await code(principal.drills.change({ ...drill, drillId }))).toBe("NOT_FOUND");
    // A refused change doesn't add its new kind either.
    expect(await code(principal.drills.change({ ...drill, drillId, kind: "Earthquake" }))).toBe(
      "NOT_FOUND",
    );
    expect((await principal.drills.list()).kinds).not.toContain("Earthquake");
    expect(
      await code(teacher.drills.mark({ drillId, personId: DEMO.teacher, present: false })),
    ).toBe("NOT_FOUND");
    expect(await code(teacher.drills.followUp({ drillId, followUp: "x" }))).toBe("NOT_FOUND");
    const t = index.schoolSchema;
    const db = index.schoolDb(dbs.url("school"));
    const [hidden] = await db.select().from(t.drill).where(eq(t.drill.id, drillId));
    expect(hidden).toMatchObject({ removedById: DEMO.principal, removedAt: expect.any(String) });
    const marks = await db
      .select()
      .from(t.drillAttendance)
      .where(eq(t.drillAttendance.drillId, drillId));
    expect(marks).toMatchObject([{ personId: DEMO.teacher, present: true }]);
  });

  it("webhooks: Principal only, a private address only when allowed, signed, sealed and logged", async () => {
    const principal = as(DEMO.principal);
    const add = (url: string, allowPrivate: boolean) =>
      principal.webhooks.create({ url, events: ["alert.sent"], allowPrivate });
    for (const url of [hook, "http://169.254.169.254/latest", "http://localhost/x"])
      expect(await code(add(url, false))).toBe("BAD_REQUEST");
    // Ticking the box isn't enough: the host must allow its own network (issue 527).
    expect(await code(add(hook, true))).toBe("BAD_REQUEST");
    config.WEBHOOKS_ALLOW_PRIVATE = "on";
    onTestFinished(() => {
      config.WEBHOOKS_ALLOW_PRIVATE = undefined;
    });
    // Cloud metadata and other link-local addresses stay out of reach even then.
    expect(await code(add("http://169.254.169.254/latest", true))).toBe("BAD_REQUEST");
    expect(await code(as(DEMO.office).webhooks.list())).toBe("FORBIDDEN");
    expect(
      await code(
        as(DEMO.office).webhooks.create({ url: hook, events: ["alert.sent"], allowPrivate: true }),
      ),
    ).toBe("FORBIDDEN");

    const { endpoint, secret } = await add(hook, true);
    expect(endpoint.secretEnd).toBe(secret.slice(-4));
    // The secret is never shown again, and is stored sealed.
    expect(JSON.stringify(await principal.webhooks.list())).not.toContain(secret);
    const t = index.schoolSchema;
    const [stored] = await index
      .schoolDb(dbs.url("school"))
      .select()
      .from(t.webhookEndpoint)
      .where(eq(t.webhookEndpoint.id, endpoint.id));
    expect(stored?.sealedSecret).not.toContain(secret.slice(6));

    hits.length = 0;
    const alert = await principal.alerts.send({
      template: "allClear",
      message: "All clear.",
      test: false,
    });
    expect(hits).toHaveLength(1);
    const [hit] = hits;
    const id = String(hit?.headers["webhook-id"]);
    const timestamp = Number(hit?.headers["webhook-timestamp"]);
    expect(hit?.headers["webhook-signature"]).toBe(
      signedHeaders(secret, id, timestamp, hit?.body ?? "")["webhook-signature"],
    );
    expect(JSON.parse(hit?.body ?? "{}")).toMatchObject({
      type: "alert.sent",
      data: { alertId: alert.id, template: "allClear" },
    });
    const [delivery] = (await principal.webhooks.list()).deliveries;
    expect(delivery).toMatchObject({ id, status: "delivered", responseCode: 200, test: false });

    const test = await principal.webhooks.test({ id: endpoint.id });
    expect([test.test, test.status, hits.length]).toEqual([true, "delivered", 2]);
    const again = await principal.webhooks.resend({ deliveryId: id });
    expect(again.id).not.toBe(id);
    expect(JSON.parse(again.body).data).toEqual({ alertId: alert.id, template: "allClear" });

    // An endpoint saved while the host allowed it is refused once the host stops allowing it.
    config.WEBHOOKS_ALLOW_PRIVATE = undefined;
    const refused = await principal.webhooks.test({ id: endpoint.id });
    expect([refused.status, refused.responseCode, hits.length]).toEqual(["failed", null, 3]);
    config.WEBHOOKS_ALLOW_PRIVATE = "on";

    // A delivery that throws is logged, not lost silently.
    await index
      .schoolDb(dbs.url("school"))
      .update(t.webhookEndpoint)
      .set({ sealedSecret: "not sealed" })
      .where(eq(t.webhookEndpoint.id, endpoint.id));
    const logged = vi.spyOn(process.stderr, "write").mockImplementation(() => true);
    onTestFinished(() => logged.mockRestore());
    await principal.alerts.send({ template: "custom", message: "Broken.", test: false });
    expect(logged).toHaveBeenCalledWith(expect.stringContaining(endpoint.id));
    expect(hits).toHaveLength(3);

    await principal.webhooks.setPaused({ id: endpoint.id, paused: true });
    await principal.alerts.send({ template: "custom", message: "Paused.", test: false });
    expect(hits).toHaveLength(3);
    expect(await principal.webhooks.delete({ id: endpoint.id })).toEqual({ ok: true });
    expect(await principal.webhooks.list()).toEqual({ endpoints: [], deliveries: [] });
    expect(await code(principal.webhooks.test({ id: endpoint.id }))).toBe("NOT_FOUND");
  });
});
