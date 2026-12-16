// Messages (loop 3 of the pilot, issue 131), served from PostgreSQL. The rules are
// docs/privacy.md's.
import { ORPCError } from "@orpc/server";
import { type PersonId, type ThreadWithPeople } from "@school-os/contract";
import { and, asc, desc, eq, getTableColumns, inArray, lte, sql } from "drizzle-orm";
import { can, mustExist, authed, type SignedIn, type Viewer } from "./access.ts";
import * as audit from "./audit.ts";
import { schoolNow as stamp } from "./clock.ts";
import { peopleById, sectionsWhere, toPerson } from "./core.ts";
import { schoolSchema as t, type SchoolDb } from "./db/index.ts";
import { noticeText } from "./notice-text.ts";

const os = authed;
/** The newest conversations the inbox lists, and the newest messages each one carries. */
export const THREAD_LIMIT = 100;
export const MESSAGE_LIMIT = 200;
type PersonRow = typeof t.person.$inferSelect;

/** Unread when someone else wrote since the person last opened it, or they marked it unread. */
function isUnread(
  messages: { authorId: string; sentAt: string }[],
  readAt: string | undefined,
  personId: string,
) {
  const last = messages.at(-1);
  if (!last) return false;
  return readAt === undefined ? last.authorId !== personId : readAt < last.sentAt;
}

/** Threads as `personId` sees them, in the order of `ids`. */
async function threadViews(
  db: SchoolDb,
  ids: string[],
  personId: string,
): Promise<ThreadWithPeople[]> {
  if (ids.length === 0) return [];
  const newest = db
    .select({
      ...getTableColumns(t.message),
      n: sql<number>`row_number() over (partition by ${t.message.threadId} order by ${t.message.sentAt} desc, ${t.message.id} desc)`.as(
        "n",
      ),
    })
    .from(t.message)
    .where(inArray(t.message.threadId, ids))
    .as("newest");
  const [threads, participants, messages] = await Promise.all([
    db.select().from(t.messageThread).where(inArray(t.messageThread.id, ids)),
    db
      .select()
      .from(t.threadParticipant)
      .where(inArray(t.threadParticipant.threadId, ids))
      .orderBy(asc(t.threadParticipant.position)),
    // shortcut: each thread carries its newest MESSAGE_LIMIT messages; add paging when one runs longer.
    db
      .select()
      .from(newest)
      .where(lte(newest.n, MESSAGE_LIMIT))
      .orderBy(asc(newest.sentAt), asc(newest.id)),
  ]);
  const people = await peopleById(db, [...new Set(participants.map((p) => p.personId))]);
  const sectionIds = threads.flatMap((th) => th.sectionId ?? []);
  const sections = sectionIds.length
    ? await db.select().from(t.section).where(inArray(t.section.id, sectionIds))
    : [];
  return ids.map((id) => {
    const { studentId, sectionId, ...th } = mustExist(threads.find((x) => x.id === id));
    const ps = participants.filter((p) => p.threadId === id);
    const ms = messages
      .filter((m) => m.threadId === id)
      .map((m) => ({ id: m.id, authorId: m.authorId, body: m.body, sentAt: m.sentAt }));
    const mine = ps.find((p) => p.personId === personId);
    const sectionName = sections.find((s) => s.id === sectionId)?.courseName;
    return {
      ...th,
      ...(studentId && { studentId }),
      ...(sectionId && { sectionId }),
      participantIds: ps.map((p) => p.personId),
      participants: ps.flatMap((p) => {
        const row = people.get(p.personId);
        return row ? [toPerson(row)] : [];
      }),
      messages: ms,
      readAt: Object.fromEntries(
        ps.flatMap((p) => (p.readAt === null ? [] : [[p.personId, p.readAt]])),
      ),
      ...(sectionName && { sectionName }),
      unread: isUnread(ms, mine?.readAt ?? undefined, personId),
      starred: mine?.starred ?? false,
      archived: mine?.archived ?? false,
    };
  });
}

/** Someone else's thread answers NOT_FOUND, the same as a missing one, so IDs reveal nothing. */
async function ownThread(db: SchoolDb, threadId: string, personId: PersonId) {
  const [row] = await db
    .select()
    .from(t.threadParticipant)
    .where(
      and(eq(t.threadParticipant.threadId, threadId), eq(t.threadParticipant.personId, personId)),
    );
  if (!row) throw new ORPCError("NOT_FOUND");
}

