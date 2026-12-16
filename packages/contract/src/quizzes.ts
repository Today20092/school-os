// Quizzes (issue 194): a quiz is an assignment handed in as "quiz". The questions live here; the
// score lands on the assignment's result, so posting, the gradebook and the to-do list work unchanged.
import * as z from "zod";
import { IsoDateTime } from "./record.ts";
import { PersonId } from "./schemas.ts";

const prompt = z.string().trim().min(1).max(2000);
const points = z.number().positive().max(1000);
const item = z.string().trim().min(1).max(500);
const accepted = z.string().trim().min(1).max(200);
/**
 * A question's own ID, kept through edits and reorders: answers, essay marks and statistics
 * follow it, never the question's place in the list (issue 307).
 */
const id = z.string().trim().min(1).max(64);
/** No two things in the list share an ID. */
export const uniqueIds = (list: readonly { id: string }[]) =>
  new Set(list.map((x) => x.id)).size === list.length;

/** Three or more underscores mark a blank in a fill-in-the-blank prompt. */
const BLANK = /_{3,}/g;
/** A fill-in-the-blank prompt's text around its blanks: one more part than blanks. */
export const blankParts = (text: string) => text.split(BLANK);
const blankCount = (text: string) => blankParts(text).length - 1;

export const QuizQuestion = z.discriminatedUnion("kind", [
  /** One right option shows as radio buttons; several as checkboxes, all needed for the points. */
  z.object({
    kind: z.literal("choice"),
    id,
    prompt,
    points,
    options: z.array(z.string().trim().min(1).max(500)).min(2).max(10),
    correct: z.array(z.number().int().min(0)).min(1),
  }),
  z.object({ kind: z.literal("trueFalse"), id, prompt, points, correct: z.boolean() }),
  /** Right when it matches an accepted answer, ignoring case and extra spaces. */
  z.object({
    kind: z.literal("short"),
    id,
    prompt,
    points,
    accepted: z.array(accepted).min(1).max(10),
  }),
  /** Right within `tolerance` either side of `answer`. */
  z.object({
    kind: z.literal("number"),
    id,
    prompt,
    points,
    answer: z.number(),
    tolerance: z.number().min(0),
  }),
  /** Each item on the left has one partner on the right; every pair right for the points. */
  z.object({
    kind: z.literal("matching"),
    id,
    prompt,
    points,
    pairs: z
      .array(z.object({ left: item, right: item }))
      .min(2)
      .max(10),
  }),
  /** The prompt marks each blank with ___; each blank lists its accepted answers. */
  z
    .object({
      kind: z.literal("blank"),
      id,
      prompt,
      points,
      blanks: z.array(z.array(accepted).min(1).max(10)).min(1).max(10),
    })
    .refine((q) => blankCount(q.prompt) === q.blanks.length, {
      message: "Each blank in the prompt needs its answers.",
    }),
  /** The teacher marks it in the grading view; the attempt's score waits until then. */
  z.object({ kind: z.literal("essay"), id, prompt, points }),
]);

/** A question as students see it: no right answers. */
export const QuizQuestionForStudent = z.discriminatedUnion("kind", [
  z.object({
    kind: z.literal("choice"),
    id: z.string(),
    prompt: z.string(),
    points: z.number(),
    options: z.array(z.string()),
    multiple: z.boolean(),
  }),
  z.object({
    kind: z.literal("trueFalse"),
    id: z.string(),
    prompt: z.string(),
    points: z.number(),
  }),
  z.object({ kind: z.literal("short"), id: z.string(), prompt: z.string(), points: z.number() }),
  z.object({ kind: z.literal("number"), id: z.string(), prompt: z.string(), points: z.number() }),
  /** `rights` in the attempt's own order, always shuffled so the order gives nothing away. */
  z.object({
    kind: z.literal("matching"),
    id: z.string(),
    prompt: z.string(),
    points: z.number(),
    lefts: z.array(z.string()),
    rights: z.array(z.string()),
  }),
  z.object({ kind: z.literal("blank"), id: z.string(), prompt: z.string(), points: z.number() }),
  z.object({ kind: z.literal("essay"), id: z.string(), prompt: z.string(), points: z.number() }),
]);

