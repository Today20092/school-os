import * as z from "zod";
import { api, id } from "../procedure.ts";
import { IsoDate, IsoDateTime, SchoolScoped } from "../record.ts";
import { Person, PersonId } from "../schemas.ts";
import { GroupAudience } from "./announcements.ts";

/**
 * The weekly memo (issue 481): one set of parts a week, each for its own audience, so every reader
 * sees only the parts meant for them. All staff add parts, or only those the school chooses; a
 * reviewer publishes.
 */

/** Who of a school or grade a part reaches. "both" also reaches the staff a school notice reaches. */
export const MemoReaders = z.enum(["parents", "students", "both"]);

/**
 * The whole school's families, one grade's, all staff, one staff group, or the families or staff of a
 * group that isn't a class (issue 609). A memo has no class parts.
 */
export const MemoAudience = z.discriminatedUnion("scope", [
  z.object({ scope: z.literal("school"), to: MemoReaders }),
  z.object({ scope: z.literal("grade"), gradeLevel: z.number().int(), to: MemoReaders }),
  z.object({ scope: z.literal("staff") }),
  z.object({ scope: z.literal("staffGroup"), groupId: z.string() }),
  GroupAudience,
]);

/** The pages a part's one button may open. Never an outside address. */
export const MemoPlace = z.enum(["surveys", "lunch", "conferences", "calendar"]);

/** When a part happens, as it is saved: a day of its own, or a shared calendar event's. */
const MemoDay = z.object({ kind: z.literal("day"), day: z.iso.date() });
const MemoEventLink = z.object({ kind: z.literal("event"), eventId: z.string().min(1) });
export const MemoWhen = z.discriminatedUnion("kind", [MemoDay, MemoEventLink]);

/** Waiting for review, sent back to its author with a note, approved for the memo, or out. */
export const MemoStatus = z.enum(["submitted", "returned", "approved", "published"]);

/** A sent part the reader had and no longer has. */
const TakenOut = z.object({
  id: z.string(),
  heading: z.string().optional(),
  on: IsoDateTime.optional(),
});

export const MemoItem = SchoolScoped.extend({
  /** The Monday of the memo's week. */
  weekOf: IsoDate,
  authorId: PersonId,
  author: Person.pick({ givenName: true, familyName: true, arabicName: true }),
  heading: z.string(),
  body: z.string(),
  audience: MemoAudience,
  /**
   * A linked event's day and time are read from the calendar each time. A reader who may not see
   * the event, or whose event is gone, gets no `when`; the author and reviewers keep the link.
   */
  when: z
    .discriminatedUnion("kind", [
      MemoDay,
      MemoEventLink.extend({
        event: z
          .object({ startsAt: z.string(), endsAt: z.string(), allDay: z.boolean() })
          .optional(),
      }),
    ])
    .optional(),
  /**
   * The button, when the signed-in person can use its page. The author and reviewers also get one
   * they can't use (`usable: false`), so that changing the part keeps it.
   */
  button: z.object({ place: MemoPlace, usable: z.boolean() }).optional(),
  /** The staff group's or group's name; left out for someone who may not be told of the group. */
  groupName: z.string().optional(),
  /** It goes to a private group (or a deleted one): a writer's printed copy leaves it out. */
  privateGroup: z.literal(true).optional(),
  status: MemoStatus,
  /** Why the reviewer sent it back; only its author and reviewers get it. */
  note: z.string().optional(),
  /** Set when it changed after it was published, so readers see "Changed" and the day. */
  editedAt: IsoDateTime.optional(),
  /** Published and no longer on this day: its date was removed, or its event deleted. */
  notOn: IsoDateTime.optional(),
  /** The week it left unsent; only its author and reviewers get it. */
  movedFrom: IsoDate.optional(),
  /**
   * Its date or event is over before its memo goes out, or its linked event or group was deleted: it
   * doesn't go until someone changes or removes it. Only its author and reviewers get this.
   */
  held: z.enum(["past", "eventGone", "groupGone"]).optional(),
  /** Taken out of its memo; only given to whoever can still put it back. */
  removed: z.literal(true).optional(),
  /** What undoes the last checking action or removal, for whoever may; gone once a memo goes out. */
  undo: z.string().optional(),
  /** The week that action took it out of, while it can be undone. */
  undoFrom: IsoDate.optional(),
  /** It waits for a checker although the school checks nothing: its writer may not add unchecked. */
  mustCheck: z.literal(true).optional(),
  /** What an editor opens with; only the author and reviewers get it. See `edit`. */
  version: z.string().optional(),
});