export type Writer = Pick<SchoolDb, "insert" | "update" | "select">;

/**
 * A message id that sorts after earlier ones in its thread (the time in milliseconds, never repeated
 * by this server) and never collides when two people send at once (random characters).
 */
let lastMs = 0;
function messageId(threadId: string) {
  lastMs = Math.max(Date.now(), lastMs + 1);
  return `${threadId}-${lastMs.toString(36).padStart(9, "0")}-${crypto.randomUUID().slice(0, 8)}`;
}

/**
 * Adds a message inside the caller's transaction; it brings the thread back to everyone's inbox.
 * Returns the notice to send once the transaction commits.
 */
export async function addMessage(
  tx: Writer,
  threadId: string,
  author: PersonRow,
  body: string,
  sentAt: string,
) {
  await tx
    .insert(t.message)
    .values({ id: messageId(threadId), threadId, authorId: author.id, body, sentAt });
  await tx
    .update(t.threadParticipant)
    .set({ archived: false })
    .where(eq(t.threadParticipant.threadId, threadId));
  await tx
    .update(t.threadParticipant)
    .set({ readAt: sentAt })
    .where(
      and(eq(t.threadParticipant.threadId, threadId), eq(t.threadParticipant.personId, author.id)),
    );
  const [thread] = await tx.select().from(t.messageThread).where(eq(t.messageThread.id, threadId));
  const others = (
    await tx.select().from(t.threadParticipant).where(eq(t.threadParticipant.threadId, threadId))
  )
    .map((p) => p.personId)
    .filter((id) => id !== author.id);
  // The notice says who wrote, not what: the message stays behind sign-in.
  return { ...noticeText.newMessage(mustExist(thread).subject, author), people: others };
}

/** Families of a student, each with its guardians: one family is one household. */
export async function familiesOf(db: Pick<SchoolDb, "select">, studentIds: PersonId[]) {
  if (studentIds.length === 0) return [];
  const families = await db
    .select({ id: t.familyMember.familyId })
    .from(t.familyMember)
    .where(and(eq(t.familyMember.kind, "student"), inArray(t.familyMember.personId, studentIds)));
  const ids = [...new Set(families.map((f) => f.id))].toSorted((a, b) => a.localeCompare(b));
  if (ids.length === 0) return [];
  const members = await db
    .select()
    .from(t.familyMember)
    .where(inArray(t.familyMember.familyId, ids))
    .orderBy(asc(t.familyMember.personId));
  return ids.map((id) => ({
    id,
    guardianIds: members
      .filter((m) => m.familyId === id && m.kind === "guardian")
      .map((m) => m.personId),
    studentIds: members
      .filter((m) => m.familyId === id && m.kind === "student")
      .map((m) => m.personId),
  }));
}

/**
 * Classes a person may write about: a teacher their own, and staff those their roles cover.
 * Parents and students reply only. Families are reached through their child.
 */
async function recipients(db: SchoolDb, person: Viewer, today: string) {
  if (!can.writeFirst(person)) return [];
  const sections = (await sectionsWhere(db, undefined, today)).filter((s) =>
    can.messageClass(person, s),
  );
  const studentIds = [...new Set(sections.flatMap((s) => s.studentIds))];
  const families = await familiesOf(db, studentIds);
  const people = await peopleById(db, [...studentIds, ...families.flatMap((f) => f.guardianIds)]);
  const guardiansOf = (studentId: PersonId) =>
    families
      .filter((f) => f.studentIds.includes(studentId))
      .flatMap((f) => f.guardianIds)
      .flatMap((id) => people.get(id) ?? [])
      .map(toPerson);
  return sections.map((s) => ({
    section: { id: s.id, courseName: s.courseName },
    students: s.studentIds
      .flatMap((id) => people.get(id) ?? [])
      .map((student) => ({ student: toPerson(student), guardians: guardiansOf(student.id) }))
      .filter((r) => r.guardians.length > 0)
      .sort((a, b) => a.student.familyName.localeCompare(b.student.familyName)),
  }));
}

/** The viewer's conversations, newest first (messaging.threads, home.teacher). */
export async function threadsOf(context: SignedIn) {
  const { db } = context;
  const me = context.viewer;
  const rows = await db
    .select({ id: t.threadParticipant.threadId, last: sql<string>`max(${t.message.sentAt})` })
    .from(t.threadParticipant)
    .innerJoin(t.message, eq(t.message.threadId, t.threadParticipant.threadId))
    .where(eq(t.threadParticipant.personId, me.id))
    .groupBy(t.threadParticipant.threadId)
    .orderBy(sql`max(${t.message.sentAt}) desc`, asc(t.threadParticipant.threadId))
    // shortcut: older conversations can't be reached; add paging when a school needs them.
    .limit(THREAD_LIMIT);
  return threadViews(
    db,
    rows.map((r) => r.id),
    me.id,
  );
}

