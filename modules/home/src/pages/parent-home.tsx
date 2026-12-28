import { errorKind, type ModuleManifest } from "@school-os/contract";
import { useNavigate } from "@tanstack/react-router";
import { useTranslation } from "react-i18next";
import { ListSkeleton } from "@school-os/ui/components/list-skeleton";
import { Page, PageHeader } from "@school-os/ui/components/page";
import { QueryError } from "@school-os/ui/components/query-error";
import { firstName, greetingKey, longDate } from "@school-os/ui/lib/format";

import { useMe, useParentHome } from "../hooks.ts";
import { ChildSwitcher } from "../widgets/child-switcher.tsx";
import { FamilyProvider } from "../widgets/family.tsx";
import { HomeWidgets } from "../widgets/home-widgets.tsx";
import { LeftNote } from "../widgets/left-note.tsx";

/**
 * A parent opens to all their children together, and can pick one (issue 768). The widgets share one
 * request, so when it fails the page says so once.
 */
export function ParentHome({
  studentId,
  manifests,
}: {
  studentId?: string | undefined;
  manifests: readonly ModuleManifest[];
}) {
  const { t } = useTranslation();
  const me = useMe();
  const navigate = useNavigate();
  const home = useParentHome();
  const picked = me.students.find((s) => s.id === studentId);
  const only = picked ?? (me.students.length === 1 ? me.students[0] : undefined);

  return (
    <Page>
      <PageHeader
        title={t(greetingKey(), { name: firstName(me.person) })}
        description={longDate(me.today)}
      />
      <ChildSwitcher
        students={me.students}
        all={t("home.family.all")}
        value={picked?.id ?? "all"}
        onChange={(id) => void navigate({ to: "/", search: id === "all" ? {} : { student: id } })}
      />
      {only?.left && <LeftNote>{t("home.left.child", { name: firstName(only) })}</LeftNote>}
      {me.students.length === 0 ? (
        <p>{t("home.parent.noChildren")}</p>
      ) : home.data ? (
        <FamilyProvider data={home.data} picked={picked}>
          <HomeWidgets manifests={manifests} home="parent" />
        </FamilyProvider>
      ) : home.isError ? (
        <QueryError kind={errorKind(home.error)} onRetry={home.refetch} />
      ) : (
        <ListSkeleton rows={5} />
      )}
    </Page>
  );
}