/** A weekday, 1 Monday to 7 Sunday, and a time on the school's clock. */
const Weekday = z.number().int().min(1).max(7);
const ClockTime = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/);

/** How the school's memo goes out (issue 858); the school changes these in School settings. */
export const MemoSettings = z.object({
  /** Goes out by itself; off, someone sends it. */
  auto: z.boolean(),
  day: Weekday,
  time: ClockTime,
  /** The last time to add a part: that day and time on or before the memo goes out. */
  addByDay: Weekday,
  addByTime: ClockTime,
  /** A part goes out only once someone checked it. */
  check: z.boolean(),
  /**
   * All staff may add a part; off, only roles with `contributeToMemo` and those who check. While
   * parts aren't checked, it is only those either way.
   */
  allStaff: z.boolean(),
  /** No memo goes out by itself in a week whose school days are all holidays. */
  skipNoSchool: z.boolean(),
  /**
   * Minutes without another change before readers hear that a sent part's day or time changed, so
   * several edits make one notice.
   */
  changeWait: z.number().int().min(0).max(1440),
});
export const DEFAULT_MEMO_SETTINGS: z.infer<typeof MemoSettings> = {
  auto: true,
  day: 5,
  time: "16:00",
  addByDay: 4,
  addByTime: "15:00",
  check: true,
  allStaff: true,
  skipNoSchool: true,
  changeWait: 10,
};

/** The settings, and the week whose memo takes this week's items, once this one's time passed unsent. */
const MemoSettingsView = MemoSettings.extend({ nextWeekOf: IsoDate.optional() });

/** Where one week's memo stands, for those who write or check it. */
export const MemoSchedule = z.object({
  checked: z.boolean(),
  state: z.enum(["waiting", "sent", "nothing", "skipped", "missed"]),
  /** When it went out, or was found not to. */
  at: IsoDateTime.optional(),
  /** When it goes out by itself, and the last time to add a part; only while that is on. */
  sendsAt: IsoDateTime.optional(),
  addBy: IsoDateTime.optional(),
  /** Every school day that week is a holiday, so it won't go out by itself. */
  noSchool: z.boolean(),
  changeWait: z.number().int(),
});

/** Whom a reviewer previews the memo as. */
export const MemoPreviewReader = z.enum(["parent", "student", "staff"]);

export type MemoReaders = z.infer<typeof MemoReaders>;
export type MemoAudience = z.infer<typeof MemoAudience>;
export type MemoPlace = z.infer<typeof MemoPlace>;
export type MemoWhen = z.infer<typeof MemoWhen>;
export type MemoStatus = z.infer<typeof MemoStatus>;
export type MemoItem = z.infer<typeof MemoItem>;
export type MemoSettings = z.infer<typeof MemoSettings>;
export type MemoSchedule = z.infer<typeof MemoSchedule>;
export type MemoPreviewReader = z.infer<typeof MemoPreviewReader>;

