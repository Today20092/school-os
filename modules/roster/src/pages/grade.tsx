import type { QueueEntry, SectionId } from "@school-os/contract";
import { Link } from "@tanstack/react-router";
import { ArrowLeftIcon, ChevronLeftIcon, ChevronRightIcon, PencilIcon } from "lucide-react";
import { useEffect, useId, useRef, useState, type FormEvent } from "react";
import { useTranslation } from "react-i18next";
import { Badge } from "@school-os/ui/components/badge";
import { Button } from "@school-os/ui/components/button";
import { ErrorText } from "@school-os/ui/components/error-text";
import { Field, FieldGroup, FieldLabel } from "@school-os/ui/components/field";
import { Input } from "@school-os/ui/components/input";
import { ListSkeleton } from "@school-os/ui/components/list-skeleton";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@school-os/ui/components/select";
import { Textarea } from "@school-os/ui/components/textarea";
import { AttachmentList } from "@school-os/ui/components/work-attachments";
import { useDraft } from "@school-os/ui/lib/drafts";
import { shortDate } from "@school-os/ui/lib/format";
import { cn } from "@school-os/ui/lib/utils";

import { useAssignments, useFiles, useGrade, useGradingQueue, useSetPosted } from "../hooks.ts";
import { AssignmentForm } from "./assignment-form.tsx";

const marks = ["late", "missing", "excused"] as const;
const isGraded = (e: QueueEntry) =>
  e.result?.status === "graded" || e.result?.status === "excused" || e.result?.score != null;

