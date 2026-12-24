import { revalidateLogic, useForm, useSelector } from "@tanstack/react-form";
import { Link } from "@tanstack/react-router";
import {
  errorKind,
  QuizDraft,
  quizPoints,
  type QuizQuestion,
  type Quiz,
  type SectionId,
} from "@school-os/contract";
import { ArrowLeftIcon } from "lucide-react";
import { useId, useState } from "react";
import { useTranslation } from "react-i18next";
import { Button } from "@school-os/ui/components/button";
import { Card, CardContent } from "@school-os/ui/components/card";
import { Checkbox } from "@school-os/ui/components/checkbox";
import { ClosedNote } from "@school-os/ui/components/closed-note";
import { ErrorText } from "@school-os/ui/components/error-text";
import {
  Field,
  FieldDescription,
  FieldError,
  FieldGroup,
  FieldLabel,
} from "@school-os/ui/components/field";
import { Input } from "@school-os/ui/components/input";
import { ListSkeleton } from "@school-os/ui/components/list-skeleton";
import { PageSection } from "@school-os/ui/components/page";
import { toast } from "@school-os/ui/components/toast";

import { QuestionList } from "../components/question-list.tsx";
import { useQuiz, useSaveQuiz, useWorkEditing } from "../hooks.ts";
import {
  Accommodations,
  type AccommodationDraft,
  fromDraft,
  ReadOnlyAccommodations,
  toDraft,
} from "./accommodations.tsx";
import { QuizStatistics } from "./statistics.tsx";

/** The teacher writes a quiz's questions (issue 194). */
export function QuizBuilderPage({
  sectionId,
  assignmentId,
}: {
  sectionId: SectionId;
  assignmentId: string;
}) {
  const { t } = useTranslation();
  const quiz = useQuiz(assignmentId);
  const { canEdit, closed } = useWorkEditing(sectionId, assignmentId);
  return (
    <div className="flex max-w-3xl flex-col gap-4">
      <Link
        to="/classes/$sectionId/assignments/$assignmentId"
        params={{ sectionId, assignmentId }}
        className="inline-flex items-center gap-1 text-sm text-muted-foreground hover:underline"
      >
        <ArrowLeftIcon className="size-4 rtl:rotate-180" aria-hidden />
        {t("quizzes.back")}
      </Link>
      <ClosedNote closed={closed} />
      {quiz.isError ? (
        <ErrorText>{t("quizzes.loadFailed")}</ErrorText>
      ) : quiz.isPending ? (
        <ListSkeleton rows={4} />
      ) : (
        <>
          {canEdit ? (
            <Builder sectionId={sectionId} assignmentId={assignmentId} quiz={quiz.data} />
          ) : (
            <ReadOnlyQuiz sectionId={sectionId} quiz={quiz.data} />
          )}
          {quiz.data && <QuizStatistics assignmentId={assignmentId} quiz={quiz.data} />}
        </>
      )}
    </div>
  );
}

function ReadOnlyQuiz({ sectionId, quiz }: { sectionId: SectionId; quiz: Quiz | null }) {
  const { t } = useTranslation();
  if (!quiz)
    return (
      <PageSection title={t("quizzes.builderTitle")}>
        <p className="text-sm text-muted-foreground">{t("quizzes.noQuestions")}</p>
      </PageSection>
    );
  return (
    <PageSection
      title={t("quizzes.builderTitle")}
      description={t("quizzes.total", { count: quizPoints(quiz.questions) })}
    >
      <ol className="flex flex-col gap-4">
        {quiz.questions.map((question, index) => (
          <li key={question.id}>
            <Card>
              <CardContent>
                <h3 className="font-medium">
                  {t("quizzes.question", { n: index + 1 })} · {t(`quizzes.kind.${question.kind}`)} ·{" "}
                  {t("quizzes.pointsShort", { count: question.points })}
                </h3>
                <p dir="auto" className="mt-2 whitespace-pre-wrap">
                  {question.prompt}
                </p>
                <ReadOnlyAnswer question={question} />
              </CardContent>
            </Card>
          </li>
        ))}
      </ol>
      <ul className="flex flex-col gap-1">
        <li>
          {t("quizzes.attempts")}: {quiz.attempts}
        </li>
        {quiz.timeLimit !== null && (
          <li>
            {t("quizzes.timeLimit")}: {quiz.timeLimit}
          </li>
        )}
        {quiz.accessCode && (
          <li>
            {t("quizzes.accessCode")}: <bdi>{quiz.accessCode}</bdi>
          </li>
        )}
        {quiz.shuffle && <li>{t("quizzes.shuffle")}</li>}
        {quiz.oneAtATime && <li>{t("quizzes.oneAtATime")}</li>}
      </ul>
      {quiz.accommodations.length > 0 && (
        <ReadOnlyAccommodations sectionId={sectionId} accommodations={quiz.accommodations} />
      )}
    </PageSection>
  );
}

