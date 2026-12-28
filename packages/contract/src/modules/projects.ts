import * as z from "zod";
import { apiErrors } from "../errors.ts";
import { api } from "../procedure.ts";
import { IsoDate, IsoDateTime, SchoolScoped } from "../record.ts";
import { AuditEntry } from "../audit-entry.ts";
import { ProjectStep, ProjectVisibility } from "../projects.ts";
import { Person, PersonId, ProjectStage } from "../schemas.ts";

// shortcut: a fixed label set, so each has a tint that passes contrast; make labels per school if schools ask.
export const ProjectLabel = z.enum(["urgent", "event", "admin", "facilities", "fundraising"]);

/** Staff work such as an event, a trip or accreditation (#31). Never student details. */
export const Project = SchoolScoped.extend({
  title: z.string(),
  description: z.string().optional(),
  stage: ProjectStage,
  /** Who or what, when the stage is "waiting". */
  waitingOn: z.string().optional(),
  /** In order; the first one not ticked is the next step (issue 842). */
  steps: z.array(ProjectStep),
  ownerId: PersonId,
  helperIds: z.array(PersonId),
  dueOn: IsoDate.optional(),
  links: z.array(z.object({ label: z.string(), url: z.string() })),
  comments: z.array(z.object({ authorId: PersonId, at: IsoDateTime, body: z.string() })),
  /** Any edit, step, comment or move. Stale after 14 days without one. */
  changedAt: IsoDateTime,
  labels: z.array(ProjectLabel),
  visibility: ProjectVisibility,
  /** 0-based order in its stage's column, counting only the projects the reader sees. */
  position: z.number().int().min(0),
});

export type ProjectLabel = z.infer<typeof ProjectLabel>;
export type Project = z.infer<typeof Project>;

const StepTitle = z.string().trim().min(1).max(200);
const StepDay = z.iso.date();
/** A step change's answer: the project now, and what `undoStep` takes to put the steps back. */
const StepChanged = z.object({
  project: Project,
  /** Left out when nothing changed. */
  undoId: z.string().optional(),
});

