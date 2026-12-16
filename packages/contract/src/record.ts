import * as z from "zod";

// The target domain model (the WIP port). Every record carries a school ID (docs/features.md, "Many schools on one install").
export const Id = z.string();
export const SchoolScoped = z.object({ id: Id, schoolId: Id });
export const IsoDate = z.string().describe("YYYY-MM-DD");
/** The server compares these as text (issue 523), so they must start with the ISO date and time. */
export const IsoDateTime = z
  .string()
  .max(25)
  .regex(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}/)
  .describe("ISO 8601 date and time");
