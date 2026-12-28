// The seams lint can't see whole (issue 318, ADR 0002, ADR 0005, ADR 0009). Lint skips the shadcn
// components and can't resolve a relative path to the package it lands in, so this reads every
// import in modules/ and packages/ui/ and checks where it goes.
import { globSync, readFileSync } from "node:fs";
import { posix, relative, resolve } from "node:path";
import { describe, expect, it } from "vitest";

const root = resolve(import.meta.dirname, "..");

/** Every import, re-export and dynamic import in a file's source. */
const specifiers = (source: string) =>
  [...source.matchAll(/(?:\bfrom|\bimport)\s*\(?\s*["'`]([^"'`]+)["'`]/g)].flatMap((m) =>
    m[1] ? [m[1]] : [],
  );

/** Where a file sits: inside a module, inside packages/ui, or elsewhere. */
const placeOf = (file: string) => {
  const module = /^modules\/([^/]+)\//.exec(file)?.[1];
  if (module) return { kind: "module", folder: `modules/${module}/` } as const;
  if (file.startsWith("packages/ui/")) return { kind: "ui", folder: "packages/ui/" } as const;
  return { kind: "other" } as const;
};

/** Only this file of a module calls the API (ADR 0002). */
const isHooks = (file: string) => /^modules\/[^/]+\/src\/hooks\.ts$/.test(file);
const API_ACCESS = /^(@tanstack\/react-query|@school-os\/contract\/react)$/;

/**
 * The broken rules in one file, given its path from the repository root with forward slashes. The
 * last test calls it on made-up files too, to prove each rule bites.
 */
const violations = (file: string, source: string): string[] => {
  const place = placeOf(file);
  if (place.kind === "other") return [];
  return specifiers(source).flatMap((spec) => {
    const broken = (rule: string) => [`${file}: "${spec}" ${rule}`];
    if (spec.startsWith(".")) {
      const target = posix.join(posix.dirname(file), spec);
      return target.startsWith(place.folder)
        ? []
        : broken(`leaves ${place.folder}: import the other package through its exports`);
    }
    if (/^@school-os\/[^/]+\/src(\/|$)/.test(spec))
      return broken("reaches into another package's files: import it through its exports");
    if (place.kind === "module") {
      if (spec.startsWith("@orpc/"))
        return broken("is oRPC: modules call the API through hooks.ts");
      if (API_ACCESS.test(spec) && !isHooks(file))
        return broken(
          "calls the API outside hooks.ts: pages get data only from the module's hooks",
        );
      return [];
    }
    if (/^@school-os\/(module-[^/]+|web|fake-data)(\/|$)/.test(spec))
      return broken("is a module, the web app or fake data: packages/ui depends on none of them");
    return [];
  });
};

const sources = () =>
  globSync(["modules/*/src/**/*.{ts,tsx}", "packages/ui/src/**/*.{ts,tsx}"], { cwd: root }).map(
    (f) => relative(root, resolve(root, f)).replaceAll("\\", "/"),
  );

describe("architecture seams", () => {
  it("finds the files it checks", () => {
    const files = sources();
    expect(files.some((f) => f.startsWith("modules/"))).toBe(true);
    expect(files.some((f) => f.startsWith("packages/ui/src/components/"))).toBe(true);
  });

  it("modules and packages/ui keep to their seams", () => {
    const broken = sources().flatMap((f) => violations(f, readFileSync(resolve(root, f), "utf8")));
    expect(broken).toEqual([]);
  });

  it("each rule refuses a made-up violation", () => {
    const page = "modules/gradebook/src/pages/grades.tsx";
    const ui = "packages/ui/src/components/button.tsx";
    const cases: [string, string][] = [
      [page, `import { x } from "../../../home/src/hooks.ts";`],
      [page, `import { x } from "@school-os/module-home/src/hooks.ts";`],
      [page, `import { os } from "@orpc/client";`],
      [page, `import { useQuery } from "@tanstack/react-query";`],
      [page, `const { useApi } = await import("@school-os/contract/react");`],
      [page, "const { useApi } = await import(`@school-os/contract/react`);"],
      ["modules/gradebook/src/manifest.ts", `export { useApi } from "@school-os/contract/react";`],
      [ui, `import { Grades } from "@school-os/module-gradebook";`],
      [ui, `import { app } from "@school-os/web";`],
      [ui, `import { DEMO } from "@school-os/fake-data";`],
      [ui, `import { menu } from "../../../../apps/web/src/menu.ts";`],
      [ui, `import "../../../../modules/home/src/index.ts";`],
    ];
    expect(cases.filter(([file, source]) => violations(file, source).length !== 1)).toEqual([]);
    // What stays allowed: the module's own files, another module's exports, and hooks.ts.
    expect(violations(page, `import { useGrades } from "../hooks.ts";`)).toEqual([]);
    expect(violations(page, `import { TodoList } from "@school-os/module-home";`)).toEqual([]);
    expect(
      violations(
        "modules/gradebook/src/hooks.ts",
        `import { useApi } from "@school-os/contract/react";`,
      ),
    ).toEqual([]);
    expect(violations(ui, `import { cn } from "../../lib/utils.ts";`)).toEqual([]);
  });
});

// School records are deleted in two steps: hidden now, purged after 30 days (docs/privacy.md,
// issue 373). A Drizzle `.delete()` skips the first step, so only these tables allow one.
const HARD_DELETE_ALLOWED = new Set([
  // Sessions, sign-in links, feeds and delivery state: worthless once revoked or expired.
  "authSession",
  "authVerification",
  "calendarFeed",
  "pushSubscription",
  "idempotentRequest",
  "webhookEndpoint",
  // Read marks for a notice's old text: worthless once the sender corrects it (issue 470).
  "announcementRead",
  // Technical error records with no school data, kept 90 days.
  "incident",
  // Kept 90 days (docs/privacy.md); a note is about the app, not a school record.
  "feedback",
  // Only the retention purge, 2 years after the last day (docs/privacy.md); the results sheet says when.
  "survey",
  // Overrides and choices: no row means "use the default", so clearing one deletes it.
  "rubric",
  "rubricPicks",
  "dueDate",
  "finalGrade",
  // Only one with no work in it (issue 861); its gradingRules.changed audit entry keeps its name and weight.
  "category",
  // Only for a period whose dates open it again (issue 897): it counts by the class's current rules.
  // The rules it had stay in the gradingRules.changed audit entry only if a person changed them in the
  // Grading rules editor; a change by a setup file has no such entry.
  "closedGradingRules",
  "conferenceSlot",
  "staffLinkPin",
  // An address of a file kept elsewhere, not a school record; removing it is redone by adding it again.
  "staffLink",
  // A cleared lunch order, and a menu option nobody ordered (issue 487).
  "lunchOrder",
  "lunchOption",
  // Who may do what, not school records; the audit log keeps every role or group given, taken or deleted.
  "staffRole",
  "roleGrant",
  "staffGroup",
  // The same: access to a class for some days, never a record of the class. Its cover.takenBack audit
  // entry keeps who, which class and which days (issue 732).
  "coverGrant",
  // The same: who may read some conversations, on or off. Its student.noContact audit entries keep
  // who, about which child, when, and the reason for each change (issue 789).
  "noSchoolContact",
  // Deleting moves it to deletedCalendarEvent. A shared one names no one, and its
  // calendarEvent.deleted audit entry keeps all of it (issue 360).
  "calendarEvent",
  // A deleted event kept for Undo: Undo moves it back, and it is purged after 30 days (issue 819).
  "deletedCalendarEvent",
  // A group that isn't a class: its audit entry keeps the whole group (issue 483).
  "studentGroup",
  // A deleted group kept for Undo: Undo itself moves it back (issue 963).
  "deletedGroup",
  // Temporary: remove each one when it gets a soft delete (issue 370, wave 2).
  "announcement",
  "unit",
  "project",
]);
/** Control tables the `school-os` command line cleans up after a failed run. */
const ADMIN_HARD_DELETE_ALLOWED = new Set(["controlSchema.adminRun", "controlSchema.school"]);

/** Hard deletes one server file may not make. `Map` and `Set` deletes are not database calls. */
const hardDeletes = (file: string, source: string): string[] => {
  const isTable = (path: string) => /^(t|\w*schema)\.\w+$/i.test(path);
  const aliases = [...source.matchAll(/\bconst (\w+) = ([\w.]+);/g)];
  return [...source.matchAll(/([\w.]*)\s*\.delete\(\s*([\w.]*)/g)].flatMap((call) => {
    const [, receiver = "", argument = ""] = call;
    const aliased = aliases.flatMap(([, name, path = ""]) =>
      name === argument && isTable(path) ? [path] : [],
    );
    const onDatabase = /(^|\.)(tx|\w*db)$/i.test(receiver);
    return (aliased.length > 0 ? aliased : [argument])
      .filter((path) => onDatabase || isTable(path))
      .filter((path) => !HARD_DELETE_ALLOWED.has(path.split(".").at(-1) ?? ""))
      .filter(
        (path) =>
          !(file.startsWith("apps/server/src/admin/") && ADMIN_HARD_DELETE_ALLOWED.has(path)),
      )
      .map((path) => {
        const line = source.slice(0, call.index + call[0].length).split("\n").length;
        return (
          `${file}:${line}: .delete(${path}) removes school data for good. Hide the row instead ` +
          "(docs/privacy.md: hide now, purge after 30 days). If the table holds no school " +
          "records, add it to HARD_DELETE_ALLOWED in scripts/architecture.test.ts and say why."
        );
      });
  });
};

describe("hard deletes", () => {
  it("the server hard-deletes only from allowed tables", () => {
    const files = globSync("apps/server/src/**/*.ts", { cwd: root })
      .map((f) => f.replaceAll("\\", "/"))
      .filter((f) => !f.endsWith(".test.ts"));
    expect(files).toContain("apps/server/src/units.ts");
    expect(files.flatMap((f) => hardDeletes(f, readFileSync(resolve(root, f), "utf8")))).toEqual(
      [],
    );
  });

  it("refuses a planted delete on school data", () => {
    const file = "apps/server/src/gradebook.ts";
    const refused = [
      "await tx.delete(t.lineItem).where(x);",
      "await db.delete(schoolSchema.person);",
      "await context.db\n  .delete(t.result)\n  .where(x);",
      "await connect(url).delete(t.submission);",
      "const a = t.attendanceMark;\nawait tx.delete(a);",
      "await tx.delete(auditEntry);",
      "await db.delete(tableFor(kind));",
      "await controlDb.delete(controlSchema.school);",
    ];
    expect(refused.filter((source) => hardDeletes(file, source).length !== 1)).toEqual([]);
    const allowed = [
      "await tx.delete(t.calendarFeed).where(x);",
      "const r = schoolSchema.idempotentRequest;\nawait db.delete(r);",
      "pools.delete(databaseUrl);",
      "sections.delete(row.section);",
    ];
    expect(allowed.flatMap((source) => hardDeletes(file, source))).toEqual([]);
    expect(
      hardDeletes("apps/server/src/admin/cli.ts", "controlDb.delete(controlSchema.adminRun);"),
    ).toEqual([]);
  });
});

// Each table has one owner, and only the owner writes to it (ADR 0005). Reads are free. Add a table here
// when writing it from outside its owner would skip a rule, a lock or an audit entry.
const GRADEBOOK = "apps/server/src/gradebook.ts";
const WRITERS: Record<string, string[]> = {
  lineItem: [GRADEBOOK],
  result: [GRADEBOOK],
  finalGrade: [GRADEBOOK],
  gradingRules: [GRADEBOOK],
  closedGradingRules: [GRADEBOOK],
  noSchoolContact: ["apps/server/src/no-contact.ts"],
  absenceReason: ["apps/server/src/absence-reasons.ts"],
  // The school's setup file adds categories and changes their weights with the rest of the setup.
  category: [GRADEBOOK, "apps/server/src/setup.ts"],
};
/** These fill or repair a whole database, before anyone uses it. */
const WHOLE_DATABASE = new Set(["apps/server/src/db/seed.ts", "apps/server/src/admin/backup.ts"]);

/** Writes in one server file to a table another file owns, through Drizzle or in raw SQL. */
const strayWrites = (file: string, source: string): string[] => {
  if (WHOLE_DATABASE.has(file)) return [];
  // A comment starts a line or follows a space: the `/*` in a route such as "/rpc/*" is not one.
  const code = source.replace(/(?<=^|\s)(?:\/\/.*|\/\*[\s\S]*?\*\/)/gm, (m) =>
    m.replace(/[^\n]/g, " "),
  );
  const aliases = [...code.matchAll(/\bconst (\w+) = (?:t|\w*[sS]chema)\.(\w+);/g)];
  const camel = (name: string) => name.replace(/_(\w)/g, (_, c: string) => c.toUpperCase());
  const writes = [
    ...code.matchAll(/\.(?:insert|update|delete)\(\s*((?:\w+\.)?\w+)\s*,?\s*\)/g),
    ...code.matchAll(
      /\b(?:insert\s+into|update|delete\s+from)\s+(?:only\s+)?(?:\$\{\s*)?((?:"?\w+"?\.)?"?\w+)/gi,
    ),
  ];
  return writes.flatMap((write) => {
    const name = (write[1] ?? "").replaceAll('"', "").split(".").at(-1) ?? "";
    // The nearest alias above the write: two functions may use one short name for two tables.
    const alias = aliases.findLast((a) => a[1] === name && a.index < write.index);
    const table = alias?.[2] ?? camel(name);
    const writers = Object.hasOwn(WRITERS, table) ? WRITERS[table] : undefined;
    if (!writers || writers.includes(file)) return [];
    const line = code.slice(0, write.index).split("\n").length;
    return [
      `${file}:${line}: writes ${table}, which ${writers[0]} owns. Call or add a function there, ` +
        "so its rules, locks and audit entries apply (ADR 0005). Reading it is fine.",
    ];
  });
};

describe("table owners", () => {
  it("only its owner writes a gradebook table", () => {
    const files = globSync("apps/server/src/**/*.ts", { cwd: root })
      .map((f) => f.replaceAll("\\", "/"))
      .filter((f) => !f.endsWith(".test.ts"));
    expect(files).toEqual(expect.arrayContaining([...new Set(Object.values(WRITERS).flat())]));
    expect(files.flatMap((f) => strayWrites(f, readFileSync(resolve(root, f), "utf8")))).toEqual(
      [],
    );
  });

  it("refuses a planted write and allows reads", () => {
    const file = "apps/server/src/quizzes.ts";
    const refused = [
      "await tx.update(t.result).set({ score: 1 });",
      "await db\n  .insert(\n    t.lineItem,\n  )\n  .values(x);",
      "await db.delete(schoolSchema.finalGrade);",
      "await tx.insert(result).values(x);",
      "const r = t.result;\nawait tx.update(r).set(x);",
      "await tx.execute(sql`update ${t.result} set score = 1`);",
      "await tx.execute(sql`insert into line_item (id) values (1)`);",
      'await tx.execute(sql`delete from "result" where id = 1`);',
      "await tx.execute(sql`update ${t.result} r set score = 1`);",
      "await tx.execute(sql`insert into ${t.result} select 1`);",
      "await tx.execute(sql`delete from result r using quiz q where true`);",
      'await tx.execute(sql`update only "public"."result" set score = 1`);',
      "const r = t.result;\nawait tx.update(r).set(x);\nconst r = t.quizAttempt;",
      'app.use("/rpc/*", limited);\nawait tx.update(t.result).set(x);\n/* c */',
    ];
    expect(refused.filter((source) => strayWrites(file, source).length !== 1)).toEqual([]);
    const allowed = [
      "await db.select().from(t.quiz).innerJoin(t.lineItem, eq(t.lineItem.id, t.quiz.lineItemId));",
      "await tx.insert(t.quizAttempt).values(x);",
      "await tx.select().from(t.result).for('update');",
      "const r = t.result;\nconst r = t.quizAttempt;\nawait tx.update(r).set(x);",
      "// an update result (see below)",
      "cache.delete(id);",
    ];
    expect(allowed.flatMap((source) => strayWrites(file, source))).toEqual([]);
    expect(strayWrites(GRADEBOOK, refused.join("\n"))).toEqual([]);
  });
});

