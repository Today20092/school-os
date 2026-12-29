// Needs PostgreSQL (docs/development.md). Every state one student's piece of work can be in, in an open and a
// closed grading period, and what each reader says of it (issue 893): the teacher's "turned in" count, the
// student's to-do list, the family's pages and the average. Add a state here before you add a rule about one.
import { DEMO } from "@school-os/fake-data";
import { SectionId, workStatus } from "@school-os/contract";
import { eq } from "drizzle-orm";
import * as z from "zod";
import { afterAll, beforeAll, expect, it } from "vitest";
import { FAKE_SCHOOL_NOW, serverAs, suiteDatabases } from "./test-databases.ts";
import { describePostgres } from "./testing.ts";

/** What each reader says about one student's piece of work. */
type Said = {
  /** The teacher's "turned in" count, and whether it is on the student's to-do list. */
  turnedIn: 0 | 1;
  todo: boolean;
  /** The family's page for the work: its status, and the score with whether it was late. */
  status: string | null;
  score: number | null;
  late: boolean;
  /** The average, out of 100, with this as the class's only work: 10% off a day late, missing work 0. */
  average: number | null;
};
const none = { score: null, late: false, average: null };
const awaiting = { turnedIn: 1, todo: false, status: "submitted", ...none } as const;
const missing = { turnedIn: 0, todo: true, status: "missing", ...none, average: 0 } as const;
/** Missing in a closed quarter, but handed in since. */
const cameIn = { ...missing, turnedIn: 1, todo: false } as const;
const excused = { turnedIn: 0, todo: false, status: "excused", ...none } as const;
const graded = (score: number, late = false): Said => ({
  turnedIn: 1,
  todo: false,
  status: "graded",
  score,
  late,
  average: score * 10,
});
/** On the due day, one and two days after it, then twice once Quarter 1 has closed. */
type At = "onTime" | "dayLate" | "twoLate" | "after" | "later";
type Step =
  | [At, "handIn" | "missing" | "excused" | "hold"]
  /** Typed in the gradebook. */
  | [At, "score", number]
  /** Marked excused with the score kept in its box. */
  | [At, "excusedWith", number]
  /** A quiz's attempt, by its place. */
  | [At, "mark", number, number];
