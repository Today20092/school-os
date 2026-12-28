import { useTranslation } from "react-i18next";
import { errorKind } from "@school-os/contract";
import { QueryError } from "@school-os/ui/components/query-error";
import { relativeDay } from "@school-os/ui/lib/format";
import { eventKindIcon } from "@school-os/ui/lib/icons";

import { useMe, useStepNeeds } from "../hooks.ts";
import { useMemoNeedRows } from "./memo-needs.tsx";
import { NeedsYou, type NeedRow } from "./needs-you.tsx";

/** Your project steps for "Needs you": late, or due by tomorrow (issue 842). */
export function useStepNeedRows() {
  const { t } = useTranslation();
  const { today } = useMe();
  const needs = useStepNeeds();
  // Said, never left out: nobody may think nothing waits because it couldn't be read.
  const error = needs.isError && (
    <QueryError kind={errorKind(needs.error)} onRetry={needs.refetch} />
  );
  if (!needs.data) return { rows: [], isPending: needs.isPending, error };
  const rows = needs.data.map(({ projectId, projectTitle, step }): NeedRow => {
    const late = !!step.dueOn && step.dueOn < today;
    return {
      id: step.id,
      kind: "step",
      icon: eventKindIcon.project,
      tone: late ? "warning" : undefined,
      title: <bdi>{step.title}</bdi>,
      detail: (
        <>
          <bdi>{projectTitle}</bdi>
          {step.dueOn && (
            <>
              {" · "}
              {t(late ? "home.needs.stepLate" : "home.needs.stepDue", {
                when: relativeDay(step.dueOn, today),
              })}
            </>
          )}
        </>
      ),
      link: { to: "/projects", search: { open: projectId } },
    };
  });
  return { rows, isPending: false, error };
}

/** For a Home with no other list: shown only when a step or something in the memo waits. */
export function OfficeNeeds() {
  const steps = useStepNeedRows();
  const memo = useMemoNeedRows();
  const rows = [...steps.rows, ...memo.rows];
  const error = (steps.error || memo.error) && (
    <>
      {steps.error}
      {memo.error}
    </>
  );
  return (rows.length > 0 || error) && <NeedsYou rows={rows} error={error} />;
}
