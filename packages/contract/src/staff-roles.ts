import * as z from "zod";
import { Ability } from "./abilities.ts";
import { PersonId, SectionId } from "./schemas.ts";

/** A named list of abilities a school gives its staff (issue 380). */
export const StaffRole = z.object({
  id: z.string(),
  name: z.string().trim().min(1).max(60),
  abilities: z.array(Ability),
  /** Always allows everything, including abilities added later. A school has exactly one such role. */
  full: z.boolean(),
});

/** Where a role counts. */
export const RoleScope = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("school") }),
  z.object({
    kind: z.literal("grades"),
    gradeLevels: z.array(z.number().int().min(0).max(12)).min(1),
  }),
  z.object({ kind: z.literal("classes"), sectionIds: z.array(SectionId).min(1) }),
]);

/** One person holding one role. */
export const RoleGrant = z.object({ roleId: z.string(), personId: PersonId, scope: RoleScope });

export type StaffRole = z.infer<typeof StaffRole>;
export type RoleScope = z.infer<typeof RoleScope>;
export type RoleGrant = z.infer<typeof RoleGrant>;