type State = { steps: Step[]; open: Said; closed?: Said };
/** Without `closed`, a closed quarter says the same. */
const EVERY_KIND: Record<string, State> = {
  "not handed in": { steps: [], open: { ...missing, todo: false, status: null, average: null } },
  "on time, not graded": { steps: [["onTime", "handIn"]], open: awaiting },
  "marked missing, never handed in": { steps: [["dayLate", "missing"]], open: missing },
  "handed in, then marked missing": {
    steps: [
      ["onTime", "handIn"],
      ["dayLate", "missing"],
    ],
    open: missing,
  },
  "handed in after the quarter, then marked missing": {
    steps: [
      ["after", "handIn"],
      ["later", "missing"],
    ],
    open: missing,
  },
  // In a closed quarter it is missing already, so the second mark says nothing new.
  "marked missing twice, handed in between": {
    steps: [
      ["dayLate", "missing"],
      ["after", "handIn"],
      ["later", "missing"],
    ],
    open: missing,
    closed: cameIn,
  },
  "excused, never handed in": { steps: [["dayLate", "excused"]], open: excused },
  "handed in, then excused": {
    steps: [
      ["onTime", "handIn"],
      ["dayLate", "excused"],
    ],
    open: excused,
  },
  "excused, then handed in": {
    steps: [
      ["dayLate", "excused"],
      ["after", "handIn"],
    ],
    open: excused,
  },
  "typed score, never handed in": { steps: [["dayLate", "score", 9]], open: graded(9) },
  "typed score, then handed in late": {
    steps: [
      ["onTime", "score", 9],
      ["dayLate", "handIn"],
    ],
    open: graded(9),
  },
  "typed score, then handed in after the quarter": {
    steps: [
      ["onTime", "score", 9],
      ["after", "handIn"],
    ],
    open: graded(9),
  },
  "handed in late, then a typed score for it": {
    steps: [
      ["dayLate", "handIn"],
      ["twoLate", "score", 9],
    ],
    open: graded(8, true),
  },
  "typed score, held": {
    steps: [
      ["dayLate", "handIn"],
      ["twoLate", "score", 9],
      ["twoLate", "hold"],
    ],
    open: { ...awaiting, average: 80 },
  },
  "missing, held": {
    steps: [
      ["dayLate", "missing"],
      ["dayLate", "hold"],
    ],
    open: missing,
  },
  "typed score, then marked missing": {
    steps: [
      ["onTime", "handIn"],
      ["onTime", "score", 9],
      ["dayLate", "missing"],
    ],
    open: missing,
  },
};
const ONLINE: Record<string, State> = {
  ...EVERY_KIND,
  "late, not graded": {
    steps: [["dayLate", "handIn"]],
    open: { ...awaiting, status: "late", late: false },
  },
  "marked missing, then handed in": {
    steps: [
      ["dayLate", "missing"],
      ["after", "handIn"],
    ],
    open: { ...awaiting, status: "late" },
    closed: cameIn,
  },
  "graded, then handed in again late": {
    steps: [
      ["onTime", "handIn"],
      ["onTime", "score", 9],
      ["dayLate", "handIn"],
    ],
    open: graded(9),
  },
  "graded, handed in again late, then graded again": {
    steps: [
      ["onTime", "handIn"],
      ["onTime", "score", 7],
      ["dayLate", "handIn"],
      ["twoLate", "score", 9],
    ],
    open: graded(8, true),
  },
};
const QUIZ: Record<string, State> = {
  ...EVERY_KIND,
  "late, not marked": { steps: [["dayLate", "handIn"]], open: awaiting },
  "marked missing, then taken": {
    steps: [
      ["dayLate", "missing"],
      ["after", "handIn"],
    ],
    open: awaiting,
    closed: cameIn,
  },
  "marked on time": {
    steps: [
      ["onTime", "handIn"],
      ["dayLate", "mark", 0, 8],
    ],
    open: graded(8),
  },
  "marked late": {
    steps: [
      ["dayLate", "handIn"],
      ["twoLate", "mark", 0, 8],
    ],
    open: { ...graded(7, true), status: "late" },
  },
  "a worse attempt later": {
    steps: [
      ["onTime", "handIn"],
      ["dayLate", "mark", 0, 8],
      ["dayLate", "handIn"],
      ["twoLate", "mark", 1, 2],
    ],
    open: graded(8),
  },
  "a better attempt later": {
    steps: [
      ["onTime", "handIn"],
      ["onTime", "mark", 0, 5],
      ["dayLate", "handIn"],
      ["twoLate", "mark", 1, 9],
    ],
    open: { ...graded(8, true), status: "late" },
  },
  "a later attempt not marked yet": {
    steps: [
      ["onTime", "handIn"],
      ["onTime", "mark", 0, 8],
      ["after", "handIn"],
    ],
    open: graded(8),
  },
  "marked, marked missing, then taken again": {
    steps: [
      ["onTime", "handIn"],
      ["onTime", "mark", 0, 8],
      ["dayLate", "missing"],
      ["after", "handIn"],
    ],
    // Its first attempt still has the best score, so in an open quarter it is the grade again.
    open: graded(8),
    closed: cameIn,
  },
  "marked, marked missing, taken again, marked missing again": {
    steps: [
      ["onTime", "handIn"],
      ["onTime", "mark", 0, 8],
      ["dayLate", "missing"],
      ["after", "handIn"],
      ["later", "missing"],
    ],
    open: missing,
    closed: cameIn,
  },
  "typed over an attempt, then a better one late": {
    steps: [
      ["onTime", "handIn"],
      ["onTime", "mark", 0, 5],
      ["onTime", "score", 9],
      ["dayLate", "handIn"],
      ["twoLate", "mark", 1, 10],
    ],
    open: graded(9),
  },
  "typed with no attempt, then one marked late": {
    steps: [
      ["onTime", "score", 9],
      ["dayLate", "handIn"],
      ["twoLate", "mark", 0, 10],
    ],
    open: graded(9),
  },
  // The score keeps the time of the attempt it was given for.
  "typed score for one on time, excused, taken again late, then not excused": {
    steps: [
      ["onTime", "handIn"],
      ["onTime", "score", 8],
      ["onTime", "excusedWith", 8],
      ["dayLate", "handIn"],
      ["twoLate", "score", 8],
    ],
    open: graded(8),
  },
  "excused, then taken and marked": {
    steps: [
      ["onTime", "excused"],
      ["dayLate", "handIn"],
      ["twoLate", "mark", 0, 10],
    ],
    open: excused,
  },
};

