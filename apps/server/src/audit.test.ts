// Needs PostgreSQL: set CONTROL_DATABASE_URL (CI does).
import { PersonId, type Person } from "@school-os/contract";
import { generateDataset } from "@school-os/fake-data";
import { afterAll, beforeAll, expect, it } from "vitest";
import { suiteDatabases } from "./test-databases.ts";
import { describePostgres } from "./testing.ts";

describePostgres("audit log on PostgreSQL", () => {
  let db: import("./db/index.ts").SchoolDb;
  let schoolId: string;
  let audit: typeof import("./audit.ts");
  let closeAll: () => Promise<void>;
  let dbName: string;

  beforeAll(async () => {
    // Its own school database, so it doesn't race the seeded one in server.test.ts.
    const index = await import("./db/index.ts");
    const { ensureDatabase, migrateSchool } = await import("./db/migrate.ts");
    closeAll = index.closeAll;
    const url = new URL(index.CONTROL_DATABASE_URL);
    url.pathname = `/school_os_audit_test_${process.pid}_${Date.now()}`;
    dbName = url.pathname.slice(1);
    await ensureDatabase(url.toString());
    await migrateSchool(url.toString());
    db = index.schoolDb(url.toString());
    schoolId = "audit-school";
    await db
      .insert(index.schoolSchema.school)
      .values({
        id: schoolId,
        name: "Audit",
        shortName: "A",
        accentHue: 0,
        timeZone: "UTC",
        scoreScale: generateDataset().school.scoreScale,
      })
      .onConflictDoNothing();
    audit = await import("./audit.ts");
  }, 60_000);
  afterAll(async () => {
    await closeAll();
    await suiteDatabases("cleanup").drop(dbName);
  }, 60_000);

  const viewer = (
    id: string,
    role: Person["roles"][number],
    permissions: Person["permissions"] = [],
  ): Pick<Person, "id" | "roles" | "permissions"> => ({
    id: PersonId.parse(id),
    roles: [role],
    permissions,
  });

  it("records entries that permitted roles can read back, newest first", async () => {
    const actor = PersonId.parse(`teacher-${crypto.randomUUID()}`);
    await audit.record(db, {
      schoolId,
      actorId: actor,
      subjectId: "student-1",
      action: "grade.changed",
      assignmentId: "a-1",
      before: 7,
      after: 9,
    });
    await audit.record(db, {
      schoolId,
      actorId: actor,
      subjectId: "student-1",
      action: "attendance.changed",
      date: "2026-12-01",
      before: "absent",
      after: "present",
    });
    await audit.record(db, {
      schoolId,
      actorId: PersonId.parse("host-1"),
      subjectId: schoolId,
      action: "host.accessed",
      reason: "support ticket",
    });

    const own = await audit.read(db, viewer(actor, "teacher"));
    expect(own.map((e) => e.action)).toEqual(["attendance.changed", "grade.changed"]);
    expect(own[1]).toMatchObject({ before: 7, after: 9, assignmentId: "a-1" });

    const principal = await audit.read(db, viewer("p", "admin", ["principal"]));
    expect(principal.map((e) => e.action)).toEqual(
      expect.arrayContaining(["host.accessed", "grade.changed", "attendance.changed"]),
    );
    expect(await audit.read(db, viewer("s", "student"))).toEqual([]);
  });

  it("is append-only: the database refuses edits and deletes", async () => {
    const refused = { cause: { message: "audit_entry is append-only" } };
    await expect(db.execute("update audit_entry set actor_id = 'x'")).rejects.toMatchObject(
      refused,
    );
    await expect(db.execute("delete from audit_entry")).rejects.toMatchObject(refused);
  });
});
