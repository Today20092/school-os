import { useId, useState } from "react";
import { useTranslation } from "react-i18next";
import { DownloadIcon } from "lucide-react";
import { letterFor, periodOn } from "@school-os/contract";
import { Button } from "@school-os/ui/components/button";
import { ListSkeleton } from "@school-os/ui/components/list-skeleton";
import { PageSection } from "@school-os/ui/components/page";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@school-os/ui/components/select";

import { downloadCsv } from "@school-os/ui/lib/csv";
import { GradebookGrid } from "../gradebook-grid.tsx";
import { useMe, useSectionGradebook } from "../hooks.ts";
import { gradesCsv } from "../csv.ts";

/** The class's gradebook tab: every student's score on every piece of work that is due, by quarter. */
export function GradebookPage({ sectionId }: { sectionId: string }) {
  const { t } = useTranslation();
  const me = useMe();
  const periods = me.school.gradingPeriods;
  const [periodId, setPeriodId] = useState(() => periodOn(periods, me.today)?.id ?? "");
  const book = useSectionGradebook(sectionId, periodId);
  const pickerId = useId();
  const period = periods.find((p) => p.id === periodId);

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
      description={t("classes.gradebook.howTo")}
      actions={
        <div className="flex flex-wrap items-center gap-2">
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
          <Button variant="outline" size="sm" onClick={download} disabled={!book.data}>
            <DownloadIcon aria-hidden />
            {t("classes.gradebook.export")}
          </Button>
        </div>
      }
    >
      {book.data ? <GradebookGrid book={book.data} today={me.today} /> : <ListSkeleton rows={8} />}
    </PageSection>
  );
}