describePostgres("the states of a piece of work on PostgreSQL", () => {
  let app: typeof import("./app.ts").app;
  let index: typeof import("./db/index.ts");
  let clock: typeof import("./clock.ts");
  let t: typeof import("./db/index.ts").schoolSchema;
  let db: import("./db/index.ts").SchoolDb;
  let some: typeof import("./db/index.ts").schoolSchema.section.$inferSelect;
  const dbs = suiteDatabases("work_states");

  beforeAll(async () => {
    process.env["CONTROL_DATABASE_URL"] = dbs.url("control");
    clock = await import("./clock.ts");
    clock.setNow(FAKE_SCHOOL_NOW);
    index = await import("./db/index.ts");
    t = index.schoolSchema;
    ({ app } = await import("./app.ts"));
    const { seed } = await import("./db/seed.ts");
    await seed({ hostname: "localhost", databaseUrl: dbs.url("a") });
    db = index.schoolDb(dbs.url("a"));
    some = (await db.select().from(t.section).limit(1))[0]!;
    // So one teacher can set up closed work as they do open work.
    await principal.gradebook.setClosedGrades({ rules: "keep", scores: "teachers" });
  }, 120_000);

  afterAll(async () => {
    await index.closeAll();
    await dbs.drop();
  }, 60_000);

  const as = serverAs(() => app);
  const teacher = as(DEMO.teacher);
  const principal = as(DEMO.principal);
  const student = as(DEMO.student612);
  const parent = as(DEMO.parent);
  const studentId = DEMO.student612;

  /** A class of its own, so this work is its whole average. Straight to the tables: the calls are rate limited. */
  async function classWithRules(name: string) {
    const { schoolId } = some;
    const id = SectionId.parse(`states-${name}`);
    await db.insert(t.section).values({ ...some, id, courseName: name });
    await db.insert(t.sectionMember).values([
      { sectionId: id, personId: DEMO.teacher, kind: "teacher" },
      { sectionId: id, personId: studentId, kind: "student", startsOn: "2026-08-12" },
    ]);
    const categoryId = `category-${name}`;
    await db
      .insert(t.category)
      .values({ id: categoryId, schoolId, sectionId: id, name: "Work", weight: 1, position: 0 });
    // Late work loses 10% a day.
    await db
      .insert(t.gradingRules)
      .values({ schoolId, sectionId: id, latePercentPerDay: 10, missingPercent: 0 });
    return { id, categoryId };
  }

  const DAYS = {
    q1: { due: "2026-10-20T15:00:00", onTime: "10-20", dayLate: "10-21", twoLate: "10-22" },
    q2: { due: "2026-12-08T15:00:00", onTime: "12-08", dayLate: "12-09", twoLate: "12-10" },
  };
  const at = (day: string) => clock.setNow(`2026-${day}T17:00:00Z`);

  /** Takes one student's work through `steps` and asks everyone about it. */
  async function run(name: string, period: "q1" | "q2", kind: "online" | "quiz", steps: Step[]) {
    const days = { ...DAYS[period], after: "12-11", later: "12-14" };
    at(days.onTime);
    const { id, categoryId } = await classWithRules(name);
    const { lineItem } = await teacher.assignments.save({
      sectionId: id,
      categoryId,
      title: name,
      kind: kind === "quiz" ? "quiz" : "homework",
      description: "",
      dueAt: days.due,
      pointsPossible: 10,
      submission: kind,
      attachments: [],
    });
    const assignmentId = lineItem.id;
    if (kind === "quiz")
      await teacher.quizzes.save({
        assignmentId,
        questions: [{ kind: "essay", id: "q1", prompt: "Why?", points: 10 }],
        attempts: 3,
        accommodations: [],
      });
    await teacher.assignments.setPosted({ assignmentId, posted: true });
    const type = (score: number | null, status?: "missing" | "excused") =>
      teacher.gradebook.setResult({
        lineItemId: assignmentId,
        studentId,
        score,
        ...(status && { status }),
      });
    for (const step of steps) {
      at(days[step[0]]);
      switch (step[1]) {
        case "handIn":
          if (kind === "online")
            await student.assignments.submit({ assignmentId, text: step[0], attachments: [] });
          else {
            await student.quizzes.start({ assignmentId });
            const answers = [{ kind: "essay" as const, text: step[0] }];
            await student.quizzes.submit({ assignmentId, answers });
          }
          break;
        case "score":
          await type(step[2]);
          break;
        case "excusedWith":
          await type(step[2], "excused");
          break;
        case "mark":
          await teacher.quizzes.mark({
            assignmentId,
            studentId,
            attempt: step[2],
            points: [{ questionId: "q1", points: step[3] }],
          });
          break;
        case "hold":
          await teacher.assignments.setPosted({ assignmentId, posted: false });
          break;
        case "missing":
        case "excused":
          await type(null, step[1]);
      }
    }
    at("12-15");
    const { result, counted } = await parent.assignments.get({ assignmentId, studentId });
    const { assignments } = await principal.assignments.list({ sectionId: id });
    const todo = await student.assignments.todo({ studentId });
    const book = await principal.gradebook.section({ sectionId: id, gradingPeriodId: period });
    const said = {
      turnedIn: assignments[0]!.turnedIn,
      todo: todo.some((x) => x.lineItem.id === assignmentId),
      status: result?.status ?? null,
      score: counted?.score ?? null,
      late: counted?.late ?? false,
      average: book.averages[studentId] ?? null,
    };
    // The family's other pages must agree with that one, and with the average.
    const isMissing = said.status === "missing";
    const shown = steps.some((x) => x[1] === "hold") ? null : said.average;
    const grades = (
      await parent.gradebook.studentGrades({ studentId, gradingPeriodId: period })
    ).find((g) => g.section.id === id);
    const pages = [[grades?.percent, grades?.missingCount]];
    const agreed = [[shown, isMissing ? 1 : 0]];
    // Turned in without a score, late or not, waits for one on the class's work list.
    const given = book.results.find((r) => r.studentId === studentId)?.score ?? null;
    pages.push([assignments[0]!.waiting]);
    agreed.push([said.turnedIn === 1 && given === null ? 1 : 0]);
    // The class page is about today's grading period.
    if (period === "q2") {
      const page = await parent.gradebook.classPage({ studentId, sectionId: id });
      const listed = said.score !== null || said.status === "excused";
      pages.push(
        [page.percent, page.missing.length],
        page.scores.flatMap((x) => [x.score, x.late ? 1 : 0]),
      );
      agreed.push([shown, isMissing ? 1 : 0], listed ? [said.score, said.late ? 1 : 0] : []);
    }
    const disagree = JSON.stringify(pages) === JSON.stringify(agreed) ? null : { pages, agreed };
    await db.delete(t.sectionMember).where(eq(t.sectionMember.sectionId, id));
    return { ...said, disagree };
  }

  // Marked missing, then handed in once the quarter had closed (issue 893). `workStatus` answers for the work
  // itself; the average, and what a family is told is missing, go by the mark. Every reader is here.
  it("work that came in after its quarter closed says the same everywhere, unscored and scored", async () => {
    const reply = {
      type: "doc" as const,
      content: [{ type: "paragraph", content: [{ type: "text", text: "Here." }] }],
    };
    const said: Record<string, unknown> = {};
    for (const kind of ["file", "discussion", "quiz"] as const) {
      at("10-21");
      const { id, categoryId } = await classWithRules(`came in: ${kind}`);
      let send: () => Promise<unknown>;
      let assignmentId: string;
      if (kind === "discussion") {
        const discussion = await teacher.discussions.create({
          sectionId: id,
          title: kind,
          prompt: reply,
          minWords: 0,
          postFirst: false,
          graded: { categoryId, pointsPossible: 10, dueAt: DAYS.q1.due },
        });
        assignmentId = discussion.assignmentId!;
        send = () => student.discussions.reply({ id: discussion.id, body: reply, attachments: [] });
      } else {
        const { lineItem } = await teacher.assignments.save({
          sectionId: id,
          categoryId,
          title: kind,
          kind: kind === "quiz" ? "quiz" : "homework",
          description: "",
          dueAt: DAYS.q1.due,
          pointsPossible: 10,
          submission: kind === "quiz" ? "quiz" : "online",
          attachments: [],
        });
        assignmentId = lineItem.id;
        send = () => student.assignments.submit({ assignmentId, text: "Here.", attachments: [] });
      }
      if (kind === "quiz") {
        await teacher.quizzes.save({
          assignmentId,
          questions: [{ kind: "essay", id: "q1", prompt: "Why?", points: 10 }],
          attempts: 1,
          accommodations: [],
        });
        send = async () => {
          await student.quizzes.start({ assignmentId });
          await student.quizzes.submit({ assignmentId, answers: [{ kind: "essay", text: "So." }] });
        };
      }
      await teacher.assignments.setPosted({ assignmentId, posted: true });
      const grade = (edit: { score: number | null; status?: "missing"; comment?: string }) =>
        teacher.assignments.grade({ assignmentId, studentId, ...edit });
      await grade({ score: null, status: "missing" });

      const everywhere = async () => {
        const isIt = (x: { lineItem: { id: string } }) => x.lineItem.id === assignmentId;
        const toGrade = await teacher.assignments.toGrade();
        const home = await teacher.home.teacher();
        const { assignments } = await teacher.assignments.list({ sectionId: id });
        const book = await teacher.gradebook.section({ sectionId: id, gradingPeriodId: "q1" });
        const queue = await teacher.assignments.queue({ assignmentId });
        const inGrid = book.results.find((r) => r.studentId === studentId)!;
        const onPage = queue.entries.find((e) => e.student.id === studentId)!.result!;
        const glance = await teacher.gradebook.glance({ sectionId: id });
        const mine = (await parent.gradebook.studentGrades({ studentId })).find(
          (g) => g.section.id === id,
        )!;
        const page = await parent.gradebook.classPage({ studentId, sectionId: id });
        const family = await parent.assignments.get({ assignmentId, studentId });
        return {
          todo: [
            (await student.assignments.todo({ studentId })).some(isIt),
            (await student.home.student()).todo.some(isIt),
          ],
          toGrade: toGrade.find(isIt)?.waiting ?? 0,
          homeAgrees: home.grading.waiting === toGrade.reduce((n, g) => n + g.waiting, 0),
          listWaiting: assignments[0]!.waiting,
          turnedIn: assignments[0]!.turnedIn,
          grid: workStatus(inGrid),
          gradingPage: workStatus(onPage),
          glance: glance.missingByItem.map((x) => x.missing),
          familyCount: mine.missingCount,
          familyMissing: page.missing.map((m) => m.turnIn),
          familyScores: page.scores.map((x) => x.score),
          familyStatus: family.result?.status,
          averages: [book.averages[studentId], mine.percent, page.percent],
        };
      };
      // Between the quarters: Quarter 1 has closed and is still the one families see.
      at("10-24");
      const before = await everywhere();
      const notices = () =>
        Promise.all([
          db.$count(t.noticeDelivery),
          db.$count(t.webhookDelivery),
          db.$count(t.auditEntry),
        ]);
      const sentBefore = await notices();
      await send();
      const unscored = await everywhere();
      // Handing in tells no one: no notice, no event for another program, no grade change in the log.
      expect(await notices()).toEqual(sentBefore);
      const files = await principal.exports.full({});
      const row = z
        .array(z.looseObject({ lineItemId: z.string() }))
        .parse(JSON.parse(files["result.json"]!))
        .find((r) => r.lineItemId === assignmentId);
      expect(row).toMatchObject({ status: "missing", score: null, handedInSince: true });
      // Its own due date still ahead: nothing to grade yet.
      const setDue = (dueAt: string | null) =>
        teacher.assignments.setDueDate({ assignmentId, studentId, dueAt });
      await setDue("2026-10-26T15:00:00");
      expect(await everywhere()).toMatchObject({ toGrade: 0, listWaiting: 0 });
      await setDue(null);
      // The same mark again with a comment, as the grading page saves it.
      await grade({ score: null, comment: "Seen." });
      expect(await everywhere()).toEqual(unscored);
      if (kind === "quiz")
        await teacher.quizzes.mark({
          assignmentId,
          studentId,
          attempt: 0,
          points: [{ questionId: "q1", points: 7 }],
        });
      else await grade({ score: 7 });
      said[kind] = { before, unscored, scored: await everywhere() };
      await db.delete(t.sectionMember).where(eq(t.sectionMember.sectionId, id));
    }
    const owed = {
      todo: [true, true],
      toGrade: 0,
      listWaiting: 0,
      homeAgrees: true,
      turnedIn: 0,
      grid: "missing",
      gradingPage: "missing",
      glance: [1],
      familyCount: 1,
      familyMissing: ["online"],
      familyScores: [],
      familyStatus: "missing",
      averages: [0, 0, 0],
    };
    const waiting = {
      ...owed,
      todo: [false, false],
      toGrade: 1,
      listWaiting: 1,
      turnedIn: 1,
      grid: "submitted",
      gradingPage: "submitted",
      familyMissing: ["handedIn"],
    };
    // Four days late at 10% a day.
    const scored = {
      ...waiting,
      toGrade: 0,
      listWaiting: 0,
      grid: "graded",
      gradingPage: "graded",
      glance: [],
      familyCount: 0,
      familyMissing: [],
      familyScores: [3],
      familyStatus: "graded",
      averages: [30, 30, 30],
    };
    const all = { before: owed, unscored: waiting, scored };
    // A quiz's own marking says it was late; a score a teacher types says graded.
    const late = { grid: "late", gradingPage: "late", familyStatus: "late" };
    expect(said).toEqual({
      file: all,
      discussion: all,
      quiz: { ...all, scored: { ...scored, ...late } },
    });
  }, 120_000);

  for (const period of ["q1", "q2"] as const)
    for (const [kind, states] of [
      ["online", ONLINE],
      ["quiz", QUIZ],
    ] as const)
      it(`${kind} work in ${period === "q1" ? "a closed" : "an open"} grading period`, async () => {
        const said: Record<string, unknown> = {};
        for (const [name, { steps }] of Object.entries(states))
          said[name] = await run(`${period} ${kind}: ${name}`, period, kind, steps);
        expect(said).toEqual(
          Object.fromEntries(
            Object.entries(states).map(([name, state]) => [
              name,
              { ...((period === "q1" && state.closed) || state.open), disagree: null },
            ]),
          ),
        );
      }, 120_000);
});