// A query on the outer database inside its own transaction asks for a second connection while the
// first is held: the demo, which has one, then answers nothing, and a full pool stalls (issue 745).
// It reads only the callback's own text, not the helpers that callback calls.
const outerDbUses = (file: string, source: string): string[] => {
  const code = source.replace(
    /\/\/.*|\/\*[\s\S]*?\*\/|"(?:\\.|[^"\\\n])*"|'(?:\\.|[^'\\\n])*'/g,
    (m) => m.replace(/[^\n]/g, " "),
  );
  // `x.transaction(...)` and audit's `change(db, ...)`.
  const starts = code.matchAll(/(?:\b([\w.]+)\s*\.transaction\(|\bchange\(\s*((?:\w+\.)?db)\s*,)/g);
  return [...starts].flatMap((start) => {
    let end = start.index + start[0].length;
    for (let depth = 1; end < code.length && depth > 0; end++)
      depth += code[end] === "(" ? 1 : code[end] === ")" ? -1 : 0;
    const call = code.slice(start.index + start[0].length, end);
    const outer = start[1] ?? start[2] ?? "";
    // A callback that names its transaction `db` hides the outer one, so `db` there is right.
    const callback = call.trimStart().replace(/^(?:async\b\s*)?(?:function\b\s*[\w$]*\s*)?/, "");
    let firstParam = 0;
    if (callback.startsWith("<")) {
      // Skip type parameters, including constraints with their own generics or function types.
      let depth = 1;
      firstParam = 1;
      for (; firstParam < callback.length && depth > 0; firstParam++) {
        const char = callback[firstParam];
        if (char === "<") depth++;
        if (char === ">" && callback[firstParam - 1] !== "=") depth--;
      }
    }
    const param = /^\s*\(?\s*([\w$]+)/.exec(callback.slice(firstParam))?.[1];
    return [...new Set([outer, "context.db", "db"])]
      .filter((name) => name !== param)
      .filter((name) =>
        new RegExp(`(?<![\\w.]|\\.\\.)${name.replaceAll(".", "\\.")}(?!\\w|\\s*:)`).test(call),
      )
      .map((name) => {
        const line = code.slice(0, start.index).split("\n").length;
        return `${file}:${line}: the transaction uses "${name}" from outside it; use its own handle.`;
      });
  });
};

describe("transactions", () => {
  it("the server never uses the outer database inside one", () => {
    const files = globSync("apps/server/src/**/*.ts", { cwd: root })
      .map((f) => f.replaceAll("\\", "/"))
      .filter((f) => !f.endsWith(".test.ts"));
    expect(files).toContain("apps/server/src/lunch.ts");
    expect(files.flatMap((f) => outerDbUses(f, readFileSync(resolve(root, f), "utf8")))).toEqual(
      [],
    );
  });

  it("refuses a planted use of the outer database", () => {
    const refused = [
      "await db.transaction(async (tx) => { await schoolNow(db); });",
      "await context.db.transaction(async (tx) => context.db.select());",
      "const { db } = context; await context.db.transaction(async (tx) => db.select());",
      "await db.transaction(async (tx) => save({ db, id }));",
      "await change(db, async (tx) => read(db));",
    ];
    expect(refused.filter((source) => outerDbUses("x.ts", source).length !== 1)).toEqual([]);
    const allowed = [
      "await db.transaction(async (tx) => send({ ...c, db: tx }));",
      "await c.db.transaction(async (db) => { await guard(db); });",
      "await context.db.transaction(async function (db) { await db.select(); });",
      "await context.db.transaction(async <T,>(db) => db.select());",
      "await context.db.transaction(async function query<T>(db) { return db.select(); });",
      "await context.db.transaction(async <T extends () => Promise<T>>(db) => db.select());",
      "const { db } = context; await context.db.transaction(async (db) => db.select());",
      'await db.transaction(async (tx) => log("db")); // db\nawait db.select();',
    ];
    expect(allowed.flatMap((source) => outerDbUses("x.ts", source))).toEqual([]);
  });
});

/** Every path in the web app's router, with the class pages under their parent. */
const routesIn = (source: string) => [
  ...[...source.matchAll(/getParentRoute: \(\) => (\w+),\s*path: "([^"]+)"/g)].map(
    ([, parent, path = ""]) => (parent === "classRoute" ? `/classes/$sectionId${path}` : path),
  ),
  ...[...source.matchAll(/\bclassTab\(\s*"([^"]+)"/g)].map(([, path]) =>
    path === "/" ? "/classes/$sectionId" : `/classes/$sectionId${path}`,
  ),
];
/** The route in the first column of each row of the feature map. */
const mappedRoutes = (markdown: string) =>
  [...markdown.matchAll(/^\| `(\/[^`]*)`/gm)].map(([, route]) => route);

describe("screen feature map", () => {
  it("lists every route in the router, and no others", () => {
    const routes = routesIn(readFileSync(resolve(root, "apps/web/src/router.tsx"), "utf8"));
    const map = mappedRoutes(readFileSync(resolve(root, "docs/agents/feature-map.md"), "utf8"));
    expect(routes).toContain("/classes/$sectionId/assignments/$assignmentId/rubric");
    expect(
      new Set(map),
      "docs/agents/feature-map.md must have one row for each route in apps/web/src/router.tsx",
    ).toEqual(new Set(routes));
  });
});

// `query.data ?? []` makes "failed to load" look like "nothing here" (issues 359, 427). These uses were
// sorted when the check came in: each is gated by isPending and isError, or only fills a picker or a
// count. The list can only shrink: a new use fails, and a removed one must come off the list.
const EMPTY_FALLBACK_ALLOWED: Record<string, number> = {
  "apps/web/src/components/account-menu.tsx": 1,
  "modules/admin/src/pages/cover.tsx": 2,
  "modules/admin/src/pages/feedback.tsx": 1,
  "modules/admin/src/pages/permissions.tsx": 2,
  "modules/admin/src/pages/webhooks.tsx": 2,
  "modules/attendance/src/pages/attendance.tsx": 2,
  "modules/calendar/src/components/add-to-calendar.tsx": 1,
  "modules/calendar/src/components/event-form.tsx": 1,
  "modules/calendar/src/pages/calendar.tsx": 3,
  "modules/discussions/src/components/new-discussion.tsx": 1,
  "modules/gradebook/src/pages/grades.tsx": 1,
  "modules/home/src/pages/k5-home.tsx": 1,
  "modules/home/src/pages/office-home.tsx": 1,
  "modules/projects/src/pages/projects.tsx": 3,
  "modules/quizzes/src/pages/accommodations.tsx": 1,
  "modules/quizzes/src/pages/marking.tsx": 2,
  "modules/roster/src/pages/classes.tsx": 1,
  "modules/roster/src/pages/grade.tsx": 2,
  "modules/units/src/hooks.ts": 2,
  "modules/units/src/pages/class-units.tsx": 1,
};

// shortcut: one line at a time, so a `data` and its `?? []` on different lines pass; parse the TSX if that appears.
/** Lines in one file that fall back from a query's data to an empty list. */
const emptyFallbacks = (source: string) =>
  source.split("\n").filter((line) => /\bdata\b[^;]*\?\?\s*\[\]/.test(line)).length;

/** What is wrong with one file's count against the list, or nothing. */
const emptyFallbackProblem = (file: string, count: number): string[] => {
  const allowed = EMPTY_FALLBACK_ALLOWED[file] ?? 0;
  if (count > allowed)
    return [
      `${file}: ${count - allowed} new \`data ?? []\`. A failed load would show as an empty list. ` +
        "Handle isPending and isError first (a skeleton, then <QueryError kind={errorKind(q.error)} " +
        "onRetry={q.refetch} />), and read q.data only after them.",
    ];
  if (count < allowed)
    return [
      `${file}: ${allowed - count} fewer \`data ?? []\` than EMPTY_FALLBACK_ALLOWED in ` +
        "scripts/architecture.test.ts says. Lower its count there so the list shrinks.",
    ];
  return [];
};

