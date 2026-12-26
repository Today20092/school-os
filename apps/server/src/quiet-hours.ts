// Quiet hours (issue 759): when a person's email, phone and Staff Hub notifications wait. Their own
// choice, or the school's start until they make one. Read on the school's clock.
import type { QuietHours } from "@school-os/contract";
import { sql } from "drizzle-orm";
import { person, school } from "./db/school-schema.ts";

/** SQL: the quiet hours of the `person` row, in a query that joins `school`. */
export const quietHoursOf = sql<QuietHours>`coalesce(${person.quietHours}, ${school.quietHours})`;

const DAY = 24 * 60;
const minutes = (time: string) => Number(time.slice(0, 2)) * 60 + Number(time.slice(3, 5));

/** The minutes until these quiet hours end; 0 outside them. `at` is the school's time, "2026-12-09T21:30:00". */
export function quietMinutes(hours: QuietHours, at: string) {
  if (hours.kind === "off") return 0;
  const from = minutes(hours.from);
  const since = (time: string) => (minutes(time) - from + DAY) % DAY;
  return Math.max(0, since(hours.to) - since(at.slice(11, 16)));
}
