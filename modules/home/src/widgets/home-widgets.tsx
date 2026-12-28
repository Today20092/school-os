import { homeLayout, type HomeKind, type ModuleManifest } from "@school-os/contract";
import { Suspense } from "react";
import { ListSkeleton } from "@school-os/ui/components/list-skeleton";
import { cn } from "@school-os/ui/lib/utils";

import { useMe } from "../hooks.ts";

/** The widgets the modules supply for one Home, in their order: one column on a phone, two on a laptop. */
export function HomeWidgets({
  manifests,
  home,
}: {
  manifests: readonly ModuleManifest[];
  home: HomeKind;
}) {
  const me = useMe();
  return (
    <div className="grid grid-cols-1 items-start gap-8 lg:grid-cols-2">
      {homeLayout(manifests, me.person, home).map(({ id, width, component: Widget }) => (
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
  );
}
