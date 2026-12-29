import {
  errorKind,
  type QueueEntry,
  type SectionId,
  type SubmissionMode,
  handsInOnline,
  isDecided,
  isTurnedIn,
  mayInClass,
  periodClosed,
  workStatus,
} from "@school-os/contract";
import { Link } from "@tanstack/react-router";
import {
  ArrowLeftIcon,
  ChevronLeftIcon,
  ChevronRightIcon,
  CopyIcon,
  ListChecksIcon,
  TableIcon,
  PencilIcon,
} from "lucide-react";
import { useEffect, useId, useRef, useState, type FormEvent } from "react";
import { useTranslation } from "react-i18next";
import { statusIcon } from "@school-os/ui/lib/icons";
import { Badge } from "@school-os/ui/components/badge";
import { Button, buttonVariants } from "@school-os/ui/components/button";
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
import { QueryError } from "@school-os/ui/components/query-error";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@school-os/ui/components/select";
import { Textarea } from "@school-os/ui/components/textarea";
import { AttachmentList } from "@school-os/ui/components/work-attachments";
import { saveWithDraft, useDraft } from "@school-os/ui/lib/drafts";
import { firstName, personName, shortDate } from "@school-os/ui/lib/format";
import { useScreenCommand } from "@school-os/ui/lib/shortcuts";
import { gradeCommands } from "../manifest.ts";
import { cn } from "@school-os/ui/lib/utils";
import { QuizMarking, QuizTaken, useMarkingQuiz } from "@school-os/module-quizzes";
import { RubricGrading } from "@school-os/module-rubrics";
import { StandardsDetails } from "@school-os/module-standards";

import {
  useAssignments,
  useClosedGrades,
  useFiles,
  useMe,
  useSections,
  useGrade,
  useGradingQueue,
  useSetDueDate,
} from "../hooks.ts";
import { AssignmentForm, type OpenedWork } from "./assignment-form.tsx";
import { CopyAssignment } from "./copy-assignment.tsx";
import { PostScores } from "./post-scores.tsx";

const marks = ["late", "missing", "excused"] as const;
const markOf = (status: unknown): (typeof marks)[number] | "auto" =>
  marks.find((m) => m === status) ?? "auto";
/** Work handed in, or work that can't come in through the app, which the teacher has for everyone. */
const isListed = (mode: SubmissionMode, { student, submission, result }: QueueEntry) =>
  mode === "paper" ||
  mode === "none" ||
  (mode === "online" && !handsInOnline(student)) ||
  submission !== null ||
  // A quiz leaves no submission, and an excused or missing mark covers its status.
  Boolean(result?.submittedAt) ||
  (result !== null && isTurnedIn(result));

/** What was typed and isn't saved yet. `failed` says why the last save of it didn't work. */
type Typed = Partial<{
  score: string;
  mark: (typeof marks)[number] | "auto";
  failed: "periodClosed" | "other";
}>;
/** The open student, and what was typed for students that a failed save took the teacher away from. */
type Place = { id: string | undefined; round: number; typed: Partial<Record<string, Typed>> };

/**
 * Grade one assignment for the whole class without leaving the screen: it opens on the first work that
 * waits for a score, and each save opens the next. Students who turned in nothing are named above.
 */
