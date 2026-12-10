// The server's one clock, and the school's own day and wall time. Everything that asks "now" or
// "today" reads it here, so a test can pin it (to the fake school's 2026-12-09, or past a due date).
import { ORPCError } from "@orpc/server";
import { schoolSchema as t, type SchoolDb } from "./db/index.ts";

let pinned: Date | undefined;

/** The current instant. */
export const now = () => pinned ?? new Date();

/** Tests only: pins the clock to an instant; undefined goes back to the real time. */
export function setNow(at: Date | string | undefined) {
  pinned = at === undefined ? undefined : new Date(at);
}

/** The day in a time zone, "2026-12-09". */
export const todayIn = (timeZone: string) =>
  new Intl.DateTimeFormat("en-CA", { timeZone }).format(now());

/** Wall-clock time in a time zone, written like the contract's times: "2026-12-09T08:30:00". */
export const wallTimeIn = (timeZone: string) =>
  new Intl.DateTimeFormat("sv-SE", { timeZone, dateStyle: "short", timeStyle: "medium" })
    .format(now())
    .replace(" ", "T");

/** A date `days` after `date` (negative for before), both "2026-12-09". */
export const addDays = (date: string, days: number) =>
  new Date(Date.parse(`${date}T00:00:00Z`) + days * 86_400_000).toISOString().slice(0, 10);

/** The school this database belongs to. */
export async function school(db: SchoolDb) {
  const [row] = await db.select().from(t.school);
  if (!row) throw new ORPCError("INTERNAL_SERVER_ERROR", { message: "School not seeded." });
  return row;
}

/** The day the school is on, in its own time zone. */
export const schoolToday = async (db: SchoolDb) => todayIn((await school(db)).timeZone);

/** The school's wall-clock time now. */
export const schoolNow = async (db: SchoolDb) => wallTimeIn((await school(db)).timeZone);
