// Announcements (loop 3 of the pilot, issue 131), served from PostgreSQL. The rules are
// docs/privacy.md's.
import { ORPCError } from "@orpc/server";
import {
  type AnnouncementCard,
  type PersonId,
  type Audience,
  canAnnounce,
  canChangeAnnouncement,
  canMarkUrgent,
  postedAs,
} from "@school-os/contract";
import { and, desc, eq, inArray, or, sql } from "drizzle-orm";
import {
  type SignedIn,
  type Viewer,
  withAccess,
  gradeStudents,
  mustExist,
  reachOf,
  authed,
} from "./access.ts";
import { schoolNow as stamp } from "./clock.ts";
import { peopleById, sectionsWhere } from "./core.ts";
import { schoolSchema as t, type SchoolDb } from "./db/index.ts";

const os = authed;
/** The newest announcements a list returns. */
export const ANNOUNCEMENT_LIMIT = 200;

/** IDs of the students an audience reaches. */
async function audienceStudents(db: SchoolDb, a: Audience, today: string) {
  if (a.scope === "section") {
    const [section] = await sectionsWhere(db, [a.sectionId], today);
    return section?.studentIds ?? [];
  }
  return gradeStudents(db, a.scope === "grade" ? a.gradeLevel : undefined);
}

async function postable(db: SchoolDb, person: Viewer, audience: Audience, today: string) {
  const section =
    audience.scope === "section"
      ? (await sectionsWhere(db, [audience.sectionId], today))[0]
      : undefined;
  if (audience.scope === "section" && !section) throw new ORPCError("FORBIDDEN");
  if (!canAnnounce(person, audience, section)) throw new ORPCError("FORBIDDEN");
}

async function changeable(context: SignedIn, id: string) {
  const actor = context.viewer;
  const [row] = await context.db.select().from(t.announcement).where(eq(t.announcement.id, id));
  if (!row) throw new ORPCError("NOT_FOUND");
  if (!canChangeAnnouncement(actor, row)) throw new ORPCError("FORBIDDEN");
  return { actor, row };
}

async function cards(db: SchoolDb, rows: (typeof t.announcement.$inferSelect)[]) {
  const found = await peopleById(db, [...new Set(rows.map((r) => r.authorId))]);
  const authors = new Map((await withAccess(db, [...found.values()])).map((p) => [p.id, p]));
  const sectionIds = rows.flatMap((r) =>
    r.audience.scope === "section" ? [r.audience.sectionId] : [],
  );
  const sections = sectionIds.length
    ? await db.select().from(t.section).where(inArray(t.section.id, sectionIds))
    : [];
  return rows.map(({ editedAt, ...a }): AnnouncementCard => {
    const author = mustExist(authors.get(a.authorId));
    const signedAs = postedAs(author, a.audience);
    const sectionId = a.audience.scope === "section" ? a.audience.sectionId : undefined;
    const courseName = sections.find((s) => s.id === sectionId)?.courseName;
    return {
      ...a,
      ...(editedAt && { editedAt }),
      author: {
        givenName: author.givenName,
        familyName: author.familyName,
        ...(author.arabicName && { arabicName: author.arabicName }),
      },
      ...(signedAs && { postedAs: signedAs }),
      ...(courseName && { courseName }),
    };
  });
}

/** Announcements the viewer, or one of their students, receives, newest first. */
export async function announcementsFor(
  context: SignedIn,
  input: { studentId?: PersonId | undefined },
) {
  const { db } = context;
  const reach = await reachOf(context, input.studentId);
  const a = t.announcement.audience;
  // The same rule as audienceIncludes, in SQL, so the database returns only what this person gets.
  const reaches = reach.everything
    ? undefined
    : or(
        sql`${a}->>'scope' = 'school'`,
        and(
          sql`${a}->>'scope' = 'grade'`,
          inArray(sql`(${a}->>'gradeLevel')::int`, [
            ...new Set(reach.students.flatMap((s) => s.gradeLevel ?? [])),
          ]),
        ),
        and(
          sql`${a}->>'scope' = 'section'`,
          inArray(sql`${a}->>'sectionId'`, [...reach.sectionIds]),
        ),
      );
  const rows = await db
    .select()
    .from(t.announcement)
    .where(reaches)
    .orderBy(desc(t.announcement.publishedAt), desc(t.announcement.id))
    // shortcut: older announcements can't be reached; add paging when a school needs them.
    .limit(ANNOUNCEMENT_LIMIT);
  return cards(db, rows);
}

export const announcements = {
  list: os.announcements.list.handler(({ context, input }) => announcementsFor(context, input)),
  reach: os.announcements.reach.handler(async ({ context, input }) => {
    const { db } = context;
    await postable(db, context.viewer, input.audience, context.today);
    const students = await audienceStudents(db, input.audience, context.today);
    if (students.length === 0) return { families: 0 };
    const rows = await db
      .selectDistinct({ id: t.familyMember.familyId })
      .from(t.familyMember)
      .where(and(eq(t.familyMember.kind, "student"), inArray(t.familyMember.personId, students)));
    return { families: rows.length };
  }),
  create: os.announcements.create.handler(async ({ context, input }) => {
    const { db, schoolId } = context;
    const author = context.viewer;
    await postable(db, author, input.audience, context.today);
    if (input.urgent && !canMarkUrgent(author)) throw new ORPCError("FORBIDDEN");
    const [row] = await db
      .insert(t.announcement)
      .values({
        id: `announcement-${crypto.randomUUID()}`,
        schoolId,
        authorId: author.id,
        audience: input.audience,
        title: input.title,
        body: input.body,
        publishedAt: await stamp(db),
        urgent: input.urgent,
      })
      .returning();
    // Families by inbox and email; students in their inbox.
    const students = await audienceStudents(db, input.audience, context.today);
    await context.notify?.({
      title: input.title,
      body: input.body,
      people: students,
      guardiansOf: students,
    });
    return mustExist((await cards(db, [mustExist(row)]))[0]);
  }),
  update: os.announcements.update.handler(async ({ context, input }) => {
    const { actor, row } = await changeable(context, input.id);
    if (input.urgent && !row.urgent && !canMarkUrgent(actor)) throw new ORPCError("FORBIDDEN");
    const [updated] = await context.db
      .update(t.announcement)
      .set({
        title: input.title,
        body: input.body,
        urgent: input.urgent,
        editedAt: await stamp(context.db),
      })
      .where(eq(t.announcement.id, row.id))
      .returning();
    return mustExist((await cards(context.db, [mustExist(updated)]))[0]);
  }),
  delete: os.announcements.delete.handler(async ({ context, input }) => {
    const { row } = await changeable(context, input.id);
    await context.db.delete(t.announcement).where(eq(t.announcement.id, row.id));
    return { ok: true };
  }),
};
