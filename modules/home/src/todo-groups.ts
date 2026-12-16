import type { TodoItem } from "@school-os/contract";
import { addDays } from "@school-os/ui/lib/format";

/** Without a limit, show this many days ahead and fold the rest behind "Show more". */
const HORIZON_DAYS = 7;

/** One stop on the to-do timeline: all missing work, or the work due on one day (YYYY-MM-DD). */
export type TodoGroup = { key: string; missing: boolean; items: TodoItem[] };

/** Open work, missing first, then one group per due day, earliest first. */
export function groupByDay(items: TodoItem[]): TodoGroup[] {
  const open = items
    .filter((i) => i.state !== "done")
    .sort((a, b) => a.lineItem.dueAt.localeCompare(b.lineItem.dueAt));
  const groups: TodoGroup[] = [];
  const missing = open.filter((i) => i.state === "overdue");
  if (missing.length) groups.push({ key: "missing", missing: true, items: missing });
  for (const item of open) {
    if (item.state === "overdue") continue;
    const day = item.lineItem.dueAt.slice(0, 10);
    const last = groups.at(-1);
    if (last && last.key === day) last.items.push(item);
    else groups.push({ key: day, missing: false, items: [item] });
  }
  return groups;
}

/**
 * Which groups to show. With a limit (home widgets), cut to that many rows across groups.
 * Otherwise show missing work and the next HORIZON_DAYS days, and count the rows left out.
 */
export function visibleGroups(
  all: TodoGroup[],
  { today, limit, showAll }: { today: string; limit?: number | undefined; showAll: boolean },
): { groups: TodoGroup[]; hidden: number } {
  if (limit) {
    const groups = all.reduce<TodoGroup[]>((kept, g) => {
      const room = limit - kept.reduce((n, k) => n + k.items.length, 0);
      return room > 0 ? [...kept, { ...g, items: g.items.slice(0, room) }] : kept;
    }, []);
    return { groups, hidden: 0 };
  }
  if (showAll) return { groups: all, hidden: 0 };
  const horizon = addDays(today, HORIZON_DAYS);
  const groups = all.filter((g) => g.missing || g.key <= horizon);
  const hidden = all.slice(groups.length).reduce((n, g) => n + g.items.length, 0);
  return { groups, hidden };
}