export function GradePage({
  sectionId,
  assignmentId,
}: {
  sectionId: SectionId;
  assignmentId: string;
}) {
  const { t } = useTranslation();
  const queue = useGradingQueue(assignmentId);
  const list = useAssignments(sectionId);
  const [place, setPlace] = useState<Place>({ id: undefined, round: 0, typed: {} });
  // What each student's result was before a score or mark saved here. The queue still says that until an
  // offline save is sent or its refresh works; once it says anything else, the queue is right.
  const [savedOver, setSavedOver] = useState<Partial<Record<string, Pick<QueueEntry, "result">>>>(
    {},
  );
  // The work as it was when its form opened; each round starts the form again.
  const [editing, setEditing] = useState<{ work: OpenedWork; round: number } | null>(null);
  const [copying, setCopying] = useState(false);
  // Here, not in the form: Save and next replaces the form with the next student's.
  const [savedFor, setSavedFor] = useState<string>();
  const me = useMe();
  // Copies go only to the teacher's own other classes.
  const sections = useSections().data ?? [];
  const section = sections.find((s) => s.id === sectionId);
  // Someone who may only read the class's work sees the same screen with nothing to press.
  const edits = !!section && mayInClass(me.person, section, "changeGrades");
  const otherClasses = sections.filter(
    (s) => s.id !== sectionId && s.teacherIds.includes(me.person.id),
  );

  const closed = useClosedGrades(sectionId, queue.data?.assignment.lineItem.gradingPeriodId);
  // The title and instructions can still change; nothing a grade is worked out from.
  const grades = edits && (!closed || closed.mayChange);

  const entries = queue.data?.entries ?? [];
  const mode = queue.data?.assignment.submission ?? "none";
  const listed = entries.filter((e) => isListed(mode, e));
  const others = entries.filter((e) => !isListed(mode, e));
  const decided = (e: QueueEntry) =>
    (e.result !== null && isDecided(e.result)) || savedOver[e.student.id]?.result === e.result;
  // Nobody waits for a student who left.
  const waits = (e: QueueEntry) => !e.left && !decided(e);
  const waiting = listed.filter(waits);
  const first = (waiting[0] ?? listed[0])?.student.id;
  const current = entries.find((e) => e.student.id === place.id);
  // Kept once chosen, so a refresh never swaps the student under the teacher.
  if (!current && first !== undefined) setPlace({ ...place, id: first });
  // The arrows stay among those who turned something in, or among those who didn't.
  const steps = current && others.includes(current) ? others : listed;
  const at = current ? steps.indexOf(current) : -1;
  const open = (id: string) =>
    setPlace((p) => ({
      id,
      round: p.round,
      typed: p.id === undefined ? p.typed : { ...p.typed, [p.id]: undefined },
    }));
  const move = (by: number) => {
    const to = steps[at + by];
    if (to) open(to.student.id);
  };
  const openNextWaiting = (after: string) => {
    const i = listed.findIndex((e) => e.student.id === after);
    const next = [...listed.slice(i + 1), ...listed.slice(0, Math.max(i, 0))].find(waits);
    if (next) open(next.student.id);
  };
  // Repeats, so holding the keys steps through the class.
  useScreenCommand(gradeCommands.next, () => move(1), {
    repeat: true,
    enabled: steps.length > 0,
  });
  useScreenCommand(gradeCommands.previous, () => move(-1), {
    repeat: true,
    enabled: steps.length > 0,
  });

  // Outside the guard below, at the same place in both: work someone deleted must not take what was
  // typed with it before the person has read that it was deleted.
  const editor = editing && list.data && (
    <AssignmentForm
      key={editing.round}
      sectionId={sectionId}
      categories={list.data.categories}
      editing={editing.work}
      locked={!grades}
      onReload={(work) => setEditing({ work, round: editing.round + 1 })}
      open
      onOpenChange={() => setEditing(null)}
    />
  );
  if (!queue.data) {
    // Asked again, a deleted assignment has no data and no error for a moment: the editor stays.
    const kind = queue.isError ? errorKind(queue.error) : undefined;
    return (
      <>
        {!kind ? (
          <ListSkeleton rows={6} />
        ) : kind === "notFound" ? (
          <ErrorText>{t("work.notFound")}</ErrorText>
        ) : (
          <QueryError kind={kind} onRetry={queue.refetch} />
        )}
        {editor}
      </>
    );
  }
  const { assignment, standards } = queue.data;
  const item = assignment.lineItem;
  const finished = listed.length > 0 && waiting.length === 0;
  const total = listed.filter((e) => !e.left || decided(e)).length;

  return (
    <>
      <section aria-labelledby="grade-heading" className="flex flex-col gap-4">
        <Link
          to="/classes/$sectionId/assignments"
          params={{ sectionId }}
          className="inline-flex items-center gap-1 text-sm text-muted-foreground hover:underline"
        >
          <ArrowLeftIcon className="size-4 rtl:rotate-180" aria-hidden />
          {t("work.back")}
        </Link>
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div className="flex min-w-0 flex-col gap-1">
            <h2 id="grade-heading" className="text-lg font-semibold" dir="auto">
              {t("work.gradeTitle", { title: item.title })}
            </h2>
            <p className="text-sm text-muted-foreground" aria-live="polite">
              {t("classes.assignments.due", { date: shortDate(item.dueAt) })} ·{" "}
              {listed.length > 0
                ? t("work.progress", { done: total - waiting.length, total })
                : t("work.nobodyYet")}
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            {assignment.submission === "quiz" && (
              <Link
                to="/classes/$sectionId/assignments/$assignmentId/questions"
                params={{ sectionId, assignmentId }}
                className={buttonVariants({ variant: "outline" })}
              >
                <ListChecksIcon data-icon="inline-start" />
                {t("quizzes.questions")}
              </Link>
            )}
            {assignment.submission !== "quiz" && (
              <Link
                to="/classes/$sectionId/assignments/$assignmentId/rubric"
                params={{ sectionId, assignmentId }}
                className={buttonVariants({ variant: "outline" })}
              >
                <TableIcon data-icon="inline-start" />
                {t("rubrics.title")}
              </Link>
            )}
            {edits && list.data && (
              <Button variant="outline" onClick={() => setEditing({ work: queue.data, round: 0 })}>
                <PencilIcon data-icon="inline-start" />
                {t("work.edit")}
              </Button>
            )}
            {/* Quizzes and discussions carry questions and replies a copy can't take along. */}
            {/* A copy keeps the due date, so it would land in the closed quarter. */}
            {grades &&
              otherClasses.length > 0 &&
              assignment.submission !== "quiz" &&
              assignment.submission !== "discussion" && (
                <Button variant="outline" onClick={() => setCopying(true)}>
                  <CopyIcon data-icon="inline-start" />
                  {t("work.copy")}
                </Button>
              )}
          </div>
        </div>
        {grades && (
          <PostScores
            assignmentId={assignmentId}
            posted={assignment.posted}
            marked={entries.filter((e) => e.result?.score != null || e.result?.comment).length}
            onAsk={() => void queue.refetch()}
          />
        )}
        <p className="text-sm" aria-live="polite">
          {assignment.posted ? t("work.posted") : t("work.held")}
        </p>
        <ClosedNote closed={closed} />
        <StandardsDetails standards={standards} />

        {copying && (
          <CopyAssignment
            assignmentId={assignmentId}
            classes={otherClasses}
            open
            onOpenChange={setCopying}
          />
        )}

        {others.length > 0 && (
          <nav aria-labelledby="grade-nothing" className="flex flex-col gap-2">
            <h3 id="grade-nothing" className="text-sm font-medium">
              {t("work.nothingFrom")}
            </h3>
            <ul className="flex flex-wrap gap-2">
              {others.map((e) => (
                <li key={e.student.id} className="max-w-full">
                  <Button
                    variant="outline"
                    size="sm"
                    aria-current={e === current || undefined}
                    className="max-w-full large-text:h-auto large-text:min-h-7 large-text:flex-wrap large-text:justify-start aria-[current]:bg-muted aria-[current]:ring-2 aria-[current]:ring-primary"
                    onClick={() => open(e.student.id)}
                  >
                    <StudentName entry={e} />
                    <Mark entry={e} />
                  </Button>
                </li>
              ))}
            </ul>
            {!current && grades && (
              <p className="text-sm text-muted-foreground">{t("work.chooseAnyone")}</p>
            )}
          </nav>
        )}

        {entries.length === 0 ? (
          <p className="text-sm text-muted-foreground">{t("work.noStudents")}</p>
        ) : (
          <div className={cn("grid gap-4", listed.length > 0 && "md:grid-cols-[16rem_1fr]")}>
            {listed.length > 0 && (
              <nav aria-label={t("work.students")} className="hidden md:block">
                <ul className="flex flex-col divide-y rounded-xl border bg-card">
                  {listed.map((e) => (
                    <li key={e.student.id}>
                      <button
                        type="button"
                        aria-current={e === current || undefined}
                        onClick={() => open(e.student.id)}
                        className={cn(
                          "flex w-full items-center justify-between gap-2 p-2.5 text-start text-sm",
                          "hover:bg-muted focus-visible:outline-2 focus-visible:outline-ring",
                          e === current && "bg-muted font-medium",
                        )}
                      >
                        <StudentName entry={e} />
                        <Mark entry={e} />
                      </button>
                    </li>
                  ))}
                </ul>
              </nav>
            )}
            {current && (
              <div className="flex min-w-0 flex-col gap-4">
                <GradeForm
                  key={`${current.student.id}:${place.round}`}
                  entry={current}
                  assignmentId={assignmentId}
                  pointsPossible={item.pointsPossible}
                  mode={assignment.submission}
                  posted={assignment.posted}
                  position={`${at + 1} / ${steps.length}`}
                  onPrevious={at > 0 ? () => move(-1) : undefined}
                  onNext={at < steps.length - 1 ? () => move(1) : undefined}
                  typed={place.typed[current.student.id]}
                  onTyped={(typed) =>
                    setPlace((p) => ({
                      ...p,
                      typed: {
                        ...p.typed,
                        [current.student.id]: { ...p.typed[current.student.id], ...typed },
                      },
                    }))
                  }
                  onSaving={() => setSavedFor(undefined)}
                  onSaved={(scored) => {
                    setSavedFor(personName(current.student));
                    setSavedOver((saved) => ({
                      ...saved,
                      [current.student.id]: scored ? { result: current.result } : undefined,
                    }));
                  }}
                  onDone={() => openNextWaiting(current.student.id)}
                  onFailedAway={(sent) => {
                    const { id } = current.student;
                    // Anything typed for them since the press is newer than what was sent.
                    setPlace((p) => ({
                      id,
                      round: p.round + 1,
                      typed: { ...p.typed, [id]: { ...sent, ...p.typed[id] } },
                    }));
                  }}
                  readOnly={!grades}
                  closed={closed}
                />
                <p className="text-sm" aria-live="polite">
                  {(savedFor || finished) && (
                    <statusIcon.done
                      className="me-1 inline size-4 text-muted-foreground"
                      aria-hidden
                    />
                  )}
                  {savedFor && t("work.savedFor", { name: savedFor })}
                  {finished && (
                    <span className={cn(savedFor && "block")}>
                      {t(others.length > 0 ? "work.allTurnedInGraded" : "work.allGraded")}
                    </span>
                  )}
                </p>
                {grades && finished && (
                  <NextWork sectionId={sectionId} assignmentId={assignmentId} />
                )}
                {grades && !current.left && (
                  <DueDateForm
                    key={`due-${current.student.id}`}
                    entry={current}
                    assignmentId={assignmentId}
                    classDueAt={item.dueAt}
                  />
                )}
              </div>
            )}
          </div>
        )}
      </section>
      {editor}
    </>
  );
}

