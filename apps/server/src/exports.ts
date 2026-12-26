// The OneRoster 1.2 CSV export (#35) from PostgreSQL. The file format lives in
// @school-os/contract; this file reads the school's records and logs the disclosure (docs/privacy.md).
import { buildOneRoster, holds } from "@school-os/contract";
import { and, getTableName, inArray, ne, not } from "drizzle-orm";
import {
  authed,
  can,
  closedByOffice,
  knowsAbsenceReason,
  knowsNoContact,
  knowsProject,
  knowsProjectDate,
  withAccess,
} from "./access.ts";
import * as audit from "./audit.ts";
import { schoolRecord, sectionsWhere, toPerson } from "./core.ts";
import { schoolSchema as t } from "./db/index.ts";
import { holdContact } from "./messaging.ts";

const os = authed;

/**
 * The tables in the full export, listed one by one so a new table stays out until someone adds it here.
 * Left out: sign-in sessions, keys and tokens (they would let someone act as a person), replay caches,
 * notices, webhook endpoints and deliveries (a sealed signing key, and logs of what was sent), and
 * survey tables (single answers, and who answered; docs/privacy.md, Surveys), and why a student is
 * leaving, and a person's own quiet hours (docs/privacy.md). "No school contact" goes in only for those who may set it, and a
 * conversation it closes to the person exporting never does (issue 789). Nor does what another guardian
 * said about the exporter's own child being away (issue 769), or a project for only the people on it, its
 * due date and its audit entries, unless they are on it or are the Principal (issue 843). Private messages, and the reasons in the audit log for opening one or exporting them (a reason can
 * quote a message), go in only when the principal gives a reason, which the audit log records (docs/privacy.md, Messages; issue 283).
 */
const exported = [
  t.school,
  t.gradingPeriod,
  t.staffRole,
  t.roleGrant,
  t.staffGroup,
  t.family,
  t.familyMember,
  t.guardianship,
  t.section,
  t.sectionMember,
  t.coverGrant,
  t.attendanceMark,
  t.importRef,
  t.feedback,
  t.category,
  t.gradingRules,
  t.closedGradingRules,
  t.lineItem,
  t.result,
  t.finalGrade,
  t.submission,
  t.dueDate,
  t.announcement,
  t.memoItem,
  t.memoWeek,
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
  t.lunchSettings,
  t.lunchWeek,
  t.lunchOption,
  t.lunchOrder,
  t.studentGroup,
  t.groupCallOff,
  t.alert,
  t.drill,
  t.drillAttendance,
  t.standardSet,
  t.standard,
];

export const exports = {
  // shortcut: uploaded files (attachments, hand-ins) stay in storage; add them to this download once exports run as a background job.
  full: os.exports.full.handler(async ({ context, input }) => {
    const { db, schoolId } = context;
    const actor = context.viewer;
    can.exportRecords(actor);
    const reason = input?.messagesReason;
    return audit.change(db, async (tx) => {
      await holdContact(tx, actor.id);
      const {
        messageThread: th,
        threadParticipant: tp,
        message: m,
        noSchoolContact: nc,
        absenceReason: ar,
      } = t;
      const open = tx
        .select({ id: th.id })
        .from(th)
        .where(not(closedByOffice(actor.id)));
      const file = (table: Parameters<typeof getTableName>[0], rows: unknown[]) =>
        [`${getTableName(table)}.json`, JSON.stringify(rows, null, 2)] as const;
      const log = await tx
        .select()
        .from(t.auditEntry)
        .where(
          and(audit.mayKnow(actor), reason ? undefined : ne(t.auditEntry.action, "thread.opened")),
        );
      const tables = [
        ...(await Promise.all(
          exported.map(async (table) => file(table, await tx.select().from(table))),
        )),
        file(
          t.person,
          (await tx.select().from(t.person)).map((p) => ({ ...p, quietHours: undefined })),
        ),
        file(
          t.auditEntry,
          log.map((e) =>
            // An earlier export's reason can name a pupil or quote a message too.
            !reason && e.action === "records.exported"
              ? { ...e, details: { ...e.details, reason: undefined } }
              : e,
          ),
        ),
        file(t.project, await tx.select().from(t.project).where(knowsProject(actor, t.project.id))),
        file(
          t.calendarEvent,
          await tx.select().from(t.calendarEvent).where(knowsProjectDate(actor)),
        ),
        file(
          ar,
          await tx
            .select()
            .from(ar)
            .where(knowsAbsenceReason(actor.id, ar.guardianId, ar.studentId)),
        ),
        ...(holds(actor, "setNoContact")
          ? [file(nc, await tx.select().from(nc).where(knowsNoContact(actor, nc.studentId)))]
          : []),
        ...(reason
          ? [
              file(th, await tx.select().from(th).where(inArray(th.id, open))),
              file(tp, await tx.select().from(tp).where(inArray(tp.threadId, open))),
              file(m, await tx.select().from(m).where(inArray(m.threadId, open))),
            ]
          : []),
      ];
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
    const [school, people, sections, guardianships] = await Promise.all([
      schoolRecord(db, schoolId),
      db
        .select()
        .from(t.person)
        .then((rows) => withAccess(db, rows)),
      sectionsWhere(db),
      // Not by family: a parent can be in one for a brother or sister only (issue 972).
      db.select().from(t.guardianship).orderBy(t.guardianship.guardianId),
    ]);
    const files = buildOneRoster(
      { school, people: people.map(toPerson), guardianships, sections },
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
