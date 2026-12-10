import type { SectionId } from "@school-os/contract";
import { Link } from "@tanstack/react-router";
import { PlusIcon } from "lucide-react";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { Button } from "@school-os/ui/components/button";
import { ErrorText } from "@school-os/ui/components/error-text";
import { WorkKindIcon } from "@school-os/ui/components/work-kind";
import { ListSkeleton } from "@school-os/ui/components/list-skeleton";
import { PageSection } from "@school-os/ui/components/page";
import { shortDate } from "@school-os/ui/lib/format";

import { useAssignments } from "../hooks.ts";
import { AssignmentForm } from "./assignment-form.tsx";

/** The class's Assignments tab: newest due date first, with how many students turned each in. */
export function AssignmentsPage({ sectionId }: { sectionId: SectionId }) {
  const { t } = useTranslation();
  const work = useAssignments(sectionId);
  const [creating, setCreating] = useState(false);
  if (work.isError)
    return (
      <div className="flex flex-col items-start gap-2">
        <ErrorText>{t("classes.assignments.loadFailed")}</ErrorText>
        <Button variant="outline" onClick={() => void work.refetch()}>
          {t("appError.retry")}
        </Button>
      </div>
    );
  if (!work.data) return <ListSkeleton rows={6} />;
  const { assignments, categories, students } = work.data;
  return (
    <PageSection title={t("classes.tabs.assignments")} className="max-w-3xl">
      <div className="flex justify-end">
        <Button onClick={() => setCreating(true)}>
          <PlusIcon data-icon="inline-start" />
          {t("work.new")}
        </Button>
      </div>
      {creating && (
        <AssignmentForm
          sectionId={sectionId}
          categories={categories}
          open
          onOpenChange={setCreating}
        />
      )}
      {assignments.length === 0 ? (
        <p className="text-sm text-muted-foreground">{t("classes.assignments.none")}</p>
      ) : (
        <ul className="flex flex-col divide-y rounded-xl border bg-card">
          {assignments.map(({ assignment: { lineItem: item }, turnedIn }) => (
            <li key={item.id} className="relative flex flex-wrap items-center gap-x-3 gap-y-1 p-3">
              <WorkKindIcon kind={item.kind} />
              <span className="flex min-w-0 flex-1 flex-col">
                {/* The whole row opens the grading screen. */}
                <Link
                  to="/classes/$sectionId/assignments/$assignmentId"
                  params={{ sectionId, assignmentId: item.id }}
                  className="font-medium after:absolute after:inset-0 hover:underline"
                  dir="auto"
                >
                  {item.title}
                </Link>
                <span className="text-sm text-muted-foreground">
                  {t(`work.kind.${item.kind}`)} ·{" "}
                  {t("classes.assignments.due", { date: shortDate(item.dueAt) })} ·{" "}
                  {t("classes.assignments.outOf", { points: item.pointsPossible })}
                </span>
              </span>
              <span className="text-sm text-muted-foreground tabular-nums">
                {t("classes.assignments.turnedIn", { done: turnedIn, total: students })}
              </span>
            </li>
          ))}
        </ul>
      )}
    </PageSection>
  );
}
