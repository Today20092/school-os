// One last day for a class that graduates, or several students at once (issue 949). The office's
// only; the server refuses everyone else, and applies the same rules as for one student.
import { Link, useNavigate } from "@tanstack/react-router";
import { Undo2Icon } from "lucide-react";
import { useEffect, useId, useRef, useState, type FormEvent } from "react";
import { useTranslation } from "react-i18next";
import {
  errorKind,
  newRequestId,
  type LeavingReason,
  type PersonId,
  type StudentBooking,
  type StudentRow,
} from "@school-os/contract";
import {
  Breadcrumb,
  BreadcrumbItem,
  BreadcrumbLink,
  BreadcrumbList,
  BreadcrumbPage,
  BreadcrumbSeparator,
} from "@school-os/ui/components/breadcrumb";
import { Button } from "@school-os/ui/components/button";
import { Checkbox } from "@school-os/ui/components/checkbox";
import { ErrorText } from "@school-os/ui/components/error-text";
import { ListSkeleton } from "@school-os/ui/components/list-skeleton";
import { Page, PageHeader } from "@school-os/ui/components/page";
import { QueryError } from "@school-os/ui/components/query-error";
import { ToggleGroup, ToggleGroupItem } from "@school-os/ui/components/toggle-group";
import { firstName, gradeName, mediumDate, personName } from "@school-os/ui/lib/format";

import {
  useGroupLeavingPreview,
  useMe,
  useSetLeavingGroup,
  useStudents,
  useUndoLeavingGroup,
} from "../hooks.ts";
import { day, LeavingFields, useBookingText, validLastDay } from "./student-leaving.tsx";
import { listMemory, type GroupDone } from "./student-parts.tsx";

/** Students whose grade isn't recorded, after every grade. */
const NO_GRADE = -1;
const gradeOf = (s: StudentRow) => s.gradeLevel ?? NO_GRADE;

function useList() {
  const { i18n } = useTranslation();
  return (items: string[]) => new Intl.ListFormat(i18n.language).format(items);
}

/** A count that opens to the names behind it. */
function Counted({ summary, lines }: { summary: string; lines: string[] }) {
  return (
    <li className="-ms-4 list-none">
      <details>
        <summary className="min-h-6 cursor-pointer py-0.5">{summary}</summary>
        <ul className="mt-1 mb-2 flex list-disc flex-col gap-1 ps-9 text-muted-foreground">
          {lines.map((line, i) => (
            <li key={i}>
              <bdi>{line}</bdi>
            </li>
          ))}
        </ul>
      </details>
    </li>
  );
}

/** Cancelled, booked again and lost, as counts. */
function Bookings({
  cancelled,
  restored,
  lost,
}: {
  cancelled: StudentBooking[];
  restored: StudentBooking[];
  lost: StudentBooking[];
}) {
  const { t } = useTranslation();
  const booking = useBookingText();
  const groups = [
    ["cancelledConferences", cancelled.filter((b) => b.booking.kind === "conference")],
    ["cancelledLunches", cancelled.filter((b) => b.booking.kind === "lunch")],
    ["restored", restored],
    ["lost", lost],
  ] as const;
  return groups.map(([key, list]) =>
    list.length ? (
      <Counted
        key={key}
        summary={t(`students.group.${key}`, { count: list.length })}
        lines={list.map((b) =>
          t("students.group.forStudent", {
            name: personName(b.student),
            booking: booking(b.booking),
          }),
        )}
      />
    ) : null,
  );
}