/** One answer per question, in question order. Unanswered: an empty pick, null or "". */
export const QuizAnswer = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("choice"), picked: z.array(z.number().int().min(0)).max(10) }),
  z.object({ kind: z.literal("trueFalse"), value: z.boolean().nullable() }),
  z.object({ kind: z.literal("short"), text: z.string().max(500) }),
  z.object({ kind: z.literal("number"), value: z.number().nullable() }),
  /** For each left item, the shown right item picked for it, or null. */
  z.object({
    kind: z.literal("matching"),
    picked: z.array(z.number().int().min(0).nullable()).max(10),
  }),
  /** One text per blank, in the prompt's order. */
  z.object({ kind: z.literal("blank"), texts: z.array(z.string().max(200)).max(10) }),
  z.object({ kind: z.literal("essay"), text: z.string().max(20000) }),
]);

/**
 * Cheating deterrents (issue 99, level 1). A quiz never blocks or flags a student: these slow
 * copying down, and the leave-the-tab log only informs the teacher.
 */
const settings = {
  /** Minutes from starting an attempt to handing it in, or null for no limit. */
  timeLimit: z.number().int().min(1).max(600).nullable().default(null),
  /** Each attempt shows the questions, and each question's options, in its own order. */
  shuffle: z.boolean().default(false),
  /** Show one question at a time instead of the whole quiz on one page. */
  oneAtATime: z.boolean().default(false),
  /** A code the teacher gives out in the room; null when none is needed. */
  accessCode: z.string().trim().min(1).max(50).nullable().default(null),
};

/**
 * One student's accommodations on a quiz, for example from a 504 plan or an IEP (issue 201). Only
 * the class's staff see the list; a student or parent sees only what it changes for that student.
 */
export const QuizAccommodation = z.object({
  studentId: PersonId,
  /** Added to the time limit; ignored when the quiz has none. */
  extraMinutes: z.number().int().min(0).max(600),
  extraAttempts: z.number().int().min(0).max(10),
  /** This student's own due date, or null to keep the assignment's. Late marking uses it. */
  dueAt: IsoDateTime.nullable(),
});

export const QuizDraft = z
  .object({
    assignmentId: z.string().min(1),
    questions: z.array(QuizQuestion).min(1).max(100),
    /** How many times a student may take it. The best score counts. */
    attempts: z.number().int().min(1).max(10),
    ...settings,
    accommodations: z.array(QuizAccommodation).max(500).default([]),
  })
  .refine(
    (q) =>
      q.questions.every((x) => x.kind !== "choice" || x.correct.every((i) => i < x.options.length)),
    { message: "A right answer must be one of the options." },
  )
  .refine((q) => uniqueIds(q.questions), { message: "Give each question its own ID." })
  .refine(
    (q) => new Set(q.accommodations.map((a) => a.studentId)).size === q.accommodations.length,
    { message: "Give each student one set of accommodations." },
  );

export const Quiz = z.object({
  assignmentId: z.string(),
  questions: z.array(QuizQuestion),
  attempts: z.number().int(),
  timeLimit: z.number().int().nullable(),
  shuffle: z.boolean(),
  oneAtATime: z.boolean(),
  accessCode: z.string().nullable(),
  accommodations: z.array(QuizAccommodation),
});

/** The attempts, time limit and own due date (null: the assignment's) one student gets. */
export function quizFor(quiz: Quiz, studentId: PersonId) {
  const a = quiz.accommodations.find((x) => x.studentId === studentId);
  return {
    attempts: quiz.attempts + (a?.extraAttempts ?? 0),
    timeLimit: quiz.timeLimit === null ? null : quiz.timeLimit + (a?.extraMinutes ?? 0),
    dueAt: a?.dueAt ?? null,
  };
}

/** The student left the quiz's tab, or left full screen, at `at`. */
export const QuizLogEntry = z.object({
  kind: z.enum(["leftTab", "leftFullScreen"]),
  at: z.iso.datetime(),
});

/**
 * A leave-tab entry as the page sends it, while the attempt is open (issue 308). The page makes
 * `id`, so an entry sent twice (a retry after a dropped connection) is kept once.
 */
export const QuizLogEvent = QuizLogEntry.extend({ id: z.string().min(1).max(64) });

/** The most leave-tab entries one hand-in carries. */
export const QUIZ_LOG_LIMIT = 200;

/** Seconds past the time limit a hand-in still counts on time: the page hands in itself at zero. */
const QUIZ_GRACE_SECONDS = 30;

/**
 * Was an attempt handed in after its time limit, extra time included? Such a hand-in is kept and
 * marked late, never refused (issue 282). Separate from a hand-in after the due date.
 */
