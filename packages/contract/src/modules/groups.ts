import * as z from "zod";
import { holds } from "../abilities.ts";
import type { ViewerFacts } from "../access.ts";
import { apiErrors } from "../errors.ts";
import { api } from "../procedure.ts";
import { SchoolScoped } from "../record.ts";
import { hasRole, Person, PersonId } from "../schemas.ts";

/**
 * A kind of group, set by the school (issue 483). `private` kinds, such as support groups, say
 * something about a student's needs: only the people who run the group, and those who already see
 * a student, see that the student is in one (docs/privacy.md).
 */
export const GroupKind = z.object({
  id: z.string().trim().min(1).max(40),
  name: z.string().trim().min(1).max(60),
  private: z.boolean(),
});
export type GroupKind = z.infer<typeof GroupKind>;

/** What a school starts with; it renames, adds or removes kinds in its settings. */
export const DEFAULT_GROUP_KINDS = [
  { id: "support", name: "Support", private: true },
  { id: "activity", name: "Activity", private: false },
  { id: "programme", name: "Programme", private: false },
] as const satisfies GroupKind[];

/** When a group meets, in the school's time, as a class does (Section). */
export const GroupSchedule = z
  .object({
    /** 1 = Monday … 7 = Sunday. */
    days: z.array(z.number().int().min(1).max(7)).min(1),
    /** Minutes after midnight. */
    startsAt: z.number().int().min(0).max(1439),
    endsAt: z.number().int().min(1).max(1440),
    room: z.string().trim().max(60).optional(),
    // A real date, not any text: the calendar counts days from these (issue 510).
    startsOn: z.iso.date().optional(),
    endsOn: z.iso.date().optional(),
  })
  .refine((s) => s.endsAt > s.startsAt, {
    message: "It must end after it starts.",
    path: ["endsAt"],
  })
  .refine((s) => !s.startsOn || !s.endsOn || s.endsOn >= s.startsOn, {
    message: "The last day can't be before the first.",
    path: ["endsOn"],
  });
export type GroupSchedule = z.infer<typeof GroupSchedule>;

/**
 * Does a group with this schedule meet on `date` (YYYY-MM-DD)? One with no schedule meets any day,
 * and none meets on a no-school day (`closed`).
 */
export function meetsOn(
  schedule: GroupSchedule | null,
  date: string,
  closed: ReadonlySet<string> = new Set(),
): boolean {
  if (closed.has(date)) return false;
  if (!schedule) return true;
  if (
    (schedule.startsOn && date < schedule.startsOn) ||
    (schedule.endsOn && date > schedule.endsOn)
  )
    return false;
  const weekday = new Date(`${date}T00:00:00Z`).getUTCDay();
  return schedule.days.includes(weekday === 0 ? 7 : weekday);
}

/**
 * The day of the next meeting at the school's wall time `now` ("2026-12-09T08:30:00"): today while
 * one is still to come or going on, never a no-school day. Null with no set times or none left.
 */
export function nextMeeting(
  schedule: GroupSchedule | null,
  now: string,
  closed: ReadonlySet<string>,
): string | null {
  if (!schedule) return null;
  const today = now.slice(0, 10);
  const minutes = Number(now.slice(11, 13)) * 60 + Number(now.slice(14, 16));
  const first = schedule.startsOn && schedule.startsOn > today ? schedule.startsOn : today;
  // A year and a bit covers any break; a group with no meeting in that time has none to show.
  for (let i = 0; i <= 400; i++) {
    const day = new Date(Date.parse(`${first}T00:00:00Z`) + i * 86_400_000)
      .toISOString()
      .slice(0, 10);
    if (schedule.endsOn && day > schedule.endsOn) return null;
    if (day === today && minutes >= schedule.endsAt) continue;
    if (meetsOn(schedule, day, closed)) return day;
  }
  return null;
}

/**
 * A group that isn't a class (issue 483): reading intervention, a team, a club, a Hifdh circle. It
 * can span grades and classes. Students are its members; staff run it; the owner answers for it.
 */
