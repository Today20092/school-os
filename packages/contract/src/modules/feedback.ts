import * as z from "zod";
import { api } from "../procedure.ts";
import { IsoDateTime, SchoolScoped } from "../record.ts";
import { Language, PersonId } from "../schemas.ts";
import { ErrorRef } from "./incidents.ts";

/** What a note is about, picked with one tap. Notes from before the choice existed are "idea". */
export const FeedbackCategory = z.enum(["broken", "confusing", "expected_other", "idea"]);
export type FeedbackCategory = z.infer<typeof FeedbackCategory>;
export const FeedbackStatus = z.enum(["open", "resolved"]);
export type FeedbackStatus = z.infer<typeof FeedbackStatus>;

/** A note from the feedback button on every screen until beta ends (issue 132): who sent it and from which page. */
export const Feedback = SchoolScoped.extend({
  at: IsoDateTime,
  personId: PersonId,
  personName: z.string(),
  page: z.string().max(500),
  /** Blank when the category and page say enough. */
  note: z.string().max(5000),
  category: FeedbackCategory,
  status: FeedbackStatus,
  /** The code of the error the person was shown, as in the incident list. */
  errorRef: ErrorRef.nullable(),
  appVersion: z.string().max(100).nullable(),
  language: Language.nullable(),
  viewport: z.enum(["phone", "tablet", "desktop"]).nullable(),
});
export type Feedback = z.infer<typeof Feedback>;

export const feedbackProcedures = {
  send: api
    .route({
      method: "POST",
      path: "/feedback",
      summary: "Save a note from the feedback button with the page it came from. Anyone signed in",
    })
    .input(
      Feedback.pick({ page: true, note: true })
        .extend({
          category: FeedbackCategory.default("idea"),
          errorRef: ErrorRef.optional(),
          appVersion: Feedback.shape.appVersion.unwrap().optional(),
          language: Language.optional(),
          viewport: Feedback.shape.viewport.unwrap().optional(),
        })
        // A page that broke or confused someone is worth knowing about without a word; an idea isn't.
        .refine((f) => f.category !== "idea" || f.note.trim() !== "", { path: ["note"] }),
    )
    .output(z.object({ id: z.string() })),
  list: api
    .route({
      method: "POST",
      path: "/feedback/list",
      summary: "Every feedback note, newest first. Principal only, for triage",
    })
    .errors({ FORBIDDEN: {} })
    .output(z.array(Feedback)),
  setStatus: api
    .route({
      method: "POST",
      path: "/feedback/status",
      summary: "Mark a feedback note resolved, or open again. Principal only",
    })
    .errors({ FORBIDDEN: {}, NOT_FOUND: {} })
    .input(Feedback.pick({ id: true, status: true }))
    .output(Feedback.pick({ id: true, status: true })),
};
