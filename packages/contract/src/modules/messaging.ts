import * as z from "zod";
import { api, id, postRead } from "../procedure.ts";
import { Id, IsoDateTime, SchoolScoped } from "../record.ts";
import { Person, PersonId, Section, SectionId } from "../schemas.ts";

export const Message = z.object({
  id: Id,
  authorId: PersonId,
  body: z.string(),
  sentAt: IsoDateTime,
});

export const Thread = SchoolScoped.extend({
  subject: z.string(),
  participantIds: z.array(PersonId),
  /** The student the conversation is about, if any. */
  studentId: PersonId.optional(),
  /** The class it is about, if any. */
  sectionId: SectionId.optional(),
  messages: z.array(Message),
  /** Last time each participant opened the thread; the fake school's data marks unread with "". */
  readAt: z.record(Id, IsoDateTime),
  /** Each person's own star and archive; nobody else sees them. */
  starredBy: z.array(Id).default([]),
  archivedBy: z.array(Id).default([]),
});

export type Message = z.infer<typeof Message>;
export type Thread = z.infer<typeof Thread>;

const MessageBody = z.string().trim().min(1).max(5000);

/**
 * A thread as the signed-in person sees it: everyone in it, and their own read, star and archive.
 * Never when someone else read it: there are no read receipts between families and staff (issue 760).
 */
export const ThreadWithPeople = Thread.omit({
  readAt: true,
  starredBy: true,
  archivedBy: true,
}).extend({
  /** Everyone ever in it, so earlier messages keep their writer; `participantIds` is who gets it now. */
  participants: z.array(Person),
  /** The students the thread is about, and which participants are their guardians. */
  about: z
    .object({
      children: z.array(
        Person.pick({
          givenName: true,
          familyName: true,
          arabicName: true,
          arabicGivenName: true,
        }),
      ),
      guardianIds: z.array(PersonId),
    })
    .optional(),
  /** The class's name, when the thread is about one. */
  sectionName: z.string().optional(),
  unread: z.boolean(),
  /**
   * The family wrote last and the staff member hasn't answered or marked it "No reply needed". Always
   * false for the family, so it can't tell them what staff marked.
   */
  needsReply: z.boolean(),
  starred: z.boolean(),
  archived: z.boolean(),
  hasOlder: z.boolean().optional(),
});

/** A class the signed-in person may write about. Families are reached through their child. */
export const RecipientClass = z.object({
  section: Section.pick({ id: true, courseName: true }),
  students: z.array(
    z.object({
      student: Person,
      guardians: z.array(Person),
      /** The student's other guardians, whom a message can't reach. Never why: they may have left. */
      unreachable: z.array(
        Person.pick({ id: true, givenName: true, familyName: true, arabicName: true }),
      ),
    }),
  ),
});

export type ThreadWithPeople = z.infer<typeof ThreadWithPeople>;
export type RecipientClass = z.infer<typeof RecipientClass>;

const cursor = z.object({ id, sentAt: IsoDateTime });
const inboxCursor = cursor.extend({
  needsReply: z.boolean().optional(),
  starred: z.boolean().optional(),
});
export type MessageCursor = z.infer<typeof inboxCursor>;
export const messageFolders = ["inbox", "unread", "starred", "sent", "archived"] as const;
const inboxFilter = z.object({
  before: inboxCursor.optional(),
  phrase: z.string().trim().max(200).optional(),
  folder: z.enum(messageFolders).optional(),
  sectionId: SectionId.optional(),
  /** Only conversations about this child. */
  studentId: PersonId.optional(),
});
export type MessageFilter = z.infer<typeof inboxFilter>;

export const messagingProcedures = {
  inbox: postRead
    .route({
      method: "POST",
      path: "/me/threads/inbox",
      summary:
        "One page of my household conversations, each with its latest message: those that need my reply, then starred, then the rest. Search the full history, including older messages.",
    })
    .input(inboxFilter)
    .output(
      z.object({
        items: z.array(ThreadWithPeople),
        next: inboxCursor.nullable(),
        unread: z.int(),
        /** How many of all the conversations asked for need my reply. */
        needsReply: z.int(),
        classes: z.array(z.object({ id: SectionId, name: z.string() })),
      }),
    ),
  history: postRead
    .route({
      method: "POST",
      path: "/me/threads/{threadId}/history",
      summary: "One page of messages in a household conversation I belong to.",
    })
    .errors({ NOT_FOUND: {} })
    .input(z.object({ threadId: id, before: cursor.optional(), anchor: id.optional() }))
    .output(ThreadWithPeople),
  threads: api
    .route({
      method: "GET",
      path: "/me/threads",
      summary: "The signed-in person's conversations, newest first. Only threads they are in.",
    })
    .output(z.array(ThreadWithPeople)),
  recipients: api
    .route({
      method: "GET",
      path: "/me/recipients",
      summary: "The classes the signed-in person may write about, each with its families",
    })
    .output(z.array(RecipientClass)),
  groupRecipients: api
    .route({
      method: "GET",
      path: "/groups/{groupId}/recipients",
      summary:
        "A group's families, for the person who runs it or manages groups and may write to every one of them; otherwise none, with `some` when a family is out of their reach (issue 962)",
    })
    .errors({ NOT_FOUND: {} })
    .input(z.object({ groupId: id }))
    .output(z.object({ students: RecipientClass.shape.students, some: z.boolean() })),
  start: api
    .route({
      method: "POST",
      path: "/threads",
      summary: "Start conversations: one per family, so families never see each other",
    })
    .errors({ FORBIDDEN: {}, NOT_FOUND: {} })
    .input(
      z
        .object({
          /** The class written about, or instead the group whose families these are. */
          sectionId: SectionId.optional(),
          groupId: id.optional(),
          studentIds: z.array(PersonId).min(1).max(100),
          subject: z.string().trim().min(1).max(200),
          body: MessageBody,
        })
        .refine((i) => !i.sectionId !== !i.groupId, "Name a class or a group."),
    )
    .output(z.array(ThreadWithPeople)),
  send: api
    .route({ method: "POST", path: "/threads/{threadId}/messages", summary: "Reply" })
    .errors({ NOT_FOUND: {} })
    .input(z.object({ threadId: id, body: MessageBody }))
    .output(ThreadWithPeople),
  update: api
    .route({
      method: "PATCH",
      path: "/threads/{threadId}",
      summary:
        "Mark read or unread, star, or archive, for the signed-in person only. The staff member in it can also mark that no reply is needed.",
    })
    .errors({ FORBIDDEN: {}, NOT_FOUND: {} })
    .input(
      z.object({
        threadId: id,
        unread: z.boolean().optional(),
        starred: z.boolean().optional(),
        archived: z.boolean().optional(),
        /**
         * The newest message the staff member saw when they marked "No reply needed", so one that came
         * meanwhile still needs a reply. Null takes the mark back.
         */
        noReplyTo: id.nullable().optional(),
      }),
    )
    .output(ThreadWithPeople),
  /** Principal and Office open a thread they are not in, with a recorded reason (docs/privacy.md). */
  oversee: postRead
    .route({
      method: "POST",
      path: "/threads/{threadId}/oversee",
      summary: "Open someone else's thread with a reason, which the audit log records",
    })
    .errors({ FORBIDDEN: {}, NOT_FOUND: {} })
    .input(
      z.object({
        threadId: id,
        reason: z.string().trim().min(3).max(500),
        before: cursor.optional(),
      }),
    )
    .output(ThreadWithPeople),
};
