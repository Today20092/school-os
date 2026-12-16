import { capLog, type QuizAnswer, type QuizQuestionForStudent } from "@school-os/contract";
import { useEffect, useRef, useState, type FormEvent } from "react";
import { useTranslation } from "react-i18next";
import { Button } from "@school-os/ui/components/button";
import { ErrorText } from "@school-os/ui/components/error-text";
import { deviceStorage, readDraft, saveDraft } from "@school-os/ui/lib/drafts";
import { answered, mmss, restoreAnswers } from "../answers.ts";
import { useQuizLeaveLog, useSubmitQuiz } from "../hooks.ts";
import { Question } from "./question.tsx";

/** An open attempt: the questions, the clock, the leave-the-tab log and the hand-in. */
export function TakeQuiz({
  assignmentId,
  questions,
  secondsLeft,
  startedAt,
  oneAtATime,
}: {
  assignmentId: string;
  questions: QuizQuestionForStudent[];
  secondsLeft: number | null;
  startedAt: string;
  oneAtATime: boolean;
}) {
  const { t } = useTranslation();
  const submit = useSubmitQuiz();
  // Answers wait on the device, scoped to this attempt and person, so a reload keeps them.
  const draftKey = `quiz-answers:${assignmentId}:${startedAt}`;
  const [answers, setAnswers] = useState(() =>
    restoreAnswers(questions, readDraft(deviceStorage(), draftKey)),
  );
  useEffect(
    () => saveDraft(deviceStorage(), draftKey, JSON.stringify(answers)),
    [draftKey, answers],
  );
  const [shown, setShown] = useState(0);
  const [endsAt] = useState(() => (secondsLeft === null ? null : Date.now() + secondsLeft * 1000));
  const [left, setLeft] = useState(secondsLeft);
  const log = useQuizLeaveLog(assignmentId, startedAt);
  const blank = answers.filter((a) => !answered(a)).length;
  const set = (i: number, a: QuizAnswer) => setAnswers((as) => as.map((x, j) => (j === i ? a : x)));
  // The page shows a failed hand-in from `submit.isError`; the unsent log stays for the retry.
  const handIn = () => {
    void submit.mutateAsync({ assignmentId, answers, ...capLog(log.unsent()) }).then(
      () => {
        log.clear();
        saveDraft(deviceStorage(), draftKey, "");
      },
      () => {},
    );
  };

  // Note when the student leaves the tab or full screen. It only informs the teacher (issue 99).
  const { note } = log;
  useEffect(() => {
    const onVisibility = () => document.hidden && note("leftTab");
    const onFullScreen = () => !document.fullscreenElement && note("leftFullScreen");
    document.addEventListener("visibilitychange", onVisibility);
    document.addEventListener("fullscreenchange", onFullScreen);
    return () => {
      document.removeEventListener("visibilitychange", onVisibility);
      document.removeEventListener("fullscreenchange", onFullScreen);
      if (document.fullscreenElement) document.exitFullscreen().catch(() => {});
    };
  }, [note]);

  // The clock counts from the server's time left, so leaving the page doesn't stop it.
  useEffect(() => {
    const tick = () =>
      endsAt !== null && setLeft(Math.max(0, Math.round((endsAt - Date.now()) / 1000)));
    const timer = setInterval(tick, 1000);
    return () => clearInterval(timer);
  }, [endsAt]);

  // Hand in once when time runs out; a failed hand-in leaves the button to retry.
  const timeUp = left === 0;
  const handedInAtZero = useRef(false);
  useEffect(() => {
    if (!timeUp || handedInAtZero.current) return;
    handedInAtZero.current = true;
    handIn();
  });

  const send = (e: FormEvent) => {
    e.preventDefault();
    handIn();
  };
  const visible = oneAtATime ? [shown] : questions.map((_, i) => i);
  // One at a time, Previous and Next move focus to the question they show, so a screen reader
  // reads it and focus never stays on a button that just became disabled.
  const moved = useRef(false);
  // Each question is its own list item, so this runs when the next one appears.
  const focusShown = (el: HTMLLIElement | null) => {
    if (!el || !moved.current) return;
    moved.current = false;
    el.focus();
  };
  const go = (n: number) => {
    moved.current = true;
    setShown(n);
  };

  return (
    <form onSubmit={send} className="flex flex-col gap-4">
      {left !== null && (
        <p role="timer" className="self-start rounded-md bg-muted px-3 py-1 text-sm font-medium">
          {timeUp ? t("quizzes.timeUp") : t("quizzes.timeLeft", { time: mmss(left) })}
        </p>
      )}
      {left !== null && (
        <p aria-live="polite" className="sr-only">
          {left > 0 && left <= 60 ? t("quizzes.oneMinute") : ""}
        </p>
      )}
      {oneAtATime && (
        <p className="text-sm text-muted-foreground">
          {t("quizzes.progress", { n: shown + 1, count: questions.length })}
        </p>
      )}
      <ol className="flex flex-col gap-4">
        {visible.map((i) => {
          const q = questions[i];
          return (
            q && (
              <li
                key={i}
                value={i + 1}
                ref={oneAtATime ? focusShown : undefined}
                tabIndex={oneAtATime ? -1 : undefined}
                className="rounded-md outline-none focus-visible:ring-2 focus-visible:ring-ring/50"
              >
                <Question question={q} n={i + 1} answer={answers[i]} onChange={(a) => set(i, a)} />
              </li>
            )
          );
        })}
      </ol>
      {oneAtATime && (
        <div className="flex flex-wrap gap-2">
          <Button
            type="button"
            variant="outline"
            disabled={shown === 0}
            onClick={() => go(shown - 1)}
          >
            {t("quizzes.previous")}
          </Button>
          <Button
            type="button"
            variant="outline"
            disabled={shown === questions.length - 1}
            onClick={() => go(shown + 1)}
          >
            {t("quizzes.next")}
          </Button>
        </div>
      )}
      {/* Always in the page, so a change of its text is announced. */}
      <p className="text-sm text-muted-foreground empty:hidden" aria-live="polite">
        {blank > 0 ? t("quizzes.blank", { count: blank }) : ""}
      </p>
      {submit.isError && <ErrorText>{t("quizzes.sendFailed")}</ErrorText>}
      <div className="flex flex-wrap items-center gap-2">
        <Button type="submit" disabled={submit.isPending}>
          {t("quizzes.handIn")}
        </Button>
        <span className="text-sm text-muted-foreground">{t("quizzes.final")}</span>
      </div>
    </form>
  );
}
