import { homeLayout, type ModuleManifest } from "@school-os/contract";
import { Suspense } from "react";
import { useTranslation } from "react-i18next";
import { ListSkeleton } from "@school-os/ui/components/list-skeleton";
import { Page, PageHeader } from "@school-os/ui/components/page";
import { firstName, greetingKey, longDate } from "@school-os/ui/lib/format";
import { cn } from "@school-os/ui/lib/utils";

import { OwnChildAway } from "../widgets/absence-item.tsx";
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
      <div className="grid grid-cols-1 items-start gap-8 lg:grid-cols-2">
        {homeLayout(manifests, me.person, "teacher").map(({ id, width, component: Widget }) => (
          <div
            key={id}
            className={cn("flex min-w-0 flex-col gap-8", width === "wide" && "lg:col-span-2")}
          >
            <Suspense fallback={<ListSkeleton rows={2} />}>
              <Widget />
            </Suspense>
          </div>
        ))}
      </div>
    </Page>
  );
}
