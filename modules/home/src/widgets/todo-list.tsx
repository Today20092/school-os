import type { TodoItem } from "@school-os/contract";
import { Link } from "@tanstack/react-router";
import { ChevronDownIcon, ChevronRightIcon } from "lucide-react";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { Button } from "@school-os/ui/components/button";
import {
  Timeline,
  TimelineContent,
  TimelineIndicator,
  TimelineItem,
  TimelineTitle,
} from "@school-os/ui/components/timeline";
import { WorkKindIcon } from "@school-os/ui/components/work-kind";
import { statusIcon } from "@school-os/ui/lib/icons";

import { longDate, relativeDay } from "@school-os/ui/lib/format";
import { groupByDay, visibleGroups, type TodoGroup } from "../todo-groups.ts";

/**
 * Due and missing work as a timeline: one stop per day, so a student sees what is late,
 * what is due today, and what comes next without reading a badge on every row.
 */
export function TodoList({
  items,
  today,
  limit,
  studentId,
}: {
  items: TodoItem[];
  today: string;
  limit?: number;
  /** A parent's child, so the link opens that child's grades. */
  studentId?: string | undefined;
}) {
  const { t } = useTranslation();
  const [showAll, setShowAll] = useState(false);
  const all = groupByDay(items);

  if (all.length === 0) {
    return (
      <p className="flex items-center gap-2 rounded-xl border border-dashed p-4 text-sm text-muted-foreground">
        <statusIcon.success className="size-4 text-success" aria-hidden />
        {t("todo.allDone")}
      </p>
    );
  }

  const { groups, hidden } = visibleGroups(all, { today, limit, showAll });

  return (
    <div className="flex flex-col gap-4">
      <Timeline className="[--timeline-indicator:--spacing(8)]">
        {groups.map((g) => (
          <TimelineItem key={g.key} className="pb-5">
            <DayIndicator group={g} today={today} />
            <TimelineContent className="gap-2">
              <TimelineTitle className="flex flex-wrap items-baseline gap-x-2">
                {g.missing ? (
                  <span className="font-medium text-destructive">{t("todo.state.overdue")}</span>
                ) : (
                  <>
                    <span className="font-medium">{longDate(g.key)}</span>
                    <span className="text-muted-foreground">
                      {g.key === today ? t("todo.state.dueToday") : relativeDay(g.key, today)}
                    </span>
                  </>
                )}
              </TimelineTitle>
              <ul className="flex flex-col divide-y overflow-hidden rounded-xl border bg-card text-base">
                {g.items.map((item) => (
                  <li key={item.lineItem.id}>
                    <Link
                      to="/work/$assignmentId"
                      params={{ assignmentId: item.lineItem.id }}
                      search={{ student: studentId }}
                      className="flex items-center gap-3 p-3 outline-none hover:bg-muted/60 focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset"
                    >
                      <WorkKindIcon kind={item.lineItem.kind} />
                      <div className="flex min-w-0 flex-1 flex-col">
                        <span className="truncate font-medium">{item.lineItem.title}</span>
                        <span className="text-sm text-muted-foreground">
                          {t(`work.kind.${item.lineItem.kind}`)} · {item.section.courseName}
                          {/* Missing work spans many days, so say how late each one is. */}
                          {g.missing && ` · ${relativeDay(item.lineItem.dueAt, today)}`}
                        </span>
                      </div>
                      <ChevronRightIcon
                        className="size-4 shrink-0 text-muted-foreground rtl:rotate-180"
                        aria-hidden
                      />
                    </Link>
                  </li>
                ))}
              </ul>
            </TimelineContent>
          </TimelineItem>
        ))}
      </Timeline>
      {(hidden > 0 || showAll) && !limit && (
        <Button variant="ghost" className="self-start" onClick={() => setShowAll((v) => !v)}>
          <ChevronDownIcon
            data-icon="inline-start"
            aria-hidden
            className={showAll ? "rotate-180" : undefined}
          />
          {showAll ? t("todo.showLess") : t("todo.showMore", { count: hidden })}
        </Button>
      )}
    </div>
  );
}

/** Missing is red with its alert shape, today amber with its warning shape; later days are a plain dot. */
function DayIndicator({ group, today }: { group: TodoGroup; today: string }) {
  if (group.missing)
    return (
      <TimelineIndicator className="border-0 bg-destructive text-destructive-foreground">
        <statusIcon.destructive />
      </TimelineIndicator>
    );
  if (group.key === today)
    return (
      <TimelineIndicator className="border-0 bg-warning text-warning-foreground">
        <statusIcon.warning />
      </TimelineIndicator>
    );
  return <TimelineIndicator />;
}