const StudentName = ({ entry: { student, left } }: { entry: QueueEntry }) => {
  const { t } = useTranslation();
  return (
    <span
      className="min-w-0 truncate text-start large-text:min-w-24 large-text:whitespace-normal"
      dir="auto"
    >
      {student.familyName}, {student.givenName}
      {left && <span className="ms-1 text-muted-foreground">· {t("work.left")}</span>}
    </span>
  );
};

/** What the teacher decided: a tick with the score, or missing or excused. Work that waits shows only if it is late. */
function Mark({ entry: { result } }: { entry: QueueEntry }) {
  const { t } = useTranslation();
  if (!result) return null;
  const status = workStatus(result);
  if (result.score !== null)
    return (
      <span className="flex shrink-0 items-center gap-1 text-sm tabular-nums">
        <statusIcon.done className="size-4 text-muted-foreground" aria-hidden />
        <span className="sr-only">{t("work.status.graded")}</span>
        {result.score}
      </span>
    );
  if (status !== "missing" && status !== "excused" && status !== "late") return null;
  return (
    <Badge variant={status === "missing" ? "destructive" : "secondary"}>
      {status === "excused" && <statusIcon.info data-icon="inline-start" aria-hidden />}
      {t(`work.status.${status}`)}
    </Badge>
  );
}

