import { describe, expect, it } from "vitest";
import { CalendarEvent, SectionId } from "@school-os/contract";
import {
  calendarItems,
  calendarKeys,
  eventsOn,
  byListedDay,
  forChild,
  OTHER_TEACHERS_CAL_KEY,
  type CalendarScope,
} from "./calendar-model.ts";

const event = (over: Record<string, unknown>) =>
  CalendarEvent.parse({
    id: "e-1",
    schoolId: "school-1",
    title: "Test",
    startsAt: "2026-12-09T09:00:00",
    endsAt: "2026-12-09T10:00:00",
    allDay: false,
    audience: { scope: "school" },
    kind: "event",
    ...over,
  });

const staff: CalendarScope = { byChild: false, sections: [], students: [] };
const parent: CalendarScope = {
  byChild: true,
  sections: [{ id: "s-math", studentIds: ["kid-a", "kid-b"] }],
  students: [
    { id: "kid-a", gradeLevel: 4 },
    { id: "kid-b", gradeLevel: 6 },
  ],
};

describe("calendar keys", () => {
  it("puts personal events on the personal calendar", () => {
    expect(calendarKeys(event({ ownerId: "p-1", kind: "personal" }), staff)).toEqual(["personal"]);
  });

  it("files class events by class for staff and by child for parents", () => {
    const test = event({ audience: { scope: "section", sectionId: "s-math" } });
    expect(calendarKeys(test, staff)).toEqual(["section:s-math"]);
    expect(calendarKeys(test, parent)).toEqual(["student:kid-a", "student:kid-b"]);
  });

  it("files work on a child's own due date under that child only (issue 309)", () => {
    const due = event({
      audience: { scope: "section", sectionId: "s-math" },
      kind: "due",
      studentIds: ["kid-b"],
    });
    expect(calendarKeys(due, parent)).toEqual(["student:kid-b"]);
    // The class's date a teacher-parent keeps is for none of their children.
    expect(calendarKeys({ ...due, studentIds: [] }, parent)).toEqual(["school"]);
  });

  it("files a group's meeting under the children in the group (issue 510)", () => {
    const meeting = event({ kind: "meeting", studentIds: ["kid-a"] });
    expect(calendarKeys(meeting, parent)).toEqual(["student:kid-a"]);
    expect(calendarKeys(meeting, staff)).toEqual(["school"]);
  });

  it("falls back to the school calendar when no child matches", () => {
    const other = event({ audience: { scope: "section", sectionId: "s-art" } });
    expect(calendarKeys(other, parent)).toEqual(["school"]);
    expect(calendarKeys(event({ audience: { scope: "grade", gradeLevel: 9 } }), parent)).toEqual([
      "school",
    ]);
  });

  it("files grade events under the children in that grade", () => {
    const trip = event({ audience: { scope: "grade", gradeLevel: 6 } });
    expect(calendarKeys(trip, parent)).toEqual(["student:kid-b"]);
    expect(calendarKeys(trip, staff)).toEqual(["school"]);
  });

  it("files only selected other-teacher classes under the other-teachers calendar", () => {
    const selected = event({
      audience: { scope: "section", sectionId: "s-selected" },
    });
    const unselected = event({
      audience: { scope: "section", sectionId: "s-unselected" },
    });
    const scope: CalendarScope = {
      byChild: false,
      sections: [{ id: SectionId.parse("s-own"), studentIds: [] }],
      students: [],
      otherSectionIds: [SectionId.parse("s-selected")],
    };
    expect(calendarKeys(selected, scope)).toEqual([OTHER_TEACHERS_CAL_KEY]);
    expect(calendarKeys(unselected, scope)).toEqual(["school"]);
  });
});

describe("events by day", () => {
  const long = event({ startsAt: "2026-12-07T00:00:00", endsAt: "2026-12-10T00:00:00" });

  it("lists a long event on every day it spans", () => {
    expect(eventsOn([long], "2026-12-06")).toEqual([]);
    expect(eventsOn([long], "2026-12-08")).toEqual([long]);
    expect(eventsOn([long], "2026-12-10")).toEqual([long]);
  });

  it("lists a long event once: on its first day, or today if it began before", () => {
    const later = event({
      id: "later",
      startsAt: "2026-12-09T09:00:00",
      endsAt: "2026-12-09T10:00:00",
    });
    expect(byListedDay([later, long], "2026-12-01")).toEqual([
      ["2026-12-07", [long]],
      ["2026-12-09", [later]],
    ]);
    expect(byListedDay([long, later], "2026-12-09")).toEqual([["2026-12-09", [long, later]]]);
  });
});

describe("one child", () => {
  it("keeps the school's events and drops the other child's", () => {
    expect(forChild(["school"], "kid-a")).toBe(true);
    expect(forChild(["personal"], "kid-a")).toBe(true);
    expect(forChild(["student:kid-b"], "kid-a")).toBe(false);
    expect(forChild(["student:kid-a", "student:kid-b"], "kid-a")).toBe(true);
    expect(forChild(["student:kid-b"], undefined)).toBe(true);
  });
});

describe("calendar items", () => {
  const calOf = (e: CalendarEvent) => ({
    key: e.id.startsWith("other") ? OTHER_TEACHERS_CAL_KEY : "school",
  });

  it("gathers other teachers' events where the first of them was", () => {
    const [a, other1, b, other2] = ["a", "other-1", "b", "other-2"].map((id) => event({ id }));
    expect(calendarItems([a!, other1!, b!, other2!], calOf)).toEqual([
      { kind: "event", event: a },
      { kind: "otherTeachers", events: [other1, other2] },
      { kind: "event", event: b },
    ]);
  });

  it("adds no group when there are none", () => {
    expect(calendarItems([], calOf)).toEqual([]);
    const a = event({ id: "a" });
    expect(calendarItems([a], calOf)).toEqual([{ kind: "event", event: a }]);
  });
});