export const StudentGroup = SchoolScoped.extend({
  name: z.string().trim().min(1).max(80).describe("School name for the student group."),
  kindId: z.string().describe("School-defined group kind that controls privacy."),
  ownerId: PersonId.describe("Staff member accountable for this group."),
  studentIds: z.array(PersonId).describe("Students in this group."),
  staffIds: z.array(PersonId).describe("Staff who run this group."),
  schedule: GroupSchedule.nullable().describe("Meeting days, time and place when scheduled."),
  /** Takes attendance on its meeting days, when the school allows it (issue 511). */
  // Defaults to off, so audit entries written before the switch existed still read.
  takesAttendance: z
    .boolean()
    .default(false)
    .describe("Whether the group takes attendance on meeting days."),
});
export type StudentGroup = z.infer<typeof StudentGroup>;

/** Who a group names, with no contact details: a family reading a group sees names only. */
export const GroupPerson = Person.pick({
  id: true,
  givenName: true,
  familyName: true,
  arabicName: true,
  roles: true,
  gradeLevel: true,
  title: true,
});
export type GroupPerson = z.infer<typeof GroupPerson>;

/** Does this person run the group: its owner or one of its staff, and still staff of the school? */
export const runsGroup = (
  { staff, person }: Pick<ViewerFacts, "staff"> & { person: Pick<ViewerFacts["person"], "id"> },
  group: Pick<StudentGroup, "ownerId" | "staffIds">,
) => staff && (group.ownerId === person.id || group.staffIds.includes(person.id));

/** Do this person's roles alone show them Groups? Others see it only if they run one. */
export const seesGroupsByRole = (person: ViewerFacts["person"]) =>
  mayManageGroups(person) ||
  holds(person, "viewStudents") ||
  (["teacher", "parent", "student"] as const).some((r) => hasRole(person, r));

/** May this person make, change and delete groups and set the kinds? A school gives it through staff roles. */
export const mayManageGroups = (person: ViewerFacts["person"]) => holds(person, "manageGroups");

/**
 * May this person add and remove the group's students (issue 963)? Whoever manages groups, always;
 * those who run an open group only while the school lets them (`runnersChange`). A private kind, or
 * one since removed, never comes from running it.
 */
export const mayChangeStudents = (
  v: ViewerFacts,
  group: StudentGroup,
  kind: GroupKind | undefined,
  runnersChange: boolean,
) => mayManageGroups(v.person) || (runnersChange && kind?.private === false && runsGroup(v, group));

/**
 * May this person call off a meeting and put it back (issue 964)? Whoever runs the group, a private
 * one too (`runs`), and whoever manages groups.
 */
export const mayCallOff = (person: ViewerFacts["person"], runs: boolean) =>
  mayManageGroups(person) || runs;

/**
 * The part of a group this viewer may see, or undefined (docs/privacy.md, issue 483). The people
 * who run it, and those who manage groups, see it all. Anyone else sees only the students they
 * already see (`seesStudent`), and only a group with one of them in it, except that teachers and
 * people who see every student see the whole of an open kind's group. A kind the school has since removed counts as private.
 */
export function groupFor(
  v: ViewerFacts,
  group: StudentGroup,
  kind: GroupKind | undefined,
  seesStudent: (id: PersonId) => boolean,
): StudentGroup | undefined {
  if (runsGroup(v, group) || mayManageGroups(v.person)) return group;
  const open = kind?.private === false;
  if (open && (hasRole(v.person, "teacher") || holds(v.person, "viewStudents"))) return group;
  const studentIds = group.studentIds.filter(seesStudent);
  return studentIds.length > 0 ? { ...group, studentIds } : undefined;
}

/** One meeting called off (issue 964). `changeId` names it, to put that one back. */
export const CallOff = z.object({
  date: z.iso.date(),
  reason: z.string().optional(),
  changeId: z.string(),
});
export type CallOff = z.infer<typeof CallOff>;

/** A group as its pages list it: with its next meeting and which of its students are the viewer's. */
export const ListedGroup = StudentGroup.extend({
  /** The day of the next meeting that isn't called off (`nextMeeting`), in the school's time zone. */
  next: z.iso.date().nullable(),
  /**
   * The meetings from today on that are called off, soonest first (issue 964). `over`: that
   * meeting's time has passed by the school's clock, so it can no longer be put back.
   */
  calledOff: z.array(CallOff.extend({ over: z.boolean() })),
  /** The viewer's own children in it. */
  yourChildren: z.array(PersonId),
  /** The students in it whom the viewer teaches. */
  yourStudents: z.array(PersonId),
  /** Only for someone who manages groups. A save takes the one its editor opened with. */
  version: z.string().optional(),
  /** Does the viewer run it (`runsGroup`)? */
  runs: z.boolean(),
  /** May the viewer add and remove its students (`mayChangeStudents`)? */
  mayChangeStudents: z.boolean(),
});
export type ListedGroup = z.infer<typeof ListedGroup>;

