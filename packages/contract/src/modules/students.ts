import * as z from "zod";
import { apiErrors } from "../errors.ts";
import { api, postRead } from "../procedure.ts";
import { PersonId, SectionId } from "../schemas.ts";

const Name = {
  id: PersonId,
  givenName: z.string(),
  familyName: z.string(),
  arabicName: z.string().optional(),
  arabicGivenName: z.string().optional(),
};

/** A student as the office's list and a student's page name them (issue 946). */
const StudentSummary = z.object({
  ...Name,
  gradeLevel: z.number().int().optional(),
  /** No longer at the school. */
  left: z.literal(true).optional(),
  /** The last day at school, past or coming; absent with no date set. */
  lastDay: z.iso.date().optional(),
});

/** Why a student is leaving; only people who manage people see it (docs/privacy.md). */
export const LeavingReason = z.enum(["graduated", "movedAway", "anotherSchool", "other"]);
export type LeavingReason = z.infer<typeof LeavingReason>;

/** The last day at school: any day a school could mean. */
export const LastDay = z.iso.date().refine((d) => d >= "2000-01-01" && d <= "2100-12-31");

/** A conference or lunch that a change to a student's last day cancels or puts back. */
export const LeavingBooking = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("conference"), startsAt: z.string(), teacher: z.object(Name) }),
  z.object({ kind: z.literal("lunch"), date: z.iso.date(), meal: z.string() }),
]);
export type LeavingBooking = z.infer<typeof LeavingBooking>;

const Changes = {
  cancelled: z.array(LeavingBooking),
  restored: z.array(LeavingBooking),
  /** Cancelled earlier and not put back: the time was taken or removed since. */
  lost: z.array(LeavingBooking),
};

/** What saving this last day would do, for this student today. */
export const LeavingPreview = z.object({
  /** Parents who get no school news or alerts from then. */
  stops: z.array(z.object(Name)),
  /** Parents who still get them, for these other children. */
  stays: z.array(z.object({ parents: z.array(z.object(Name)), children: z.array(z.object(Name)) })),
  /** A parent hears of the conferences cancelled or booked again. */
  familyTold: z.boolean(),
  ...Changes,
});
export type LeavingPreview = z.infer<typeof LeavingPreview>;

export const LeavingResult = z.object({
  /** Give it to `undoLeaving`; absent after an undo. */
  saveId: z.string().optional(),
  ...Changes,
});
export type LeavingResult = z.infer<typeof LeavingResult>;

/** A conference or lunch, with the student whose it is: for several students at once. */
export const StudentBooking = z.object({ student: z.object(Name), booking: LeavingBooking });
export type StudentBooking = z.infer<typeof StudentBooking>;

const GroupChanges = {
  cancelled: z.array(StudentBooking),
  restored: z.array(StudentBooking),
  lost: z.array(StudentBooking),
};

/** More students than one grade, and few enough for one transaction. */
export const MAX_LEAVING = 500;
const Saved = z.array(z.object({ studentId: PersonId, saveId: z.string() })).max(MAX_LEAVING);

/** What saving this last day for all of them would do. */
export const GroupLeavingPreview = LeavingPreview.pick({
  stops: true,
  stays: true,
  familyTold: true,
}).extend(GroupChanges);
export type GroupLeavingPreview = z.infer<typeof GroupLeavingPreview>;

export const GroupLeavingResult = z.object({
  /** The students this save changed; give it to `undoLeavingGroup`. Empty: nothing changed. */
  saved: Saved,
  /** Only when the same save is sent again: changed since it, so no longer in `saved`. */
  changedSince: z.array(z.object(Name)),
  ...GroupChanges,
});
export type GroupLeavingResult = z.infer<typeof GroupLeavingResult>;

export const GroupUndoResult = z.object({
  undone: z.number().int(),
  /** Changed again since the save, so left as they are. */
  skipped: z.array(z.object(Name)),
  ...GroupChanges,
});
export type GroupUndoResult = z.infer<typeof GroupUndoResult>;

export const StudentRow = StudentSummary.extend({
  parents: z.array(z.object(Name)),
  /** Why, for a student with a last day. */
  reason: LeavingReason.optional(),
});
export type StudentRow = z.infer<typeof StudentRow>;

