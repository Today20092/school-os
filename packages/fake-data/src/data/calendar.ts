// Generated people only. Never load real student, parent or staff data (AGENTS.md).
import { type CalendarEvent, type LineItem, type Project, type Section } from "@school-os/contract";
import { SCHOOL_ID } from "./base.ts";

/** The calendar event of a piece of work, so a student's own due date can move it (issue 197). */
const workEventId = (li: Pick<LineItem, "id" | "kind">) =>
  `${li.kind === "test" ? "event" : "due"}-${li.id}`;

export function buildEvents(
  sections: Section[],
  lineItems: LineItem[],
  staffProjects: Project[],
): CalendarEvent[] {
  const e = (
    id: string,
    title: string,
    startsAt: string,
    endsAt: string,
    kind: CalendarEvent["kind"],
    audience: CalendarEvent["audience"] = { scope: "school" },
    allDay = false,
  ): CalendarEvent => ({
    id,
    schoolId: SCHOOL_ID,
    title,
    startsAt,
    endsAt,
    allDay,
    audience,
    kind,
  });
  // Every piece of work is on the calendar on its due date; tests get a morning slot.
  const tests = lineItems.map((li): CalendarEvent => {
    const day = li.dueAt.slice(0, 10);
    const course = sections.find((s) => s.id === li.sectionId)!.courseName;
    const audience = { scope: "section", sectionId: li.sectionId } as const;
    const event =
      li.kind === "test"
        ? e(
            workEventId(li),
            `${course} test`,
            `${day}T09:00:00`,
            `${day}T10:00:00`,
            "exam",
            audience,
          )
        : e(
            workEventId(li),
            `${course} ${li.kind}: ${li.title}`,
            `${day}T00:00:00`,
            `${day}T23:59:00`,
            "due",
            audience,
            true,
          );
    return { ...event, workKind: li.kind };
  });
  return [
    e(
      "event-conferences",
      "Parent–teacher conferences",
      "2026-12-11T13:00:00",
      "2026-12-11T18:00:00",
      "meeting",
    ),
    e(
      "event-quran",
      "Qur'an recitation competition",
      "2026-12-12T10:00:00",
      "2026-12-12T13:00:00",
      "event",
    ),
    e("event-trip", "7th grade museum trip", "2026-12-15T08:30:00", "2026-12-15T14:30:00", "trip", {
      scope: "grade",
      gradeLevel: 7,
    }),
    e("event-science-fair", "Science fair", "2026-12-17T09:00:00", "2026-12-17T12:00:00", "event"),
    e("event-noon", "Noon dismissal", "2026-12-18T12:00:00", "2026-12-18T12:00:00", "event"),
    e(
      "event-break",
      "Winter break",
      "2026-12-21T00:00:00",
      "2027-01-01T23:59:00",
      "holiday",
      { scope: "school" },
      true,
    ),
    ...tests,
    // Staff project due dates; the calendar shows them to staff only (#31).
    ...staffProjects
      .filter((p) => p.dueOn && p.stage !== "done")
      .map((p) =>
        e(
          `due-${p.id}`,
          p.title,
          `${p.dueOn}T00:00:00`,
          `${p.dueOn}T23:59:00`,
          "project",
          { scope: "school" },
          true,
        ),
      ),
  ];
}
