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
  // Technical error records with no school data, kept 90 days.
  "incident",
  // Kept 90 days (docs/privacy.md); a note is about the app, not a school record.
  "feedback",
  // Overrides and choices: no row means "use the default", so clearing one deletes it.
  "rubric",
  "rubricPicks",
  "dueDate",
  "finalGrade",
  "conferenceSlot",
  // Who may do what, not school records; the audit log keeps every role given, taken or deleted.
  "staffRole",
  "roleGrant",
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

/** Every path in the web app's router, with the class pages under their parent. */
const routesIn = (source: string) => [
  ...[...source.matchAll(/getParentRoute: \(\) => (\w+),\s*path: "([^"]+)"/g)].map(
    ([, parent, path = ""]) => (parent === "classRoute" ? `/classes/$sectionId${path}` : path),
  ),
  ...[...source.matchAll(/\bclassTab\("([^"]+)"/g)].map(([, path]) =>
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
