// scripts/smoke.sh fails when the production bundle contains a fake-school marker (issue 561). The
// check only means something while each marker is in the fake school and nowhere else the browser
// code could get it from; it once grepped for "faker", which the fake school never used.
import { globSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

const root = resolve(import.meta.dirname, "..");
const read = (pattern: string) =>
  globSync(pattern, { cwd: root, exclude: (f) => /\.test\.tsx?$|node_modules/.test(f) }).map(
    (file) => ({ file, source: readFileSync(resolve(root, file), "utf8") }),
  );

const smoke = readFileSync(resolve(root, "scripts/smoke.sh"), "utf8");
const markers = /^fake_markers=\(([^)]*)\)$/m.exec(smoke)?.[1]?.split(/\s+/).filter(Boolean) ?? [];

describe("the smoke test's fake-data markers", () => {
  it("lists some", () => expect(markers.length).toBeGreaterThan(0));

  const fakeSchool = read("packages/fake-data/src/**/*.ts");
  const browserCode = read("{apps/web,modules/*,packages/ui,packages/contract}/src/**/*.{ts,tsx}");

  it.each(markers)("%s is in the fake school and in no browser code", (marker) => {
    expect(fakeSchool.some((f) => f.source.includes(marker))).toBe(true);
    expect(browserCode.filter((f) => f.source.includes(marker)).map((f) => f.file)).toEqual([]);
  });
});
