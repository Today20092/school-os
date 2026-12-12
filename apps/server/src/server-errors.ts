// Logs the errors nobody planned for: a handler that throws, or an ORPCError with a 5xx status such
// as a reply that fails its own contract. Expected refusals (FORBIDDEN, NOT_FOUND, BAD_REQUEST) are
// answers, not faults, and stay out of the log. A thrown error's message can carry query values
// (drizzle puts the parameters in it), so only names, codes, field paths and stack frames are
// written, never messages or values (docs/privacy.md). Each gets a code such as ERR-7K2M9X, in the
// log line, the reply's data and the school's incident list (incidents.ts).
import { ORPCError, ValidationError } from "@orpc/server";
import { newErrorRef } from "@school-os/contract";
import { log } from "./log.ts";

/** An error's name or code: one plain word, so text slipped into either is dropped. */
export const plainWord = (value: unknown) =>
  typeof value === "string" && /^[\w$.-]{1,80}$/.test(value) ? value : undefined;

/**
 * The stack's code locations. A stack starts with the message, which can span lines and hold query
 * parameters, so the message is cut first and only lines that name a place in the code are kept.
 */
function stackFrames({ message, stack = "" }: Error): string[] {
  const start = stack.indexOf(message);
  return (start === -1 ? stack : stack.slice(start + message.length))
    .split("\n")
    .map((line) => line.trim())
    .filter((line) => /^at (.*:\d+:\d+\)?|.*\((native|<anonymous>)\))$/.test(line))
    .slice(0, 7);
}

const describe = (e: unknown) => {
  if (!(e instanceof Error)) return { name: typeof e, frames: [] };
  const code = "code" in e ? plainWord(e.code) : undefined;
  return { name: plainWord(e.name) ?? "Error", ...(code && { code }), frames: stackFrames(e) };
};

/** One unexpected error, without anything about a person. */
export type ServerFault = {
  ref: string;
  procedure: string;
  errorName: string;
  errorCode: string | undefined;
  frames: string[];
};

/** A client interceptor for RPCHandler and OpenAPIHandler: logs the error and replies with its code. */
export async function logServerErrors<T>({
  next,
  path,
  context,
}: {
  next: () => Promise<T>;
  path: readonly string[];
  context: { recordFault?: ((fault: ServerFault) => unknown) | undefined };
}): Promise<T> {
  try {
    return await next();
  } catch (error) {
    if (error instanceof ORPCError && error.status < 500) throw error;
    const ref = newErrorRef();
    const procedure = path.join(".");
    const failure = describe(error);
    const cause = error instanceof Error ? error.cause : undefined;
    const causedBy = cause === undefined ? undefined : describe(cause);
    log.error("request failed", {
      ref,
      procedure,
      failure,
      ...(causedBy && { cause: causedBy }),
      ...(cause instanceof ValidationError && {
        fields: cause.issues.map((issue) =>
          (issue.path ?? [])
            .map((p) => String(typeof p === "object" && p !== null ? p.key : p))
            .join("."),
        ),
      }),
    });
    context.recordFault?.({
      ref,
      procedure,
      errorName: failure.name,
      // A failed query's own error has no code; PostgreSQL's is on its cause.
      errorCode: causedBy?.code ?? failure.code,
      frames: failure.frames,
    });
    throw new ORPCError(error instanceof ORPCError ? error.code : "INTERNAL_SERVER_ERROR", {
      status: error instanceof ORPCError ? error.status : 500,
      // Written by us for the person, unlike any other error's message.
      message: error instanceof ORPCError ? error.message : "Internal server error",
      data: { errorRef: ref },
      cause: error,
    });
  }
}