export const StudentDetail = StudentSummary.extend({
  /** One list per household: parents who live apart are never in the same one. */
  households: z.array(
    z.array(
      z.object({
        ...Name,
        /** Only for those who may see it today (docs/privacy.md). */
        phone: z.string().optional(),
        email: z.string().optional(),
      }),
    ),
  ),
  /** Brothers and sisters still at the school. */
  siblings: z.array(StudentSummary),
  /** Today's classes, or those of the last day for a student who left. */
  classes: z.array(
    z.object({
      id: SectionId,
      courseName: z.string(),
      teachers: z.array(z.object(Name)),
    }),
  ),
  /** The last day set on this student, whether or not their account is locked, with the reason. */
  leaving: z.object({ lastDay: z.iso.date(), reason: LeavingReason.optional() }).optional(),
  /** The account is locked out, which only the host undoes. */
  locked: z.literal(true).optional(),
  /** A class through which the viewer may write to this family; absent when they may not. */
  messageSectionId: SectionId.optional(),
});
export type StudentDetail = z.infer<typeof StudentDetail>;

export const studentsProcedures = {
  list: postRead
    .route({
      method: "POST",
      path: "/students/search",
      summary:
        "Every student, or those whose own or a parent's name matches, with parents' names. Needs managePeople",
    })
    .errors(apiErrors)
    .input(z.object({ query: z.string().max(200).optional() }))
    .output(z.array(StudentRow)),
  get: postRead
    .route({
      method: "POST",
      path: "/students/{studentId}",
      summary: "One student with parents, brothers and sisters, and classes. Needs managePeople",
    })
    .errors(apiErrors)
    .input(z.object({ studentId: PersonId }))
    .output(StudentDetail),
  leavingPreview: postRead
    .route({
      method: "POST",
      path: "/students/{studentId}/leaving-preview",
      summary: "What saving this last day would do; changes nothing. Needs managePeople",
    })
    .errors(apiErrors)
    .input(z.object({ studentId: PersonId, lastDay: LastDay }))
    .output(LeavingPreview),
  setLeaving: api
    .route({
      method: "PUT",
      path: "/students/{studentId}/leaving",
      summary: "Set, move or clear a student's last day. Needs managePeople",
    })
    .errors(apiErrors)
    .input(
      z.object({
        studentId: PersonId,
        /** Null: not leaving, or came back to school. */
        lastDay: LastDay.nullable(),
        reason: LeavingReason.nullable().optional(),
        /** What the screen showed: CONFLICT, changing nothing, when it has changed since. */
        seen: z
          .object({ lastDay: z.iso.date().nullable(), reason: LeavingReason.nullable() })
          .optional(),
      }),
    )
    .output(LeavingResult),
  undoLeaving: api
    .route({
      method: "POST",
      path: "/students/{studentId}/leaving/undo",
      summary: "Undo the last change to a student's last day. Needs managePeople",
    })
    .errors(apiErrors)
    .input(z.object({ studentId: PersonId, saveId: z.string() }))
    .output(LeavingResult),
  leavingGroupPreview: postRead
    .route({
      method: "POST",
      path: "/students-leaving/preview",
      summary: "What saving one last day for these students would do. Needs managePeople",
    })
    .errors(apiErrors)
    .input(z.object({ studentIds: z.array(PersonId).min(1).max(MAX_LEAVING), lastDay: LastDay }))
    .output(GroupLeavingPreview),
  setLeavingGroup: api
    .route({
      method: "PUT",
      path: "/students-leaving",
      summary: "Set one last day for several students, all or none. Needs managePeople",
    })
    .errors(apiErrors)
    .input(
      z.object({
        students: z
          .array(
            z.object({
              studentId: PersonId,
              /** What the screen showed: CONFLICT, changing nothing, when it has changed since. */
              seen: z.object({
                lastDay: z.iso.date().nullable(),
                reason: LeavingReason.nullable(),
              }),
            }),
          )
          .min(1)
          .max(MAX_LEAVING),
        lastDay: LastDay,
        /** Left out: each student keeps the reason on record. */
        reason: LeavingReason.optional(),
        /**
         * Made by the screen for each save. Sent again with the same request, it applies nothing and
         * answers what the first did; with any other request it is refused.
         */
        saveId: z.uuid(),
      }),
    )
    .output(GroupLeavingResult),
  undoLeavingGroup: api
    .route({
      method: "POST",
      path: "/students-leaving/undo",
      summary: "Undo a save for several students, except those changed since. Needs managePeople",
    })
    .errors(apiErrors)
    .input(z.object({ saved: Saved.min(1) }))
    .output(GroupUndoResult),
};
