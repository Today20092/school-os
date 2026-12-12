// Unexpected errors, kept for 90 days without anything about a person (issue 375, docs/privacy.md).
// The server's come from server-errors.ts, a crashed screen's from `incidents.reportClient`; the host
// reads them with `school-os incidents`.
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { ORPCError } from "@orpc/server";
import { desc, eq, lt, sql } from "drizzle-orm";
import * as z from "zod";
import { authed } from "./access.ts";
import { schoolSchema as t, type SchoolDb } from "./db/index.ts";
import { rateLimit } from "./request-guards.ts";
import { plainWord } from "./server-errors.ts";

/** How long an incident is kept (docs/privacy.md, Retention). */
export const INCIDENTS_KEPT_FOR = "90 days";

const { version } = z
  .object({ version: z.string() })
  .parse(JSON.parse(readFileSync(new URL("../../../package.json", import.meta.url), "utf8")));

/**
 * The pathname, with every part that isn't a plain word masked: an ID in a path can be a person's,
 * as in `/api/people/{id}`.
 */
const safeRoute = (route: string) =>
  (route.split(/[?#]/)[0] ?? "")
    .split("/")
    .map((part) => (/^[a-zA-Z-]{0,40}$/.test(part) ? part : "$id"))
    .join("/");

type NewIncident = Omit<typeof t.incident.$inferInsert, "id" | "at" | "appVersion"> & {
  appVersion?: string;
};

/** Saves one incident and drops the ones past their time. */
export async function saveIncident(db: SchoolDb, incident: NewIncident) {
  await db
    .delete(t.incident)
    .where(lt(t.incident.at, sql`now() - ${INCIDENTS_KEPT_FOR}::interval`));
  await db.insert(t.incident).values({
    appVersion: version,
    ...incident,
    id: `incident-${randomUUID()}`,
    route: safeRoute(incident.route),
  });
}

/** The newest incidents first, or the ones with a code. Used by the admin command line. */
export async function incidentList(db: SchoolDb, opts: { ref: string | undefined; limit: number }) {
  const rows = await db
    .select()
    .from(t.incident)
    .where(opts.ref ? eq(t.incident.ref, opts.ref) : undefined)
    .orderBy(desc(t.incident.at), desc(t.incident.id))
    .limit(opts.limit);
  return rows.map((row) => ({ ...row, at: new Date(row.at).toISOString() }));
}

/** Crash reports per hour from one person: a screen that keeps crashing can't fill the table. */
export const CRASH_REPORTS_PER_HOUR = 30;
const crashReports = rateLimit(CRASH_REPORTS_PER_HOUR, 60 * 60_000);

export const incidents = {
  reportClient: authed.incidents.reportClient.handler(async ({ context, input }) => {
    if (!crashReports(`${context.schoolId} ${context.viewer.id}`))
      throw new ORPCError("TOO_MANY_REQUESTS");
    await saveIncident(context.db, {
      schoolId: context.schoolId,
      source: "client",
      ref: input.ref,
      route: input.route,
      errorName: plainWord(input.errorName) ?? "Error",
      appVersion: plainWord(input.appVersion) ?? "unknown",
    });
    return { ref: input.ref };
  }),
};
