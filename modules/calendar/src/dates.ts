// Local-time date maths for the calendar views. Days start at local midnight.
export type View = "month" | "week" | "agenda";

/** The agenda shows six weeks: what most people need is "what's next". */
const AGENDA_DAYS = 42;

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

/** The days a view shows: [start, end). Month view fills whole weeks around the month. */
export function viewRange(view: View, cursor: Date): { start: Date; end: Date } {
  if (view === "week") {
    const start = startOfWeek(cursor);
    return { start, end: addDays(start, 7) };
  }
  if (view === "agenda") {
    const start = startOfDay(cursor);
    return { start, end: addDays(start, AGENDA_DAYS) };
  }
  const first = new Date(cursor.getFullYear(), cursor.getMonth(), 1);
  const start = startOfWeek(first);
  const last = new Date(cursor.getFullYear(), cursor.getMonth() + 1, 0);
  return { start, end: addDays(startOfWeek(last), 7) };
}

/** The cursor one step back (-1) or forward (+1) in a view. */
export function step(view: View, cursor: Date, dir: 1 | -1): Date {
  if (view === "week") return addDays(cursor, 7 * dir);
  if (view === "agenda") return addDays(cursor, AGENDA_DAYS * dir);
  return new Date(cursor.getFullYear(), cursor.getMonth() + dir, 1);
}

export function days(start: Date, end: Date): Date[] {
  const out: Date[] = [];
  for (let d = start; d < end; d = addDays(d, 1)) out.push(d);
  return out;
}
