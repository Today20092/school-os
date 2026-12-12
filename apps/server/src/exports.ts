// The OneRoster 1.2 CSV export (#35) from PostgreSQL. The file format lives in
// @school-os/contract; this file reads the school's records and logs the disclosure (docs/privacy.md).
import { buildOneRoster, type Family, type PersonId } from "@school-os/contract";
import { getTableName, ne } from "drizzle-orm";
import { authed, can, withAccess } from "./access.ts";
import * as audit from "./audit.ts";
import { schoolRecord, sectionsWhere, toPerson } from "./core.ts";
import { schoolSchema as t } from "./db/index.ts";

const os = authed;

/**
 * The tables in the full export, listed one by one so a new table stays out until someone adds it here.
 * Left out: sign-in sessions, keys and tokens (they would let someone act as a person), replay caches,
 * notices, and webhook endpoints and deliveries (a sealed signing key, and logs of what was sent). Private messages, and the reasons in the audit log for opening one or exporting them (a reason can
 * quote a message), go in only when the principal gives a reason, which the audit log records (docs/privacy.md, Messages; issue 283).
 */
const exported = [
  t.school,
  t.gradingPeriod,
  t.person,
  t.staffRole,
  t.roleGrant,
  t.family,
  t.familyMember,
  t.guardianship,
  t.section,
  t.sectionMember,
  t.coverGrant,
  t.attendanceMark,
  t.auditEntry,
  t.importRef,
  t.feedback,
  t.category,
  t.gradingRules,
  t.lineItem,
  t.result,
  t.finalGrade,
  t.submission,
  t.dueDate,
  t.calendarEvent,
  t.announcement,
  t.unit,
  t.syllabus,
  t.rubric,
  t.rubricPicks,
  t.discussion,
  t.discussionReply,
  t.quiz,
  t.quizAttempt,
  t.quizScore,
  t.conferenceSlot,
  t.project,
  t.alert,
];
const messageTables = [t.messageThread, t.threadParticipant, t.message];

export const exports = {
  // shortcut: uploaded files (attachments, hand-ins) stay in storage; add them to this download once exports run as a background job.
  full: os.exports.full.handler(async ({ context, input }) => {
    const { db, schoolId } = context;
    const actor = context.viewer;
    can.exportRecords(actor);
    const reason = input?.messagesReason;
    return audit.change(db, async (tx) => {
      const tables = await Promise.all(
        [...exported, ...(reason ? messageTables : [])].map(async (table) => {
          const rows =
            table === t.auditEntry && !reason
              ? (
                  await tx
                    .select()
                    .from(t.auditEntry)
                    .where(ne(t.auditEntry.action, "thread.opened"))
                ).map((e) =>
                  // An earlier export's reason can name a pupil or quote a message too.
                  e.action === "records.exported"
                    ? { ...e, details: { ...e.details, reason: undefined } }
                    : e,
                )
              : await tx.select().from(table);
          return [`${getTableName(table)}.json`, JSON.stringify(rows, null, 2)] as const;
        }),
      );
      return {
        result: Object.fromEntries(tables),
        audit: {
          schoolId,
          actorId: actor.id,
          subjectId: schoolId,
          action: "records.exported",
          format: "full",
          includes: ["email", "parents", ...(reason ? (["messages"] as const) : [])],
          ...(reason && { reason }),
          files: tables.map(([name]) => name).toSorted(),
        },
      };
    });
  }),

  oneRoster: os.exports.oneRoster.handler(async ({ context, input }) => {
    const { db, schoolId } = context;
    const actor = context.viewer;
    can.exportRecords(actor);
    const [school, people, sections, familyRows, members] = await Promise.all([
      schoolRecord(db, schoolId),
      db
        .select()
        .from(t.person)
        .then((rows) => withAccess(db, rows)),
      sectionsWhere(db),
      db.select().from(t.family),
      db.select().from(t.familyMember),
    ]);
    const of = (familyId: string, kind: "guardian" | "student"): PersonId[] =>
      members.filter((m) => m.familyId === familyId && m.kind === kind).map((m) => m.personId);
    const families: Family[] = familyRows.map((f) => ({
      ...f,
      guardianIds: of(f.id, "guardian"),
      studentIds: of(f.id, "student"),
    }));
    const files = buildOneRoster(
      { school, people: people.map(toPerson), families, sections },
      input,
    );
    return audit.change(db, async () => ({
      result: files,
      audit: {
        schoolId,
        actorId: actor.id,
        subjectId: schoolId,
        action: "records.exported",
        format: "oneroster",
        includes: [
          ...(input.email ? ["email" as const] : []),
          ...(input.parents ? ["parents" as const] : []),
        ],
      },
    }));
  }),
};