export const overTime = (timeLimit: number | null, seconds: number) =>
  timeLimit !== null && seconds > timeLimit * 60 + QUIZ_GRACE_SECONDS;

/** Keeps the first entries a hand-in may carry and counts the rest, so a long log never blocks it (issue 99). */
export const capLog = <T>(log: readonly T[]) => ({
  log: log.slice(0, QUIZ_LOG_LIMIT),
  logDropped: Math.max(0, log.length - QUIZ_LOG_LIMIT),
});

/** An attempt the student has started and not handed in, as they see it. */
export const OpenQuizAttempt = z.object({
  /** In the order this attempt shows them; answers come back in this order. */
  questions: z.array(QuizQuestionForStudent),
  /** Null when the quiz has no time limit. */
  secondsLeft: z.number().int().min(0).nullable(),
  /** Tells this attempt from the student's next one, so the page keeps each one's unsent log apart. */
  startedAt: z.string(),
});

export const QuizAttempt = z.object({
  /**
   * The question each entry of `answers`, `right` and `points` belongs to, as the quiz stood when
   * the attempt started. Match questions by these IDs, never by place: the quiz may have changed.
   */
  questionIds: z.array(z.string()),
  /** In the teacher's question order, whatever order the attempt showed. */
  answers: z.array(QuizAnswer),
  /** Null while the teacher holds the assignment's grades, or until they mark every essay. */
  score: z.number().nullable(),
  /** Which answers were right, null for an essay (it earns points, not right or wrong); null while held. */
  right: z.array(z.boolean().nullable()).nullable(),
  /** The points each answer earned, null for an essay not marked yet; null while held. */
  points: z.array(z.number().nullable()).nullable(),
  startedAt: z.string(),
  submittedAt: z.string(),
  /** Handed in after the time limit, with this student's extra time (`overTime`). */
  late: z.boolean(),
  /** When the student left the tab or full screen. Null except for the class's staff. */
  log: z.array(QuizLogEntry).nullable(),
  /** Entries left out of `log` past `QUIZ_LOG_LIMIT`; 0 except for the class's staff. */
  logDropped: z.number().int().min(0),
});

const normal = (s: string) => s.trim().replace(/\s+/g, " ").toLocaleLowerCase();

/** Marks one auto-marked answer. A missing or mismatched answer is wrong; so is an essay. */
export function isRight(question: QuizQuestion, answer: QuizAnswer | undefined): boolean {
  switch (question.kind) {
    case "matching":
      return answer?.kind === "matching" && question.pairs.every((_, i) => answer.picked[i] === i);
    case "blank":
      return (
        answer?.kind === "blank" &&
        question.blanks.every((answers, i) =>
          answers.some((a) => normal(a) === normal(answer.texts[i] ?? "")),
        )
      );
    case "choice": {
      if (answer?.kind !== "choice") return false;
      const picked = new Set(answer.picked);
      return (
        picked.size === question.correct.length && question.correct.every((i) => picked.has(i))
      );
    }
    case "trueFalse":
      return answer?.kind === "trueFalse" && answer.value === question.correct;
    case "short":
      return (
        answer?.kind === "short" && question.accepted.some((a) => normal(a) === normal(answer.text))
      );
    case "number":
      return (
        answer?.kind === "number" &&
        answer.value !== null &&
        Math.abs(answer.value - question.answer) <= question.tolerance
      );
    case "essay":
      return false;
    default:
      return question satisfies never;
  }
}

/** The total, or null while any answer waits for the teacher's points. */
export const scoreOf = (earned: (number | null)[]) =>
  earned.some((p) => p === null) ? null : earned.reduce<number>((sum, p) => sum + (p ?? 0), 0);

/**
 * Marks a set of answers, one per question in the same order. Essays take the points the teacher
 * gave them (`essayPoints`, by question ID) and stay unmarked until then, which holds back the score.
 */
export function markQuiz(
  questions: QuizQuestion[],
  answers: QuizAnswer[],
  essayPoints: ReadonlyMap<string, number> = new Map(),
) {
  const right = questions.map((q, i) => (q.kind === "essay" ? null : isRight(q, answers[i])));
  const earned = questions.map((q, i) =>
    q.kind === "essay" ? (essayPoints.get(q.id) ?? null) : right[i] ? q.points : 0,
  );
  return { score: scoreOf(earned), right, points: earned };
}

