// The core audit log (ADR 0007): append-only entries for changes that must be traceable. Who may read
// it follows docs/privacy.md: the principal sees everything, other staff only their own actions.
import { AuditEntry, type Person } from "@school-os/contract";
import { and, desc, eq, inArray } from "drizzle-orm";
import { can } from "./access.ts";
import type { SchoolDb } from "./db/index.ts";
import { auditEntry } from "./db/school-schema.ts";

type DistributiveOmit<T, K extends keyof never> = T extends unknown ? Omit<T, K> : never;
export type NewAuditEntry = DistributiveOmit<AuditEntry, "id" | "at">;
export type AuditViewer = Pick<Person, "id" | "roles" | "permissions">;

/** `db` may be a transaction, so the entry commits with the change it records. */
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

// shortcut: parents' "disclosures of own child's record" need disclosure entries, which don't exist yet; parents and students see none.
export async function read(
  db: SchoolDb,
  viewer: AuditViewer,
  /** Only these kinds of entry; all of them when left out. */
  actions?: readonly AuditEntry["action"][],
): Promise<AuditEntry[]> {
  const scope = can.readAudit(viewer);
  if (scope === "none") return [];
  const rows = await db
    .select()
    .from(auditEntry)
    .where(
      and(
        scope === "all" ? undefined : eq(auditEntry.actorId, viewer.id),
        actions ? inArray(auditEntry.action, [...actions]) : undefined,
      ),
    )
    .orderBy(desc(auditEntry.at), desc(auditEntry.id));
  return rows.map(({ details, at, ...row }) =>
    AuditEntry.parse({ ...details, ...row, at: new Date(at).toISOString() }),
  );
}
