import { memo, useCallback, useId, useRef, useState } from "react";
import {
  type Category,
  countedScore,
  dueAtFor,
  type DueDate,
  type GradingRules,
  type LineItem,
  type Person,
  type Result,
  type Section,
  workStatus,
} from "@school-os/contract";
import { Link } from "@tanstack/react-router";
import { LockIcon } from "lucide-react";
import { useTranslation } from "react-i18next";
import { HoverCard, HoverCardContent, HoverCardTrigger } from "@school-os/ui/components/hover-card";
import { WorkKindIcon } from "@school-os/ui/components/work-kind";
import { Badge } from "@school-os/ui/components/badge";
import { toast } from "@school-os/ui/components/toast";
import { statusIcon } from "@school-os/ui/lib/icons";
import { cn } from "@school-os/ui/lib/utils";
import { percent, personName, shortDate } from "@school-os/ui/lib/format";

import { ListSkeleton } from "@school-os/ui/components/list-skeleton";

import { type BookCollections, setScore, useBookRows, useSetFinalGrade } from "./hooks.ts";

type Book = {
  held: string[];
  averages: Record<string, number | null>;
  overrides: Record<string, number>;
  section: Pick<Section, "id">;
  categories: Category[];
  rules: GradingRules;
  dueDates: DueDate[];
  /** Last day at school, for those listed here who have left (issue 947). */
  lastDays?: Record<string, string> | undefined;
};

// The names stay in view while the scores scroll, `--names` wide: 10rem, or what a narrow grid with large
// text leaves beside one score box (6.25rem and the border). Where that is too little to read a name, they
// scroll away too. The scroller's `scroll-ps` is as wide, so what gets the focus stops beside the names.
const scroller =
  "overflow-x-auto rounded-xl border bg-card [--names:min(10rem,100cqi-6.375rem)] scroll-ps-(--names) @max-[10.5em]:[--names:min(10rem,100cqi)] @max-[10.5em]:scroll-ps-0";
const nameColumn =
  "sticky start-0 z-10 bg-card p-3 text-start font-medium @max-[10.5em]:static large-text:max-w-(--names) large-text:min-w-(--names) large-text:px-2 large-text:wrap-anywhere";

/**
 * Students down the side, newest work first across the top, like the
 * spreadsheet teachers already use. Type a score and press Enter: it saves and
 * moves down to the next student. Work waiting to be graded is marked. With `lockedBy`, the ID of the
 * note that says why, every score can be read and none changed (issue 893). Work whose scores families
 * can't see yet says so, with the way to the page that posts them for whoever `mayPost` (issue 918).
 */
