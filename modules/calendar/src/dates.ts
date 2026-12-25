// Local-time date maths for the calendar views. Days start at local midnight.
import type { CalendarView } from "@school-os/contract";

export type View = CalendarView;

const pad = (n: number) => String(n).padStart(2, "0");
/** A local date as YYYY-MM-DD, the form school dates take. */
export const isoDate = (d: Date) =>
  `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
/** A school date or school-local wall time ("2026-12-11T13:00:00") as a local Date. */
// shortcut: reads school time as the browser's time; fine while the school and its families share a zone.
export const parseLocal = (s: string) => new Date(s.length === 10 ? `${s}T00:00:00` : s);

function startOfDay(d: Date): Date {
  const x = new Date(d);
  x.setHours(0, 0, 0, 0);
  return x;
}

export function addDays(d: Date, n: number): Date {
  const x = new Date(d);
  x.setDate(x.getDate() + n);
  return x;
}

// shortcut: weeks start on Sunday (the pilot is in the US); read the school's setting once there is one.
export function startOfWeek(d: Date): Date {
  const x = startOfDay(d);
  return addDays(x, -x.getDay());
}

export function sameDay(a: Date, b: Date): boolean {
  return a.toDateString() === b.toDateString();
}

/** The days the month grid shows: [start, end), whole weeks around the cursor's month. */
export function monthRange(cursor: Date): { start: Date; end: Date } {
  const first = new Date(cursor.getFullYear(), cursor.getMonth(), 1);
  const last = new Date(cursor.getFullYear(), cursor.getMonth() + 1, 0);
  return { start: startOfWeek(first), end: addDays(startOfWeek(last), 7) };
}

/** The same day `n` months away, or that month's last day when it is shorter. */
export function addMonths(d: Date, n: number): Date {
  const last = new Date(d.getFullYear(), d.getMonth() + n + 1, 0).getDate();
  return new Date(d.getFullYear(), d.getMonth() + n, Math.min(d.getDate(), last));
}

export function days(start: Date, end: Date): Date[] {
  const out: Date[] = [];
  for (let d = start; d < end; d = addDays(d, 1)) out.push(d);
  return out;
}

/** The day a key moves the month grid's selection to, or undefined. Left and right follow the reading direction. */
export function keyTarget(key: string, from: Date, rtl: boolean): Date | undefined {
  const side = rtl ? -1 : 1;
  switch (key) {
    case "ArrowLeft":
      return addDays(from, -side);
    case "ArrowRight":
      return addDays(from, side);
    case "ArrowUp":
      return addDays(from, -7);
    case "ArrowDown":
      return addDays(from, 7);
    case "Home":
      return startOfWeek(from);
    case "End":
      return addDays(startOfWeek(from), 6);
    case "PageUp":
      return addMonths(from, -1);
    case "PageDown":
      return addMonths(from, 1);
    default:
      return undefined;
  }
}

/** Which heading of "Coming up" a day from today on goes under. */
export function weekGroup(day: Date, today: Date): "thisWeek" | "nextWeek" | "later" {
  const week = (d: Date) => isoDate(startOfWeek(d));
  if (week(day) === week(today)) return "thisWeek";
  return week(day) === week(addDays(today, 7)) ? "nextWeek" : "later";
}

/**
 * A shared event's form fields as stored wall times (issue 360). No start time means all day; an
 * empty end takes the start's date or time. `null` when it would end before it starts.
 */
export function eventTimes(f: {
  allDay: boolean;
  startDate: string;
  startTime: string;
  endDate: string;
  endTime: string;
}) {
  const allDay = f.allDay || !f.startTime;
  const at = (date: string, time: string) => `${date}T${allDay ? "00:00" : time}:00`;
  const startsAt = at(f.startDate, f.startTime);
  const endsAt = at(f.endDate || f.startDate, f.endTime || f.startTime);
  return endsAt < startsAt ? null : { allDay, startsAt, endsAt };
}
