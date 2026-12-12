// The feedback button (issue 132): anyone signed in leaves a note with the page it came from; the Principal
// reads them on the server and the host with `school-os feedback`. HOST_EMAIL gets a short email for each.
import { randomUUID } from "node:crypto";
import { ORPCError } from "@orpc/server";
import { rateLimit } from "./request-guards.ts";
import { desc, eq, lt, sql } from "drizzle-orm";
import { authed, can } from "./access.ts";
import { schoolSchema as t, type SchoolDb } from "./db/index.ts";
import type { EmailSender } from "./notifications.ts";
import { plainWord } from "./server-errors.ts";

const os = authed;

/** How long a note is kept (docs/privacy.md, Retention). */
export const FEEDBACK_KEPT_FOR = "90 days";

/** The newest notes a list returns. */
export const FEEDBACK_LIMIT = 500;

/** The newest notes first, with the sender's name. Also used by the admin command line. */
export async function feedbackList(db: SchoolDb) {
  const rows = await db
    .select({
      feedback: t.feedback,
      givenName: t.person.givenName,
      familyName: t.person.familyName,
    })
    .from(t.feedback)
    .innerJoin(t.person, eq(t.person.id, t.feedback.personId))
    .orderBy(desc(t.feedback.at), desc(t.feedback.id))
    // shortcut: older notes can't be listed; add paging when triage needs them.
    .limit(FEEDBACK_LIMIT);
  return rows.map(({ feedback: f, givenName, familyName }) => ({
    ...f,
    at: new Date(f.at).toISOString(),
    personName: `${givenName} ${familyName}`,
  }));
}

/**
 * The notes without who sent them, for handing a bug report to an agent. People name people in
 * their notes, so every name, email address and ID of the school's people is cut from the text too.
 */
export async function anonymizedFeedback(db: SchoolDb) {
  const notes = await feedbackList(db);
  const people = await db.select().from(t.person);
  const known = people
    .flatMap((p) => [p.id, p.givenName, p.familyName, p.arabicName, p.arabicGivenName, p.email])
    .flatMap((text) => (text ? [text, ...text.split(/\s+/)] : []))
    .filter((text) => text.length > 1)
    // The longest first, so "Haddad-Al-Rashidi" goes before "Haddad".
    .toSorted((a, b) => b.length - a.length)
    .map((text) => text.replaceAll(/[\\^$.*+?()[\]{}|]/g, "\\$&"));
  // Emails and phone numbers of people the school doesn't have on record go too.
  const personal = new RegExp(
    `[^\\s@]+@[^\\s@]+|\\+?\\d[\\d\\s().-]{6,}\\d|(?<![\\p{L}\\p{N}])(?:${[...new Set(known)].join("|")})(?![\\p{L}\\p{N}])`,
    "giu",
  );
  const cut = (text: string) => text.replace(personal, "[removed]");
  return notes.map((n) => ({
    at: n.at,
    page: cut(n.page),
    category: n.category,
    status: n.status,
    errorRef: n.errorRef,
    appVersion: n.appVersion,
    language: n.language,
    viewport: n.viewport,
    note: cut(n.note),
  }));
}

/**
 * Tells the host a note arrived: the `feedback.notify` job, which retries a failed email. The email
 * names only the school: the note stays behind `school-os feedback`, which records the host's access
 * in the school's audit log.
 */
export async function tellHost(
  email: EmailSender | undefined,
  to: string | undefined,
  schoolId: string,
) {
  if (!email || !to) return;
  await email({
    to,
    subject: `New feedback for school-os (${schoolId})`,
    text: `Someone at ${schoolId} sent feedback. Read it with: school-os feedback`,
  });
}

/** Feedback notes per hour from one person. */
export const FEEDBACK_NOTES_PER_HOUR = 10;
const feedbackNotes = rateLimit(FEEDBACK_NOTES_PER_HOUR, 60 * 60_000);

export const feedback = {
  send: os.feedback.send.handler(async ({ context, input }) => {
    const person = context.viewer;
    // Each note emails the host, so a loop can't flood their inbox.
    if (!feedbackNotes(`${context.schoolId} ${person.id}`))
      throw new ORPCError("TOO_MANY_REQUESTS");
    const id = `feedback-${randomUUID()}`;
    // The route only: a query string can carry search terms or names.
    const page = input.page.split(/[?#]/)[0] ?? "";
    await context.db
      .delete(t.feedback)
      .where(lt(t.feedback.at, sql`now() - ${FEEDBACK_KEPT_FOR}::interval`));
    await context.db.insert(t.feedback).values({
      ...input,
      id,
      schoolId: context.schoolId,
      personId: person.id,
      page,
      appVersion: plainWord(input.appVersion),
    });
    // Queued, so a slow mail server never holds up the note.
    await context.tellHost?.();
    return { id };
  }),
  list: os.feedback.list.handler(async ({ context }) => {
    can.readFeedback(context.viewer);
    return feedbackList(context.db);
  }),
  setStatus: os.feedback.setStatus.handler(async ({ context, input }) => {
    can.readFeedback(context.viewer);
    const [row] = await context.db
      .update(t.feedback)
      .set({ status: input.status })
      .where(eq(t.feedback.id, input.id))
      .returning({ id: t.feedback.id, status: t.feedback.status });
    if (!row) throw new ORPCError("NOT_FOUND");
    return row;
  }),
};