describe("failed loads", () => {
  it("screens don't show a failed load as an empty list", () => {
    const files = globSync(["modules/*/src/**/*.{ts,tsx}", "apps/web/src/**/*.{ts,tsx}"], {
      cwd: root,
    })
      .map((f) => f.replaceAll("\\", "/"))
      .filter((f) => !/\.test\.tsx?$/.test(f));
    expect(files).toContain("modules/calendar/src/pages/calendar.tsx");
    const counts = new Map(
      files.map((f) => [f, emptyFallbacks(readFileSync(resolve(root, f), "utf8"))]),
    );
    const listed = Object.keys(EMPTY_FALLBACK_ALLOWED);
    expect(
      [...new Set([...counts.keys(), ...listed])].flatMap((f) =>
        emptyFallbackProblem(f, counts.get(f) ?? 0),
      ),
    ).toEqual([]);
  });

  it("refuses a planted fallback and finds each form", () => {
    const forms = [
      "const rows = query.data ?? [];",
      "const rows = (query.data ?? []).filter(open);",
      "const staff = data.data?.staff ?? [];",
      "const notes = data?.filter((f) => f.open) ?? [];",
      "const viewers = useViewers().data ?? [];",
    ];
    expect(forms.filter((source) => emptyFallbacks(source) !== 1)).toEqual([]);
    expect(emptyFallbacks("const rows = query.data;\nconst tags = item.tags ?? [];")).toBe(0);
    expect(emptyFallbackProblem("modules/home/src/pages/new.tsx", 1)).toHaveLength(1);
    expect(emptyFallbackProblem("modules/roster/src/pages/classes.tsx", 0)).toHaveLength(1);
    expect(emptyFallbackProblem("modules/roster/src/pages/classes.tsx", 1)).toEqual([]);
  });
});