export const messaging = {
  threads: os.messaging.threads.handler(({ context }) => threadsOf(context)),
  recipients: os.messaging.recipients.handler(async ({ context }) =>
    recipients(context.db, context.viewer, context.today),
  ),
  start: os.messaging.start.handler(async ({ context, input }) => {
    const { db, schoolId } = context;
    const me = context.viewer;
    const section = (await recipients(db, me, context.today)).find(
      (r) => r.section.id === input.sectionId,
    );
    const allowed = new Set(section?.students.map((s) => s.student.id));
    if (!section || !input.studentIds.every((id) => allowed.has(id)))
      throw new ORPCError("FORBIDDEN");
    // One conversation per family, so families never see each other. A child with two homes has two.
    const chosen = new Set(input.studentIds);
    const families = (await familiesOf(db, input.studentIds)).filter(
      (f) => f.guardianIds.length > 0,
    );
    const sentAt = await stamp(db);
    // Every conversation or none: a failure halfway leaves no family without its thread.
    const started = await db.transaction(async (tx) => {
      const out: { id: string; notice: Awaited<ReturnType<typeof addMessage>> }[] = [];
      for (const f of families) {
        const id = `thread-${crypto.randomUUID()}`;
        await tx.insert(t.messageThread).values({
          id,
          schoolId,
          subject: input.subject,
          studentId: f.studentIds.find((s) => chosen.has(s)),
          sectionId: input.sectionId,
        });
        await tx.insert(t.threadParticipant).values(
          [me.id, ...f.guardianIds].map((personId, position) => ({
            threadId: id,
            personId,
            position,
          })),
        );
        out.push({ id, notice: await addMessage(tx, id, me, input.body, sentAt) });
      }
      return out;
    });
    for (const { notice } of started) await context.notify?.(notice);
    return threadViews(
      db,
      started.map((s) => s.id),
      me.id,
    );
  }),
  send: os.messaging.send.handler(async ({ context, input }) => {
    const me = context.viewer;
    const { db } = context;
    await ownThread(db, input.threadId, me.id);
    const sentAt = await stamp(db);
    const notice = await db.transaction((tx) =>
      addMessage(tx, input.threadId, me, input.body, sentAt),
    );
    await context.notify?.(notice);
    return mustExist((await threadViews(db, [input.threadId], me.id))[0]);
  }),
  update: os.messaging.update.handler(async ({ context, input }) => {
    const { db } = context;
    const me = context.viewer;
    await ownThread(db, input.threadId, me.id);
    const [last] = await db
      .select({ sentAt: t.message.sentAt })
      .from(t.message)
      .where(eq(t.message.threadId, input.threadId))
      .orderBy(desc(t.message.sentAt))
      .limit(1);
    const changes = {
      ...(input.unread !== undefined && { readAt: input.unread ? "" : (last?.sentAt ?? "") }),
      ...(input.starred !== undefined && { starred: input.starred }),
      ...(input.archived !== undefined && { archived: input.archived }),
    };
    if (Object.keys(changes).length > 0)
      await db
        .update(t.threadParticipant)
        .set(changes)
        .where(
          and(
            eq(t.threadParticipant.threadId, input.threadId),
            eq(t.threadParticipant.personId, me.id),
          ),
        );
    return mustExist((await threadViews(db, [input.threadId], me.id))[0]);
  }),
  oversee: os.messaging.oversee.handler(async ({ context, input }) => {
    const { db, schoolId } = context;
    const me = context.viewer;
    can.overseeThreads(me);
    const [thread] = await db
      .select()
      .from(t.messageThread)
      .where(eq(t.messageThread.id, input.threadId));
    if (!thread) throw new ORPCError("NOT_FOUND");
    // The entry commits with the read, so no one sees a thread without it being logged.
    return audit.change(db, async (tx) => ({
      result: mustExist((await threadViews(tx, [thread.id], me.id))[0]),
      audit: {
        schoolId,
        actorId: me.id,
        subjectId: thread.id,
        action: "thread.opened",
        reason: input.reason,
      },
    }));
  }),
};
