import * as z from "zod";
import { api } from "../procedure.ts";

/** The short code for one unexpected error, in the log, the `incident` table and what the person sees. */
export const ErrorRef = z.string().regex(/^ERR-[0-9A-HJKMNP-TV-Z]{6}$/);

// Crockford's base 32: no I, L, O or U, so a code read out on the phone isn't misheard.
const LETTERS = "0123456789ABCDEFGHJKMNPQRSTVWXYZ";
export const newErrorRef = () =>
  `ERR-${Array.from(crypto.getRandomValues(new Uint8Array(6)), (byte) => LETTERS[byte % 32]).join("")}`;

/** The code a 5xx reply carries in its data (server-errors.ts), or undefined. */
export function errorRefOf(error: unknown): string | undefined {
  const parsed = z.object({ data: z.object({ errorRef: ErrorRef }) }).safeParse(error);
  return parsed.success ? parsed.data.data.errorRef : undefined;
}

export const incidentsProcedures = {
  reportClient: api
    .route({
      method: "POST",
      path: "/incidents/client",
      summary:
        "Record that a screen crashed: its code, route and error name, never the message. Anyone signed in",
    })
    .input(
      z.object({
        ref: ErrorRef,
        route: z.string().max(500),
        errorName: z.string().max(200),
        appVersion: z.string().max(100),
      }),
    )
    .output(z.object({ ref: ErrorRef })),
};