/**
 * One question's statistics (issue 200). Auto-marked: how many got it right, and the wrong answer
 * given most, for kinds where that tells the teacher something (not true/false or matching).
 * Essays: how many the teacher has marked.
 */
export const QuizQuestionStats = z.discriminatedUnion("kind", [
  z.object({
    kind: z.literal("auto"),
    /** Students whose latest attempt had this question; fewer when it was added later. */
    answered: z.number().int(),
    right: z.number().int(),
    wrong: z.object({ answer: z.string(), count: z.number().int() }).nullable(),
  }),
  z.object({ kind: z.literal("essay"), marked: z.number().int(), unmarked: z.number().int() }),
]);

export const QuizStats = z.object({
  /** Students who handed in; each counts once, with their latest attempt. */
  students: z.number().int(),
  /** In the quiz's question order. */
  questions: z.array(QuizQuestionStats),
});

/** The wrong answers in one answer, as the teacher would read them. */
function wrongAnswers(q: QuizQuestion, a: QuizAnswer | undefined): string[] {
  switch (q.kind) {
    case "choice":
      return a?.kind === "choice"
        ? q.options.filter((_, i) => a.picked.includes(i) && !q.correct.includes(i))
        : [];
    case "short":
      return a?.kind === "short" && a.text.trim() ? [normal(a.text)] : [];
    case "number":
      return a?.kind === "number" && a.value !== null ? [String(a.value)] : [];
    case "blank":
      return a?.kind === "blank" && a.texts.some((s) => s.trim())
        ? [a.texts.map(normal).join(" / ")]
        : [];
    // Right or wrong is the whole answer for these; an essay has no wrong answer.
    case "trueFalse":
    case "matching":
    case "essay":
      return [];
    default:
      return q satisfies never;
  }
}

/**
 * Statistics from each student's latest attempt, matched to the quiz's current questions by ID.
 * An attempt counts for a question only when it had that question with an answer of the same
 * kind, so a reorder changes nothing and a question added, deleted or retyped later never mixes
 * with another's answers.
 */
export function quizStats(
  questions: QuizQuestion[],
  attempts: {
    questionIds: string[];
    answers: QuizAnswer[];
    right: (boolean | null)[];
    points: (number | null)[];
  }[],
): QuizStats {
  return {
    students: attempts.length,
    questions: questions.map((q): QuizQuestionStats => {
      const taken = attempts.flatMap((a) => {
        const i = a.questionIds.indexOf(q.id);
        const answer = a.answers[i];
        return i >= 0 && answer?.kind === q.kind
          ? [{ answer, right: a.right[i] ?? null, points: a.points[i] ?? null }]
          : [];
      });
      if (q.kind === "essay") {
        const marked = taken.filter((a) => a.points !== null).length;
        return { kind: "essay", marked, unmarked: taken.length - marked };
      }
      const counts = new Map<string, number>();
      for (const a of taken)
        if (!a.right)
          for (const w of wrongAnswers(q, a.answer)) counts.set(w, (counts.get(w) ?? 0) + 1);
      const [answer, count] = [...counts].reduce<[string, number] | [null, 0]>(
        (most, entry) => (entry[1] > most[1] ? entry : most),
        [null, 0],
      );
      return {
        kind: "auto",
        answered: taken.length,
        right: taken.filter((a) => a.right).length,
        wrong: answer === null ? null : { answer, count },
      };
    }),
  };
}

/** The questions without their answers. */
export const forStudent = (questions: QuizQuestion[]): QuizQuestionForStudent[] =>
  questions.map((q): QuizQuestionForStudent => {
    const base = { id: q.id, prompt: q.prompt, points: q.points };
    if (q.kind === "choice")
      return { ...base, kind: q.kind, options: q.options, multiple: q.correct.length > 1 };
    if (q.kind === "matching")
      return {
        ...base,
        kind: q.kind,
        lefts: q.pairs.map((p) => p.left),
        rights: q.pairs.map((p) => p.right),
      };
    return { ...base, kind: q.kind };
  });

/** The order one attempt shows: question indexes, and each question's option indexes. */
export type QuizLayout = { order: number[]; options: number[][] };

/** Fisher-Yates over a list of indexes. */
function shuffled(indexes: number[], random: () => number): number[] {
  const out = [...indexes];
  for (let i = out.length - 1; i > 0; i--) {
    const j = Math.floor(random() * (i + 1));
    const [a = i, b = j] = [out[i], out[j]];
    out[i] = b;
    out[j] = a;
  }
  return out;
}

