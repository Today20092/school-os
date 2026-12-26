// Each module's procedures and records live in modules/<name>.ts; index.ts only joins them (ADR 0009, issue 176).
import { readdirSync, readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { contract } from "./index.ts";

const here = import.meta.dirname;

describe("contract layout", () => {
  it("has one file in modules/ for each group of procedures, and no other", () => {
    const files = readdirSync(`${here}/modules`).map((f) => f.replace(/\.ts$/, ""));
    expect(files.sort()).toEqual(Object.keys(contract).sort());
  });

  it("defines no procedures or records in the barrel", () => {
    const barrel = readFileSync(`${here}/index.ts`, "utf8");
    expect(barrel).not.toMatch(/\.route\(|\bz\.|\boc\./);
  });

  // schemas.ts holds only core records and what several modules share (issue 314); the audit log is audit-entry.ts.
  // A new record that one module owns goes in modules/<name>.ts; widen this list only for a shared one.
  const schemas = readFileSync(`${here}/schemas.ts`, "utf8");

  it("keeps schemas.ts to core and shared records", () => {
    const exported = [...schemas.matchAll(/^export (?:const|type|function) (\w+)/gm)].map(
      (m) => m[1],
    );
    expect(new Set(exported)).toEqual(
      new Set([
        "Access",
        "AdminPermission",
        "Audience",
        "CoverGrant",
        "Enrolment",
        "Family",
        "Guardianship",
        "hasRole",
        "Language",
        "limitsCustody",
        "Notice",
        "Person",
        "PersonId",
        "ProjectStage",
        "PushSubscription",
        "RichText",
        "Role",
        "School",
        "Section",
        "SectionId",
        "WorkKind",
      ]),
    );
  });

  it("keeps schemas.ts small and free of module imports", () => {
    expect(schemas).not.toMatch(/from "\.\/modules\//);
    expect(schemas.length).toBeLessThan(10_000);
  });
});
