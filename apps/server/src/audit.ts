// The core audit log (ADR 0007): append-only entries for changes that must be traceable. Who may read
// it follows docs/privacy.md: the principal sees everything, other staff only their own actions.
import {
  AuditEntry,
  hasFullAccess,
  PERMISSION_LOG_ACTIONS,
  type Person,
  type PersonId,
} from "@school-os/contract";
import { and, type Column, desc, eq, inArray, ne, notInArray, or, sql } from "drizzle-orm";
import { can, closedByOffice, knowsAbsenceReason, knowsNoContact, knowsProject } from "./access.ts";
import { inBatches, type SchoolDb } from "./db/index.ts";
import { auditEntry, messageThread } from "./db/school-schema.ts";

type DistributiveOmit<T, K extends keyof never> = T extends unknown ? Omit<T, K> : never;
export type NewAuditEntry = DistributiveOmit<AuditEntry, "id" | "at">;
export type AuditViewer = Pick<Person, "id" | "roles" | "access">;

/**
 * Runs a served change in its own transaction and writes its audit entry in the same one, so neither
 * commits without the other. `work` returns the entry, built from what it read inside the
 * transaction, or `null` when it changed nothing.
 */
export function change<T>(
  db: SchoolDb,
  work: (tx: SchoolDb) => Promise<{ result: T; audit: NewAuditEntry | null }>,
): Promise<T> {
  return db.transaction(async (tx) => {
    const done = await work(tx);
    if (done.audit) await record(tx, done.audit);
    return done.result;
  });
}

/**
 * Writes entries in one insert. Served procedures use `change`; this is for the admin command line
 * and imports, which write several entries in one transaction. `db` must then be that transaction.
 */
export async function record(db: Pick<SchoolDb, "insert">, ...entries: NewAuditEntry[]) {
  const now = Date.now();
  const rows = entries.map((entry, i) => {
    const { schoolId, actorId, subjectId, action, ...details } = entry;
    // A millisecond apart, so the log lists one call's entries in the order they happened.
    const at = new Date(now + i).toISOString();
    const full = AuditEntry.parse({ ...entry, id: crypto.randomUUID(), at });
    return { id: full.id, at: full.at, schoolId, actorId, subjectId, action, details };
  });
  await inBatches(rows, (batch) => db.insert(auditEntry).values(batch));
}

/** The newest entries one read returns. */
export const AUDIT_LIMIT = 500;

/** Changes to who may do what, and who made them: for people who manage roles (issue 380). */
/** SQL: did a principal once take the teacher role from this person (issue 1090)? */
export const teacherRoleTaken = (personId: Column | PersonId) => sql<boolean>`exists (
  select 1 from ${auditEntry} took
  where took.subject_id = ${personId} and took.action = 'role.removed' and took.details->>'role' = 'teacher'
)`;

export const readPermissionLog = (db: SchoolDb) => newest(db, undefined, PERMISSION_LOG_ACTIONS);

// shortcut: parents' "disclosures of own child's record" need disclosure entries, which don't exist yet; parents and students see none.
export async function read(
  db: SchoolDb,
  viewer: AuditViewer,
  /** Only these kinds of entry; all of them when left out. */
  actions?: readonly AuditEntry["action"][],
): Promise<AuditEntry[]> {
  const scope = can.readAudit(viewer);
  if (scope === "none") return [];
  return newest(db, scope === "all" ? undefined : viewer.id, actions, viewer);
}

const PROJECT_ACTIONS = ["project.moved", "project.visibility", "project.deleted"] as const;

/**
 * SQL: is this entry about a project the person may know of (issue 843)? The project as it stands now
 * decides, for older entries too. Once it is deleted, the people its last entry names do.
 */
const knowsProjectEntry = (viewer: AuditViewer) =>
  and(
    knowsProject(viewer, auditEntry.subjectId),
    sql`(${hasFullAccess(viewer)}::boolean or not exists (
      select 1 from ${auditEntry} gone
      where gone.subject_id = ${auditEntry.subjectId} and gone.action = 'project.deleted'
        and not gone.details->'people' @> ${JSON.stringify([viewer.id])}::jsonb
    ))`,
  );

/** The projects' own log: the newest changes to projects this staff member may know of. */
export async function readProjectLog(db: SchoolDb, viewer: AuditViewer) {
  const rows = await db
    .select()
    .from(auditEntry)
    .where(and(inArray(auditEntry.action, [...PROJECT_ACTIONS]), knowsProjectEntry(viewer)))
    .orderBy(desc(auditEntry.at), desc(auditEntry.id))
    .limit(AUDIT_LIMIT);
  return rows.map(toEntry);
}

/**
 * SQL: the entries this person may know of (issue 789): "No school contact" only as access.ts allows,
 * no other guardian's reason for the viewer's own child being away (issue 769), nothing about a project
 * closed to them (issue 843), and none about opening a conversation it closes to them, whose reason can quote it.
 */
export const mayKnow = (viewer: AuditViewer) =>
  and(
    or(ne(auditEntry.action, "student.noContact"), knowsNoContact(viewer, auditEntry.subjectId)),
    or(
      ne(auditEntry.action, "absenceReason.given"),
      knowsAbsenceReason(viewer.id, auditEntry.actorId, auditEntry.subjectId),
    ),
    or(
      ne(auditEntry.action, "thread.opened"),
      sql`not exists (select 1 from ${messageThread}
        where ${messageThread.id} = ${auditEntry.subjectId} and ${closedByOffice(viewer.id)})`,
    ),
    or(notInArray(auditEntry.action, [...PROJECT_ACTIONS]), knowsProjectEntry(viewer)),
  );

async function newest(
  db: SchoolDb,
  actorId?: PersonId,
  actions?: readonly AuditEntry["action"][],
  viewer?: AuditViewer,
) {
  const rows = await db
    .select()
    .from(auditEntry)
    .where(
      and(
        actorId && eq(auditEntry.actorId, actorId),
        actions ? inArray(auditEntry.action, [...actions]) : undefined,
        viewer && mayKnow(viewer),
      ),
    )
    .orderBy(desc(auditEntry.at), desc(auditEntry.id))
    // shortcut: older entries can't be read here; add paging or a date range when a screen needs them.
    .limit(AUDIT_LIMIT);
  return rows.map(toEntry);
}

/** A stored row as the contract's entry. */
export const toEntry = ({ details, at, ...row }: typeof auditEntry.$inferSelect) =>
  AuditEntry.parse({ ...details, ...row, at: new Date(at).toISOString() });