/** A new attempt's layout: the teacher's order, or shuffled questions and options. */
export function layoutFor(
  questions: QuizQuestion[],
  shuffle: boolean,
  random: () => number = Math.random,
): QuizLayout {
  const mix = (indexes: number[]) => (shuffle ? shuffled(indexes, random) : indexes);
  return {
    order: mix(questions.map((_, i) => i)),
    options: questions.map((q) =>
      q.kind === "choice"
        ? mix(q.options.map((_, i) => i))
        : // Matching always shuffles: in the teacher's order every pair would sit side by side.
          q.kind === "matching"
          ? shuffled(
              q.pairs.map((_, i) => i),
              random,
            )
          : [],
    ),
  };
}

/** The questions as one attempt shows them, without answers. */
export function shownQuestions(questions: QuizQuestion[], layout: QuizLayout) {
  const plain = forStudent(questions);
  return layout.order.flatMap((i): QuizQuestionForStudent[] => {
    const q = plain[i];
    const order = layout.options[i] ?? [];
    if (q?.kind === "choice") return [{ ...q, options: order.map((o) => q.options[o] ?? "") }];
    if (q?.kind === "matching") return [{ ...q, rights: order.map((o) => q.rights[o] ?? "") }];
    return q ? [q] : [];
  });
}

/**
 * Answers given in an attempt's shown order, put back in the teacher's order. Null when they
 * don't fit what was shown: one per question, of its kind, picking only shown options.
 */
export function inQuizOrder(
  questions: QuizQuestion[],
  layout: QuizLayout,
  answers: QuizAnswer[],
): QuizAnswer[] | null {
  if (answers.length !== questions.length) return null;
  const back = new Map<number, QuizAnswer>();
  for (const [k, answer] of answers.entries()) {
    const i = layout.order[k];
    if (i === undefined || questions[i]?.kind !== answer.kind) return null;
    if (answer.kind === "choice") {
      const options = layout.options[i] ?? [];
      const picked = answer.picked.map((p) => options[p]);
      if (picked.some((o) => o === undefined)) return null;
      back.set(i, { kind: "choice", picked: picked.filter((o) => o !== undefined) });
    } else if (answer.kind === "matching") {
      const options = layout.options[i] ?? [];
      const picked = answer.picked.map((p) => (p === null ? null : options[p]));
      if (picked.some((o) => o === undefined)) return null;
      back.set(i, { kind: "matching", picked: picked.map((o) => o ?? null) });
    } else back.set(i, answer);
  }
  return questions.flatMap((_, i) => back.get(i) ?? []);
}

/**
 * A practice quiz's layout (issue 207): the teacher's order, matching answers sorted by text. It
 * stores no attempt, so marking must rebuild the same layout; sorted gives nothing away.
 */
export const practiceLayout = (questions: QuizQuestion[]): QuizLayout => ({
  order: questions.map((_, i) => i),
  options: questions.map((q) => {
    switch (q.kind) {
      case "choice":
        return q.options.map((_, i) => i);
      case "matching":
        return q.pairs
          .map((_, i) => i)
          .sort((a, b) => (q.pairs[a]?.right ?? "").localeCompare(q.pairs[b]?.right ?? ""));
      case "trueFalse":
      case "short":
      case "number":
      case "blank":
      case "essay":
        return [];
      default:
        return q satisfies never;
    }
  }),
});

export const quizPoints = (questions: QuizQuestion[]) =>
  questions.reduce((sum, q) => sum + q.points, 0);

export type QuizQuestion = z.infer<typeof QuizQuestion>;
export type QuizQuestionForStudent = z.infer<typeof QuizQuestionForStudent>;
export type QuizAnswer = z.infer<typeof QuizAnswer>;
export type QuizDraft = z.infer<typeof QuizDraft>;
export type Quiz = z.infer<typeof Quiz>;
export type QuizAttempt = z.infer<typeof QuizAttempt>;
export type QuizAccommodation = z.infer<typeof QuizAccommodation>;
export type QuizLogEntry = z.infer<typeof QuizLogEntry>;
export type QuizLogEvent = z.infer<typeof QuizLogEvent>;
export type OpenQuizAttempt = z.infer<typeof OpenQuizAttempt>;
export type QuizQuestionStats = z.infer<typeof QuizQuestionStats>;
export type QuizStats = z.infer<typeof QuizStats>;
