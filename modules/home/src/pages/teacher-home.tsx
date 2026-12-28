import type { ModuleManifest } from "@school-os/contract";
import { useTranslation } from "react-i18next";
import { Page, PageHeader } from "@school-os/ui/components/page";
import { firstName, greetingKey, longDate } from "@school-os/ui/lib/format";

import { OwnChildAway } from "../widgets/absence-item.tsx";
import { HomeWidgets } from "../widgets/home-widgets.tsx";
import { StaffAlerts } from "../widgets/staff-alerts.tsx";
import { useMe } from "../hooks.ts";

/**
 * A teacher's Home is the widgets the modules supply for it (issue 766): the countdown, "Needs you",
 * news and links by default. Arranging them comes later (issues 439 and 440).
 */
export function TeacherHome({ manifests }: { manifests: readonly ModuleManifest[] }) {
  const { t } = useTranslation();
  const me = useMe();
  return (
    <Page>
      <PageHeader
        title={t(greetingKey(), { name: firstName(me.person) })}
        description={longDate(me.today)}
      />
      <StaffAlerts />
      <OwnChildAway />
      <HomeWidgets manifests={manifests} home="teacher" />
    </Page>
  );
}