/** What the last save for several did, with its Undo, above the Students lists. */
export function GroupResult() {
  const { t } = useTranslation();
  const list = useList();
  const undo = useUndoLeavingGroup();
  const [done, setDone] = useState(listMemory.group);
  const status = useRef<HTMLOutputElement>(null);
  const undoRef = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (!done?.focus) return undefined;
    // After the router's own scroll to the top.
    const frame = requestAnimationFrame(() => {
      const el = undoRef.current ?? status.current;
      el?.focus({ preventScroll: true });
      el?.scrollIntoView({ block: "center" });
      if (listMemory.group) listMemory.group = { ...listMemory.group, focus: false };
    });
    return () => cancelAnimationFrame(frame);
  }, [done]);
  if (!done) return null;
  const { result } = done;
  const text =
    done.kind === "undone"
      ? t("students.group.undone", { count: done.result.undone })
      : done.result.saved.length
        ? t("students.group.saved", { count: done.count })
        : t("students.group.unchanged");
  const keep = (next: GroupDone) => {
    listMemory.group = next;
    setDone(next);
  };
  return (
    <div className="flex flex-col gap-2 rounded-xl border bg-card p-4 wrap-anywhere">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <output ref={status} tabIndex={-1} className="font-medium outline-none">
          {text}
        </output>
        {done.kind === "saved" && done.result.saved.length > 0 && (
          <Button
            ref={undoRef}
            variant="outline"
            disabled={undo.isPending}
            onClick={() =>
              undo.mutate(
                { saved: done.result.saved },
                { onSuccess: (r) => keep({ kind: "undone", result: r, focus: true }) },
              )
            }
          >
            <Undo2Icon data-icon="inline-start" aria-hidden="true" />
            {t("students.leaving.undo")}
          </Button>
        )}
      </div>
      {done.kind === "undone" && done.result.skipped.length > 0 && (
        <p className="text-sm">
          {t("students.group.skipped", { names: list(done.result.skipped.map(personName)) })}
        </p>
      )}
      <ul className="flex flex-col gap-1 ps-4 text-sm empty:hidden">
        <Bookings {...result} />
      </ul>
      {undo.isError && <ErrorText>{t("students.group.undoFailed")}</ErrorText>}
    </div>
  );
}

export function SeveralLeaving() {
  const { t } = useTranslation();
  const students = useStudents("");
  return (
    <Page width="narrow">
      <Breadcrumb>
        <BreadcrumbList>
          <BreadcrumbItem>
            <BreadcrumbLink render={<Link to="/students" />}>{t("students.title")}</BreadcrumbLink>
          </BreadcrumbItem>
          <BreadcrumbSeparator className="rtl:[&>svg]:rotate-180" />
          <BreadcrumbItem>
            <BreadcrumbPage>{t("students.group.open")}</BreadcrumbPage>
          </BreadcrumbItem>
        </BreadcrumbList>
      </Breadcrumb>
      <PageHeader title={t("students.group.open")} description={t("students.group.intro")} />
      {students.data ? (
        <SeveralForm students={students.data.filter((s) => !s.left)} />
      ) : students.isError ? (
        <QueryError kind={errorKind(students.error)} onRetry={students.refetch} />
      ) : (
        <ListSkeleton rows={8} />
      )}
    </Page>
  );
}

