import { readdirSync, readFileSync } from "node:fs";
import { expect, it } from "vitest";
import { isStaleTestDatabase } from "./test-databases.ts";

const now = Date.UTC(2026, 11, 14);
const stamp = (hoursAgo: number) => (now - hoursAgo * 3_600_000).toString(36);

it.each([
  `school_os_import_control_6424_${stamp(7)}`,
  `school_os_admin_test_control_${stamp(48)}`,
  `school_os_audit_test_6424_${now - 7 * 3_600_000}`,
])("drops %s, left by an old test run", (name) => {
  expect(isStaleTestDatabase(name, now)).toBe(true);
});

it.each([
  `school_os_import_control_6424_${stamp(1)}`,
  "school_os_dev_ee9b9dd0",
  "school_os_dev_ee9b9dd0_control",
  "school_os_e2e",
  "school_os_e2e_ee9b9dd0",
  "school_os_e2e_ee9b9dd0_new",
  "school_os_control",
  "school_os_al_memorial",
  "postgres",
])("keeps %s", (name) => {
  expect(isStaleTestDatabase(name, now)).toBe(false);
});

/**
 * Server modules a suite with its own databases imports statically, before it sets its own
 * CONTROL_DATABASE_URL: the settings are read once on import, so the suite would seed "localhost"
 * into the shared control database and send other suites to its databases (pull request 539).
 */
const pinsSharedControl = (source: string) =>
  source.includes("suiteDatabases(")
    ? [...source.matchAll(/^import (?!type )[^;]*? from "\.\/([^"]+)";/gms)]
        .map((m) => m[1] ?? "")
        .filter((path) => !/^(testing|test-databases|db\/[a-z-]+-schema)\.ts$/.test(path))
    : [];

it("database suites load server modules only after choosing their own control database", () => {
  const dir = new URL(".", import.meta.url);
  const pinned = readdirSync(dir)
    .filter((f) => f.endsWith(".test.ts"))
    .flatMap((f) =>
      pinsSharedControl(readFileSync(new URL(f, dir), "utf8")).map((m) => `${f}: ${m}`),
    );
  expect(pinned).toEqual([]);
  expect(pinsSharedControl('import { tally } from "./surveys.ts";\nsuiteDatabases("x")')).toEqual([
    "surveys.ts",
  ]);
});
