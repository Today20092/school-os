import { Link, type LinkProps } from "@tanstack/react-router";
import { ChevronRightIcon, type LucideIcon } from "lucide-react";
import { useState, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { Badge } from "@school-os/ui/components/badge";
import { Button } from "@school-os/ui/components/button";
import { IconTile } from "@school-os/ui/components/icon-tile";
import { ListSkeleton } from "@school-os/ui/components/list-skeleton";
import { PageSection } from "@school-os/ui/components/page";

import { Attention, type AttentionItem } from "./attention.tsx";

/** Rows shown before "Show all", so the rest of Home stays near the top. */
const SHOWN = 5;

export type NeedRow = {
  id: string;
  /** Stable, so a person can turn a kind of row off (issue 438). */
  kind:
    | "attendance"
    | "family"
    | "staffHub"
    | "grading"
    | "memo"
    | "calledOff"
    | "missing"
    | "conference";
  icon: LucideIcon;
  /** Only for a status, such as a register not taken. */
  tone?: "warning" | "destructive" | undefined;
  title: ReactNode;
  detail: ReactNode;
  /** The exact thing the row is about. */
  link: LinkProps;
};

/**
 * The one list of what waits on this person, for every Home. It says nothing waits only when it was
 * given rows and no error: without rows it shows `error`, or a skeleton. `first` comes above the rows:
 * what can't wait, or is done right there.
 */
export function NeedsYou({
  rows,
  error,
  first = [],
}: {
  rows: NeedRow[] | undefined;
  error: ReactNode;
  first?: AttentionItem[];
}) {
  const { t } = useTranslation();
  const [all, setAll] = useState(false);
  const waiting = (rows?.length ?? 0) + first.filter((i) => i.tone !== "done").length;
  return (
    <PageSection
      title={
        <span className="flex items-center gap-2">
          {t("home.needs.title")}
          {waiting > 0 && <Badge variant="secondary">{waiting}</Badge>}
        </span>
      }
    >
      {error}
      {first.length > 0 && <Attention items={first} />}
      {!rows ? (
        !error && <ListSkeleton rows={3} />
      ) : rows.length === 0 ? (
        !error &&
        waiting === 0 && <p className="text-sm text-muted-foreground">{t("home.needs.none")}</p>
      ) : (
        <div className="flex flex-col items-start gap-2">
          <ul className="@container flex w-full flex-col divide-y overflow-hidden rounded-xl border bg-card">
            {(all ? rows : rows.slice(0, SHOWN)).map((row) => (
              <li key={row.id} data-kind={row.kind}>
                <Link
                  {...row.link}
                  className="flex min-h-11 items-center gap-3 p-3 outline-none large-text:@max-[12em]:flex-wrap hover:bg-muted/60 focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset"
                >
                  <IconTile icon={row.icon} tone={row.tone} />
                  <span className="flex min-w-0 flex-1 flex-col wrap-anywhere large-text:@max-[12em]:basis-full">
                    <span className="font-medium">{row.title}</span>
                    <span className="line-clamp-2 text-sm text-muted-foreground">{row.detail}</span>
                  </span>
                  <ChevronRightIcon
                    className="size-4 shrink-0 text-muted-foreground large-text:@max-[12em]:hidden rtl:rotate-180"
                    aria-hidden
                  />
                </Link>
              </li>
            ))}
          </ul>
          {rows.length > SHOWN && (
            <Button
              variant="ghost"
              size="sm"
              className="max-sm:min-h-11"
              aria-expanded={all}
              onClick={() => setAll(!all)}
            >
              {all ? t("home.links.showFewer") : t("home.links.showAll", { count: rows.length })}
            </Button>
          )}
        </div>
      )}
    </PageSection>
  );
}