/** Shown once nobody here waits for a score: leads to the class's oldest work that does. */
function NextWork({ sectionId, assignmentId }: { sectionId: SectionId; assignmentId: string }) {
  const { t } = useTranslation();
  const { today, school } = useMe();
  const list = useAssignments(sectionId);
  // Newest due first, so the oldest, the only ones that can be in a closed quarter, come last.
  const work = list.data?.assignments
    .filter((a) => a.waiting > 0 && a.assignment.lineItem.id !== assignmentId)
    .toReversed();
  const closed = useClosedGrades(sectionId, work?.[0]?.assignment.lineItem.gradingPeriodId);
  if (!work)
    return list.isError ? <QueryError kind={errorKind(list.error)} onRetry={list.refetch} /> : null;
  const next = work.find(
    (a) =>
      closed?.mayChange ||
      !periodClosed(school.gradingPeriods, a.assignment.lineItem.gradingPeriodId, today),
  );
  return (
    <>
      {next ? (
        <Link
          to="/classes/$sectionId/assignments/$assignmentId"
          params={{ sectionId, assignmentId: next.assignment.lineItem.id }}
          className={cn(
            buttonVariants({ variant: "outline" }),
            "h-auto min-h-8 max-w-full whitespace-normal",
          )}
        >
          {t("work.nextWork", { title: next.assignment.lineItem.title, count: next.waiting })}
        </Link>
      ) : (
        work.length === 0 && <p className="text-sm text-muted-foreground">{t("work.noNextWork")}</p>
      )}
    </>
  );
}

