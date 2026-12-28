import { errorKind, hasRole, type MyAbsence, type Person } from "@school-os/contract";
import type { ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { AbsenceReason, toldOffice, useMyAbsences } from "@school-os/module-attendance";
import { PageSection } from "@school-os/ui/components/page";
import { QueryError } from "@school-os/ui/components/query-error";
import { firstName } from "@school-os/ui/lib/format";

import { useMe } from "../hooks.ts";
import { Attention, type AttentionItem } from "./attention.tsx";

/** The row that tells a parent their child is away today and takes the reason (issue 769). */
export function useAbsenceItem() {
  const { t } = useTranslation();
  return (
    child: Person,
    away: MyAbsence | undefined,
    message?: ReactNode,
    ready?: boolean,
  ): AttentionItem | undefined => {
    // Nobody is asked for a reason the office has already written down.
    if (!away?.status || (away.officeKnows && !toldOffice(away))) return undefined;
    const name = firstName(child);
    return {
      id: `absent-${child.id}`,
      tone: toldOffice(away) ? "done" : "urgent",
      title: t(`home.parent.${away.status}Today`, { name }),
      body: (
        <AbsenceReason
          // Another day starts closed and empty: yesterday's words are never today's reason.
          key={away.date}
          studentId={child.id}
          name={name}
          absence={away}
          message={message}
          ready={ready}
        />
      ),
    };
  };
}

/** On a staff Home: only that their own child is away today, and the reason. Otherwise nothing. */
export function OwnChildAway() {
  const { t } = useTranslation();
  const me = useMe();
  const item = useAbsenceItem();
  const children = hasRole(me.person, "parent") ? me.students.filter((s) => !s.left) : [];
  const absences = useMyAbsences(children.map((c) => c.id));
  const failed = absences.filter((a) => a.isLoadingError);
  const items = children
    .map((child, i) => item(child, absences[i]?.data))
    .filter((i) => i !== undefined);
  if (items.length === 0 && failed.length === 0) return null;
  return (
    <PageSection title={t("home.ownChild")}>
      {failed[0] && (
        <QueryError
          kind={errorKind(failed[0].error)}
          onRetry={() => failed.map((a) => a.refetch())}
        />
      )}
      {items.length > 0 && <Attention items={items} />}
    </PageSection>
  );
}
