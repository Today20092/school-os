// Logs the errors nobody planned for: a handler that throws, or an ORPCError with a 5xx status such
// as a reply that fails its own contract. Expected refusals (FORBIDDEN, NOT_FOUND, BAD_REQUEST) are
// answers, not faults, and stay out of the log. A thrown error's message can carry query values
// (drizzle puts the parameters in it), so only names, codes, field paths and stack frames are
// written, never messages or values (docs/privacy.md).
import { ORPCError, ValidationError } from "@orpc/server";
import { log } from "./log.ts";

const describe = (e: unknown) => {
  if (!(e instanceof Error)) return { name: typeof e };
  const code = "code" in e && typeof e.code === "string" ? e.code : undefined;
  return {
    name: e.name,
    ...(code && { code }),
    // The first stack line repeats the message.
    frames: e.stack
      ?.split("\n")
      .slice(1, 8)
      .map((l) => l.trim()),
  };
};

export function serverErrorFields(error: unknown): Record<string, unknown> | undefined {
  if (error instanceof ORPCError && error.status < 500) return undefined;
  const cause = error instanceof Error ? error.cause : undefined;
  return {
    failure: describe(error),
    ...(cause !== undefined && { cause: describe(cause) }),
    ...(cause instanceof ValidationError && {
      fields: cause.issues.map((issue) =>
        (issue.path ?? [])
          .map((p) => String(typeof p === "object" && p !== null ? p.key : p))
          .join("."),
      ),
    }),
  };
}

/** A client interceptor for RPCHandler and OpenAPIHandler: logs, then rethrows unchanged. */
export async function logServerErrors<T>({
  next,
  path,
}: {
  next: () => Promise<T>;
  path: readonly string[];
}): Promise<T> {
  try {
    return await next();
  } catch (error) {
    const fields = serverErrorFields(error);
    if (fields) log.error("request failed", { procedure: path.join("."), ...fields });
    throw error;
  }
}