/** One student's own due date (issue 197): their to-do list, calendar and late marking follow it. */
function DueDateForm({
  entry,
  assignmentId,
  classDueAt,
}: {
  entry: QueueEntry;
  assignmentId: string;
  classDueAt: string;
}) {
  const { t } = useTranslation();
  const setDueDate = useSetDueDate();
  const id = useId();
  const [dueAt, setDueAt] = useState(entry.dueAt.slice(0, 16));
  const name = personName(entry.student);
  const own = entry.dueAt !== classDueAt;
  const save = (value: string | null) =>
    setDueDate.mutate(
      { assignmentId, studentId: entry.student.id, dueAt: value },
      { onSuccess: (r) => setDueAt(r.dueAt.slice(0, 16)) },
    );

  return (
    <form
      className="flex flex-col gap-2 rounded-xl border bg-card p-4"
      onSubmit={(e) => {
        e.preventDefault();
        if (dueAt) save(`${dueAt}:00`);
      }}
    >
      <Field>
        <FieldLabel htmlFor={id}>{t("work.dueFor", { name })}</FieldLabel>
        <div className="flex flex-wrap items-center gap-2">
          <Input
            id={id}
            type="datetime-local"
            required
            value={dueAt}
            onChange={(e) => setDueAt(e.target.value)}
            className="w-auto"
          />
          <Button type="submit" variant="outline" disabled={setDueDate.isPending}>
            {t("work.saveDueDate")}
          </Button>
          {own && (
            <Button
              type="button"
              variant="ghost"
              disabled={setDueDate.isPending}
              onClick={() => save(null)}
            >
              {t("work.classDueDate")}
            </Button>
          )}
        </div>
      </Field>
      {own && (
        <p className="text-sm text-muted-foreground">
          {t("work.ownDueDate", { name, date: shortDate(classDueAt) })}
        </p>
      )}
      {setDueDate.isError && <ErrorText>{t("work.dueDateFailed")}</ErrorText>}
      <p className="text-sm" aria-live="polite">
        {setDueDate.isSuccess && (
          <>
            <statusIcon.done className="me-1 inline size-4 text-muted-foreground" aria-hidden />
            {t("work.dueDateSaved")}
          </>
        )}
      </p>
    </form>
  );
}

