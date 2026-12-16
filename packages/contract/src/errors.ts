// Errors the API can return, in a form a screen can act on without reading the server's English
// message: the HTTP-style code, plus a reason on the refusals a screen explains in its own words.
import { ORPCError } from "@orpc/client";
import * as z from "zod";

/** Why the server refused a request it understood. Each has an `errors.<reason>` translation. */
export const ErrorReason = z.enum([
  /** A webhook address on the school's own network that the endpoint or the host doesn't allow. */
  "privateEndpoint",
  /** Attendance taken outside the day it was for (an offline register sent too late). */
  "takeWindowClosed",
]);
export type ErrorReason = z.infer<typeof ErrorReason>;
export const ErrorData = z.object({ reason: ErrorReason });
export type ErrorData = z.infer<typeof ErrorData>;

/**
 * Error declarations for `.errors(...)`. Every procedure can answer UNAUTHORIZED (no session) and
 * TOO_MANY_REQUESTS (rate limit), so the contract adds those to all of them.
 */
export const apiErrors = {
  UNAUTHORIZED: {},
  FORBIDDEN: {},
  NOT_FOUND: {},
  CONFLICT: {},
  BAD_REQUEST: { data: ErrorData.optional() },
  TOO_MANY_REQUESTS: {},
} as const;

/**
 * What went wrong, for choosing a message (`t(\`errors.${kind}\`)`) or a next step. "network" means
 * the request never got an answer; "server" a 5xx; "unknown" an error that isn't from the API.
 */
export const ErrorKind = z.enum([
  ...ErrorReason.options,
  "unauthorized",
  "forbidden",
  "notFound",
  "conflict",
  "badRequest",
  "tooManyRequests",
  "network",
  "server",
  "unknown",
]);
export type ErrorKind = z.infer<typeof ErrorKind>;

export function errorKind(error: unknown): ErrorKind {
  // fetch rejects with a TypeError when the request never reached the server.
  if (error instanceof TypeError) return "network";
  if (!(error instanceof ORPCError)) return "unknown";
  const reason = ErrorData.safeParse(error.data);
  if (reason.success) return reason.data.reason;
  const status: number = error.status;
  if (status >= 500) return "server";
  switch (status) {
    case 401:
      return "unauthorized";
    case 403:
      return "forbidden";
    case 404:
      return "notFound";
    case 409:
      return "conflict";
    case 429:
      return "tooManyRequests";
    default:
      return "badRequest";
  }
}

/**
 * TanStack Query's `retry`: try again up to three times, and only when trying again can help (the
 * network or the server failed). A 4xx is a permanent answer, so retrying only delays the message.
 */
export function retryQuery(failureCount: number, error: unknown): boolean {
  const kind = errorKind(error);
  return failureCount < 3 && (kind === "network" || kind === "server");
}