const GroupList = z.object({
  groups: z.array(ListedGroup),
  /** The school's today, to say "Today" and "Tomorrow". */
  today: z.iso.date(),
  kinds: z.array(GroupKind),
  /** The list of kinds as it is now, for someone who manages groups. */
  kindsVersion: z.string().optional(),
  /** May groups take attendance (issue 511)? Off until the school turns it on. */
  attendance: z.boolean(),
  /** May those who run an open group change its students (issue 963)? On until the school turns it off. */
  runnersChange: z.boolean(),
  /** For whoever keeps the register: groups with a student only they may mark (issue 815). */
  officeMarks: z.array(z.string()),
  /** Everyone the groups name; for someone who manages groups, every student and staff member to pick from. */
  people: z.array(GroupPerson),
});

// Attendance has its own switch (setAttendance), which a save keeps. Left out, the students stay as
// they are: the screens change them only with changeStudents. `newId` names a new group, so a save
// sent again after a lost answer finds it instead of making a second one (issue 963).
const GroupInput = StudentGroup.omit({ schoolId: true, takesAttendance: true })
  .partial({ id: true, studentIds: true })
  .extend({
    newId: z
      .string()
      .regex(/^[a-z0-9-]{8,60}$/)
      .optional(),
    version: z.string().optional(),
  });

const ChangeId = z.string().regex(/^[a-z0-9-]{8,60}$/);

