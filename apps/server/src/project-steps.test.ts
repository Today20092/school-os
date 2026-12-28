// Project steps (issue 842): what to do, who does it and by which day. Needs PostgreSQL. Each test
// makes its own project, so none depends on another.
import { ORPCError } from "@orpc/client";
import { nextStepOf, type PersonId, type Project } from "@school-os/contract";
import { DEMO } from "@school-os/fake-data";
import { and, desc, eq } from "drizzle-orm";
import { afterAll, beforeAll, expect, it } from "vitest";
import { describePostgres } from "./testing.ts";
import { FAKE_SCHOOL_NOW, serverAs, suiteDatabases } from "./test-databases.ts";

const YESTERDAY = "2026-12-08";
const TOMORROW = "2026-12-10";
const LATER = "2026-12-11";

describePostgres("project steps on PostgreSQL", () => {
  let app: typeof import("./app.ts").app;
  let index: typeof import("./db/index.ts");
  const dbs = suiteDatabases("steps");

  beforeAll(async () => {
    process.env["CONTROL_DATABASE_URL"] = dbs.url("control");
    (await import("./clock.ts")).setNow(FAKE_SCHOOL_NOW);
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
    await seed({ hostname: "localhost", databaseUrl: dbs.url("school") });
  }, 120_000);

  afterAll(async () => {
    await index.closeAll();
    await dbs.drop();
  }, 60_000);

  const as = serverAs(() => app);
  const code = (p: Promise<unknown>) =>
    p.then(
      () => "ok",
      (e: unknown) => (e instanceof ORPCError ? e.code : String(e)),
    );
  const teacher = as(DEMO.teacher);
  const office = as(DEMO.office);
  const principal = as(DEMO.principal);
  /** A project the teacher leads, with these steps, the teacher's own unless said otherwise. */
  const make = async (title: string, ...steps: string[]) => {
    let project = await teacher.projects.create({ title, ownerId: DEMO.teacher });
    for (const step of steps)
      ({ project } = await teacher.projects.addStep({
        id: project.id,
        title: step,
        personId: DEMO.teacher,
      }));
    return project;
  };
  const read = async (id: string, who = principal) =>
    (await who.projects.list()).projects.find((p) => p.id === id);
  const db = () => index.schoolDb(dbs.url("school"));
  const titles = (p: Project | undefined) => p?.steps.map((s) => s.title);
  const stepOf = (p: Project, title: string) => p.steps.find((s) => s.title === title)!.id;
  const inbox = async (who: ReturnType<typeof as>, words: string) =>
    (await who.core.inbox()).filter((n) => `${n.title} ${n.body}`.includes(words));
  const needs = async (who: ReturnType<typeof as>, projectId: string) =>
    (await who.projects.needs())
      .filter((n) => n.projectId === projectId)
      .map((n) => [n.step.title, n.step.dueOn]);

  it("people on it add, change, reorder, tick and delete steps, and each can be undone", async () => {
    const start = await make("Bake sale", "Ask for bakers", "Book the table");
    const { id } = start;
    expect(titles(start)).toEqual(["Ask for bakers", "Book the table"]);
    const [first, second] = [stepOf(start, "Ask for bakers"), stepOf(start, "Book the table")];
    const changes = {
      added: () => teacher.projects.addStep({ id, title: "Buy plates", dueOn: LATER }),
      changed: () =>
        teacher.projects.changeStep({ id, stepId: first, title: "Ask families", dueOn: LATER }),
      moved: () => teacher.projects.changeStep({ id, stepId: second, position: 0 }),
      ticked: () => teacher.projects.changeStep({ id, stepId: first, done: true }),
      deleted: () => teacher.projects.deleteStep({ id, stepId: first }),
    };
    const after: Record<string, Project["steps"]> = {};
    for (const [name, change] of Object.entries(changes)) {
      const { project, undoId } = await change();
      after[name] = project.steps;
      const back = await teacher.projects.undoStep({ id, undoId: undoId! });
      expect({ name, steps: back.steps }).toEqual({ name, steps: start.steps });
    }
    const [one, two] = start.steps;
    expect(after["added"]).toEqual([
      one,
      two,
      { id: expect.any(String), title: "Buy plates", dueOn: LATER, done: false },
    ]);
    expect(after["changed"]).toEqual([{ ...one, title: "Ask families", dueOn: LATER }, two]);
    expect(after["moved"]).toEqual([two, one]);
    expect(after["ticked"]).toEqual([{ ...one, done: true }, two]);
    expect(after["deleted"]).toEqual([two]);

    // Each change and each Undo is in the audit log, newest first here.
    const { auditEntry } = index.schoolSchema;
    const entries = await db()
      .select()
      .from(auditEntry)
      .where(and(eq(auditEntry.subjectId, id), eq(auditEntry.action, "project.step")))
      .orderBy(desc(auditEntry.at));
    expect(entries.map((e) => e.details["change"])).toEqual([
      ...Object.keys(changes)
        .toReversed()
        .flatMap((change) => ["undone", change]),
      "added",
      "added",
    ]);
    expect(entries.every((e) => e.actorId === DEMO.teacher)).toBe(true);
    // Staff on the project read it in its history.
    expect((await teacher.projects.list()).log[1]).toMatchObject({
      action: "project.step",
      change: "deleted",
      title: "Bake sale",
      before: { title: "Ask for bakers" },
      after: null,
    });
  });

  it("the next step is the first one not ticked, and moves up by itself", async () => {
    const start = await make("Reading week", "Choose books", "Print cards");
    expect(nextStepOf(start)?.title).toBe("Choose books");
    const tick = async (title: string, done: boolean) =>
      (
        await teacher.projects.changeStep({
          id: start.id,
          stepId: stepOf(start, title),
          done,
        })
      ).project;
    expect(nextStepOf(await tick("Choose books", true))?.title).toBe("Print cards");
    expect(nextStepOf(await tick("Print cards", true))).toBeUndefined();
    expect(nextStepOf(await tick("Choose books", false))?.title).toBe("Choose books");
  });

  it("the first step starts a project, and Undo puts it back where it was", async () => {
    const before = await make("Garden");
    expect(before.stage).toBe("idea");
    const { project, undoId } = await teacher.projects.addStep({ id: before.id, title: "Dig" });
    expect(project.stage).toBe("doing");
    const back = await teacher.projects.undoStep({ id: before.id, undoId: undoId! });
    expect([back.stage, back.position, back.steps]).toEqual(["idea", before.position, []]);
    // Named when it is made, the first step is the leader's.
    const made = await teacher.projects.create({
      title: "Chess club",
      ownerId: DEMO.teacher,
      firstStep: "Find a room",
    });
    expect([made.stage, made.steps]).toMatchObject([
      "doing",
      [{ title: "Find a room", personId: DEMO.teacher, done: false }],
    ]);
  });

  it("refuses an Undo once the steps changed since", async () => {
    const { id } = await make("Newsletter", "Write it");
    const { undoId } = await teacher.projects.addStep({ id, title: "Print it" });
    await teacher.projects.addStep({ id, title: "Fold it" });
    expect(await code(teacher.projects.undoStep({ id, undoId: undoId! }))).toBe("CONFLICT");
    expect(titles(await read(id))).toEqual(["Write it", "Print it", "Fold it"]);
  });

  it("two people adding a step at once both keep theirs", async () => {
    const { id } = await make("Food drive");
    await Promise.all(
      ["Boxes", "Posters", "Van"].map((title, i) =>
        (i % 2 ? principal : teacher).projects.addStep({ id, title }),
      ),
    );
    expect(titles(await read(id))?.toSorted()).toEqual(["Boxes", "Posters", "Van"]);
  });

  it("someone given a step gets a notice and is on the project; giving yourself one tells nobody", async () => {
    const { id } = await make("Science night", "Order the slime");
    expect(await inbox(teacher, "Order the slime")).toEqual([]);
    expect(await code(office.projects.addStep({ id, title: "x" }))).toBe("FORBIDDEN");

    const { project, undoId } = await teacher.projects.addStep({
      id,
      title: "Set out the chairs",
      personId: DEMO.office,
      dueOn: LATER,
    });
    expect(project.helperIds).toEqual([DEMO.office]);
    expect(await inbox(office, "Set out the chairs")).toMatchObject([
      { body: expect.stringContaining("Science night") },
    ]);
    // On it now, so they may change it too.
    await office.projects.changeStep({
      id,
      stepId: stepOf(project, "Set out the chairs"),
      done: true,
    });
    expect(await inbox(office, "Set out the chairs")).toHaveLength(1);
    expect(undoId).toBeDefined();

    // An existing step that changes hands tells its new person, and Undo takes them off again.
    const handed = await teacher.projects.changeStep({
      id,
      stepId: stepOf(project, "Order the slime"),
      personId: DEMO.homeroomTeacher,
    });
    expect(handed.project.helperIds).toEqual([DEMO.office, DEMO.homeroomTeacher]);
    expect(await inbox(as(DEMO.homeroomTeacher), "Order the slime")).toHaveLength(1);
    const back = await teacher.projects.undoStep({ id, undoId: handed.undoId! });
    expect(back.helperIds).toEqual([DEMO.office]);

    // Given while it is ticked, it tells them once there is something to do.
    const stepId = stepOf(project, "Order the slime");
    const hand = (change: { done?: boolean; personId?: PersonId }) =>
      teacher.projects.changeStep({ id, stepId, ...change });
    await hand({ done: true });
    await hand({ personId: DEMO.principal });
    expect(await inbox(principal, "Order the slime")).toEqual([]);
    expect((await hand({ done: false })).project.helperIds).toContain(DEMO.principal);
    expect(await inbox(principal, "Order the slime")).toHaveLength(1);

    // Only staff can be given one.
    for (const personId of [DEMO.parent, DEMO.student612])
      expect(await code(teacher.projects.addStep({ id, title: "x", personId }))).toBe(
        "BAD_REQUEST",
      );
  });

  it("a project for only the people on it keeps its steps and notices from everyone else", async () => {
    const { id } = await teacher.projects.create({
      title: "A farewell",
      ownerId: DEMO.teacher,
      visibility: "people",
    });
    const { project, undoId } = await teacher.projects.addStep({
      id,
      title: "Collect for the gift",
      personId: DEMO.office,
      dueOn: TOMORROW,
    });
    // Joined by the step, so they can open it; other staff can't tell it exists.
    expect(titles(await read(id, office))).toEqual(["Collect for the gift"]);
    expect(await needs(office, id)).toHaveLength(1);
    const outsider = as(DEMO.homeroomTeacher);
    const stepId = stepOf(project, "Collect for the gift");
    const refused = await Promise.all(
      [
        outsider.projects.addStep({ id, title: "x" }),
        outsider.projects.changeStep({ id, stepId, done: true }),
        outsider.projects.deleteStep({ id, stepId }),
        outsider.projects.undoStep({ id, undoId: undoId! }),
      ].map(code),
    );
    expect(refused).toEqual(Array(4).fill("NOT_FOUND"));
    expect(JSON.stringify((await outsider.projects.list()).log)).not.toContain("A farewell");

    // An email or a locked phone names neither the project nor the step.
    const { notice } = index.schoolSchema;
    const rows = await db()
      .select()
      .from(notice)
      .where(eq(notice.path, `/projects?open=${id}`));
    expect(rows).toHaveLength(1);
    expect(rows[0]?.outsideTitle).toBeTruthy();
    expect(`${rows[0]?.outsideTitle} ${rows[0]?.outsideBody}`).not.toMatch(/farewell|gift/i);

    // Taken off again, they lose the project and the notice that names it.
    await teacher.projects.undoStep({ id, undoId: undoId! });
    expect(await read(id, office)).toBeUndefined();
    expect(await inbox(office, "Collect for the gift")).toEqual([]);
    // Nor does it come back when the project is deleted.
    await teacher.projects.delete({ id });
    expect(await inbox(office, "Collect for the gift")).toEqual([]);
  });

  it("a step due by tomorrow, or late, needs its person until it is ticked", async () => {
    const { id } = await make("Assembly");
    const add = async (title: string, dueOn?: string, personId: PersonId = DEMO.office) =>
      (await teacher.projects.addStep({ id, title, personId, ...(dueOn && { dueOn }) })).project;
    await add("Someday");
    await add("Later", LATER);
    await add("Tomorrow", TOMORROW);
    await add("Teacher's", TOMORROW, DEMO.teacher);
    const project = await add("Late", YESTERDAY);
    expect(await needs(office, id)).toEqual([
      ["Late", YESTERDAY],
      ["Tomorrow", TOMORROW],
    ]);
    expect(await needs(teacher, id)).toEqual([["Teacher's", TOMORROW]]);
    // Someone else ticks it: it is gone for its person as well.
    await teacher.projects.changeStep({ id, stepId: stepOf(project, "Late"), done: true });
    expect(await needs(office, id)).toEqual([["Tomorrow", TOMORROW]]);
    // Only Waiting pauses them, not a project put back to Not started.
    await teacher.projects.move({ id, stage: "idea" });
    expect(await needs(office, id)).toEqual([["Tomorrow", TOMORROW]]);
  });

  it("Waiting pauses the reminders until someone says they answered", async () => {
    const { id } = await make("Hall repairs");
    await teacher.projects.addStep({
      id,
      title: "Pay",
      personId: DEMO.teacher,
      dueOn: TOMORROW,
    });
    expect(await needs(teacher, id)).toHaveLength(1);
    expect(await code(teacher.projects.move({ id, stage: "waiting" }))).toBe("BAD_REQUEST");
    const waiting = await teacher.projects.move({ id, stage: "waiting", waitingOn: "The builder" });
    expect(waiting.waitingOn).toBe("The builder");
    expect(await needs(teacher, id)).toEqual([]);
    const going = await teacher.projects.move({ id, stage: "doing" });
    expect(going.waitingOn).toBeUndefined();
    expect(await needs(teacher, id)).toHaveLength(1);
  });

  it("a finished project's steps wait for it to be opened again", async () => {
    const start = await make("Book fair", "Count the money");
    await teacher.projects.changeStep({
      id: start.id,
      stepId: stepOf(start, "Count the money"),
      done: true,
    });
    await teacher.projects.move({ id: start.id, stage: "done" });
    const more = { id: start.id, title: "Thank the helpers" };
    expect(await code(teacher.projects.addStep(more))).toBe("BAD_REQUEST");
    await teacher.projects.move({ id: start.id, stage: "doing" });
    expect(await code(teacher.projects.addStep(more))).toBe("ok");
  });

  it("refuses staff who aren't on it, except the Principal", async () => {
    const start = await make("Yearbook", "Choose the cover");
    const { id } = start;
    const stepId = stepOf(start, "Choose the cover");
    const { undoId } = await teacher.projects.changeStep({ id, stepId, title: "Pick the cover" });
    const calls = (who: ReturnType<typeof as>) => [
      () => who.projects.addStep({ id, title: "x" }),
      () => who.projects.changeStep({ id, stepId, done: true }),
      () => who.projects.deleteStep({ id, stepId }),
      () => who.projects.undoStep({ id, undoId: undoId! }),
    ];
    for (const who of [office, as(DEMO.homeroomTeacher), as(DEMO.parent), as(DEMO.student612)])
      for (const call of calls(who)) expect(await code(call())).toBe("FORBIDDEN");
    expect(await code(as(DEMO.parent).projects.needs())).toBe("FORBIDDEN");
    expect(titles(await read(id))).toEqual(["Pick the cover"]);

    const { project } = await principal.projects.addStep({ id, title: "Check the names" });
    expect(titles(project)).toEqual(["Pick the cover", "Check the names"]);
    // Which doesn't put the Principal on the project.
    expect(project.helperIds).toEqual([]);
  });

  it("someone who stops leading stays on it while they have a step to do", async () => {
    const { id } = await make("Spring play", "Write the script");
    const project = await teacher.projects.update({ id, ownerId: DEMO.office });
    expect([project.ownerId, project.helperIds]).toEqual([DEMO.office, [DEMO.teacher]]);
  });

  it("when a person leaves, their open steps go to nobody and whoever leads is told", async () => {
    const leaver = DEMO.newStaff;
    await principal.core.setTeacher({ personId: leaver, teacher: true });
    const given = async (title: string) => {
      const { id } = await make(title);
      for (const step of [`${title} one`, `${title} two`, `${title} three`])
        await teacher.projects.addStep({ id, title: step, personId: leaver });
      const project = (await read(id))!;
      await teacher.projects.changeStep({
        id,
        stepId: stepOf(project, `${title} one`),
        done: true,
      });
      // A deleted step of theirs must not come back to them through Undo.
      const { undoId } = await teacher.projects.deleteStep({
        id,
        stepId: stepOf(project, `${title} two`),
      });
      return { id, undoId: undoId! };
    };
    const check = async (title: string, project: Awaited<ReturnType<typeof given>>) => {
      const { id, undoId } = project;
      expect(await code(teacher.projects.undoStep({ id, undoId }))).toBe("CONFLICT");
      // What they did stays theirs.
      expect((await read(id))?.steps).toMatchObject([
        { title: `${title} one`, personId: leaver, done: true },
        { title: `${title} three`, done: false },
      ]);
      expect((await read(id))?.steps[1]?.personId).toBeUndefined();
      expect(await inbox(teacher, `${title} three`)).toHaveLength(1);
      expect((await teacher.projects.list()).log).toContainEqual(
        expect.objectContaining({
          subjectId: id,
          change: "freed",
          before: expect.objectContaining({ title: `${title} three`, personId: leaver }),
          after: expect.not.objectContaining({ personId: leaver }),
        }),
      );
      // Opened again, what they did is nobody's, and nobody is told.
      const { notice } = index.schoolSchema;
      const told = async () =>
        (await db().select().from(notice).where(eq(notice.recipientId, leaver))).length;
      const before = await told();
      const stepId = (await read(id))!.steps[0]!.id;
      const again = await teacher.projects.changeStep({ id, stepId, done: false });
      expect(again.project.steps[0]).toMatchObject({ title: `${title} one`, done: false });
      expect(again.project.steps[0]?.personId).toBeUndefined();
      expect(await told()).toBe(before);
    };

    // By losing their place on the staff.
    const lost = await given("Lost");
    await principal.core.setTeacher({ personId: leaver, teacher: false });
    await check("Lost", lost);

    // By being locked out from the command line, as when they leave the school.
    await principal.core.setTeacher({ personId: leaver, teacher: true });
    const out = await given("Out");
    const { setPersonDisabled } = await import("./admin/people.ts");
    const change = { school: "school-cedar-hill", person: leaver, reason: "Left" };
    await setPersonDisabled({ ...change, disabled: true });
    await check("Out", out);
    const { left } = await teacher.projects.list();
    expect(left).toContain(leaver);
    // Nor can they be given another.
    expect(await code(teacher.projects.addStep({ id: out.id, title: "x", personId: leaver }))).toBe(
      "BAD_REQUEST",
    );
    await setPersonDisabled({ ...change, disabled: false });
    await principal.core.setTeacher({ personId: leaver, teacher: false });
  });

  it("when the person leading leaves too, the Principal is told", async () => {
    const leaver = DEMO.newStaff;
    await principal.core.setTeacher({ personId: leaver, teacher: true });
    await as(leaver).projects.create({
      title: "Left behind",
      ownerId: leaver,
      firstStep: "Water the plants",
    });
    await principal.core.setTeacher({ personId: leaver, teacher: false });
    expect(await inbox(principal, "Water the plants")).toHaveLength(1);
  });
});
