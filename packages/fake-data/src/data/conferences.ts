// Generated people only. Never load real student, parent or staff data (AGENTS.md).
import { type PersonId } from "@school-os/contract";
import { DEMO, SCHOOL_ID } from "./base.ts";

/** A stored conference slot; `studentId` is set once a family books it (issue 205). */
export type ConferenceSlotRecord = {
  id: string;
  schoolId: string;
  teacherId: PersonId;
  startsAt: string;
  endsAt: string;
  studentId?: PersonId;
};

/** "2026-12-11T13:00:00" plus minutes, as school-local wall time. */
const addMinutes = (wallTime: string, minutes: number) =>
  new Date(Date.parse(`${wallTime}Z`) + minutes * 60_000).toISOString().slice(0, 19);

/**
 * The demo maths teacher's afternoon on conference day, all open: a seeded booking would put a
 * meeting on the fake calendar that the server's calendar doesn't have yet.
 */
export function buildConferenceSlots(): ConferenceSlotRecord[] {
  return Array.from({ length: 8 }, (_, i) => {
    const startsAt = addMinutes("2026-12-11T13:00:00", i * 15);
    return {
      id: `conference-${i + 1}`,
      schoolId: SCHOOL_ID,
      teacherId: DEMO.teacher,
      startsAt,
      endsAt: addMinutes(startsAt, 15),
    };
  });
}
