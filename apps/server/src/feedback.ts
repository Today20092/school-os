// The feedback button (issue 132): anyone signed in leaves a note with the page it came from; the Principal
// reads them on the server and the host with `school-os feedback`. HOST_EMAIL gets a short email for each.
import { randomUUID } from "node:crypto";
import { implement } from "@orpc/server";
import { contract } from "@school-os/contract";
import { desc, eq } from "drizzle-orm";
import { can, viewer, type Context } from "./access.ts";
import { config } from "./config.ts";
import { schoolSchema as t, type SchoolDb } from "./db/index.ts";
import { log } from "./log.ts";
import { configuredEmail, type EmailSender } from "./notifications.ts";

const os = implement(contract).$context<Context>();

/** Every note, newest first, with the sender's name. Also used by the admin command line. */
export async function feedbackList(db: SchoolDb) {
  const rows = await db
    .select({
      feedback: t.feedback,
      givenName: t.person.givenName,
      familyName: t.person.familyName,
    })
    .from(t.feedback)
    .innerJoin(t.person, eq(t.person.id, t.feedback.personId))
    .orderBy(desc(t.feedback.at));
  return rows.map(({ feedback: f, givenName, familyName }) => ({
    ...f,
    at: new Date(f.at).toISOString(),
    personName: `${givenName} ${familyName}`,
  }));
}

/**
 * Tells the host a note arrived. The email names only the school: the note stays behind
 * `school-os feedback`, which records the host's access in the school's audit log.
 */
export async function tellHost(
  email: EmailSender | undefined,
  to: string | undefined,
  schoolId: string,
) {
  if (!email || !to) return;
  try {
    await email({
      to,
      subject: `New feedback for school-os (${schoolId})`,
      text: `Someone at ${schoolId} sent feedback. Read it with: school-os feedback`,
    });
  } catch (error) {
    // shortcut: a failed email is logged, not retried; move to the job queue if notes go missing.
    log.error("feedback email to host failed", { error });
  }
}

export const feedback = {
  send: os.feedback.send.handler(async ({ context, input }) => {
    const person = await viewer(context);
    const id = `feedback-${randomUUID()}`;
    // The route only: a query string can carry search terms or names.
    const page = input.page.split(/[?#]/)[0] ?? "";
    await context.db
      .insert(t.feedback)
      .values({ id, schoolId: context.schoolId, personId: person.id, page, note: input.note });
    await tellHost(configuredEmail, config.HOST_EMAIL, context.schoolId);
    return { id };
  }),
  list: os.feedback.list.handler(async ({ context }) => {
    can.readFeedback(await viewer(context));
    return feedbackList(context.db);
  }),
};