export const groupsProcedures = {
  list: api
    .route({
      method: "GET",
      path: "/groups",
      summary:
        "Groups that aren't classes, as far as the viewer may see each (issue 483), the school's kinds, and the people they name",
    })
    .output(GroupList),
  get: api
    .route({
      method: "GET",
      path: "/groups/{id}",
      summary:
        "One group, as far as the viewer may see it; a group they may not see answers as an unknown one (issue 962)",
    })
    .errors({ NOT_FOUND: {} })
    .input(z.object({ id: z.string() }))
    .output(GroupList),
  save: api
    .route({
      method: "POST",
      path: "/groups",
      summary:
        "Make a group, or change one by its id. Needs manageGroups; logged (issue 483). With `version`, a change over newer ones is refused (recordChanged)",
    })
    .errors({ FORBIDDEN: {}, NOT_FOUND: {}, BAD_REQUEST: apiErrors.BAD_REQUEST })
    .input(GroupInput)
    .output(StudentGroup),
  delete: api
    .route({
      method: "DELETE",
      path: "/groups/{id}",
      summary: "Delete a group. Needs manageGroups; logged (issue 483)",
    })
    .errors({ FORBIDDEN: {}, NOT_FOUND: {} })
    .input(z.object({ id: z.string() }))
    .output(z.object({ ok: z.boolean() })),
  restore: api
    .route({
      method: "POST",
      path: "/groups/{id}/restore",
      summary:
        "Undo a deletion: the group comes back with its students, times, attendance and nicknames. Needs manageGroups; logged (issue 963)",
    })
    .errors({ FORBIDDEN: {}, NOT_FOUND: {} })
    .input(z.object({ id: z.string() }))
    .output(z.object({ ok: z.boolean() })),
  candidates: api
    .route({
      method: "GET",
      path: "/groups/{id}/candidates",
      summary:
        "The students the viewer may add to a group, or already may see in it. Needs the right to change its students (issue 963)",
    })
    .errors({ FORBIDDEN: {}, NOT_FOUND: {} })
    .input(z.object({ id: z.string() }))
    .output(z.object({ students: z.array(GroupPerson), inGroup: z.array(PersonId) })),
  changeStudents: api
    .route({
      method: "POST",
      path: "/groups/{id}/students",
      summary:
        "Add and remove some of a group's students. Those who manage groups, or who run an open group while the school lets them; new families get a message after a short wait; logged (issue 963)",
    })
    .errors({
      FORBIDDEN: { data: apiErrors.FORBIDDEN.data },
      NOT_FOUND: {},
      BAD_REQUEST: apiErrors.BAD_REQUEST,
    })
    .input(
      z.object({
        id: z.string(),
        /** Named by the sender, so Undo and a repeated save know this change. */
        changeId: ChangeId,
        add: z.array(PersonId).max(2000),
        remove: z.array(PersonId).max(2000),
      }),
    )
    .output(z.object({ added: z.number(), removed: z.number() })),
  undoStudents: api
    .route({
      method: "POST",
      path: "/groups/{id}/students/undo",
      summary:
        "Take back one change to a group's students, except where someone has changed the same student since (issue 963)",
    })
    .errors({ FORBIDDEN: {}, NOT_FOUND: {} })
    .input(z.object({ id: z.string(), changeId: ChangeId }))
    /** `messageSent`: a family had already been told of a student this undo took out again. */
    .output(z.object({ messageSent: z.boolean() })),
  callOffChoices: api
    .route({
      method: "GET",
      path: "/groups/{id}/call-off",
      summary:
        "The coming meetings that can be called off, and how many families would get a message. Who runs the group or manages groups (issue 964)",
    })
    .errors({ FORBIDDEN: {}, NOT_FOUND: {} })
    .input(z.object({ id: z.string() }))
    .output(
      z.object({
        meetings: z.array(z.object({ date: z.iso.date(), attendanceTaken: z.boolean() })),
        families: z.number(),
      }),
    ),
  callOff: api
    .route({
      method: "POST",
      path: "/groups/{id}/call-off",
      summary:
        "Call off one meeting and tell the students, the parents who get notices and the others who run the group. Who runs the group or manages groups; logged (issue 964)",
    })
    .errors({ FORBIDDEN: {}, NOT_FOUND: {}, BAD_REQUEST: apiErrors.BAD_REQUEST })
    .input(
      z.object({
        id: z.string(),
        /** Named by the sender, so a request sent again tells nobody twice. */
        changeId: ChangeId,
        date: z.iso.date(),
        reason: z.string().trim().max(120).optional(),
      }),
    )
    /** `already`: someone else had called it off, so no second message went. */
    .output(z.object({ already: z.boolean() })),
  putBack: api
    .route({
      method: "POST",
      path: "/groups/{id}/call-off/undo",
      summary:
        "A called-off meeting is on after all: tells the people who were told it was off. Who runs the group or manages groups; logged (issue 964)",
    })
    .errors({ FORBIDDEN: {}, NOT_FOUND: {}, BAD_REQUEST: apiErrors.BAD_REQUEST })
    .input(z.object({ id: z.string(), changeId: ChangeId }))
    .output(z.object({ ok: z.boolean() })),
  allowRunners: api
    .route({
      method: "PUT",
      path: "/groups/runners",
      summary:
        "Let those who run an open group change its students, or stop them. On by default. Needs manageGroups; logged (issue 963)",
    })
    .errors({ FORBIDDEN: {} })
    .input(z.object({ allowed: z.boolean() }))
    .output(z.object({ allowed: z.boolean() })),
  saveKinds: api
    .route({
      method: "PUT",
      path: "/groups/kinds",
      summary:
        "Set the school's group kinds. Needs manageGroups; a kind still in use can't be removed; logged (issue 483). With `version`, a save over newer changes is refused (recordChanged)",
    })
    .errors({ FORBIDDEN: {}, BAD_REQUEST: apiErrors.BAD_REQUEST })
    .input(z.object({ kinds: z.array(GroupKind).min(1).max(20), version: z.string().optional() }))
    .output(z.object({ kinds: z.array(GroupKind), version: z.string() })),
  allowAttendance: api
    .route({
      method: "PUT",
      path: "/groups/attendance",
      summary:
        "Let groups take attendance, or stop them. Off by default. Needs manageGroups; logged (issue 511)",
    })
    .errors({ FORBIDDEN: {} })
    .input(z.object({ allowed: z.boolean() }))
    .output(z.object({ allowed: z.boolean() })),
  setAttendance: api
    .route({
      method: "PUT",
      path: "/groups/{id}/attendance",
      summary:
        "Turn attendance on or off for one group, once the school allows it. Its owner or someone with manageGroups; logged (issue 511)",
    })
    .errors({ FORBIDDEN: {}, NOT_FOUND: {}, BAD_REQUEST: apiErrors.BAD_REQUEST })
    .input(z.object({ id: z.string(), on: z.boolean() }))
    .output(StudentGroup),
};