function GradeForm({
  entry,
  assignmentId,
  pointsPossible,
  mode,
  posted,
  position,
  onPrevious,
  onNext,
  typed,
  onTyped,
  onSaving,
  onSaved,
  onDone,
  onFailedAway,
  readOnly,
  closed,
}: {
  entry: QueueEntry;
  assignmentId: string;
  pointsPossible: number;
  mode: SubmissionMode;
  posted: boolean;
  position: string;
  onPrevious: (() => void) | undefined;
  onNext: (() => void) | undefined;
  /** What was typed here before a failed save took the teacher to another student and back. */
  typed: Typed | undefined;
  onTyped: (typed: Typed) => void;
  onSaving: () => void;
  /** Saved while this student was still open; `scored` is false if the work still waits. */
  onSaved: (scored: boolean) => void;
  /** Saved, with nothing typed since: on to the next. */
  onDone: () => void;
  /** The save failed after the teacher had moved on. */
  onFailedAway: (sent: Typed) => void;
  readOnly: boolean;
  closed: { period: string; endsOn: string } | undefined;
}) {
  const { t } = useTranslation();
  const grade = useGrade();
  const files = useFiles();
  const ids = {
    score: useId(),
    problem: useId(),
    over: useId(),
    comment: useId(),
    readers: useId(),
    mark: useId(),
  };
  const scoreInput = useRef<HTMLInputElement>(null);
  const { student, submission, result } = entry;
  const marking = useMarkingQuiz();
  const [score, setScore] = useState(
    typed?.score ?? (result?.score == null ? "" : String(result.score)),
  );
  const [problem, setProblem] = useState<"scoreNeeded" | "scoreNotAllowed">();
  const draftKey = `grade-comment:${assignmentId}:${student.id}`;
  const [comment, setComment] = useDraft(draftKey, result?.comment);
  // Missing work that came in since is waiting for its score, so that score decides.
  const savedMark = markOf(result && result.score === null ? workStatus(result) : result?.status);
  const [mark, setMark] = useState(typed?.mark ?? savedMark);
  // The mark the teacher picked and hasn't saved: marking the quiz leaves that one.
  const picked = useRef<typeof mark>(undefined);
  const name = personName(student);

  const changeScore = (next: string) => {
    setScore(next);
    setProblem(undefined);
    onTyped({ score: next });
  };
  const refuse = (why: typeof problem) => {
    setProblem(why);
    scoreInput.current?.focus();
  };
  const over = Number(score) > pointsPossible;
  const failed = grade.isError ? errorKind(grade.error) : grade.isIdle ? typed?.failed : undefined;

  // Focus the score so a teacher can type, press Enter, and type the next one.
  // Not on a touch screen, where it opens the keyboard over the work and hides the phone's menu.
  useEffect(() => {
    if (!window.matchMedia("(pointer: coarse)").matches) scoreInput.current?.focus();
  }, []);
  const form = useRef<HTMLFormElement>(null);
  useScreenCommand(gradeCommands.saveNext, () => form.current?.requestSubmit(), {
    enabled: !readOnly && !grade.isPending && !marking,
  });

  const save = (e: FormEvent) => {
    e.preventDefault();
    if (readOnly || marking) return;
    const value = score.trim() === "" ? null : Number(score);
    if (value !== null && !(value >= 0)) {
      refuse("scoreNotAllowed");
      return;
    }
    // Enter on an empty box would leave this work without a score.
    const undecided = !result || !isDecided(result);
    if (undecided && value === null && mark === savedMark && comment === (result?.comment ?? "")) {
      refuse("scoreNeeded");
      return;
    }
    onSaving();
    // Neither is set when the teacher has gone to another student before the answer.
    let mounted = false;
    let told = false;
    saveWithDraft({ [draftKey]: comment }, () =>
      grade.mutateAsync(
        {
          assignmentId,
          studentId: student.id,
          score: value,
          comment,
          ...(mark !== "auto" && { status: mark }),
        },
        {
          // No toast: it sat over "Save and next" (found by pnpm check:speed). An inline status
          // confirms instead, also when re-grading or saving the last student (no count change).
          onSuccess: () => {
            mounted = true;
            if (picked.current === mark) picked.current = undefined;
            onSaved(value !== null || mark === "missing" || mark === "excused");
          },
          onError: () => {
            told = true;
          },
        },
      ),
    ).then(
      // A comment changed since the press stays open, so it can be saved too.
      ({ draftUnchanged }) => {
        if (mounted && draftUnchanged) onDone();
      },
      // An open form shows a failed save from `grade.isError`.
      (error: unknown) => {
        if (!told)
          onFailedAway({
            score,
            mark,
            failed: errorKind(error) === "periodClosed" ? "periodClosed" : "other",
          });
      },
    );
  };

  return (
    <form
      ref={form}
      onSubmit={save}
      className="flex min-w-0 flex-col gap-4 rounded-xl border bg-card p-4"
      aria-label={name}
    >
      <div className="flex items-baseline justify-between gap-2">
        <h3 className="font-semibold" dir="auto">
          {name}
        </h3>
        <span className="text-sm text-muted-foreground tabular-nums">{position}</span>
      </div>

      <div className="flex flex-col gap-2 rounded-lg bg-muted p-3 text-sm">
        {submission ? (
          <>
            <p className="flex items-center gap-1 text-muted-foreground">
              <statusIcon.done className="size-4 shrink-0 text-muted-foreground" aria-hidden />
              <span>
                {t("work.turnedInOn", { date: shortDate(submission.submittedAt) })}
                {result?.status === "late" && ` · ${t("work.status.late")}`}
              </span>
            </p>
            {submission.text && (
              <p className="whitespace-pre-wrap" dir="auto">
                {submission.text}
              </p>
            )}
            <AttachmentList items={submission.attachments} hrefFor={files.url} />
          </>
        ) : (
          <p className="text-muted-foreground">
            {mode === "online" ? (
              t("work.noWork")
            ) : mode === "discussion" ? (
              t("work.noReply")
            ) : mode === "quiz" ? (
              <QuizTaken assignmentId={assignmentId} studentId={student.id} result={result} />
            ) : (
              t("work.onPaper")
            )}
          </p>
        )}
      </div>

      {mode === "quiz" && (
        <QuizMarking
          assignmentId={assignmentId}
          studentId={student.id}
          readOnly={readOnly}
          closed={closed && { ...closed, score: result?.score ?? null }}
          onScore={(points) => changeScore(String(points))}
          onStatus={(status) => {
            if (picked.current) return;
            setMark(markOf(status));
            onTyped({ mark: markOf(status) });
          }}
        />
      )}
      {!readOnly && mode !== "quiz" && (
        <RubricGrading
          assignmentId={assignmentId}
          studentId={student.id}
          onScore={(points) => changeScore(String(points))}
        />
      )}

      <fieldset disabled={readOnly} className="contents">
        <FieldGroup>
          <div className="grid gap-4 sm:grid-cols-2">
            <Field data-invalid={problem ? true : undefined}>
              <FieldLabel htmlFor={ids.score}>{t("work.score")}</FieldLabel>
              <div className="flex items-center gap-2">
                <Input
                  ref={scoreInput}
                  id={ids.score}
                  type="number"
                  inputMode="decimal"
                  min={0}
                  step="any"
                  value={score}
                  aria-invalid={problem ? true : undefined}
                  aria-describedby={
                    [problem && ids.problem, over && ids.over].filter(Boolean).join(" ") ||
                    undefined
                  }
                  // Said beside the box in the reader's language, not in the browser's own bubble.
                  onInvalid={(e) => {
                    e.preventDefault();
                    refuse("scoreNotAllowed");
                  }}
                  onChange={(e) => changeScore(e.target.value)}
                  className="w-24 text-lg tabular-nums"
                />
                <span className="text-sm text-muted-foreground">
                  {t("work.outOf", { points: pointsPossible })}
                </span>
              </div>
              {problem && <FieldError id={ids.problem}>{t(`work.${problem}`)}</FieldError>}
              {over && (
                <FieldDescription id={ids.over} aria-live="polite">
                  {t("work.extraCredit", { points: pointsPossible })}
                </FieldDescription>
              )}
            </Field>
            <Field>
              <FieldLabel htmlFor={ids.mark}>{t("work.markAs")}</FieldLabel>
              <Select
                items={[
                  { value: "auto", label: t("work.fromScore") },
                  ...marks.map((m) => ({ value: m, label: t(`work.status.${m}`) })),
                ]}
                value={mark}
                onValueChange={(v) => {
                  const next = (picked.current = markOf(v));
                  setMark(next);
                  setProblem(undefined);
                  onTyped({ mark: next });
                }}
              >
                <SelectTrigger id={ids.mark} className="w-full">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="auto">{t("work.fromScore")}</SelectItem>
                  {marks.map((m) => (
                    <SelectItem key={m} value={m}>
                      {t(`work.status.${m}`)}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </Field>
          </div>
          <Field>
            <FieldLabel htmlFor={ids.comment}>{t("work.comment")}</FieldLabel>
            <Textarea
              id={ids.comment}
              dir="auto"
              rows={3}
              aria-describedby={ids.readers}
              value={comment}
              onChange={(e) => setComment(e.target.value)}
            />
            <FieldDescription id={ids.readers}>
              {t(posted ? "work.commentReaders" : "work.commentReadersLater", {
                name: firstName(student),
              })}
            </FieldDescription>
          </Field>
        </FieldGroup>
      </fieldset>
      {failed && (
        <ErrorText>
          {t(failed === "periodClosed" ? "errors.periodClosed" : "work.notGraded")}
        </ErrorText>
      )}
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex gap-2">
          <Button
            type="button"
            variant="outline"
            size="icon"
            aria-label={t("work.previous")}
            disabled={!onPrevious}
            onClick={onPrevious}
          >
            <ChevronLeftIcon className="rtl:rotate-180" />
          </Button>
          <Button
            type="button"
            variant="outline"
            size="icon"
            aria-label={t("work.next")}
            disabled={!onNext}
            onClick={onNext}
          >
            <ChevronRightIcon className="rtl:rotate-180" />
          </Button>
        </div>
        {!readOnly && (
          <Button type="submit" disabled={grade.isPending || marking}>
            {t("work.saveNext")}
          </Button>
        )}
      </div>
      {!readOnly && <p className="text-xs text-muted-foreground">{t("work.shortcuts")}</p>}
    </form>
  );
}
