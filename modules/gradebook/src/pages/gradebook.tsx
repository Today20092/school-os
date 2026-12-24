import { useId, useState } from "react";
import { useTranslation } from "react-i18next";
import { Link } from "@tanstack/react-router";
import { DownloadIcon, FileUpIcon } from "lucide-react";
import { errorKind, hasRole, holds, letterFor, mayInClass, periodOn } from "@school-os/contract";
import { Button, buttonVariants } from "@school-os/ui/components/button";
import { ClosedNote } from "@school-os/ui/components/closed-note";
import { ListSkeleton } from "@school-os/ui/components/list-skeleton";
import { PageSection } from "@school-os/ui/components/page";
import { QueryError } from "@school-os/ui/components/query-error";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@school-os/ui/components/select";

import { downloadCsv } from "@school-os/ui/lib/csv";
import { GradebookGrid } from "../gradebook-grid.tsx";
import { useBookCollections, useClosedGrades, useMe, useSectionGradebook } from "../hooks.ts";
import { gradesCsv } from "../csv.ts";
import { GradingRulesDialog } from "../grading-rules.tsx";
import { percentOf } from "../categories-field.tsx";

/** The class's gradebook tab: every student's score on every piece of work that is due, by quarter. */
export function GradebookPage({ sectionId }: { sectionId: string }) {
  const { t, i18n } = useTranslation();
  const me = useMe();
  const periods = me.school.gradingPeriods;
  const [periodId, setPeriodId] = useState(() => periodOn(periods, me.today)?.id ?? "");
  const book = useSectionGradebook(sectionId, periodId);
  const collections = useBookCollections(sectionId, periodId);
  const pickerId = useId();
  const noteId = useId();
  const leftId = useId();
  const closed = useClosedGrades(sectionId, periodId);
  const locked = !!closed && !closed.mayChange;
  const period = periods.find((p) => p.id === periodId);
  const kept = book.data?.keptRules;
  const changes = !!book.data && mayInClass(me.person, book.data.section, "changeGrades");

  /** One row per student, ready to copy into School Pro. */
  const download = () => {
    if (!book.data) return;
    downloadCsv(
      `grades-${book.data.section.courseName}-${period?.name ?? periodId}.csv`,
      gradesCsv(book.data, (p) => letterFor(p, me.school.scoreScale)),
    );
  };

  return (
    <PageSection
      title={t("classes.tabs.grades")}
      description={locked ? undefined : t("classes.gradebook.howTo")}
      actions={
        <div className="flex min-w-0 flex-wrap items-center gap-2">
          <label htmlFor={pickerId} className="sr-only">
            {t("classes.gradebook.period")}
          </label>
          <Select
            items={periods.map((p) => ({ value: p.id, label: p.name }))}
            value={periodId}
            onValueChange={(v) => typeof v === "string" && setPeriodId(v)}
          >
            <SelectTrigger id={pickerId} className="w-40">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {periods.map((p) => (
                <SelectItem key={p.id} value={p.id}>
                  {p.name}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
          {/* The office reads grades but can't change how they count. */}
          {changes && <GradingRulesDialog sectionId={sectionId} />}
          {/* The class's teacher or the principal imports grades from Google Classroom (#22). */}
          {(hasRole(me.person, "teacher") || holds(me.person, "importGrades")) && (
            <Link
              to="/import"
              search={{ section: sectionId }}
              className={buttonVariants({ variant: "outline", size: "sm" })}
            >
              <FileUpIcon aria-hidden />
              {t("classes.gradebook.importClassroom")}
            </Link>
          )}
          <Button variant="outline" size="sm" onClick={download} disabled={!book.data}>
            <DownloadIcon aria-hidden />
            {t("classes.gradebook.export")}
          </Button>
        </div>
      }
    >
      <ClosedNote closed={closed} id={noteId} />
      {kept && period && (
        <p className="text-sm text-muted-foreground">
          {t("classes.gradebook.keptRules", {
            period: period.name,
            categories: new Intl.ListFormat(i18n.language).format(
              kept.categories.map((c) =>
                t(
                  `classes.gradebook.categories.${c.dropLowest ? "nameWeightDrop" : "nameAndWeight"}`,
                  {
                    name: c.name,
                    weight: percentOf(c.weight),
                    drop: c.dropLowest,
                  },
                ),
              ),
            ),
            late: kept.latePercentPerDay,
            missing: kept.missingPercent,
          })}
        </p>
      )}
      {/* The last answer stays on screen: which work is held may have changed since. */}
      {book.data && book.isRefetchError && (
        <div className="flex flex-col gap-1">
          <QueryError kind={errorKind(book.error)} onRetry={book.refetch} />
          <p className="text-sm text-muted-foreground">{t("queryError.old")}</p>
        </div>
      )}
      {book.data ? (
        // A new period starts every cell from that period's scores.
        <GradebookGrid
          key={periodId}
          book={book.data}
          collections={collections}
          today={me.today}
          gradingPeriodId={periodId}
          lockedBy={locked ? noteId : undefined}
          mayPost={changes && !locked}
        />
      ) : book.isError ? (
        <QueryError kind={errorKind(book.error)} onRetry={book.refetch} />
      ) : (
        <ListSkeleton rows={8} />
      )}
      {!!book.data?.left?.length && (
        // Left during this period: off the class's list, still owed its final grade (issue 947).
        <section aria-labelledby={leftId} className="flex flex-col gap-2">
          <h3 id={leftId} className="font-medium">
            {t("classes.people.leftTitle")}
          </h3>
          <GradebookGrid
            key={periodId}
            book={book.data}
            collections={collections}
            left
            today={me.today}
            gradingPeriodId={periodId}
            lockedBy={locked ? noteId : undefined}
            mayPost={changes && !locked}
          />
        </section>
      )}
    </PageSection>
  );
}
