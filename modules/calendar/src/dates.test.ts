import { describe, expect, it } from "vitest";
import {
  days,
  eventTimes,
  isoDate,
  keyTarget,
  monthRange,
  parseLocal,
  weekGroup,
} from "./dates.ts";

describe("month grid", () => {
  it("fills whole weeks around the month", () => {
    const { start, end } = monthRange(new Date(2026, 11, 9));
    expect([isoDate(start), isoDate(end)]).toEqual(["2026-11-29", "2027-01-03"]);
    expect(days(start, end)).toHaveLength(35);
    expect(isoDate(parseLocal("2026-12-09"))).toBe("2026-12-09");
  });

  it("moves by key, following the reading direction", () => {
    const from = new Date(2026, 11, 9);
    const at = (key: string, rtl = false) => {
      const d = keyTarget(key, from, rtl);
      return d && isoDate(d);
    };
    expect([at("ArrowLeft"), at("ArrowRight")]).toEqual(["2026-12-08", "2026-12-10"]);
    expect([at("ArrowLeft", true), at("ArrowRight", true)]).toEqual(["2026-12-10", "2026-12-08"]);
    expect([at("ArrowUp"), at("ArrowDown")]).toEqual(["2026-12-02", "2026-12-16"]);
    expect([at("Home"), at("End")]).toEqual(["2026-12-06", "2026-12-12"]);
    expect([at("PageUp"), at("PageDown")]).toEqual(["2026-11-09", "2027-01-09"]);
    expect(at("Enter")).toBeUndefined();
    const jan31 = keyTarget("PageDown", new Date(2027, 0, 31), false);
    expect(jan31 && isoDate(jan31)).toBe("2027-02-28");
  });

  it("groups days by the school's week, Sunday first", () => {
    const today = new Date(2026, 11, 9);
    expect(weekGroup(new Date(2026, 11, 12), today)).toBe("thisWeek");
    expect(weekGroup(new Date(2026, 11, 13), today)).toBe("nextWeek");
    expect(weekGroup(new Date(2026, 11, 20), today)).toBe("later");
  });
});

describe("a shared event's times (issue 360)", () => {
  const day = { startDate: "2026-12-14", endDate: "", startTime: "", endTime: "" };
  it("makes an event with no start time, or ticked all day, last whole days", () => {
    const whole = { allDay: true, startsAt: "2026-12-14T00:00:00", endsAt: "2026-12-14T00:00:00" };
    expect(eventTimes({ ...day, allDay: false })).toEqual(whole);
    expect(eventTimes({ ...day, allDay: true, startTime: "09:00", endTime: "08:00" })).toEqual(
      whole,
    );
  });
  it("keeps the times of a timed event, and an empty end takes the start", () => {
    expect(
      eventTimes({
        ...day,
        allDay: false,
        startTime: "09:00",
        endDate: "2026-12-15",
        endTime: "11:30",
      }),
    ).toEqual({ allDay: false, startsAt: "2026-12-14T09:00:00", endsAt: "2026-12-15T11:30:00" });
    expect(eventTimes({ ...day, allDay: false, startTime: "09:00" })).toEqual({
      allDay: false,
      startsAt: "2026-12-14T09:00:00",
      endsAt: "2026-12-14T09:00:00",
    });
  });
  it("refuses an event that ends before it starts", () => {
    expect(eventTimes({ ...day, allDay: false, startTime: "09:00", endTime: "08:00" })).toBeNull();
    expect(eventTimes({ ...day, allDay: true, endDate: "2026-12-13" })).toBeNull();
  });
});