function SeveralForm({ students }: { students: StudentRow[] }) {
  const { t } = useTranslation();
  const list = useList();
  const me = useMe();
  const today = me.today;
  const navigate = useNavigate();
  const hintId = useId();
  const save = useSetLeavingGroup();
  // What was on screen when the page opened, to say who changed since.
  const [opened] = useState(() => students);
  const gradesNow = [...new Set(students.map(gradeOf))].toSorted((a, b) => b - a);
  // Only a press changes the grade, even when nobody is left in the one shown.
  const [grade, setGrade] = useState(gradesNow[0]);
  const grades =
    grade === undefined || gradesNow.includes(grade)
      ? gradesNow
      : [...gradesNow, grade].toSorted((a, b) => b - a);
  // Only those the person has seen ticked are saved: someone who joins or comes back is not.
  const [ticked, setTicked] = useState<ReadonlySet<PersonId>>(
    () => new Set(students.map((s) => s.id)),
  );
  const [away, setAway] = useState<ReadonlySet<PersonId>>(new Set());
  const present = new Set(students.map((s) => s.id));
  const justLeft = [...new Set([...opened.map((o) => o.id), ...ticked])].filter(
    (id) => !present.has(id) && (!away.has(id) || ticked.has(id)),
  );
  if (justLeft.length) {
    setAway(new Set([...away, ...justLeft]));
    setTicked(new Set([...ticked].filter((id) => present.has(id))));
  }
  const isNew = (id: PersonId) => away.has(id) || !opened.some((o) => o.id === id);
  // The end of the school year, as the school's own grading periods have it.
  const [lastDay, setLastDay] = useState(() => {
    const end = me.school.gradingPeriods
      .map((p) => p.endsOn)
      .toSorted()
      .at(-1);
    return end && end > today ? end : today;
  });
  const [reason, setReason] = useState<LeavingReason | null>("graduated");

  const inGrade = students.filter((s) => gradeOf(s) === grade);
  const chosen = inGrade.filter((s) => ticked.has(s.id));
  const valid = validLastDay(lastDay);
  const preview = useGroupLeavingPreview(
    chosen.map((s) => s.id),
    valid ? lastDay : undefined,
  );
  const shown = valid && chosen.length ? preview.data : undefined;

  /** Has what a save of `day` and `why` writes, so there is nothing of theirs to overwrite. */
  const has = (s: StudentRow, last: string, why: LeavingReason | null | undefined) =>
    s.lastDay === last && (!why || s.reason === why);
  // Not the person's own save: what this page sent, whether or not the answer came back.
  const sent = save.variables;
  const changed = chosen.filter((s) => {
    const was = opened.find((o) => o.id === s.id);
    if (!was || (was.lastDay === s.lastDay && was.reason === s.reason)) return false;
    if (sent?.students.some((x) => x.studentId === s.id) && has(s, sent.lastDay, sent.reason))
      return false;
    return !has(s, lastDay, reason);
  });
  const gone = opened.filter((o) => gradeOf(o) === grade && !present.has(o.id));
  const conflict = save.isError && errorKind(save.error) === "conflict";

  const run = (input: NonNullable<typeof sent>) =>
    save.mutate(input, {
      onSuccess: (result) => {
        listMemory.group = { kind: "saved", count: result.saved.length, result, focus: true };
        void navigate({ to: "/students" });
      },
    });
  // The same students, day and reason keep the same ID, so a retry is known for one.
  const [request, setRequest] = useState<{ content: string; id: string }>();
  const submit = (event: FormEvent) => {
    event.preventDefault();
    if (!shown || save.isPending) return;
    const content = JSON.stringify([chosen.map((s) => s.id), lastDay, reason]);
    const saveId = request?.content === content ? request.id : newRequestId();
    setRequest({ content, id: saveId });
    run({
      students: chosen.map((s) => ({
        studentId: s.id,
        seen: { lastDay: s.lastDay ?? null, reason: s.reason ?? null },
      })),
      lastDay,
      ...(reason && { reason }),
      saveId,
    });
  };

  if (grade === undefined && !students.length)
    return <p className="text-muted-foreground">{t("students.none")}</p>;
  return (
    <form className="flex flex-col gap-4" onSubmit={submit}>
      <ToggleGroup
        aria-label={t("students.grade")}
        value={[String(grade)]}
        onValueChange={(v: string[]) => {
          if (!v[0]) return;
          setGrade(Number(v[0]));
          // A failed save of another grade is not this one's.
          save.reset();
        }}
        variant="outline"
        className="flex-wrap"
      >
        {grades.map((g) => (
          <ToggleGroupItem key={g} value={String(g)}>
            {g === NO_GRADE ? t("students.noGrade") : gradeName(g)}
          </ToggleGroupItem>
        ))}
      </ToggleGroup>
      {inGrade.length === 0 ? (
        <output>
          {grade === undefined || grade === NO_GRADE
            ? t("students.group.nobodyLeftNoGrade")
            : t("students.group.nobodyLeft", { grade: gradeName(grade) })}
        </output>
      ) : (
        <>
          <p id={hintId} className="text-sm text-muted-foreground">
            {t("students.group.pick")}
          </p>
          <ul
            aria-label={t("students.group.students")}
            aria-describedby={hintId}
            className="flex flex-col divide-y overflow-hidden rounded-xl border bg-card"
          >
            {inGrade.map((s) => (
              <li key={s.id}>
                <label
                  htmlFor={`${hintId}-${s.id}`}
                  className="flex min-h-14 cursor-pointer items-center gap-3 p-3 hover:bg-muted/50 sm:px-4"
                >
                  <Checkbox
                    id={`${hintId}-${s.id}`}
                    checked={ticked.has(s.id)}
                    onCheckedChange={(on) => {
                      const next = new Set(ticked);
                      if (on) next.add(s.id);
                      else next.delete(s.id);
                      setTicked(next);
                    }}
                  />
                  <span className="flex min-w-0 flex-col wrap-anywhere">
                    <span className="font-medium">
                      <bdi>{personName(s)}</bdi>
                    </span>
                    {isNew(s.id) && (
                      <span className="text-sm font-medium">{t("students.group.new")}</span>
                    )}
                    <span className="text-sm text-muted-foreground">
                      {s.lastDay
                        ? [
                            t("students.group.already", { date: mediumDate(s.lastDay) }),
                            s.reason && t(`students.leaving.reasons.${s.reason}`),
                          ]
                            .filter(Boolean)
                            .join(" · ")
                        : list(s.parents.map(firstName))}
                    </span>
                  </span>
                </label>
              </li>
            ))}
          </ul>
        </>
      )}
      <LeavingFields
        lastDay={lastDay}
        onLastDay={setLastDay}
        reason={reason}
        onReason={setReason}
      />
      {valid && chosen.length > 0 && (
        <section
          aria-busy={!shown}
          aria-labelledby={`${hintId}-happens`}
          className="flex flex-col gap-1.5"
        >
          <h2 id={`${hintId}-happens`} className="text-sm font-medium">
            {t("students.leaving.happens")}
          </h2>
          {shown ? (
            <Happens preview={shown} chosen={chosen} lastDay={lastDay} reason={reason} />
          ) : preview.isError ? (
            <ErrorText>{t("students.leaving.noPreview")}</ErrorText>
          ) : (
            <p className="text-muted-foreground">{t("students.leaving.checking")}</p>
          )}
        </section>
      )}
      {changed.length > 0 && (
        <ErrorText>
          {t("students.group.changed", { names: list(changed.map(personName)) })}
        </ErrorText>
      )}
      {gone.length > 0 && (
        <ErrorText>{t("students.group.gone", { names: list(gone.map(personName)) })}</ErrorText>
      )}
      {save.isError && !(conflict && changed.length > 0) && (
        <ErrorText>
          {t(conflict ? "students.leaving.changed" : "students.group.unconfirmed")}
        </ErrorText>
      )}
      {/* Nobody left to press Save for, when the first try emptied the grade. */}
      {save.isError && !conflict && sent && chosen.length === 0 && (
        <Button type="button" variant="outline" className="self-start" onClick={() => run(sent)}>
          {t("students.group.retry")}
        </Button>
      )}
      <div className="flex flex-wrap items-center justify-between gap-2">
        <span className="text-muted-foreground">{t("students.group.later")}</span>
        <Button type="submit" disabled={!shown || save.isPending}>
          {!chosen.length || grade === undefined
            ? t("students.group.none")
            : grade === NO_GRADE
              ? t("students.group.saveNoGrade", { count: chosen.length })
              : t("students.group.save", { count: chosen.length, grade: gradeName(grade) })}
        </Button>
      </div>
    </form>
  );
}

