import { blankParts, QuizAnswer, type QuizQuestionForStudent } from "@school-os/contract";

/** A question's answer before the student touches it. */
export function emptyAnswer(q: QuizQuestionForStudent): QuizAnswer {
  switch (q.kind) {
    case "choice":
      return { kind: "choice", picked: [] };
    case "trueFalse":
      return { kind: "trueFalse", value: null };
    case "short":
    case "essay":
      return { kind: q.kind, text: "" };
    case "matching":
      return { kind: "matching", picked: q.lefts.map(() => null) };
    case "blank":
      return {
        kind: "blank",
        texts: blankParts(q.prompt)
          .slice(1)
          .map(() => ""),
      };
    case "number":
      return { kind: "number", value: null };
    default:
      return q satisfies never;
  }
}

/**
 * The answers saved on this device before a reload, as `saveDraft` text. A saved answer is used
 * only where it still fits its question; anything unreadable starts that question blank.
 */
export function restoreAnswers(questions: QuizQuestionForStudent[], saved: string): QuizAnswer[] {
  let raw: unknown = [];
  try {
    raw = saved ? JSON.parse(saved) : [];
  } catch {
    // A damaged draft: start blank.
  }
  const list = Array.isArray(raw) ? raw : [];
  return questions.map((q, i) => {
    const empty = emptyAnswer(q);
    const a = QuizAnswer.safeParse(list[i]);
    return a.success && a.data.kind === empty.kind ? a.data : empty;
  });
}

/** Fully answered: a partly matched or partly filled question still counts as blank. */
export function answered(a: QuizAnswer) {
  switch (a.kind) {
    case "choice":
      return a.picked.length > 0;
    case "short":
    case "essay":
      return a.text.trim() !== "";
    case "matching":
      return a.picked.every((p) => p !== null);
    case "blank":
      return a.texts.every((text) => text.trim() !== "");
    case "trueFalse":
    case "number":
      return a.value !== null;
    default:
      return a satisfies never;
  }
}

/** Seconds as the quiz clock shows them: "4:05". */
export const mmss = (seconds: number) =>
  `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, "0")}`;