const ItemInput = z.object({
  heading: z.string().trim().min(1).max(120),
  body: z.string().trim().min(1).max(2000),
  audience: MemoAudience,
  when: MemoWhen.optional(),
  button: MemoPlace.optional(),
});
export const memoProcedures = {
  /** This week's memo, or another week's: what the signed-in person may see of it. */
  week: api
    .route({
      method: "GET",
      path: "/memo",
      summary:
        "One week's memo: published items meant for the signed-in person, their own items, and for a reviewer every item",
    })
    .input(z.object({ weekOf: z.iso.date().optional() }))
    .output(
      z.object({
        weekOf: IsoDate,
        items: z.array(MemoItem),
        mayContribute: z.boolean(),
        mayReview: z.boolean(),
        /** The Monday of the school's week today: an unsent part from before it has passed. */
        thisWeek: IsoDate,
        today: IsoDate,
        /**
         * Sent parts of this week that the signed-in person had and no longer has. `heading` is
         * left out unless the part was taken out and its remover chose to name it.
         */
        takenOut: z.array(TakenOut),
        /** The grades the school teaches, for a contributor's audience choice; empty for others. */
        gradeLevels: z.array(z.number().int()),
        schedule: MemoSchedule.optional(),
      }),
    ),
  add: api
    .route({ method: "POST", path: "/memo", summary: "Add an item to a week's memo, for review" })
    .errors({ FORBIDDEN: {}, NOT_FOUND: {} })
    .input(ItemInput.extend({ weekOf: z.iso.date() }))
    .output(MemoItem),
  /** Its author before it is approved, or a reviewer at any time. */
  edit: api
    .route({ method: "PATCH", path: "/memo/{id}", summary: "Change a memo item" })
    .errors({ FORBIDDEN: {}, NOT_FOUND: {} })
    // `version`: what the editor opened with. A change since is refused with `recordChanged`.
    .input(ItemInput.extend({ id, version: z.string().max(20_000).optional() }))
    .output(MemoItem),
  review: api
    .route({
      method: "POST",
      path: "/memo/{id}/review",
      summary: "Approve a memo item, send it back with a note, or move it to next week",
    })
    .errors({ FORBIDDEN: {}, NOT_FOUND: {} })
    .input(
      z.object({
        id,
        decision: z.discriminatedUnion("kind", [
          z.object({ kind: z.literal("approve") }),
          z.object({ kind: z.literal("sendBack"), note: z.string().trim().min(1).max(500) }),
          z.object({ kind: z.literal("nextWeek") }),
        ]),
      }),
    )
    .output(MemoItem),
  remove: api
    .route({
      method: "POST",
      path: "/memo/{id}/remove",
      summary:
        "Take out an item: your own while it hasn't gone out, or any one, sent or not, if you check the memo",
    })
    .errors({ FORBIDDEN: {}, NOT_FOUND: {} })
    // `hideHeading`: readers of a sent one are told an item was taken out, without naming it.
    .input(z.object({ id, hideHeading: z.boolean().optional() }))
    .output(MemoItem),
  undo: api
    .route({
      method: "POST",
      path: "/memo/{id}/undo",
      summary: "Undo the last checking action or removal, until the memo goes out",
    })
    .errors({ FORBIDDEN: {}, NOT_FOUND: {}, CONFLICT: {} })
    .input(z.object({ id, token: z.string() }))
    .output(MemoItem),
  /** What waits for the signed-in person, for Home. */
  needs: api
    .route({
      method: "GET",
      path: "/memo/needs",
      summary: "Items waiting for you to check, and your own items that were sent back",
    })
    .output(
      z.object({
        toCheck: z.number().int(),
        /** The week whose page shows the first of them. */
        checkWeekOf: IsoDate.optional(),
        sentBack: z.array(MemoItem),
      }),
    ),
  /** "Send it now": the checked parts go out, the rest move to a later week. Once a week. */
  publish: api
    .route({
      method: "POST",
      path: "/memo/publish",
      summary: "Send a week's memo now and tell the people it reaches. Needs reviewMemo",
    })
    .errors({ FORBIDDEN: {}, CONFLICT: {} })
    .input(z.object({ weekOf: z.iso.date() }))
    .output(z.object({ published: z.number().int(), moved: z.number().int() })),
  /** What sending a week's memo now would do, to ask before doing it. */
  sendPlan: api
    .route({
      method: "GET",
      path: "/memo/send-plan",
      summary: "Count the parts and people a week's memo would go to. Needs reviewMemo",
    })
    .errors({ FORBIDDEN: {} })
    .input(z.object({ weekOf: z.iso.date() }))
    .output(
      z.object({
        parts: z.number().int(),
        unchecked: z.number().int(),
        parents: z.number().int(),
        students: z.number().int(),
        staff: z.number().int(),
      }),
    ),
  preview: api
    .route({
      method: "GET",
      path: "/memo/preview",
      summary:
        "A week's parts that will go out, as a parent or student of a grade, or a staff member, would get them. Needs reviewMemo",
    })
    .errors({ FORBIDDEN: {} })
    .input(
      z.object({
        weekOf: z.iso.date(),
        reader: MemoPreviewReader,
        gradeLevel: z.coerce.number().int().optional(),
      }),
    )
    .output(z.object({ items: z.array(MemoItem), takenOut: z.array(TakenOut) })),
  settings: api
    .route({
      method: "GET",
      path: "/memo/settings",
      summary: "How the school's memo goes out. Needs changeSchoolSettings",
    })
    .errors({ FORBIDDEN: {} })
    .output(MemoSettingsView),
  setSettings: api
    .route({
      method: "PATCH",
      path: "/memo/settings",
      summary: "Change how the school's memo goes out. Needs changeSchoolSettings",
    })
    .errors({ FORBIDDEN: {} })
    .input(MemoSettings.partial())
    .output(MemoSettingsView),
};
