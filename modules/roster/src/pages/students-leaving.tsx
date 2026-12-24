// One last day for a class that graduates, or several students at once (issue 949). The office's
// only; the server refuses everyone else, and applies the same rules as for one student.
import { Link, useNavigate } from "@tanstack/react-router";
import { Undo2Icon } from "lucide-react";
import { useEffect, useId, useRef, useState, type FormEvent, type Ref } from "react";
import { useTranslation } from "react-i18next";
import {
  errorKind,
  newRequestId,
  type LeavingReason,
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
const atSchool = (students: StudentRow[]) => students.filter((s) => !s.left);
/** Answers that mean nothing was saved; any other leaves it unknown. */
const REFUSALS = new Set(["conflict", "badRequest", "forbidden", "notFound"]);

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
  // Changed since the save: named below, by the Undo or by "Check again".
  const left = done.kind === "undone" ? done.result.skipped : done.result.changedSince;
  const count =
    done.kind === "undone" ? done.result.undone : done.result.saved.length + left.length;
  const text =
    done.kind === "undone"
      ? t("students.group.undone", { count })
      : count
        ? t("students.group.saved", { count })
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
      {left.length > 0 && (
        <p className="text-sm">
          {t("students.group.skipped", { names: list(left.map(personName)) })}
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
        <SeveralForm
          students={atSchool(students.data)}
          reload={async () => atSchool((await students.refetch()).data ?? [])}
        />
      ) : students.isError ? (
        <QueryError kind={errorKind(students.error)} onRetry={students.refetch} />
      ) : (
        <ListSkeleton rows={8} />
      )}
    </Page>
  );
}

