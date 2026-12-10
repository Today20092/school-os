import { describe, expect, it } from "vitest";

import { DEMO, generateDataset } from "./generate.ts";
import { parseCsv } from "@school-os/contract";
import { ONEROSTER_COLUMNS, buildOneRoster } from "@school-os/contract";

const school = generateDataset();
const inGrade = (g: number) => school.people.filter((p) => p.gradeLevel === g).map((p) => p.id);
// shortcut: the dataset has no classes until the classes port; two are enough to test the files.
const db = {
  ...school,
  sections: [
    {
      id: "section-math-7",
      courseName: "Math 7",
      subject: "Math",
      gradeLevel: 7,
      room: "204",
      teacherIds: [DEMO.teacher],
      studentIds: inGrade(7),
    },
    {
      id: "section-science-10",
      courseName: "Science 10",
      subject: "Science",
      gradeLevel: 10,
      room: "Lab",
      teacherIds: ["staff-science"],
      studentIds: inGrade(10),
    },
  ],
};
const read = (files: Record<string, string>, name: string) => {
  const [header, ...rows] = parseCsv(files[name]!);
  return rows.map((r) => Object.fromEntries(header!.map((h, i) => [h, r[i] ?? ""])));
};

describe("buildOneRoster", () => {
  const files = buildOneRoster(db, { email: true, parents: false });

  it("writes the eight files with the spec's headers, in order, each with data", () => {
    expect(Object.keys(files).sort()).toEqual(
      [
        "academicSessions",
        "classes",
        "courses",
        "enrollments",
        "manifest",
        "orgs",
        "roles",
        "users",
      ].map((f) => `${f}.csv`),
    );
    for (const [name, cols] of Object.entries(ONEROSTER_COLUMNS)) {
      expect(parseCsv(files[`${name}.csv`]!)[0]).toEqual([...cols]);
      expect(read(files, `${name}.csv`).length).toBeGreaterThan(0);
    }
  });

  it("declares OneRoster 1.2 bulk files and names every other file absent", () => {
    const manifest = Object.fromEntries(parseCsv(files["manifest.csv"]!).slice(1));
    expect(manifest["oneroster.version"]).toBe("1.2");
    expect(manifest["file.users"]).toBe("bulk");
    expect(manifest["file.demographics"]).toBe("absent");
    expect(Object.keys(manifest).filter((k) => k.startsWith("file."))).toHaveLength(21);
  });

  it("leaves status and dateLastModified empty in bulk mode and fills required fields", () => {
    const required: Record<string, string[]> = {
      "users.csv": ["sourcedId", "enabledUser", "username", "givenName", "familyName"],
      "classes.csv": [
        "sourcedId",
        "title",
        "courseSourcedId",
        "classType",
        "schoolSourcedId",
        "termSourcedIds",
      ],
      "enrollments.csv": [
        "sourcedId",
        "classSourcedId",
        "schoolSourcedId",
        "userSourcedId",
        "role",
      ],
    };
    for (const [file, cols] of Object.entries(required)) {
      for (const row of read(files, file)) {
        expect(row["status"]).toBe("");
        expect(row["dateLastModified"]).toBe("");
        for (const c of cols) expect(row[c], `${file} ${c}`).not.toBe("");
      }
    }
  });

  it("points every enrollment at a class and user in the export", () => {
    const classes = new Set(read(files, "classes.csv").map((r) => r["sourcedId"]));
    const users = new Set(read(files, "users.csv").map((r) => r["sourcedId"]));
    for (const e of read(files, "enrollments.csv")) {
      expect(classes.has(e["classSourcedId"])).toBe(true);
      expect(users.has(e["userSourcedId"])).toBe(true);
    }
  });

  it("sends the minimum: no parents, office or billing staff unless asked; email can be turned off", () => {
    const roles = new Set(read(files, "roles.csv").map((r) => r["role"]));
    expect([...roles].sort((a = "", b = "") => a.localeCompare(b))).toEqual([
      "principal",
      "student",
      "teacher",
    ]);
    const users = read(files, "users.csv");
    expect(users.every((u) => u["agentSourcedIds"] === "")).toBe(true);

    const withParents = buildOneRoster(db, { email: false, parents: true });
    const students = read(withParents, "users.csv").filter((u) => u["grades"] !== "");
    expect(students.some((u) => u["agentSourcedIds"] !== "")).toBe(true);
    expect(read(withParents, "users.csv").every((u) => u["email"] === "")).toBe(true);
  });
});
