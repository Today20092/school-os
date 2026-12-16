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
const FEEDBACK_KEPT_FOR = "90 days";

/** The newest notes a list returns. */
const FEEDBACK_LIMIT = 500;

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

type Named = Record<"id" | "givenName" | "familyName", string> &
  Record<"arabicName" | "arabicGivenName" | "email", string | null>;

/** One spelling for the ways people type the same text: no vowel marks or stretching, Western digits. */
const plain = (text: string) =>
  text
    .normalize("NFC")
    .replaceAll(/\p{M}|\u0640/gu, "")
    .replaceAll(/[٠-٩]/g, (d) => String(d.charCodeAt(0) - 0x660))
    .replaceAll(/[۰-۹]/g, (d) => String(d.charCodeAt(0) - 0x6f0));

/** Cuts every name, ID and email of these people from a text, and any email address or phone number. */
export function personalDataCutter(people: Named[]) {
  const known = people
    .flatMap((p) => [p.id, p.givenName, p.familyName, p.arabicName, p.arabicGivenName, p.email])
    .flatMap((text) => (text ? [text, ...text.split(/\s+/)] : []))
    // Without "the", so a name is found as الرشيدي and as للرشيدي.
    .map((text) => plain(text).replace(/^ال(?=..)/, ""))
    .filter((text) => text.length > 1)
    // The longest first, so "Haddad-Al-Rashidi" goes before "Haddad".
    .toSorted((a, b) => b.length - a.length)
    .map((text) =>
      text
        .replaceAll(/[\\^$.*+?()[\]{}|]/g, "\\$&")
        // Letters people swap when typing fast: احمد for أحمد, فاطمه for فاطمة.
        .replaceAll(/[اأإآٱ]/g, "[اأإآٱ]")
        .replaceAll(/[هة]/g, "[هة]")
        .replaceAll(/[يى]/g, "[يى]"),
    );
  // Arabic writes "and", "to", "by" and "the" joined to the word after them: ولمريم is "and to Maryam".
  const joined = "[وف]?(?:[بك]?ال|لل|[بلك])?";
  const personal = new RegExp(
    `[^\\s@]+@[^\\s@]+|\\+?\\d[\\d\\s().-]{6,}\\d|(?<![\\p{L}\\p{N}])${joined}(?:${[...new Set(known)].join("|")})(?![\\p{L}\\p{N}])`,
    "giu",
  );
  return (text: string) => plain(text).replace(personal, "[removed]");
}

/**
 * The notes without who sent them, for handing a bug report to an agent. People name people in
 * their notes, so every name, email address and ID of the school's people is cut from the text too.
 */
export async function anonymizedFeedback(db: SchoolDb) {
  const notes = await feedbackList(db);
  const cut = personalDataCutter(await db.select().from(t.person));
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