function SeveralForm({
  students: current,
  reload,
}: {
  students: StudentRow[];
  /** Fetches the list again and answers it. */
  reload: () => Promise<StudentRow[]>;
}) {
  const { t } = useTranslation();
  const list = useList();
  const me = useMe();
  const today = me.today;
  const navigate = useNavigate();
  const hintId = useId();
  const save = useSetLeavingGroup();
  // A save on its way, or with no answer: everything stays as it was sent until it is settled.
  const [sent, setSent] = useState<{
    input: Parameters<typeof save.mutate>[0];
    students: StudentRow[];
    /** "Check again" was pressed, so its message stays while the answer is on its way. */
    again?: boolean;
  }>();
  const notConfirmed = sent !== undefined && save.isError;
  const students = sent?.students ?? current;
  // What the page opened with: who was in each grade then, and what each had.
  const [opened] = useState(() => current);
  const [before, setBefore] = useState(opened);
  const gradesNow = [...new Set(students.map(gradeOf))].toSorted((a, b) => b - a);
  // Only a press changes the grade, even when nobody is left in the one shown.
  const [grade, setGrade] = useState(gradesNow[0]);
  const grades =
    grade === undefined || gradesNow.includes(grade)
      ? gradesNow
      : [...gradesNow, grade].toSorted((a, b) => b - a);
  // Ticks and "new" are per grade and student: whoever arrives in a grade later, by any route, is
  // new and not ticked, so nobody the person hasn't seen there is saved.
  const inIts = (s: StudentRow) => `${gradeOf(s)} ${s.id}`;
  const [seen] = useState(() => new Set(opened.map(inIts)));
  const [ticked, setTicked] = useState<ReadonlySet<string>>(() => new Set(seen));
  const [away, setAway] = useState<ReadonlySet<string>>(new Set());
  const present = new Set(students.map(inIts));
  const justLeft = [...new Set([...seen, ...ticked])].filter(
    (k) => !present.has(k) && (!away.has(k) || ticked.has(k)),
  );
  if (justLeft.length) {
    setAway(new Set([...away, ...justLeft]));
    setTicked(new Set([...ticked].filter((k) => present.has(k))));
  }
  const isNew = (s: StudentRow) => away.has(inIts(s)) || !seen.has(inIts(s));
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
  const chosen = inGrade.filter((s) => ticked.has(inIts(s)));
  const valid = validLastDay(lastDay);
  const preview = useGroupLeavingPreview(
    chosen.map((s) => s.id),
    valid && !sent ? lastDay : undefined,
  );
  const shown = valid && chosen.length && !sent ? preview.data : undefined;

  const changed = chosen.filter((s) => {
    const was = before.find((o) => o.id === s.id);
    if (!was || (was.lastDay === s.lastDay && was.reason === s.reason)) return false;
    // Has what Save writes, so there is nothing of theirs to overwrite.
    return !(s.lastDay === lastDay && (!reason || s.reason === reason));
  });
  const gone = before.filter((o) => gradeOf(o) === grade && !present.has(inIts(o)));
  const refused = !sent && save.isError ? errorKind(save.error) : undefined;

  // Focus follows what happened: to the message, not to a button that is now gone or off.
  const notice = useRef<HTMLDivElement>(null);
  const nobody = useRef<HTMLOutputElement>(null);
  const emptied = grade !== undefined && inGrade.length === 0;
  useEffect(() => {
    if (notConfirmed) notice.current?.focus();
  }, [notConfirmed]);
  useEffect(() => {
    if (emptied) nobody.current?.focus();
  }, [emptied]);

  const run = (input: Parameters<typeof save.mutate>[0]) =>
    save.mutate(input, {
      onSuccess: (result) => {
        listMemory.group = { kind: "saved", result, focus: true };
        void navigate({ to: "/students" });
      },
      // A clear no: nothing was saved, so the form opens again.
      onError: (error) => {
        if (REFUSALS.has(errorKind(error))) setSent(undefined);
      },
    });
  const submit = (event: FormEvent) => {
    event.preventDefault();
    if (!shown || sent) return;
    const input = {
      students: chosen.map((s) => ({
        studentId: s.id,
        seen: { lastDay: s.lastDay ?? null, reason: s.reason ?? null },
      })),
      lastDay,
      ...(reason && { reason }),
      saveId: newRequestId(),
    };
    setSent({ input, students });
    run(input);
  };
  const startOver = async () => {
    setBefore(await reload());
    setSent(undefined);
    save.reset();
  };

  if (grade === undefined && !students.length)
    return <p className="text-muted-foreground">{t("students.none")}</p>;
  return (
    <form className="flex flex-col gap-4" onSubmit={submit}>
      <fieldset
        disabled={sent !== undefined}
        className="flex min-w-0 flex-col gap-4 disabled:opacity-64"
      >
        <ToggleGroup
          aria-label={t("students.grade")}
          value={[String(grade)]}
          onValueChange={(v: string[]) => {
            if (!v[0]) return;
            setGrade(Number(v[0]));
            // A refusal for another grade is not this one's.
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
          <output ref={nobody} tabIndex={-1}>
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
                      checked={ticked.has(inIts(s))}
                      onCheckedChange={(on) => {
                        const next = new Set(ticked);
                        if (on) next.add(inIts(s));
                        else next.delete(inIts(s));
                        setTicked(next);
                      }}
                    />
                    <span className="flex min-w-0 flex-col wrap-anywhere">
                      <span className="font-medium">
                        <bdi>{personName(s)}</bdi>
                      </span>
                      {isNew(s) && (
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
      </fieldset>
      {!sent && valid && chosen.length > 0 && (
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
      {!sent && changed.length > 0 && (
        <ErrorText>
          {t("students.group.changed", { names: list(changed.map(personName)) })}
        </ErrorText>
      )}
      {!sent && gone.length > 0 && (
        <ErrorText>{t("students.group.gone", { names: list(gone.map(personName)) })}</ErrorText>
      )}
      {refused && !(refused === "conflict" && changed.length > 0) && (
        <ErrorText>
          {t(refused === "conflict" ? "students.leaving.changed" : "students.leaving.failed")}
        </ErrorText>
      )}
      {sent && (notConfirmed || sent.again) ? (
        <NotConfirmed
          ref={notice}
          checking={!notConfirmed}
          onCheck={() => {
            setSent({ ...sent, again: true });
            run(sent.input);
          }}
          onStartOver={() => void startOver()}
        />
      ) : (
        <div className="flex flex-wrap items-center justify-between gap-2">
          <span className="text-muted-foreground">{t("students.group.later")}</span>
          <Button type="submit" disabled={!shown}>
            {!chosen.length || grade === undefined
              ? t("students.group.none")
              : grade === NO_GRADE
                ? t("students.group.saveNoGrade", { count: chosen.length })
                : t("students.group.save", { count: chosen.length, grade: gradeName(grade) })}
          </Button>
        </div>
      )}
    </form>
  );
}

/** A save with no answer: it may or may not be done. */
function NotConfirmed({
  ref,
  checking,
  onCheck,
  onStartOver,
}: {
  ref: Ref<HTMLDivElement>;
  checking: boolean;
  onCheck: () => void;
  onStartOver: () => void;
}) {
  const { t } = useTranslation();
  return (
    <div ref={ref} tabIndex={-1} className="flex flex-col gap-2 rounded-xl border bg-card p-4">
      <ErrorText>{t("students.group.unconfirmed")}</ErrorText>
      <p className="text-sm text-muted-foreground">{t("students.group.unconfirmedHelp")}</p>
      <div className="flex flex-wrap gap-2">
        <Button type="button" disabled={checking} onClick={onCheck}>
          {t("students.group.checkAgain")}
        </Button>
        <Button type="button" variant="outline" disabled={checking} onClick={onStartOver}>
          {t("students.group.startOver")}
        </Button>
      </div>
    </div>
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
