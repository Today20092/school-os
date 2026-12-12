// The core audit log (ADR 0007): append-only entries for changes that must be traceable. Who may read
// it follows docs/privacy.md: the principal sees everything, other staff only their own actions.
import {
  AuditEntry,
  PERMISSION_LOG_ACTIONS,
  type Person,
  type PersonId,
} from "@school-os/contract";
import { and, desc, eq, inArray } from "drizzle-orm";
import { can } from "./access.ts";
import type { SchoolDb } from "./db/index.ts";
import { auditEntry } from "./db/school-schema.ts";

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
 * Writes one entry. Served procedures use `change`; this is for the admin command line, which writes
 * several entries in one transaction. `db` must then be that transaction.
 */
export async function record(db: Pick<SchoolDb, "insert">, entry: NewAuditEntry) {
  const { schoolId, actorId, subjectId, action, ...details } = entry;
  const full = AuditEntry.parse({
    ...entry,
    id: crypto.randomUUID(),
    at: new Date().toISOString(),
  });
  await db
    .insert(auditEntry)
    .values({ id: full.id, at: full.at, schoolId, actorId, subjectId, action, details });
}

/** The newest entries one read returns. */
export const AUDIT_LIMIT = 500;

/** Changes to who may do what, and who made them: for people who manage roles (issue 380). */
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
  return newest(db, scope === "all" ? undefined : viewer.id, actions);
}

async function newest(db: SchoolDb, actorId?: PersonId, actions?: readonly AuditEntry["action"][]) {
  const rows = await db
    .select()
    .from(auditEntry)
    .where(
      and(
        actorId && eq(auditEntry.actorId, actorId),
        actions ? inArray(auditEntry.action, [...actions]) : undefined,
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
