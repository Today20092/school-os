import * as z from "zod";
import { ByStudent, api, id, postRead } from "../procedure.ts";
import { IsoDateTime, SchoolScoped } from "../record.ts";
import { Audience, Person, PersonId } from "../schemas.ts";

/**
 * Who an announcement is for: a family audience (shared with the calendar), all staff, or one of the
 * school's own staff groups (issue 492), or a group that isn't a class: its families or the staff who
 * run it (issue 509). Staff audiences never reach families or students.
 */
/** A group that isn't a class: its families or the staff who run it. Memo items use it too. */
export const GroupAudience = z.object({
  scope: z.literal("group"),
  groupId: z.string(),
  to: z.enum(["families", "staff"]),
});

export const AnnouncementAudience = z.discriminatedUnion("scope", [
  ...Audience.options,
  z.object({ scope: z.literal("staff") }),
  z.object({ scope: z.literal("staffGroup"), groupId: z.string() }),
  GroupAudience,
]);

/** Who an emergency alert's notice in the app is for: the school's setting at the moment it was sent. */
export const AlertTo = z.enum(["families", "familiesAndStaff"]);
export type AlertTo = z.infer<typeof AlertTo>;

export const Announcement = SchoolScoped.extend({
  authorId: PersonId,
  audience: AnnouncementAudience,
  title: z.string(),
  body: z.string(),
  publishedAt: IsoDateTime,
  /** Set when the author changed it after posting, so readers know the text moved. */
  editedAt: IsoDateTime.optional(),
  urgent: z.boolean(),
  /** Set only on an emergency alert's notice (issue 734): who it was for when it was sent. */
  alertTo: AlertTo.optional(),
});

/** An announcement as readers see it: who sent it, and which class for a class notice. */
export const AnnouncementCard = Announcement.extend({
  author: Person.pick({ givenName: true, familyName: true, arabicName: true }),
  /** A school or grade notice from the principal or office shows this role instead of a name. */
  postedAs: z.enum(["principal", "office"]).optional(),
  courseName: z.string().optional(),
  /** The staff group's or group's name for a group notice; unset once the group is deleted. */
  groupName: z.string().optional(),
});

export type AnnouncementAudience = z.infer<typeof AnnouncementAudience>;
export type Announcement = z.infer<typeof Announcement>;
export type AnnouncementCard = z.infer<typeof AnnouncementCard>;

const Reader = Person.pick({ id: true, givenName: true, familyName: true, arabicName: true });

/** What a poster writes; `create` adds the audience and `update` the id. */
export const AnnouncementInput = z.object({
  title: z.string().trim().min(1).max(120),
  body: z.string().trim().min(1).max(5000),
  urgent: z.boolean().default(false),
});

export const announcementsProcedures = {
  list: api
    .route({
      method: "GET",
      path: "/announcements",
      summary:
        "Announcements the signed-in person, or one of their students, receives, newest first",
    })
    .errors({ FORBIDDEN: {} })
    .input(ByStudent.partial().extend({ announcementId: id.optional() }))
    .output(z.array(AnnouncementCard)),
  /** How many families, or staff for a staff audience, a post would reach, shown beside Post. */
  reach: postRead
    .route({
      method: "POST",
      path: "/announcements/reach",
      summary:
        "How many families, or staff for a staff audience, an announcement reaches. Changes nothing",
    })
    .errors({ FORBIDDEN: {}, NOT_FOUND: {} })
    .input(z.object({ audience: AnnouncementAudience }))
    .output(z.object({ families: z.number().int(), staff: z.number().int() })),
  /**
   * The school's staff groups, for the staff audience choice, each saying whether the viewer is in it
   * today. Those who post to all staff or work on the memo get every group; those who post only to
   * their own groups get those (issue 566).
   */
  staffGroups: api
    .route({
      method: "GET",
      path: "/announcements/staff-groups",
      summary:
        "The staff groups an announcement or memo item can go to. Needs postAllStaff, a memo ability, or postStaffChannel for the viewer's own groups",
    })
    .errors({ FORBIDDEN: {} })
    .output(z.array(z.object({ id: z.string(), name: z.string(), member: z.boolean() }))),
  /** The school's groups that aren't classes, by name only, for the audience choice: their families or their staff. */
  groups: api
    .route({
      method: "GET",
      path: "/announcements/groups",
      summary:
        "The school's groups that aren't classes an announcement can go to, names only. Needs sendAnnouncements or postAllStaff school-wide",
    })
    .errors({ FORBIDDEN: {} })
    .output(z.array(z.object({ id: z.string(), name: z.string() }))),
  /** A teacher posts to their own class; who posts to a grade, the school, all staff or a staff group is the school's grant (canAnnounce). */
  create: api
    .route({ method: "POST", path: "/announcements", summary: "Post an announcement" })
    .errors({ FORBIDDEN: {}, NOT_FOUND: {} })
    .input(AnnouncementInput.extend({ audience: AnnouncementAudience }))
    .output(AnnouncementCard),
  /** The author changes the text; the audience stays. */
  update: api
    .route({ method: "PATCH", path: "/announcements/{id}", summary: "Edit an announcement" })
    .errors({ FORBIDDEN: {}, NOT_FOUND: {} })
    .input(AnnouncementInput.extend({ id }))
    .output(AnnouncementCard),
  /** A staff member opened a staff notice meant for them (issue 470). Family notices keep no read marks. */
  markRead: api
    .route({
      method: "POST",
      path: "/announcements/{id}/read",
      summary: "Mark a staff notice as read by the signed-in staff member",
    })
    .errors({ NOT_FOUND: {} })
    .input(z.object({ id }))
    .output(z.object({ ok: z.boolean() })),
  /** Who a staff notice reaches today and who of them has opened it. The author or the principal. */
  readers: api
    .route({
      method: "GET",
      path: "/announcements/{id}/readers",
      summary: "Who has and hasn't read a staff notice. Its author, or who may change any notice",
    })
    .errors({ FORBIDDEN: {}, NOT_FOUND: {} })
    .input(z.object({ id }))
    .output(z.object({ read: z.array(Reader), unread: z.array(Reader) })),
  /** Sends the notice again, by inbox, email and push, to only the staff who haven't read it. */
  remind: api
    .route({
      method: "POST",
      path: "/announcements/{id}/remind",
      summary: "Send a staff notice again to the staff who haven't read it",
    })
    .errors({ FORBIDDEN: {}, NOT_FOUND: {} })
    .input(z.object({ id }))
    .output(z.object({ reminded: z.number().int() })),
  /** The author, or the principal, takes a notice down. */
  delete: api
    .route({ method: "DELETE", path: "/announcements/{id}", summary: "Delete an announcement" })
    .errors({ FORBIDDEN: {}, NOT_FOUND: {} })
    .input(z.object({ id }))
    .output(z.object({ ok: z.boolean() })),
};
