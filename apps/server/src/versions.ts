// A record's `revision` counts the changes to what its editor's form saves, so an older editor can't
// save over newer changes unasked (issue 739). A trigger raises it on every such change, whoever
// writes it, so contents that come back never bring back their number. `form` names the same columns
// as the trigger, and only those: a column the form doesn't write, such as a unit's position, would
// refuse saves that lose nothing.
import { createHash } from "node:crypto";
import { ORPCError } from "@orpc/server";
import { eq, sql } from "drizzle-orm";
import type { PgColumn } from "drizzle-orm/pg-core";
import { schoolSchema as t, type SchoolDb } from "./db/index.ts";

type Form = Record<string, PgColumn>;

/** What the unit editor saves. */
export const unitForm = {
  title: t.unit.title,
  hidden: t.unit.hidden,
  items: t.unit.items,
  standardIds: t.unit.standardIds,
};

/** What the assignment form saves. The grading period follows from the due date. */
export const lineItemForm = {
  categoryId: t.lineItem.categoryId,
  title: t.lineItem.title,
  kind: t.lineItem.kind,
  description: t.lineItem.description,
  assignedAt: t.lineItem.assignedAt,
  dueAt: t.lineItem.dueAt,
  pointsPossible: t.lineItem.pointsPossible,
  submission: t.lineItem.submission,
  attachments: t.lineItem.attachments,
  standardIds: t.lineItem.standardIds,
};

/** The version an editor opens with. For the class's staff only. */
export const versionOf = (row: { revision: number }) => String(row.revision);

const sortedKeys = (_key: string, value: unknown) =>
  value && typeof value === "object" && !Array.isArray(value)
    ? Object.fromEntries(Object.entries(value).toSorted(([a], [b]) => a.localeCompare(b)))
    : value;

/**
 * A version made of the contents themselves, for a record with no revision: whatever order its keys
 * come in, as jsonb keeps its own. A record that isn't there yet is `NONE`, so two people who make
 * it at once are told too.
 */
export const contentsVersion = (contents: unknown) =>
  createHash("sha256").update(JSON.stringify(contents, sortedKeys)).digest("base64url");
export const NONE = "";

export const changedSince = (version: string) =>
  new ORPCError("BAD_REQUEST", {
    message: "This changed since you read it.",
    data: { reason: "recordChanged", version },
  });

/**
 * `refuseStale` for a list kept in one column or in several rows, which has no revision: its contents
 * are its version, so contents that come back lose nothing. `now` is read under a lock the caller
 * holds, and `sent` has the same shape as `now.contents`.
 */
export function refuseStaleList(
  now: { version: string; contents: unknown },
  sent: unknown,
  version: string,
) {
  if (now.version !== version && JSON.stringify(now.contents) !== JSON.stringify(sent))
    throw changedSince(now.version);
}

/**
 * Locks the record until the transaction ends and refuses the save if it changed since `version`,
 * unless it already holds what is `sent`: then an earlier save landed and only its reply was lost.
 * What isn't sent stays as it is, so it isn't compared.
 * Check first that the person may change the record: the refusal names its version.
 */
export async function refuseStale<F extends Form>(
  tx: SchoolDb,
  table: typeof t.unit | typeof t.lineItem,
  form: F,
  id: string,
  sent: { [K in keyof F]?: unknown },
  version: string,
) {
  // Compared as jsonb, which ignores the order of keys.
  const fields = Object.entries(form).filter(([name]) => sent[name] !== undefined);
  const mine = JSON.stringify(fields.map(([name]) => sent[name]));
  const columns = fields.map(([, column]) => column);
  const stored = sql`jsonb_build_array(${sql.join(columns, sql.raw(", "))})`;
  const [now] = await tx
    .select({ revision: table.revision, same: sql<boolean>`${stored} = ${mine}::jsonb` })
    .from(table)
    .where(eq(table.id, id))
    .for("update");
  // Deleted meanwhile.
  if (!now) throw new ORPCError("NOT_FOUND");
  if (versionOf(now) !== version && !now.same) throw changedSince(versionOf(now));
}