/**
 * Grade one assignment for the whole class without leaving the screen: pick a student (or step
 * through with Next), read their work, enter a score, comment and status, and save to move on.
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
  const setPosted = useSetPosted();
  const [index, setIndex] = useState(0);
  const [editing, setEditing] = useState(false);

  const entries = queue.data?.entries ?? [];
  const move = (by: number) =>
    setIndex((i) => Math.min(Math.max(i + by, 0), Math.max(entries.length - 1, 0)));
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (!e.altKey || (e.key !== "ArrowDown" && e.key !== "ArrowUp")) return;
      e.preventDefault();
      move(e.key === "ArrowDown" ? 1 : -1);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  });

  if (queue.isError) return <ErrorText>{t("work.notFound")}</ErrorText>;
  if (!queue.data) return <ListSkeleton rows={6} />;
  const { assignment } = queue.data;
  const item = assignment.lineItem;
  const current = entries[index];
  const done = entries.filter(isGraded).length;

  return (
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
            {t("work.progress", { done, total: entries.length })}
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          {list.data && (
            <Button variant="outline" onClick={() => setEditing(true)}>
              <PencilIcon data-icon="inline-start" />
              {t("work.edit")}
            </Button>
          )}
          <Button
            variant={assignment.posted ? "outline" : "default"}
            disabled={setPosted.isPending}
            onClick={() => setPosted.mutate({ assignmentId, posted: !assignment.posted })}
          >
            {assignment.posted ? t("work.hold") : t("work.post")}
          </Button>
        </div>
      </div>
      <p className="text-sm" aria-live="polite">
        {assignment.posted ? t("work.posted") : t("work.held")}
      </p>
      {editing && list.data && (
        <AssignmentForm
          sectionId={sectionId}
          categories={list.data.categories}
          editing={assignment}
          open
          onOpenChange={setEditing}
        />
      )}

      {entries.length === 0 ? (
        <p className="text-sm text-muted-foreground">{t("work.noStudents")}</p>
      ) : (
        <div className="grid gap-4 md:grid-cols-[16rem_1fr]">
          <nav aria-label={t("work.students")} className="hidden md:block">
            <ul className="flex flex-col divide-y rounded-xl border bg-card">
              {entries.map((e, i) => (
                <li key={e.student.id}>
                  <button
                    type="button"
                    aria-current={i === index || undefined}
                    onClick={() => setIndex(i)}
                    className={cn(
                      "flex w-full items-center justify-between gap-2 p-2.5 text-start text-sm",
                      "hover:bg-muted focus-visible:outline-2 focus-visible:outline-ring",
                      i === index && "bg-muted font-medium",
                    )}
                  >
                    <span className="min-w-0 truncate" dir="auto">
                      {e.student.familyName}, {e.student.givenName}
                    </span>
                    <StatusBadge entry={e} />
                  </button>
                </li>
              ))}
            </ul>
          </nav>
          {current && (
            <GradeForm
              key={current.student.id}
              entry={current}
              assignmentId={assignmentId}
              pointsPossible={item.pointsPossible}
              online={assignment.submission === "online"}
              position={`${index + 1} / ${entries.length}`}
              onPrevious={index > 0 ? () => move(-1) : undefined}
              onNext={index < entries.length - 1 ? () => move(1) : undefined}
            />
          )}
        </div>
      )}
    </section>
  );
}

function StatusBadge({ entry }: { entry: QueueEntry }) {
  const { t } = useTranslation();
  const status = entry.result?.status ?? "notSubmitted";
  if (entry.result?.score != null)
    return <span className="text-sm tabular-nums">{entry.result.score}</span>;
  return (
    <Badge variant={status === "missing" ? "destructive" : "secondary"}>
      {t(`work.status.${status}`)}
    </Badge>
  );
}

function GradeForm({
  entry,
  assignmentId,
  pointsPossible,
  online,
  position,
  onPrevious,
  onNext,
}: {
  entry: QueueEntry;
  assignmentId: string;
  pointsPossible: number;
  online: boolean;
  position: string;
  onPrevious: (() => void) | undefined;
  onNext: (() => void) | undefined;
}) {
  const { t } = useTranslation();
  const grade = useGrade();
  const files = useFiles();
  const ids = { score: useId(), comment: useId(), mark: useId() };
  const scoreInput = useRef<HTMLInputElement>(null);
  const { student, submission, result } = entry;
  const [score, setScore] = useState(result?.score == null ? "" : String(result.score));
  const [comment, setComment, forgetComment] = useDraft(
    `grade-comment:${assignmentId}:${student.id}`,
    result?.comment,
  );
  const initialMark = marks.find((m) => m === result?.status) ?? "auto";
  const [mark, setMark] = useState<(typeof marks)[number] | "auto">(initialMark);
  const name = `${student.givenName} ${student.familyName}`;
  const [saved, setSaved] = useState(false);

  // Focus the score so a teacher can type, press Ctrl+Enter, and type the next one.
  useEffect(() => scoreInput.current?.focus(), []);
  const form = useRef<HTMLFormElement>(null);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Enter" || !(e.ctrlKey || e.metaKey)) return;
      e.preventDefault();
      form.current?.requestSubmit();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  const save = (e: FormEvent) => {
    e.preventDefault();
    const value = score.trim() === "" ? null : Number(score);
    if (value !== null && !(value >= 0)) return;
    setSaved(false);
    grade.mutate(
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
          forgetComment();
          setSaved(true);
          onNext?.();
        },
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
            <p className="text-muted-foreground">
              {t("work.turnedInOn", { date: shortDate(submission.submittedAt) })}
              {result?.status === "late" && ` · ${t("work.status.late")}`}
            </p>
            {submission.text && (
              <p className="whitespace-pre-wrap" dir="auto">
                {submission.text}
              </p>
            )}
            <AttachmentList items={submission.attachments} hrefFor={files.url} />
          </>
        ) : (
          <p className="text-muted-foreground">{online ? t("work.noWork") : t("work.onPaper")}</p>
        )}
      </div>

      <FieldGroup>
        <div className="grid gap-4 sm:grid-cols-2">
          <Field>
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
                onChange={(e) => setScore(e.target.value)}
                className="w-24 text-lg tabular-nums"
              />
              <span className="text-sm text-muted-foreground">
                {t("work.outOf", { points: pointsPossible })}
              </span>
            </div>
          </Field>
          <Field>
            <FieldLabel htmlFor={ids.mark}>{t("work.markAs")}</FieldLabel>
            <Select
              items={[
                { value: "auto", label: t("work.fromScore") },
                ...marks.map((m) => ({ value: m, label: t(`work.status.${m}`) })),
              ]}
              value={mark}
              onValueChange={(v) => setMark(marks.find((m) => m === v) ?? "auto")}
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
            value={comment}
            onChange={(e) => setComment(e.target.value)}
          />
        </Field>
      </FieldGroup>
      {grade.isError && <ErrorText>{t("work.notGraded")}</ErrorText>}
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
        <Button type="submit" disabled={grade.isPending}>
          {t("work.saveNext")}
        </Button>
      </div>
      <p className="text-sm" aria-live="polite">
        {saved && t("work.savedFor", { name })}
      </p>
      <p className="text-xs text-muted-foreground">{t("work.shortcuts")}</p>
    </form>
  );
}