function ReadOnlyAnswer({ question }: { question: QuizQuestion }) {
  const { t } = useTranslation();
  switch (question.kind) {
    case "choice":
      return (
        <ul className="mt-3 flex flex-col gap-1">
          {question.options.map((option, index) => (
            <li key={`${option}-${index}`} dir="auto">
              {option}{" "}
              {question.correct.includes(index) && (
                <span className="text-sm text-muted-foreground">
                  ({t("quizzes.practiceRight")})
                </span>
              )}
            </li>
          ))}
        </ul>
      );
    case "trueFalse":
      return (
        <p className="mt-2">
          {t("quizzes.rightAnswer")}: {t(question.correct ? "quizzes.true" : "quizzes.false")}
        </p>
      );
    case "short":
      return (
        <p className="mt-2 whitespace-pre-wrap">
          {t("quizzes.accepted")}: {question.accepted.join(", ")}
        </p>
      );
    case "number":
      return (
        <p className="mt-2">
          {t("quizzes.rightAnswer")}: {question.answer} · {t("quizzes.tolerance")}:{" "}
          {question.tolerance}
        </p>
      );
    case "matching":
      return (
        <ul className="mt-3 flex flex-col gap-1">
          {question.pairs.map((pair, index) => (
            <li key={`${pair.left}-${index}`} dir="auto">
              {pair.left} = {pair.right}
            </li>
          ))}
        </ul>
      );
    case "blank":
      return (
        <ol className="mt-3 flex flex-col gap-1">
          {question.blanks.map((answers, index) => (
            <li key={index}>
              {t("quizzes.blankN", { n: index + 1 })}: {answers.join(", ")}
            </li>
          ))}
        </ol>
      );
    case "essay":
      return null;
  }
  return null;
}

type Typed = Pick<Quiz, "shuffle" | "oneAtATime"> & {
  /** Null while a question is unfinished. */
  questions: (QuizQuestion | null)[];
  attempts: string;
  timeLimit: string;
  accessCode: string;
  accommodations: AccommodationDraft[];
};
/** What is typed is text; the contract checks the numbers it stands for. */
const minutes = (typed: string) => (typed.trim() === "" ? null : Number(typed));
const finished = <T,>(items: (T | null)[]) => items.filter((item) => item !== null);