/** What saving does, as counts first. */
function Happens({
  preview,
  chosen,
  lastDay,
  reason,
}: {
  preview: NonNullable<ReturnType<typeof useGroupLeavingPreview>["data"]>;
  chosen: StudentRow[];
  lastDay: string;
  reason: LeavingReason | null;
}) {
  const { t } = useTranslation();
  const list = useList();
  const today = useMe().today;
  const gone = new Date(`${lastDay}T00:00:00Z`);
  gone.setUTCDate(gone.getUTCDate() + 1);
  const replaced = chosen.filter((s) => s.lastDay && s.lastDay !== lastDay).length;
  const reasons = chosen.filter((s) => reason && s.reason && s.reason !== reason).length;
  const staying = preview.stays.reduce((n, s) => n + s.parents.length, 0);
  const booked = [...preview.cancelled, ...preview.restored];
  const teachers = new Set(
    booked.flatMap((b) => (b.booking.kind === "conference" ? [b.booking.teacher.id] : [])),
  ).size;
  return (
    <ul className="flex list-disc flex-col gap-1 ps-5 wrap-anywhere">
      <li>
        {t("students.group.offLists", {
          count: chosen.length,
          day: day(gone.toISOString().slice(0, 10), today),
        })}
      </li>
      {replaced > 0 && <li>{t("students.group.replaces", { count: replaced })}</li>}
      {reasons > 0 && <li>{t("students.group.replacesReason", { count: reasons })}</li>}
      {!reason && chosen.some((s) => s.reason) && <li>{t("students.group.reasonsStay")}</li>}
      {preview.stops.length > 0 && (
        <Counted
          summary={t("students.group.stops", { count: preview.stops.length })}
          lines={preview.stops.map(personName)}
        />
      )}
      {staying > 0 && (
        <Counted
          summary={t("students.group.stays", { count: staying })}
          lines={preview.stays.map((s) =>
            t("students.leaving.stays", {
              count: s.parents.length,
              parents: list(s.parents.map(firstName)),
              children: list(s.children.map(firstName)),
            }),
          )}
        />
      )}
      <Bookings {...preview} />
      {teachers > 0 && <li>{t("students.group.teachersTold", { count: teachers })}</li>}
      {teachers > 0 && preview.familyTold && <li>{t("students.group.familiesTold")}</li>}
      <li>{t("students.group.kept")}</li>
    </ul>
  );
}