// Shortcuts register through useShortcut (@school-os/ui/lib/shortcuts), which matches on Arabic
// layouts, pauses under dialogs and lists them for a help sheet (issue 472). A page-wide keydown
// listener does none of that. Keys inside one focused widget use its own onKeyDown.
const PAGE_KEYDOWN = /\b(?:window|document)\s*\.\s*addEventListener\(\s*["'`]key(?:down|up)["'`]/;
const rawShortcuts = (file: string, source: string) =>
  source
    .split("\n")
    .flatMap((text, i) =>
      PAGE_KEYDOWN.test(text) ? [`${file}:${i + 1}: register the shortcut with useShortcut`] : [],
    );

describe("keyboard shortcuts", () => {
  it("no page-wide keydown listener outside UI SDK", () => {
    const files = globSync(
      [
        "apps/web/src/**/*.{ts,tsx}",
        "modules/*/src/**/*.{ts,tsx}",
        "packages/ui/src/**/*.{ts,tsx}",
      ],
      { cwd: root },
    )
      .map((f) => f.replaceAll("\\", "/"))
      .filter((f) => !/\.test\.tsx?$/.test(f));
    expect(files).toContain("modules/roster/src/pages/grade.tsx");
    expect(files.flatMap((f) => rawShortcuts(f, readFileSync(resolve(root, f), "utf8")))).toEqual(
      [],
    );
  });

  it("refuses a planted page-wide listener", () => {
    const file = "modules/roster/src/pages/grade.tsx";
    const refused = [
      'window.addEventListener("keydown", onKey);',
      "document.addEventListener('keyup', onKey, true);",
      "window.addEventListener(`keydown`, onKey);",
    ];
    expect(refused.filter((source) => rawShortcuts(file, source).length !== 1)).toEqual([]);
    expect(rawShortcuts(file, 'input.addEventListener("keydown", onKey);')).toEqual([]);
  });
});

// Forms go through one module, so they all check, speak and move focus alike (issue 982).
const FORM_MODULE = "packages/ui/src/components/form.tsx";
const strayFormImports = (file: string, source: string) =>
  file !== FORM_MODULE && specifiers(source).some((s) => /^@tanstack\/(react-)?form/.test(s))
    ? [`${file}: imports TanStack Form; use @school-os/ui/components/form`]
    : [];

describe("one form module", () => {
  it("only it imports TanStack Form", () => {
    const files = globSync("{apps,modules,packages}/*/src/**/*.{ts,tsx}", { cwd: root }).map((f) =>
      f.replaceAll("\\", "/"),
    );
    expect(files).toContain(FORM_MODULE);
    const stray = files.flatMap((f) => strayFormImports(f, readFileSync(resolve(root, f), "utf8")));
    expect(stray).toEqual([]);
  });

  it("refuses a planted import", () => {
    const planted = `import { useForm } from "@tanstack/react-form";`;
    expect(strayFormImports("modules/quizzes/src/pages/builder.tsx", planted)).toHaveLength(1);
    expect(strayFormImports("apps/web/src/main.tsx", planted)).toHaveLength(1);
    expect(strayFormImports(FORM_MODULE, planted)).toEqual([]);
  });
});
