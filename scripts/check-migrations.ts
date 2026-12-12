/**
 * The SQL half of `pnpm check:db`: a new migration runs on every school's database, so one that
 * drops data or locks a busy table needs a stated reason. `apps/server/drizzle/` is a sensitive
 * path, so the owner reads that reason before it merges.
 */
const ALLOW = /^--\s*school-os:allow-destructive\b[ \t]*(.*)$/;

const LOCKS = "It locks the table in every school while it runs.";
const RULES = {
  "drop-table": "It deletes data in every school. Stop using the table and drop it later.",
  "drop-column": "It deletes data in every school. Stop using the column and drop it later.",
  truncate: "It deletes data in every school. Delete the exact rows with a WHERE.",
  "column-type": `${LOCKS} Add a new column, copy the values across, then switch the code over.`,
  "not-null-without-default":
    "It fails in any school whose table has rows. Give it a DEFAULT, or add it nullable and fill it first.",
  "index-without-concurrently":
    "It blocks writes to an existing table while it builds. Use CREATE INDEX CONCURRENTLY, run " +
    "outside the migration: Drizzle migrates inside a transaction, where CONCURRENTLY fails.",
} as const;

/** `"public"."unit"` and `unit` name the same table. */
function tableName(sql: string): string {
  return sql
    .replaceAll('"', "")
    .replace(/^public\./i, "")
    .toLowerCase();
}

/** Problems in one migration file, each naming the file, line, rule and a safer way. */
export function migrationProblems(file: string, sql: string): string[] {
  const header = sql.split("\n", 20).map((line) => line.trim());
  const firstStatement = header.findIndex((line) => line !== "" && !line.startsWith("--"));
  const allow = header
    .slice(0, firstStatement === -1 ? undefined : firstStatement)
    .map((line) => ALLOW.exec(line))
    .find((match) => match !== null);
  if (allow?.[1]) return [];

  // Comments, strings and quoted names are blanked at the same length, so a column called "type"
  // is not a keyword and every offset still points into the file.
  const code = sql.replaceAll(/--[^\n]*|\/\*[\s\S]*?\*\/|'(?:[^']|'')*'|"(?:[^"]|"")*"/g, (token) =>
    token.replaceAll(/[^\n]/g, token.startsWith('"') ? "_" : " "),
  );
  const problems: string[] = [];
  const report = (offset: number, rule: keyof typeof RULES) => {
    const line = sql.slice(0, offset).split("\n").length;
    problems.push(
      `${file}:${line} [${rule}] ${RULES[rule]} If it is safe here, put ` +
        "`-- school-os:allow-destructive <reason>` at the top of the file.",
    );
  };

  for (const match of code.matchAll(/\bDROP\s+TABLE\b/gi)) report(match.index, "drop-table");
  for (const match of code.matchAll(/\bTRUNCATE\b/gi)) report(match.index, "truncate");

  // COLUMN is optional in PostgreSQL, so each comma-separated action is read on its own.
  const alters = /\bALTER\s+TABLE\s+(?:IF\s+EXISTS\s+)?(?:ONLY\s+)?[\w.]+\s*\*?\s*([^;]*)/gi;
  for (const alter of code.matchAll(alters)) {
    const actions = alter[1] ?? "";
    let offset = alter.index + alter[0].length - actions.length;
    for (const part of actions.split(/,(?![^(]*\))/)) {
      const action = part.trimStart();
      const at = offset + part.length - action.length;
      offset += part.length + 1;
      if (/^DROP\s+(?!CONSTRAINT\b)/i.test(action)) report(at, "drop-column");
      if (/^ALTER\s+(?:COLUMN\s+)?\w+\s+(?:SET\s+DATA\s+)?TYPE\b/i.test(action)) {
        report(at, "column-type");
      }
      if (
        /^ADD\s+(?!(?:CONSTRAINT|CHECK|UNIQUE|PRIMARY|FOREIGN|EXCLUDE)\b)/i.test(action) &&
        /\bNOT\s+NULL\b/i.test(action) &&
        !/\bDEFAULT\b/i.test(action)
      ) {
        report(at, "not-null-without-default");
      }
    }
  }

  const nameAt = (match: RegExpMatchArray & { index: number }) => {
    const end = match.index + match[0].length;
    return tableName(sql.slice(end - (match[1] ?? "").length, end));
  };
  const created = new Set(
    [...code.matchAll(/\bCREATE\s+TABLE\s+(?:IF\s+NOT\s+EXISTS\s+)?([\w.]+)/gi)].map(nameAt),
  );
  const indexes =
    /\bCREATE\s+(?:UNIQUE\s+)?INDEX\s+(?!CONCURRENTLY\b)[^;]*?\bON\s+(?:ONLY\s+)?([\w.]+)/gi;
  for (const index of code.matchAll(indexes)) {
    if (!created.has(nameAt(index))) report(index.index, "index-without-concurrently");
  }

  if (allow && problems.length > 0) {
    problems.push(`${file}: \`school-os:allow-destructive\` needs a reason after it.`);
  }
  return problems;
}
