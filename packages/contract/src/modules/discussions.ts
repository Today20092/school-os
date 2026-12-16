import * as z from "zod";
import { apiErrors } from "../errors.ts";
import { api, id } from "../procedure.ts";
import { Id, IsoDateTime, SchoolScoped } from "../record.ts";
import { Person, PersonId, RichText, SectionId } from "../schemas.ts";

/** A file added to a post. shortcut: name and size only, the bytes go nowhere until there is file storage. */
export const Attachment = z.object({
  name: z.string().min(1).max(255),
  size: z.number().int().nonnegative(),
  mimeType: z.string().max(255),
});

/** A class discussion: the teacher's prompt, answered by the class (Canvas-style). */
export const Discussion = SchoolScoped.extend({
  sectionId: SectionId,
  authorId: PersonId,
  title: z.string(),
  prompt: RichText,
  /** Students' replies need at least this many words; 0 means no minimum. */
  minWords: z.number().int().min(0),
  /** Students see others' replies only after posting their own (issue 196). */
  postFirst: z.boolean(),
  /** A graded discussion's assignment, handed in as "discussion"; null when it isn't graded. */
  assignmentId: Id.nullable(),
  createdAt: IsoDateTime,
});

export const DiscussionReply = SchoolScoped.extend({
  discussionId: Id,
  /** The reply this answers, one level deep as Canvas shows; null for a reply to the prompt. */
  parentId: Id.nullable(),
  authorId: PersonId,
  body: RichText,
  attachments: z.array(Attachment),
  createdAt: IsoDateTime,
});

export type Attachment = z.infer<typeof Attachment>;
export type Discussion = z.infer<typeof Discussion>;
export type DiscussionReply = z.infer<typeof DiscussionReply>;

export const discussionsProcedures = {
  list: api
    .route({
      method: "GET",
      path: "/sections/{sectionId}/discussions",
      summary: "A class's discussions, newest first, with how many replies each has",
    })
    .errors({ FORBIDDEN: {}, NOT_FOUND: {} })
    .input(z.object({ sectionId: SectionId }))
    .output(z.array(Discussion.extend({ replyCount: z.number().int() }))),
  get: api
    .route({
      method: "GET",
      path: "/discussions/{id}",
      summary:
        "One discussion, its replies oldest first, and the names of everyone in it. When a student must post first, others' replies are left out until they do",
    })
    .errors({ FORBIDDEN: {}, NOT_FOUND: {} })
    .input(z.object({ id: z.string() }))
    .output(
      z.object({
        discussion: Discussion,
        replies: z.array(DiscussionReply),
        mustPost: z.boolean(),
        people: z.array(
          Person.pick({
            id: true,
            givenName: true,
            familyName: true,
            arabicName: true,
            roles: true,
          }),
        ),
      }),
    ),
  create: api
    .route({
      method: "POST",
      path: "/sections/{sectionId}/discussions",
      summary:
        "Start a discussion in a class the teacher teaches. A graded one adds an assignment, handed in by replying",
    })
    .errors({ FORBIDDEN: {}, NOT_FOUND: {} })
    .input(
      z.object({
        sectionId: SectionId,
        title: z.string().trim().min(1).max(200),
        prompt: RichText,
        minWords: z.number().int().min(0).max(5000),
        postFirst: z.boolean(),
        graded: z
          .object({
            categoryId: id,
            pointsPossible: z.number().positive().max(10_000),
            dueAt: IsoDateTime,
          })
          .nullable(),
      }),
    )
    .output(Discussion),
  reply: api
    .route({
      method: "POST",
      path: "/discussions/{id}/replies",
      summary:
        "Reply to a discussion, or to a reply to it. A student's reply to the prompt needs the discussion's minimum words",
    })
    .errors({ FORBIDDEN: {}, NOT_FOUND: {}, BAD_REQUEST: apiErrors.BAD_REQUEST })
    .input(
      z.object({
        id: z.string(),
        parentId: z.string().optional(),
        body: RichText,
        attachments: z.array(Attachment).max(10),
      }),
    )
    .output(DiscussionReply),
};