export function GradebookGrid({
  book,
  collections,
  left = false,
  today,
  gradingPeriodId,
  lockedBy,
  mayPost,
}: {
  book: Book;
  collections: BookCollections;
  /** Only the students who left during this period, instead of the class. */
  left?: boolean;
  today: string;
  gradingPeriodId: string;
  lockedBy?: string | undefined;
  mayPost: boolean;
}) {
  const { t } = useTranslation();
  const gridId = useId();
  const loaded = useBookRows(collections, today, left);
  const categoryName = new Map(book.categories.map((c) => [c.id, c.name]));
  const grid = useRef<HTMLTableElement>(null);
  const afterId = `${gridId}-after`;
  /** Focus the cell input below (or above) this one. */
  const move = useCallback((row: number, col: number, step: 1 | -1) => {
    const next = grid.current?.querySelector<HTMLInputElement>(
      `[data-cell="${row + step}:${col}"]`,
    );
    next?.focus();
    next?.select();
  }, []);
  if (!loaded) return <ListSkeleton rows={8} />;
  const { items, rows } = loaded;
  const anyLeft = rows.some((s) => book.lastDays?.[s.id]);

  return (
    <div className="@container">
      {anyLeft && (
        <p id={afterId} className="mb-2 text-sm text-muted-foreground">
          {t("classes.gradebook.noScoreAfter")}
        </p>
      )}
      <div className={scroller}>
        <table ref={grid} className="w-full border-collapse text-sm">
          <caption className="sr-only">{t("classes.gradebook.caption")}</caption>
          <thead>
            <tr className="border-b">
              <th scope="col" className={cn(nameColumn, "min-w-40")}>
                {t("classes.gradebook.student")}
              </th>
              <th scope="col" className="min-w-20 p-3 text-end font-medium">
                {t("classes.gradebook.average")}
              </th>
              <th scope="col" className="min-w-24 p-3 text-end font-medium">
                {t("classes.gradebook.finalGrade")}
              </th>
              {items.map(({ item }) => (
                <th
                  key={item.id}
                  scope="col"
                  className="min-w-28 p-3 text-start align-bottom font-normal"
                >
                  <WorkKindIcon kind={item.kind} size="sm" className="mb-1.5" />
                  <span className="line-clamp-2 font-medium" dir="auto">
                    {item.title}
                  </span>
                  <span className="block text-xs text-muted-foreground">
                    {shortDate(item.dueAt)} · {categoryName.get(item.categoryId)} ·{" "}
                    {t("classes.gradebook.outOf", { points: item.pointsPossible })}
                  </span>
                  {book.held.includes(item.id) && (
                    <>
                      <Badge variant="secondary" className="mt-1.5">
                        {t("classes.gradebook.held")}
                      </Badge>
                      {mayPost && (
                        <Link
                          to="/classes/$sectionId/assignments/$assignmentId"
                          params={{ sectionId: book.section.id, assignmentId: item.id }}
                          // Chrome doesn't scroll for a link that is partly in view. A press still lands:
                          // "nearest" only brings in the rest of the link under the pointer.
                          onFocus={(e) =>
                            e.currentTarget.scrollIntoView({ inline: "nearest", block: "nearest" })
                          }
                          className="flex min-h-6 w-fit items-center rounded-sm font-medium text-primary underline-offset-4 outline-none hover:underline focus-visible:ring-2 focus-visible:ring-ring max-sm:min-h-11"
                        >
                          {t("work.post")}
                        </Link>
                      )}
                    </>
                  )}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {rows.map((student, row) => (
              <StudentRow
                key={student.id}
                student={student.person}
                results={student.results}
                items={items}
                row={row}
                average={book.averages[student.id] ?? null}
                override={book.overrides[student.id]}
                lastDay={book.lastDays?.[student.id]}
                sectionId={book.section.id}
                gradingPeriodId={gradingPeriodId}
                collections={collections}
                rules={book.rules}
                dueDates={book.dueDates}
                gridId={gridId}
                afterId={afterId}
                lockedBy={lockedBy}
                onMove={move}
              />
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}

/** One student. Drawn again only when their own results, average or settings change. */
const StudentRow = memo(function StudentRow({
  student,
  results,
  items,
  row,
  average,
  override,
  lastDay,
  sectionId,
  gradingPeriodId,
  collections,
  rules,
  dueDates,
  gridId,
  afterId,
  lockedBy,
  onMove,
}: {
  student: Person;
  results: readonly Result[];
  items: readonly { item: LineItem }[];
  row: number;
  average: number | null;
  override: number | undefined;
  lastDay: string | undefined;
  sectionId: string;
  gradingPeriodId: string;
  collections: BookCollections;
  rules: GradingRules;
  dueDates: DueDate[];
  gridId: string;
  afterId: string;
  lockedBy: string | undefined;
  onMove: (row: number, col: number, step: 1 | -1) => void;
}) {
  const { t } = useTranslation();
  const byItem = new Map(results.map((r) => [r.lineItemId, r]));
  return (
    <tr className="border-b last:border-0">
      <th scope="row" className={nameColumn}>
        <StudentPreview
          student={student}
          average={average}
          items={items.map(({ item }) => item)}
          rules={rules}
          dueDates={dueDates}
          resultOf={(itemId) => byItem.get(itemId)}
        />
        {lastDay && (
          <span className="block text-xs font-normal text-muted-foreground">
            {t("classes.gradebook.lastDay", { date: shortDate(lastDay) })}
          </span>
        )}
      </th>
      <td id={`${gridId}-average-${student.id}`} className="p-3 text-end tabular-nums">
        {average === null ? (
          <span className="text-muted-foreground">{t("classes.grades.noneYet")}</span>
        ) : (
          percent(average)
        )}
      </td>
      <td className="p-1.5">
        <FinalGradeCell
          student={student}
          sectionId={sectionId}
          gradingPeriodId={gradingPeriodId}
          saved={override}
          average={average}
          averageId={`${gridId}-average-${student.id}`}
          lockedBy={lockedBy}
        />
      </td>
      {items.map(({ item }, col) => (
        <td key={item.id} className="p-1.5">
          <GradeCell
            item={item}
            student={student}
            result={byItem.get(item.id)}
            collections={collections}
            rules={rules}
            dueDates={dueDates}
            cell={`${row}:${col}`}
            lockedBy={
              lockedBy ??
              (lastDay && dueAtFor(item, student.id, dueDates).slice(0, 10) > lastDay
                ? afterId
                : undefined)
            }
            onMove={(step) => onMove(row, col, step)}
          />
        </td>
      ))}
    </tr>
  );
});

/**
 * The quarter grade students and parents see. Blank keeps the calculated average; a number
 * replaces it, and clearing it goes back (issue 203).
 */
function FinalGradeCell({
  student,
  sectionId,
  gradingPeriodId,
  saved: savedPercent,
  average,
  averageId,
  lockedBy,
}: {
  student: Person;
  sectionId: string;
  gradingPeriodId: string;
  saved: number | undefined;
  average: number | null;
  /** The row's average cell, which stays in view beside this one once a number is typed. */
  averageId: string;
  lockedBy: string | undefined;
}) {
  const { t } = useTranslation();
  const saved = savedPercent === undefined ? "" : String(savedPercent);
  const [value, setValue] = useState(saved);
  const [synced, setSynced] = useState(saved);
  if (saved !== synced) {
    setSynced(saved);
    if (value === synced) setValue(saved);
  }
  // What this cell last sent, so Enter then blur saves once.
  const sent = useRef<string | undefined>(undefined);
  const save = useSetFinalGrade({
    onError: (kind) => {
      sent.current = undefined;
      setValue(saved);
      toast.add({
        title: t(kind === "periodClosed" ? "errors.periodClosed" : "classes.gradebook.notSaved"),
        type: "error",
      });
    },
  });

  function commit() {
    if (value === (sent.current ?? saved)) return;
    const next = value.trim() === "" ? null : Number(value);
    if (next !== null && (!Number.isFinite(next) || next < 0)) {
      setValue(saved);
      return;
    }
    sent.current = value;
    save.mutate({ sectionId, studentId: student.id, gradingPeriodId, percent: next });
  }

  return (
    <div className="relative">
      <input
        inputMode="decimal"
        readOnly={lockedBy !== undefined}
        aria-label={t("classes.gradebook.finalGradeLabel", { student: personName(student) })}
        value={value}
        aria-describedby={lockedBy ? `${averageId} ${lockedBy}` : averageId}
        placeholder={average === null ? "" : String(average)}
        onChange={(e) => setValue(e.target.value)}
        onBlur={commit}
        onKeyDown={(e) => {
          if (e.key === "Enter") commit();
          else if (e.key === "Escape") setValue(saved);
        }}
        className="h-9 w-full rounded-md border border-input bg-transparent px-2 text-end tabular-nums outline-none placeholder:text-muted-foreground focus-visible:border-ring focus-visible:ring-2 focus-visible:ring-ring/50 data-[saving=true]:opacity-60"
        data-saving={save.isPending}
      />
      {lockedBy && <Lock />}
    </div>
  );
}

/** On a score that can't change. The note in `lockedBy` says so in words. */
const Lock = () => (
  <LockIcon
    aria-hidden
    className="pointer-events-none absolute start-2 top-1/2 size-3.5 -translate-y-1/2 text-muted-foreground"
  />
);

function GradeCell({
  item,
  student,
  result,
  collections,
  rules,
  dueDates,
  cell,
  lockedBy,
  onMove,
}: {
  item: LineItem;
  student: Person;
  result: Result | undefined;
  collections: BookCollections;
  rules: GradingRules;
  dueDates: DueDate[];
  cell: string;
  lockedBy: string | undefined;
  onMove: (step: 1 | -1) => void;
}) {
  const { t } = useTranslation();
  const saved = result?.score === null || result?.score === undefined ? "" : String(result.score);
  // What is being typed. Undefined shows the collection's score, which is the typed one once entered.
  const [typed, setTyped] = useState<string>();
  const value = typed ?? saved;

  /** The score shows at once; a refusal puts the saved one back and offers to send the typed one again. */
  function enter(score: number | null) {
    setScore(collections, item, student.id, score, (kind) => {
      const closed = kind === "periodClosed";
      toast.add({
        title: t(closed ? "errors.periodClosed" : "classes.gradebook.notSaved"),
        type: "error",
        // Sending it again to a closed period would be refused again.
        ...(!closed && { action: { label: t("queryError.retry"), onAction: () => enter(score) } }),
      });
    });
  }

  // Enter moves focus, which blurs and commits again: by then the collection holds the score, so the
  // second one changes nothing.
  function commit() {
    if (typed === undefined) return;
    setTyped(undefined);
    const score = typed.trim() === "" ? null : Number(typed);
    if (score === null || (Number.isFinite(score) && score >= 0)) enter(score);
  }

  const status = result && workStatus(result);
  const waiting = status === "submitted" && value === "";
  // A late penalty or the class's missing score changes what the saved score counts as (issue 204).
  const counted = result ? countedScore(result, item, rules, dueDates) : null;
  const countsAs = counted !== null && counted !== (result?.score ?? 0) ? counted : null;
  const describedBy = [
    (status === "missing" || waiting) && `${cell}-status`,
    countsAs !== null && `${cell}-counts`,
    result?.imported && `${cell}-source`,
    lockedBy,
  ].filter(Boolean);
  // Where an imported score came from, and the score it brought if a teacher has changed it (#22).
  const source =
    result?.imported &&
    t(`classes.gradebook.importedFrom.${result.imported.source}`) +
      (result.imported.score !== result.score
        ? ` · ${t("classes.gradebook.importedScore", { score: result.imported.score })}`
        : "");
  const label = t("classes.gradebook.cellLabel", {
    student: personName(student),
    item: item.title,
  });
  return (
    <div className="relative">
      <input
        data-cell={cell}
        inputMode="decimal"
        readOnly={lockedBy !== undefined}
        aria-label={label}
        aria-describedby={describedBy.length ? describedBy.join(" ") : undefined}
        title={source || undefined}
        value={value}
        placeholder={
          status === "missing"
            ? t("classes.gradebook.missing")
            : status === "excused"
              ? t("classes.gradebook.excused")
              : ""
        }
        onChange={(e) => setTyped(e.target.value)}
        onBlur={commit}
        onKeyDown={(e) => {
          if (e.key === "Enter" || e.key === "ArrowDown") {
            e.preventDefault();
            commit();
            onMove(1);
          } else if (e.key === "ArrowUp") {
            e.preventDefault();
            commit();
            onMove(-1);
          } else if (e.key === "Escape") {
            setTyped(undefined);
          }
        }}
        className="h-9 w-full rounded-md border border-transparent bg-transparent px-2 text-end tabular-nums outline-none placeholder:text-muted-foreground hover:border-input data-[missing=true]:placeholder:text-destructive focus-visible:border-ring focus-visible:ring-2 focus-visible:ring-ring/50 data-[saving=true]:opacity-60 data-[waiting=true]:bg-muted"
        data-missing={status === "missing"}
        data-waiting={waiting}
        data-saving={collections.results.get(`${item.id}:${student.id}`)?.$hasPendingWrites}
      />
      {source && (
        <span id={`${cell}-source`} className="sr-only">
          {source}
        </span>
      )}
      {(status === "missing" || waiting) && (
        <span id={`${cell}-status`} className="sr-only">
          {waiting ? t("classes.gradebook.waiting") : t("classes.gradebook.missing")}
        </span>
      )}
      {status === "missing" && !value && (
        <statusIcon.destructive
          aria-hidden
          className="pointer-events-none absolute start-2 top-1/2 size-3.5 -translate-y-1/2 text-destructive"
        />
      )}
      {(waiting || (status === "excused" && !value)) && (
        <statusIcon.info
          aria-hidden
          className="pointer-events-none absolute start-2 top-1/2 size-3.5 -translate-y-1/2 text-muted-foreground"
        />
      )}
      {lockedBy && !waiting && !(!value && (status === "missing" || status === "excused")) && (
        <Lock />
      )}
      {countsAs !== null && (
        <span
          id={`${cell}-counts`}
          className="block px-2 text-end text-xs text-muted-foreground tabular-nums"
        >
          {t("classes.gradebook.countsAs", { score: countsAs })}
        </span>
      )}
    </div>
  );
}

/**
 * A student's name, with a card on hover or focus: average, missing and late work, and the latest
 * scores. Built from the grid's own data, so it needs no extra request. The same facts are in the
 * row, so a phone without hover loses nothing.
 */
function StudentPreview({
  student,
  average,
  items,
  rules,
  dueDates,
  resultOf,
}: {
  student: Person;
  average: number | null;
  items: LineItem[];
  rules: GradingRules;
  dueDates: DueDate[];
  resultOf: (itemId: string) => Result | undefined;
}) {
  const { t } = useTranslation();
  const rows = items.map((item) => ({ item, result: resultOf(item.id) }));
  const missing = rows.filter((r) => r.result?.status === "missing");
  const late = rows.filter((r) => r.result?.status === "late").length;
  const recent = rows.filter((r) => r.result?.score != null).slice(0, 3);
  return (
    <HoverCard delay={400} closeDelay={150}>
      {/* A button, not a link: there is no student page yet, but the keyboard can still reach it. */}
      <HoverCardTrigger
        render={
          <button
            type="button"
            aria-label={personName(student)}
            className="cursor-default text-start rounded-sm underline decoration-muted-foreground/40 decoration-dotted underline-offset-4 outline-none focus-visible:ring-2 focus-visible:ring-ring"
          />
        }
      >
        {personName(student)}
      </HoverCardTrigger>
      <HoverCardContent align="start" side="right" className="w-72 p-0 font-normal">
        <div className="flex items-baseline justify-between gap-3 border-b p-3">
          <span className="truncate font-medium">{personName(student)}</span>
          <span className="shrink-0 text-lg font-semibold tabular-nums">
            {average === null ? "–" : percent(average)}
          </span>
        </div>
        <div className="flex flex-col gap-3 p-3">
          {(missing.length > 0 || late > 0) && (
            <div className="flex flex-wrap gap-1.5">
              {missing.length > 0 && (
                <Badge variant="destructive">
                  {t("classes.gradebook.missingCount", { count: missing.length })}
                </Badge>
              )}
              {late > 0 && (
                <Badge variant="warning">{t("classes.gradebook.lateCount", { count: late })}</Badge>
              )}
            </div>
          )}
          {missing.length > 0 && (
            <ul className="flex flex-col gap-0.5">
              {missing.slice(0, 3).map(({ item }) => (
                <li key={item.id} className="flex items-center gap-2">
                  <WorkKindIcon kind={item.kind} size="sm" />
                  <span className="truncate">{item.title}</span>
                </li>
              ))}
            </ul>
          )}
          {recent.length > 0 && (
            <div className="flex flex-col gap-1">
              <span className="text-xs font-medium text-muted-foreground">
                {t("classes.gradebook.latest")}
              </span>
              <ul className="flex flex-col gap-0.5">
                {recent.map(({ item, result }) => (
                  <li key={item.id} className="flex items-center justify-between gap-2">
                    <span className="truncate">{item.title}</span>
                    <span className="shrink-0 tabular-nums">
                      {result && (countedScore(result, item, rules, dueDates) ?? result.score)}/
                      {item.pointsPossible}
                    </span>
                  </li>
                ))}
              </ul>
            </div>
          )}
        </div>
      </HoverCardContent>
    </HoverCard>
  );
}
