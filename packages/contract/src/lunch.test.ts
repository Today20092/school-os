import { expect, it } from "vitest";
import { lunchClosesAt, lunchDeadline, USUAL_LUNCH_CLOSING } from "./modules/lunch.ts";

it("starts a new week from the school's rule, always in the seven days before it", () => {
  const monday = "2026-12-14";
  expect(lunchDeadline(USUAL_LUNCH_CLOSING.week, monday)).toBe("2026-12-11T12:00");
  const on = (weekday: number, startsOn = monday) =>
    lunchDeadline({ kind: "week", weekday, time: "09:00" }, startsOn);
  expect(on(1)).toBe("2026-12-07T09:00");
  expect(on(7)).toBe("2026-12-13T09:00");
  expect(on(5, "2027-01-03")).toBe("2027-01-01T09:00");
  expect(lunchDeadline(USUAL_LUNCH_CLOSING.day, monday)).toEqual(USUAL_LUNCH_CLOSING.day);
});

it("closes a day by its week, by itself, or at a later late-order time", () => {
  const deadline = "2026-12-11T12:00";
  expect(lunchClosesAt({ deadline }, "2026-12-16")).toBe(deadline);
  expect(lunchClosesAt({ deadline, reopenUntil: "2026-12-11T11:00" }, "2026-12-16")).toBe(deadline);
  const day = { kind: "day", day: "before", time: "15:00" } as const;
  expect(lunchClosesAt({ deadline: day }, "2027-01-01")).toBe("2026-12-31T15:00");
  expect(lunchClosesAt({ deadline: { ...day, day: "same" } }, "2027-01-01")).toBe(
    "2027-01-01T15:00",
  );
});