export const projectsProcedures = {
  list: api
    .route({
      method: "GET",
      path: "/projects",
      summary:
        "The projects this staff member may open, with the staff who can own or help (issues 31 and 843)",
    })
    .errors({ FORBIDDEN: {} })
    .output(
      z.object({
        projects: z.array(Project),
        staff: z.array(Person),
        /** Those of `staff` who left the school: named on what they did, never given anything new. */
        left: z.array(PersonId),
        /** Changes to steps, stages and who can see a project, and deletions, newest first. */
        log: z.array(AuditEntry),
      }),
    ),
  /** Deletes a project; the deletion stays in the log. Owner or principal. */
  delete: api
    .route({ method: "DELETE", path: "/projects/{id}", summary: "Delete a project" })
    .errors({ FORBIDDEN: {}, NOT_FOUND: {} })
    .input(z.object({ id: z.string() }))
    .output(z.object({ ok: z.boolean() })),
  create: api
    .route({ method: "POST", path: "/projects", summary: "A new project, last in its stage" })
    .errors({ FORBIDDEN: {}, BAD_REQUEST: apiErrors.BAD_REQUEST })
    .input(
      z.object({
        title: z.string().trim().min(1).max(120),
        description: z.string().trim().max(1000).optional(),
        ownerId: PersonId,
        /** The owner's to do. With one the project starts as going on. */
        firstStep: z.string().trim().max(200).optional(),
        dueOn: z.string().optional(),
        labels: z.array(ProjectLabel).optional(),
        /** All staff when left out. */
        visibility: ProjectVisibility.optional(),
      }),
    )
    .output(Project),
  /** Edits the details. A null due date clears it. Owner, helpers or principal. */
  update: api
    .route({ method: "PATCH", path: "/projects/{id}", summary: "Edit a project" })
    .errors({ FORBIDDEN: {}, NOT_FOUND: {}, BAD_REQUEST: apiErrors.BAD_REQUEST })
    .input(
      z.object({
        id: z.string(),
        title: z.string().trim().min(1).max(120).optional(),
        description: z.string().trim().max(1000).optional(),
        ownerId: PersonId.optional(),
        dueOn: z.string().nullable().optional(),
        labels: z.array(ProjectLabel).optional(),
        visibility: ProjectVisibility.optional(),
      }),
    )
    .output(Project),
  /**
   * Moves a project to a stage, at a position in its column (last when left out).
   * A project not started yet needs a step to go on, and "waiting" needs who or what.
   * Owner, helpers or principal.
   */
  move: api
    .route({ method: "POST", path: "/projects/{id}/move", summary: "Move a project" })
    .errors({ FORBIDDEN: {}, NOT_FOUND: {}, BAD_REQUEST: apiErrors.BAD_REQUEST })
    .input(
      z.object({
        id: z.string(),
        stage: ProjectStage,
        position: z.number().int().min(0).optional(),
        /** Added as the last step. */
        firstStep: z.string().trim().max(200).optional(),
        waitingOn: z.string().trim().max(200).optional(),
      }),
    )
    .output(Project),
  comment: api
    .route({ method: "POST", path: "/projects/{id}/comments", summary: "Comment on a project" })
    .errors({ FORBIDDEN: {}, NOT_FOUND: {} })
    .input(z.object({ id: z.string(), body: z.string().trim().min(1).max(2000) }))
    .output(Project),
  /**
   * Adds a step, last (issue 842). The first one starts a project that wasn't started. Whoever gets
   * a step is on the project from then on, and hears of it when someone else gave it. A finished
   * project's steps don't change. Owner, helpers or principal, as for every change to steps.
   */
  addStep: api
    .route({ method: "POST", path: "/projects/{id}/steps", summary: "Add a step to a project" })
    .errors({ FORBIDDEN: {}, NOT_FOUND: {}, BAD_REQUEST: apiErrors.BAD_REQUEST })
    .input(
      z.object({
        id: z.string(),
        title: StepTitle,
        personId: PersonId.optional(),
        dueOn: StepDay.optional(),
      }),
    )
    .output(StepChanged),
  /** Changes, ticks or moves a step. What is left out stays; null takes the person or the day off. */
  changeStep: api
    .route({
      method: "PATCH",
      path: "/projects/{id}/steps/{stepId}",
      summary: "Change, tick or move a step",
    })
    .errors({ FORBIDDEN: {}, NOT_FOUND: {}, BAD_REQUEST: apiErrors.BAD_REQUEST })
    .input(
      z.object({
        id: z.string(),
        stepId: z.string(),
        title: StepTitle.optional(),
        personId: PersonId.nullable().optional(),
        dueOn: StepDay.nullable().optional(),
        done: z.boolean().optional(),
        /** Its new 0-based place. */
        position: z.number().int().min(0).optional(),
      }),
    )
    .output(StepChanged),
  deleteStep: api
    .route({
      method: "DELETE",
      path: "/projects/{id}/steps/{stepId}",
      summary: "Delete a step",
    })
    .errors({ FORBIDDEN: {}, NOT_FOUND: {}, BAD_REQUEST: apiErrors.BAD_REQUEST })
    .input(z.object({ id: z.string(), stepId: z.string() }))
    .output(StepChanged),
  /**
   * Takes back the last change to a project's steps: the steps, who it put on the project, and the
   * start it made. CONFLICT once something else changed them.
   */
  undoStep: api
    .route({
      method: "POST",
      path: "/projects/{id}/steps/undo",
      summary: "Undo the last change to a project's steps",
    })
    .errors({ FORBIDDEN: {}, NOT_FOUND: {}, CONFLICT: apiErrors.CONFLICT })
    .input(z.object({ id: z.string(), undoId: z.string() }))
    .output(Project),
  /** The signed-in person's own steps for "Needs you": late or due by tomorrow. None while the project waits for someone. */
  needs: api
    .route({
      method: "GET",
      path: "/me/project-steps",
      summary: "The signed-in person's project steps that are late or due by tomorrow",
    })
    .errors({ FORBIDDEN: {} })
    .output(
      z.array(z.object({ projectId: z.string(), projectTitle: z.string(), step: ProjectStep })),
    ),
};
