import type { CalendarEvent, SectionId } from "@school-os/contract";
import { SectionId as SectionIdSchema } from "@school-os/contract";
import type { View } from "./dates.ts";

/** One checkbox in the sidebar: a class, a child (for parents), school events or personal events. */
export type Cal = { key: string; label: string; bg: string; border: string };

/** The choice this browser saved before views were kept on the account. Week is now List (issue 818). */
export function storedView(): View | undefined {
  try {
    const v = localStorage.getItem("calendar-view");
    if (v === "month") return "month";
    return v === "week" || v === "agenda" || v === "list" ? "list" : undefined;
  } catch {
    return undefined;
  }
}

const OTHER_TEACHERS_KEY = "calendar-other-teachers";
/** The sidebar calendar for other teachers' class events, which a teacher may opt into. */
export const OTHER_TEACHERS_CAL_KEY = "other-teachers";

export function storedOtherTeachers(personId: string) {
  try {
    return localStorage.getItem(`${OTHER_TEACHERS_KEY}:${personId}`) === "true";
  } catch {
    return false;
  }
}

export function storedOtherTeacherSections(personId: string): SectionId[] | undefined {
  try {
    const raw = localStorage.getItem(`${OTHER_TEACHERS_KEY}:sections:${personId}`);
    if (raw === null) return undefined;
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return undefined;
    return [
      ...new Set(
        parsed.flatMap((value) => {
          if (typeof value !== "string") return [];
          const result = SectionIdSchema.safeParse(value);
          return result.success ? [result.data] : [];
        }),
      ),
    ];
  } catch {
    return undefined;
  }
}

export function storeOtherTeacherSections(personId: string, sectionIds: readonly SectionId[]) {
  try {
    localStorage.setItem(`${OTHER_TEACHERS_KEY}:sections:${personId}`, JSON.stringify(sectionIds));
  } catch {
    // The selection lasts for this visit if storage is blocked.
  }
}

export const startDay = (e: CalendarEvent) => e.startsAt.slice(0, 10);
export const endDay = (e: CalendarEvent) => e.endsAt.slice(0, 10);

/** What decides which calendars an event is on: a parent filters by child, everyone else by class. */
export type CalendarScope = {
  byChild: boolean;
  sections: readonly { id: string; studentIds: readonly string[] }[];
  students: readonly { id: string; gradeLevel?: number | null | undefined }[];
  /** Exact other-teacher section IDs selected for display. */
  otherSectionIds?: readonly SectionId[];
};

/** The calendars an event belongs to. A class test for two of a parent's children is on both. */
export function calendarKeys(e: CalendarEvent, scope: CalendarScope): string[] {
  if (e.ownerId) return ["personal"];
  const a = e.audience;
  if (a.scope === "section") {
    if (
      scope.otherSectionIds?.includes(a.sectionId) &&
      !scope.sections.some((s) => s.id === a.sectionId)
    )
      return [OTHER_TEACHERS_CAL_KEY];
    if (
      scope.otherSectionIds &&
      !scope.sections.some((s) => s.id === a.sectionId) &&
      !scope.otherSectionIds.includes(a.sectionId)
    )
      return ["school"];
    if (!scope.byChild) return [`section:${a.sectionId}`];
    // Work on a child's own due date belongs to that child only (issue 309).
    const kids = e.studentIds ?? scope.sections.find((s) => s.id === a.sectionId)?.studentIds ?? [];
    return kids.length ? kids.map((id) => `student:${id}`) : ["school"];
  }
  if (a.scope === "grade" && scope.byChild) {
    const kids = scope.students.filter((s) => s.gradeLevel === a.gradeLevel);
    if (kids.length) return kids.map((s) => `student:${s.id}`);
  }
  // A group's meeting names the children in the group (issue 510).
  if (scope.byChild && e.studentIds?.length) return e.studentIds.map((id) => `student:${id}`);
  return ["school"];
}

/** Events on a school date (YYYY-MM-DD), counting every day a long event spans. */
export const eventsOn = (events: readonly CalendarEvent[], iso: string) =>
  events.filter((e) => startDay(e) <= iso && iso <= endDay(e));

/** Whether a parent who picked one child still sees an event with these keys: the school's stay. */
export const forChild = (keys: readonly string[], childId: string | undefined) =>
  childId === undefined ||
  !keys.some((k) => k.startsWith("student:")) ||
  keys.includes(`student:${childId}`);

/**
 * Events by the day "Coming up" lists them on: the first day, or `from` for one that started
 * before it and is still going on, so a long event is listed once and nobody misses it.
 */
export function byListedDay(events: readonly CalendarEvent[], from: string) {
  const byDay = new Map<string, CalendarEvent[]>();
  for (const e of [...events].sort((a, b) => a.startsAt.localeCompare(b.startsAt))) {
    const day = startDay(e) < from ? from : startDay(e);
    const list = byDay.get(day);
    if (list) list.push(e);
    else byDay.set(day, [e]);
  }
  return [...byDay].sort(([a], [b]) => a.localeCompare(b));
}

/** One row or chip on a day: an event, or every event from other teachers' classes together. */
export type CalendarItem =
  | { kind: "event"; event: CalendarEvent }
  | { kind: "otherTeachers"; events: CalendarEvent[] };

/** A day's events in order, with other teachers' gathered where the first of them was. */
export function calendarItems(
  events: readonly CalendarEvent[],
  calOf: (event: CalendarEvent) => Pick<Cal, "key">,
): CalendarItem[] {
  const others: CalendarEvent[] = [];
  const items: CalendarItem[] = [];
  for (const event of events) {
    if (calOf(event).key !== OTHER_TEACHERS_CAL_KEY) items.push({ kind: "event", event });
    else if (others.push(event) === 1) items.push({ kind: "otherTeachers", events: others });
  }
  return items;
}