function Builder({
  sectionId,
  assignmentId,
  quiz,
}: {
  sectionId: SectionId;
  assignmentId: string;
  quiz: Quiz | null;
}) {
  const { t } = useTranslation();
  const save = useSaveQuiz();
  const ids = useId();
  // Held from the first render: useForm swaps in new defaults while nothing is typed, so another
  // person's save would change these fields but not the questions on screen, which keep their own state.
  const [defaultValues] = useState<Typed>(() => ({
    // A new quiz starts with one empty question.
    questions: quiz?.questions ?? [null],
    attempts: String(quiz?.attempts ?? 1),
    timeLimit: quiz?.timeLimit ? String(quiz.timeLimit) : "",
    shuffle: quiz?.shuffle ?? false,
    oneAtATime: quiz?.oneAtATime ?? false,
    accessCode: quiz?.accessCode ?? "",
    accommodations: (quiz?.accommodations ?? []).map(toDraft),
  }));
  const form = useForm({
    defaultValues,
    // Checks on the first save, then on every change.
    validationLogic: revalidateLogic(),
    onSubmit: ({ value }) =>
      save.mutate(
        {
          ...value,
          assignmentId,
          questions: finished(value.questions),
          attempts: Number(value.attempts),
          timeLimit: minutes(value.timeLimit),
          accessCode: value.accessCode.trim() || null,
          accommodations: finished(value.accommodations.map(fromDraft)),
        },
        { onSuccess: () => toast.add({ title: t("quizzes.saved"), type: "success" }) },
      ),
  });
  const tried = useSelector(form.store, (state) => state.submissionAttempts > 0);
  const questions = useSelector(form.store, (state) => state.values.questions);

  return (
    <PageSection
      title={t("quizzes.builderTitle")}
      description={t("quizzes.total", { count: quizPoints(finished(questions)) })}
    >
      <form
        onSubmit={(e) => {
          e.preventDefault();
          void form.handleSubmit();
        }}
        noValidate
        className="flex flex-col gap-4"
      >
        <form.Field
          name="questions"
          validators={{ onDynamic: ({ value }) => value.includes(null) || undefined }}
        >
          {(field) => (
            <QuestionList
              initial={quiz?.questions ?? []}
              tried={tried}
              onChange={field.handleChange}
            />
          )}
        </form.Field>
        <form.Field
          name="attempts"
          validators={{
            onDynamic: ({ value }) =>
              QuizDraft.shape.attempts.safeParse(Number(value)).success
                ? undefined
                : t("quizzes.attemptsBad"),
          }}
        >
          {({ state, handleChange }) => (
            <Field data-invalid={!state.meta.isValid} className="max-w-48">
              <FieldLabel htmlFor={`${ids}-attempts`}>{t("quizzes.attempts")}</FieldLabel>
              <Input
                id={`${ids}-attempts`}
                type="number"
                inputMode="numeric"
                min={1}
                max={10}
                value={state.value}
                aria-invalid={!state.meta.isValid}
                aria-describedby={state.meta.isValid ? undefined : `${ids}-attempts-error`}
                onChange={(e) => handleChange(e.target.value)}
              />
              {!state.meta.isValid && (
                <FieldError id={`${ids}-attempts-error`}>{state.meta.errors[0]}</FieldError>
              )}
            </Field>
          )}
        </form.Field>
        <FieldGroup>
          <form.Field
            name="timeLimit"
            validators={{
              onDynamic: ({ value }) =>
                QuizDraft.shape.timeLimit.safeParse(minutes(value)).success
                  ? undefined
                  : t("quizzes.timeLimitBad"),
            }}
          >
            {({ state, handleChange }) => (
              <Field data-invalid={!state.meta.isValid} className="max-w-60">
                <FieldLabel htmlFor={`${ids}-time-limit`}>{t("quizzes.timeLimit")}</FieldLabel>
                <Input
                  id={`${ids}-time-limit`}
                  type="number"
                  inputMode="numeric"
                  min={1}
                  max={600}
                  value={state.value}
                  aria-invalid={!state.meta.isValid}
                  aria-describedby={
                    state.meta.isValid
                      ? `${ids}-time-limit-help`
                      : `${ids}-time-limit-help ${ids}-time-limit-error`
                  }
                  onChange={(e) => handleChange(e.target.value)}
                />
                <FieldDescription id={`${ids}-time-limit-help`}>
                  {t("quizzes.timeLimitHelp")}
                </FieldDescription>
                {!state.meta.isValid && (
                  <FieldError id={`${ids}-time-limit-error`}>{state.meta.errors[0]}</FieldError>
                )}
              </Field>
            )}
          </form.Field>
          <form.Field name="accessCode">
            {({ state, handleChange }) => (
              <Field className="max-w-60">
                <FieldLabel htmlFor={`${ids}-access-code`}>{t("quizzes.accessCode")}</FieldLabel>
                <Input
                  id={`${ids}-access-code`}
                  autoComplete="off"
                  maxLength={50}
                  value={state.value}
                  aria-describedby={`${ids}-access-code-help`}
                  onChange={(e) => handleChange(e.target.value)}
                />
                <FieldDescription id={`${ids}-access-code-help`}>
                  {t("quizzes.accessCodeHelp")}
                </FieldDescription>
              </Field>
            )}
          </form.Field>
          <form.Field name="shuffle">
            {({ state, handleChange }) => (
              <Field orientation="horizontal">
                <Checkbox
                  id={`${ids}-shuffle`}
                  checked={state.value}
                  onCheckedChange={(checked) => handleChange(checked)}
                />
                <FieldLabel htmlFor={`${ids}-shuffle`} className="font-normal">
                  {t("quizzes.shuffle")}
                </FieldLabel>
              </Field>
            )}
          </form.Field>
          <form.Field name="oneAtATime">
            {({ state, handleChange }) => (
              <Field orientation="horizontal">
                <Checkbox
                  id={`${ids}-one-at-a-time`}
                  checked={state.value}
                  onCheckedChange={(checked) => handleChange(checked)}
                />
                <FieldLabel htmlFor={`${ids}-one-at-a-time`} className="font-normal">
                  {t("quizzes.oneAtATime")}
                </FieldLabel>
              </Field>
            )}
          </form.Field>
          <p className="text-sm text-muted-foreground">{t("quizzes.watchNoteTeacher")}</p>
        </FieldGroup>
        <form.Field
          name="accommodations"
          validators={{
            onDynamic: ({ value }) => value.some((a) => fromDraft(a) === null) || undefined,
          }}
        >
          {(field) => (
            <Accommodations
              sectionId={sectionId}
              drafts={field.state.value}
              onChange={field.handleChange}
              tried={tried}
            />
          )}
        </form.Field>
        <p className="text-sm text-muted-foreground">{t("quizzes.pointsNote")}</p>
        {save.isError && (
          <ErrorText>
            {t(
              errorKind(save.error) === "periodClosed"
                ? "errors.periodClosed"
                : "quizzes.saveFailed",
            )}
          </ErrorText>
        )}
        <Button type="submit" className="self-start" disabled={save.isPending}>
          {t("quizzes.save")}
        </Button>
      </form>
    </PageSection>
  );
}
