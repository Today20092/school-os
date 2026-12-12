// `pnpm db:seed`: loads the generated fake school into its own database and registers it in the
// control database for the host "localhost". Fake data only; it wipes that school's database first.
import { SectionId } from "@school-os/contract";
import { DEMO, generateDataset } from "@school-os/fake-data";
import { sql } from "drizzle-orm";
import { config } from "../config.ts";
import { closeAll, CONTROL_DATABASE_URL, controlDb, controlSchema, schoolDb } from "./index.ts";
import { ensureDatabase, migrateControl, migrateSchool } from "./migrate.ts";
import { addStarterRoles } from "../staff-roles.ts";
import * as t from "./school-schema.ts";

const fakeSchoolUrl = () => {
  const url = new URL(CONTROL_DATABASE_URL);
  url.pathname = "/school_os_fake";
  return url.toString();
};

export async function seed({
  hostname = config.SEED_HOSTNAME ?? "localhost",
  databaseUrl = config.SEED_DATABASE_URL ?? fakeSchoolUrl(),
} = {}) {
  // The same default seed as the fake client, so IDs match in the browser and on the server.
  const data = generateDataset();
  await migrateControl();
  await ensureDatabase(databaseUrl);
  await controlDb
    .insert(controlSchema.school)
    .values({ id: data.school.id, hostname, databaseUrl })
    .onConflictDoUpdate({ target: controlSchema.school.id, set: { hostname, databaseUrl } });
  await migrateSchool(databaseUrl);

  const { gradingPeriods, ...school } = data.school;
  await schoolDb(databaseUrl).transaction(async (tx) => {
    await tx.execute(
      sql`truncate incident, webhook_delivery, webhook_endpoint, alert, project, conference_slot, quiz_score, quiz_attempt, quiz, discussion_reply, discussion, rubric_picks, rubric, unit, syllabus, submission, result, line_item, category, calendar_feed, message, thread_participant, message_thread, announcement, calendar_event, dev_viewer,cover_grant, section_member, section, guardianship, family_member, family, role_grant, staff_role, person, grading_period, school cascade`,
    );
    await tx.insert(t.school).values(school);
    await tx
      .insert(t.gradingPeriod)
      .values(gradingPeriods.map((p) => ({ ...p, schoolId: school.id })));
    await tx.insert(t.person).values(data.people);
    await addStarterRoles(tx, school.id);
    await tx.insert(t.roleGrant).values(
      data.people.flatMap((p) =>
        p.access.map((a) => ({
          roleId: a.roleId,
          personId: p.id,
          scope: { kind: "school" as const },
        })),
      ),
    );
    await tx
      .insert(t.family)
      .values(data.families.map(({ id, schoolId, name }) => ({ id, schoolId, name })));
    await tx.insert(t.familyMember).values(
      data.families.flatMap((f) => [
        ...f.guardianIds.map((personId) => ({
          familyId: f.id,
          personId,
          kind: "guardian" as const,
        })),
        ...f.studentIds.map((personId) => ({
          familyId: f.id,
          personId,
          kind: "student" as const,
        })),
      ]),
    );
    await tx.insert(t.guardianship).values(data.guardianships);
    await tx
      .insert(t.section)
      .values(data.sections.map(({ teacherIds: _t, studentIds: _s, ...s }) => s));
    await tx.insert(t.sectionMember).values(
      data.sections.flatMap((s) => [
        ...s.teacherIds.map((personId) => ({
          sectionId: s.id,
          personId,
          kind: "teacher" as const,
        })),
        ...s.studentIds.map((personId) => {
          const e = data.enrolments.find((x) => x.sectionId === s.id && x.studentId === personId);
          return {
            sectionId: s.id,
            personId,
            kind: "student" as const,
            startsOn: e?.startsOn,
            endsOn: e?.endsOn,
          };
        }),
      ]),
    );
    if (data.coverGrants.length > 0) await tx.insert(t.coverGrant).values(data.coverGrants);
    await tx.insert(t.category).values(data.categories);
    // In batches: PostgreSQL takes at most 65,535 parameters per statement.
    // A graded discussion is handed in by replying to it (issue 196), a quiz by taking it (issue 194).
    const discussionWork = new Set(data.discussions.flatMap((d) => d.assignmentId ?? []));
    const quizWork = new Set(data.quizzes.map((q) => q.assignmentId));
    const lineItems = data.lineItems.map((li) =>
      discussionWork.has(li.id)
        ? { ...li, submission: "discussion" as const }
        : quizWork.has(li.id)
          ? { ...li, submission: "quiz" as const }
          : li,
    );
    for (let i = 0; i < lineItems.length; i += 2000)
      await tx.insert(t.lineItem).values(lineItems.slice(i, i + 2000));
    for (let i = 0; i < data.results.length; i += 4000)
      await tx.insert(t.result).values(data.results.slice(i, i + 4000));
    const submissions = data.submissions.map((s) => ({ ...s, schoolId: data.school.id }));
    for (let i = 0; i < submissions.length; i += 4000)
      await tx.insert(t.submission).values(submissions.slice(i, i + 4000));
    // Positions from the fake school's order, which is each class's order.
    if (data.units.length > 0)
      await tx.insert(t.unit).values(data.units.map((u, position) => ({ ...u, position })));
    if (data.rubrics.length > 0)
      await tx.insert(t.rubric).values(
        data.rubrics.map((r) => ({
          lineItemId: r.assignmentId,
          schoolId: data.school.id,
          criteria: r.criteria,
        })),
      );
    if (data.quizzes.length > 0)
      await tx.insert(t.quiz).values(
        data.quizzes.map(({ assignmentId, ...q }) => ({
          ...q,
          lineItemId: assignmentId,
          schoolId: data.school.id,
        })),
      );
    if (data.discussions.length > 0) await tx.insert(t.discussion).values(data.discussions);
    if (data.discussionReplies.length > 0)
      await tx.insert(t.discussionReply).values(data.discussionReplies);
    if (data.conferenceSlots.length > 0)
      await tx.insert(t.conferenceSlot).values(data.conferenceSlots);
    if (data.projects.length > 0) await tx.insert(t.project).values(data.projects);
    if (data.syllabi.length > 0)
      await tx.insert(t.syllabus).values(
        data.syllabi.map((s) => ({
          ...s,
          sectionId: SectionId.parse(s.sectionId),
          schoolId: data.school.id,
        })),
      );
    // shortcut: school-wide events start public, as in the fake school, until admins mark events public (#36).
    await tx.insert(t.calendarEvent).values(
      data.events.map((e) => ({
        ...e,
        public: !e.ownerId && e.kind !== "project" && e.audience.scope === "school",
      })),
    );
    if (data.announcements.length > 0) await tx.insert(t.announcement).values(data.announcements);
    for (const th of data.threads) {
      const { participantIds, messages, readAt, starredBy, archivedBy, ...thread } = th;
      await tx.insert(t.messageThread).values(thread);
      await tx.insert(t.threadParticipant).values(
        participantIds.map((personId, position) => ({
          threadId: th.id,
          personId,
          position,
          readAt: readAt[personId],
          starred: starredBy.includes(personId),
          archived: archivedBy.includes(personId),
        })),
      );
      if (messages.length > 0)
        await tx.insert(t.message).values(messages.map((m) => ({ ...m, threadId: th.id })));
    }
    await tx
      .insert(t.devViewer)
      .values(Object.values(DEMO).map((personId, position) => ({ personId, position })));
  });
  return data;
}

if (import.meta.main) {
  const data = await seed();
  console.log(
    `Seeded ${data.school.name}: ${data.people.length} people, ${data.sections.length} classes`,
  );
  await closeAll();
}
