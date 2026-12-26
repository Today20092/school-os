import * as z from "zod";

// What a school sets for itself and every signed-in screen may read (`School`).

/** How the school's printouts look (issue 672). The school changes these on its School settings page. */
export const PrintSettings = z.object({
  paperSize: z.enum(["letter", "a4"]),
  /** Printouts that show student or family details say so in their footer. */
  confidentialLine: z.boolean(),
});
export type PrintSettings = z.infer<typeof PrintSettings>;
export const DEFAULT_PRINT_SETTINGS: PrintSettings = {
  paperSize: "letter",
  confidentialLine: true,
};

/** A time on the school's clock, "21:00". */
const Clock = z.iso.time({ precision: -1 });

/**
 * When email and phone notifications wait (issue 759), on the school's clock. An end before the
 * start is the next morning.
 */
export const QuietHours = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("off") }),
  z
    .object({ kind: z.literal("daily"), from: Clock, to: Clock })
    .refine((h) => h.from !== h.to, { message: "The start and the end must differ." }),
]);
export type QuietHours = z.infer<typeof QuietHours>;

/** When the school is open, for families who wait for an answer (issue 759). Null: it doesn't say. */
export const SchoolHours = z
  .object({ from: Clock, to: Clock })
  .refine((h) => h.from < h.to, { message: "The end must be after the start." })
  .nullable();
export type SchoolHours = z.infer<typeof SchoolHours>;
