// Needs PostgreSQL: set CONTROL_DATABASE_URL (CI does).
import { createHash } from "node:crypto";
import { cp, mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PersonId, SectionId } from "@school-os/contract";
import { eq, sql } from "drizzle-orm";
import * as z from "zod";
import { afterAll, beforeAll, expect, it, vi } from "vitest";
import { describePostgres } from "./testing.ts";

// A restore cut off by the 5 s limit keeps its lock and fails the tests after it.
describePostgres("admin command line on PostgreSQL", { timeout: 60_000 }, () => {
  let admin: typeof import("./admin.ts");
  let index: typeof import("./db/index.ts");
  let dir: string;
  const run = Date.now().toString(36);
  const a = `cli-a-${run}`;
  const b = `cli-b-${run}`;
  const extraDbs: string[] = [];
  const url = (name: string) => {
    const u = new URL(index.CONTROL_DATABASE_URL);
    u.pathname = `/school_os_${name.replaceAll("-", "_")}`;
    return u.toString();
  };
  const person = (id: string, schoolId: string, givenName: string) => ({
    id: PersonId.parse(id),
    schoolId,
    givenName,
    familyName: "Test",
    roles: ["admin" as const],
  });
  const names = async (schoolId: string) => {
    const conn = await admin.connect(schoolId);
    const rows = await conn.db.select().from(index.schoolSchema.person);
    return rows.map((r) => r.givenName).toSorted();
  };
  const hostEntries = async (schoolId: string) => {
    const conn = await admin.connect(schoolId);
    const rows = await conn.db.select().from(index.schoolSchema.auditEntry);
    return rows.filter((r) => r.action === "host.accessed").map((r) => r.details["reason"]);
  };

  /** Re-signs an edited backup: the checksum covers every byte before `,"sha256"`. */
  const seal = (content: Record<string, unknown>) => {
    const { sha256: _old, ...rest } = content;
    const text = JSON.stringify(rest).slice(0, -1);
    return `${text},"sha256":"${createHash("sha256").update(text).digest("hex")}"}`;
  };

  beforeAll(async () => {
    // Its own control database: `migrate` and `upgrade` touch every listed school, and other test
    // files register theirs in the shared one.
    const control = new URL(process.env["CONTROL_DATABASE_URL"]!);
    control.pathname = `/school_os_admin_test_control_${run}`;
    process.env["CONTROL_DATABASE_URL"] = control.toString();
    index = await import("./db/index.ts");
    admin = await import("./admin.ts");
    dir = await mkdtemp(join(tmpdir(), "school-os-backup-"));
    await admin.install();
    for (const id of [a, b]) {
      await admin.addSchool({ id, hostname: `${id}.test`, name: id, databaseUrl: url(id) });
      const conn = await admin.connect(id);
      await conn.db.insert(index.schoolSchema.person).values(person(`${id}-p1`, id, "Amal"));
    }
  }, 60_000);

  afterAll(async () => {
    const { inArray } = await import("drizzle-orm");
    const { drizzle } = await import("drizzle-orm/node-postgres");
    await index.controlDb
      .delete(index.controlSchema.school)
      .where(inArray(index.controlSchema.school.id, [a, b]));
    await index.closeAll();
    const server = new URL(index.CONTROL_DATABASE_URL);
    server.pathname = "/postgres";
    const pg = drizzle(server.toString());
    for (const name of [url(a), url(b), ...extraDbs, index.CONTROL_DATABASE_URL]) {
      await pg.execute(`drop database if exists ${new URL(name).pathname.slice(1)}`);
    }
    await pg.$client.end();

    await rm(dir, { recursive: true, force: true });
  }, 60_000);

  it("keeps one person per email address, whatever its case", async () => {
    const { db } = await admin.connect(b);
    const t = index.schoolSchema.person;
    const one = { ...person(`${b}-e1`, b, "Dana"), email: "dana@example.org" };
    await db.insert(t).values(one);
    await expect(
      db.insert(t).values({ ...person(`${b}-e2`, b, "Dana"), email: "Dana@Example.org" }),
    ).rejects.toMatchObject({ cause: { code: "23505" } });
    await db.delete(t).where(sql`${t.id} = ${one.id}`);
  });

  it("keeps serving when Postgres drops an idle connection", async () => {
    const db = index.controlDb;
    const [row] = (await db.execute<{ pid: number }>(sql`select pg_backend_pid() as pid`)).rows;
    const { drizzle } = await import("drizzle-orm/node-postgres");
    const other = drizzle(index.CONTROL_DATABASE_URL);
    // Wait for the pool to drop the dead client (not on "error", which would itself be a listener).
    const removed = new Promise((resolve) => db.$client.once("remove", resolve));
    await other.execute(sql`select pg_terminate_backend(${row?.pid})`);
    await other.$client.end();
    await removed;
    // Without a pool error listener the drop above is an uncaught error that fails the run.
    expect((await db.execute(sql`select 1 as ok`)).rows).toEqual([{ ok: 1 }]);
  });

  it("migrates every school and reports each one", async () => {
    const out = await admin.migrate();
    expect(out.schools.map((s) => s.id)).toEqual(expect.arrayContaining([a, b]));
    expect(await hostEntries(a)).toContain("migrate");
  });

  it("backs up, survives a change, and restores without touching another school", async () => {
    const backup = await admin.backup({ school: a, dir });
    expect(backup.schools[0]!.files).toEqual([]);

    const conn = await admin.connect(a);
    await conn.db.insert(index.schoolSchema.person).values(person(`${a}-p2`, a, "Bilal"));
    await conn.db.delete(index.schoolSchema.person);
    expect(await names(a)).toEqual([]);

    await admin.restore({ file: backup.schools[0]!.file, yes: true });
    expect(await names(a)).toEqual(["Amal"]);
    expect(await names(b)).toEqual(["Amal"]);
    expect(await hostEntries(a)).toEqual(expect.arrayContaining(["backup", "restore"]));
    expect(await hostEntries(b)).not.toContain("backup");
  });

  it("restores who handed in after a missing mark, also from before that was kept", async () => {
    const untouched = (await admin.backup({ school: b, dir: join(dir, "untouched") })).schools[0]!;
    const conn = await admin.connect(b);
    const { schoolSchema: t } = await import("./db/index.ts");
    const [school] = await conn.db.select().from(t.school);
    const schoolId = school!.id;
    const [sectionId, studentId] = [
      SectionId.parse("since-class"),
      PersonId.parse("since-student"),
    ];
    await conn.db.insert(t.person).values({
      id: studentId,
      schoolId,
      givenName: "Sami",
      familyName: "Since",
      roles: ["student"],
    });
    await conn.db.insert(t.section).values({
      id: sectionId,
      schoolId,
      courseName: "Since",
      subject: "Art",
      gradeLevel: 7,
      room: "1",
      days: [2],
      startsAt: 600,
      endsAt: 650,
    });
    await conn.db
      .insert(t.category)
      .values({ id: "since", schoolId, sectionId, name: "Work", weight: 1, position: 0 });
    await conn.db.insert(t.gradingPeriod).values({
      id: "since",
      schoolId,
      name: "Since",
      startsOn: "2020-01-01",
      endsOn: "2020-02-01",
    });
    const at = (day: string) => `2020-01-${day}T10:00:00`;
    const work = [
      // Kept as it is, whatever its times say; the older backup has only the times.
      { id: "since-flag", status: "missing", submittedAt: at("10"), handedInSince: true },
      { id: "since-later", status: "missing", submittedAt: at("12"), handedInSince: false },
      { id: "since-graded", status: "graded", submittedAt: at("12"), handedInSince: false },
    ] as const;
    await conn.db.insert(t.lineItem).values(
      work.map(({ id }) => ({
        id,
        schoolId,
        sectionId,
        categoryId: "since",
        gradingPeriodId: "since",
        title: id,
        kind: "homework" as const,
        assignedAt: at("01"),
        dueAt: at("05"),
        pointsPossible: 10,
        source: "assignments" as const,
      })),
    );
    await conn.db.insert(t.result).values(
      work.map((w) => ({
        ...w,
        schoolId,
        lineItemId: w.id,
        studentId,
        score: null,
        gradedAt: at("10"),
      })),
    );
    const since = async () =>
      (await conn.db.select().from(t.result).where(eq(t.result.handedInSince, true))).map(
        (r) => r.id,
      );
    const file = (await admin.backup({ school: b, dir: join(dir, "since") })).schools[0]!.file;
    await admin.restore({ file, yes: true });
    expect(await since()).toEqual(["since-flag"]);

    const content = z
      .looseObject({ tables: z.record(z.string(), z.array(z.record(z.string(), z.unknown()))) })
      .parse(JSON.parse(await readFile(file, "utf8")));
    for (const row of content.tables["result"]!) delete row["handed_in_since"];
    const older = join(dir, "since", "older.json");
    await writeFile(older, seal(content));
    await admin.restore({ file: older, yes: true });
    expect(await since()).toEqual(["since-later"]);
    await admin.restore({ file: untouched.file, yes: true });
  });

  it("restores a memo with no start, and keeps sending off from before the setting", async () => {
    const conn = await admin.connect(b);
    const stored = async () =>
      (
        await conn.db.execute<{ memo_settings: Record<string, unknown> }>(
          sql`select memo_settings from school`,
        )
      ).rows[0]!.memo_settings;
    await conn.db.execute(
      sql`update school set memo_settings = memo_settings || '{"auto":true,"since":"2026-01-01T10:00:00","from":"2025-12-29"}'::jsonb`,
    );
    const file = (await admin.backup({ school: b, dir: join(dir, "memo") })).schools[0]!.file;
    await admin.restore({ file, yes: true });
    expect(await stored()).toMatchObject({ auto: true });
    expect(await stored()).not.toHaveProperty("since");
    expect(await stored()).not.toHaveProperty("from");

    // A backup taken before the setting existed has no such column.
    const content = z
      .looseObject({ tables: z.record(z.string(), z.array(z.record(z.string(), z.unknown()))) })
      .parse(JSON.parse(await readFile(file, "utf8")));
    for (const row of content.tables["school"]!) delete row["memo_settings"];
    const older = join(dir, "memo", "older.json");
    await writeFile(older, seal(content));
    await admin.restore({ file: older, yes: true });
    expect(await stored()).toMatchObject({ auto: false });
  });

  it("restores which children a conversation is about, and an older backup's one child", async () => {
    const conn = await admin.connect(b);
    const { messageThread, person: people } = index.schoolSchema;
    const [first, second] = [PersonId.parse(`${b}-kid1`), PersonId.parse(`${b}-kid2`)];
    await conn.db.insert(people).values([first, second].map((id) => person(id, b, "Kid")));
    await conn.db.insert(messageThread).values({
      id: "thread-sisters",
      schoolId: b,
      subject: "Both",
      studentId: first,
      otherStudentIds: [second],
    });
    const stored = async () => {
      const rows = await (await admin.connect(b)).db.select().from(messageThread);
      return rows.map((th) => [th.studentId, th.otherStudentIds]);
    };
    const file = (await admin.backup({ school: b, dir: join(dir, "about") })).schools[0]!.file;
    await conn.db.delete(messageThread);
    await admin.restore({ file, yes: true });
    expect(await stored()).toEqual([[first, [second]]]);

    // A backup taken before the column existed knows only the first child.
    const content = z
      .looseObject({ tables: z.record(z.string(), z.array(z.record(z.string(), z.unknown()))) })
      .parse(JSON.parse(await readFile(file, "utf8")));
    for (const row of content.tables["message_thread"]!) delete row["other_student_ids"];
    const older = join(dir, "about", "older.json");
    await writeFile(older, seal(content));
    await admin.restore({ file: older, yes: true });
    expect(await stored()).toEqual([[first, []]]);
    const { db } = await admin.connect(b);
    await db.delete(messageThread);
    await db.delete(people).where(sql`${people.id} in (${first}, ${second})`);
  });

  it("restores parents' reasons for an absence, and an older backup without them", async () => {
    const { db } = await admin.connect(b);
    const { absenceReason, person: people, school } = index.schoolSchema;
    const [child, guardian] = [PersonId.parse(`${b}-kid769`), PersonId.parse(`${b}-g769`)];
    await db.insert(people).values([child, guardian].map((id) => person(id, b, "Reason")));
    await db.insert(absenceReason).values({
      studentId: child,
      guardianId: guardian,
      schoolId: b,
      date: "2026-12-09",
      reason: "Sick",
      at: "2026-12-09T08:00:00",
    });
    await db.update(school).set({ absenceReasons: ["Unwell"] });
    const stored = async () => {
      const now = (await admin.connect(b)).db;
      return {
        reasons: (await now.select().from(absenceReason)).map((r) => r.reason),
        choices: (await now.select().from(school))[0]?.absenceReasons,
      };
    };
    const file = (await admin.backup({ school: b, dir: join(dir, "reasons") })).schools[0]!.file;
    await db.delete(absenceReason);
    await admin.restore({ file, yes: true });
    expect(await stored()).toEqual({ reasons: ["Sick"], choices: ["Unwell"] });

    // Taken before migration 0083: no reasons, and the school starts with the usual ones.
    const content = z
      .looseObject({ tables: z.record(z.string(), z.array(z.record(z.string(), z.unknown()))) })
      .parse(JSON.parse(await readFile(file, "utf8")));
    delete content.tables["absence_reason"];
    for (const row of content.tables["school"]!) delete row["absence_reasons"];
    const older = join(dir, "reasons", "older.json");
    await writeFile(older, seal(content));
    await admin.restore({ file: older, yes: true });
    expect(await stored()).toEqual({
      reasons: [],
      choices: ["Sick", "Appointment", "Family travel"],
    });
    const now = (await admin.connect(b)).db;
    await now.delete(people).where(sql`${people.id} in (${child}, ${guardian})`);
  });

  it("restores No school contact, and an older backup without it", async () => {
    const { db } = await admin.connect(b);
    const { messageThread, noSchoolContact, person: people, staffRole } = index.schoolSchema;
    const [child, guardian] = [PersonId.parse(`${b}-kid3`), PersonId.parse(`${b}-g3`)];
    await db.insert(people).values([child, guardian].map((id) => person(id, b, "Closed")));
    await db
      .insert(noSchoolContact)
      .values({ guardianId: guardian, studentId: child, schoolId: b, reason: "Order on file" });
    await db.insert(messageThread).values(
      [[], [guardian]].map((otherStudentIds, i) => ({
        id: `thread-known-${i}`,
        schoolId: b,
        subject: "Known",
        studentId: child,
        otherStudentIds,
        childrenKnown: true,
      })),
    );
    const stored = async () => {
      const now = (await admin.connect(b)).db;
      return {
        closed: (await now.select().from(noSchoolContact)).map((r) => [r.guardianId, r.reason]),
        known: (await now.select().from(messageThread).orderBy(messageThread.id)).map(
          (th) => th.childrenKnown,
        ),
        office: (await now.select().from(staffRole))
          .find((r) => r.id === "role-office")
          ?.abilities.includes("setNoContact"),
      };
    };
    // The school took it away from the office: a backup that knows of it keeps that.
    await db
      .update(staffRole)
      .set({ abilities: sql`array_remove(${staffRole.abilities}, 'setNoContact')` })
      .where(eq(staffRole.id, "role-office"));
    const file = (await admin.backup({ school: b, dir: join(dir, "closed") })).schools[0]!.file;
    await db.delete(noSchoolContact);
    await admin.restore({ file, yes: true });
    expect(await stored()).toEqual({
      closed: [[guardian, "Order on file"]],
      known: [true, true],
      office: false,
    });

    // Taken before migration 0080: nothing is closed, the children are known only where more than one
    // was kept, and the office gets the permission, all as the migration leaves it.
    const content = z
      .looseObject({ tables: z.record(z.string(), z.array(z.record(z.string(), z.unknown()))) })
      .parse(JSON.parse(await readFile(file, "utf8")));
    delete content.tables["no_school_contact"];
    for (const row of content.tables["message_thread"]!) delete row["children_known"];
    const older = join(dir, "closed", "older.json");
    await writeFile(older, seal(content));
    await admin.restore({ file: older, yes: true });
    expect(await stored()).toEqual({ closed: [], known: [false, true], office: true });
    const now = (await admin.connect(b)).db;
    await now.delete(messageThread);
    await now.delete(people).where(sql`${people.id} in (${child}, ${guardian})`);
  });

  it("restores project steps, and an older backup's next step line as the first step (issue 842)", async () => {
    const { db } = await admin.connect(b);
    const { project } = index.schoolSchema;
    const steps = [
      { id: "step-1", title: "Call the hall", personId: PersonId.parse(`${b}-p1`), done: true },
      { id: "step-2", title: "Print the flyers", dueOn: "2026-12-11", done: false },
    ];
    await db.insert(project).values(
      ["fair", "trip"].map((id, position) => ({
        id,
        schoolId: b,
        title: id,
        stage: "doing" as const,
        ownerId: PersonId.parse(`${b}-p1`),
        helperIds: [],
        steps,
        links: [],
        comments: [],
        changedAt: "2026-12-09T08:00:00",
        labels: [],
        position,
      })),
    );
    const stored = async () =>
      (await (await admin.connect(b)).db.select().from(project).orderBy(project.position)).map(
        (row) => row.steps,
      );
    const file = (await admin.backup({ school: b, dir: join(dir, "steps") })).schools[0]!.file;
    await db.delete(project);
    await admin.restore({ file, yes: true });
    expect(await stored()).toEqual([steps, steps]);

    const content = z
      .looseObject({ tables: z.record(z.string(), z.array(z.record(z.string(), z.unknown()))) })
      .parse(JSON.parse(await readFile(file, "utf8")));
    for (const row of content.tables["project"]!) {
      delete row["steps"];
      delete row["step_undo"];
      row["next_step"] = row["id"] === "fair" ? "Book the hall" : null;
    }
    const older = join(dir, "steps", "older.json");
    await writeFile(older, seal(content));
    await admin.restore({ file: older, yes: true });
    expect(await stored()).toEqual([
      [{ id: expect.any(String), title: "Book the hall", done: false }],
      [],
    ]);
    await (await admin.connect(b)).db.delete(project);
  });

  it("restores what a sent memo part's readers were told, so nobody is told twice", async () => {
    const conn = await admin.connect(b);
    const { memoItem } = index.schoolSchema;
    const day = { start: "2027-02-04T00:00:00", end: "2027-02-04T23:59:00", allDay: true };
    const told = {
      had: [
        {
          audience: { scope: "staff" as const },
          when: { ...day, seenBy: { scope: "grade" as const, gradeLevel: 11 } },
        },
      ],
      toldAt: "2027-02-01T16:00:00.000Z",
      next: {
        key: "k",
        since: "2027-02-01T18:00:00.000Z",
        first: "2027-02-01T17:00:00.000Z",
        on: "2027-02-01T12:00:00",
      },
    };
    await conn.db.insert(memoItem).values({
      id: "memo-told",
      schoolId: b,
      weekOf: "2027-02-01",
      authorId: PersonId.parse(`${b}-p1`),
      heading: "Told",
      createdAt: "2027-02-01T12:00:00",
      body: "Text.",
      audience: { scope: "staff" },
      status: "published",
      told,
    });
    const file = (await admin.backup({ school: b, dir: join(dir, "told") })).schools[0]!.file;
    await conn.db.delete(memoItem);
    await admin.restore({ file, yes: true });
    const after = await (await admin.connect(b)).db.select().from(memoItem);
    expect(after.map((r) => r.told)).toEqual([told]);
    await (await admin.connect(b)).db.delete(memoItem);
  });

  it("backs up stored files with the rows, and restores a lost one", async () => {
    const { createStorage } = await import("./storage.ts");
    const { config } = await import("./config.ts");
    const saved = config.FILE_STORAGE_DIR;
    config.FILE_STORAGE_DIR = join(dir, "live-files");
    // Its own backup folder: the other tests back school b up without these files.
    const out = join(dir, "with-files");
    try {
      const storage = createStorage();
      const body = () => new Blob(["homework"]).stream();
      const { key } = await storage.put(b, { type: "text/plain", body: body() });
      const first = await admin.backup({ school: b, dir: out });
      expect(first.schools[0]!.files).toEqual([key]);

      // The file is lost from storage (a disk failure): restore puts it back under its key.
      await storage.remove(b, key);
      expect(await storage.get(b, key)).toBeUndefined();
      const restored = await admin.restore({ file: first.schools[0]!.file, yes: true });
      expect(restored.missingFiles).toEqual([]);
      const back = await storage.get(b, key);
      expect(back && { type: back.type, text: await new Response(back.body).text() }).toEqual({
        type: "text/plain",
        text: "homework",
      });

      // Deleted by the school: its copy stays while a kept backup lists it, so restoring that
      // backup still finds the file.
      const other = await storage.put(b, { type: "text/plain", body: body() });
      await storage.remove(b, key);
      const later = await admin.backup({ school: b, dir: out });
      expect(later.schools[0]!.files).toEqual([other.key]);
      const copies = createStorage({ FILE_STORAGE_DIR: join(out, "files") });
      expect((await copies.list(b)).toSorted()).toEqual([key, other.key].toSorted());

      // A backup process that can't see the store (no files volume) refuses instead of
      // deleting every copy.
      config.FILE_STORAGE_DIR = join(dir, "not-mounted");
      await expect(admin.backup({ school: b, dir: out })).rejects.toMatchObject({
        reason: "files_unreachable",
      });
      expect((await copies.list(b)).toSorted()).toEqual([key, other.key].toSorted());
    } finally {
      config.FILE_STORAGE_DIR = saved;
    }
  });

  it("prunes old files no record links, and keeps linked and recent ones", async () => {
    const { utimes } = await import("node:fs/promises");
    const { createStorage } = await import("./storage.ts");
    const { config } = await import("./config.ts");
    const saved = config.FILE_STORAGE_DIR;
    config.FILE_STORAGE_DIR = join(dir, "prune-files");
    try {
      const storage = createStorage();
      const put = async () =>
        (await storage.put(a, { type: "text/plain", body: new Blob(["hw"]).stream() })).key;
      const [linked, orphan, recent] = [await put(), await put(), await put()];
      const lastWeek = new Date(Date.now() - 7 * 24 * 3600_000);
      for (const key of [linked, orphan])
        await utimes(join(dir, "prune-files", a, key), lastWeek, lastWeek);
      const { db } = await admin.connect(a);
      const s = index.schoolSchema;
      await db.insert(s.gradingPeriod).values({
        id: "gp-prune",
        schoolId: a,
        name: "T1",
        startsOn: "2026-01-01",
        endsOn: "2026-06-30",
      });
      await db.insert(s.section).values({
        id: SectionId.parse("sec-prune"),
        schoolId: a,
        courseName: "Maths",
        subject: "Maths",
        gradeLevel: 5,
        room: "1",
        startsAt: 480,
        endsAt: 540,
        days: [1],
      });
      await db.insert(s.category).values({
        id: "cat-prune",
        schoolId: a,
        sectionId: SectionId.parse("sec-prune"),
        name: "Homework",
        weight: 1,
      });
      await db.insert(s.lineItem).values({
        id: "li-prune",
        schoolId: a,
        sectionId: SectionId.parse("sec-prune"),
        categoryId: "cat-prune",
        gradingPeriodId: "gp-prune",
        title: "Sheet",
        kind: "homework",
        assignedAt: "2026-01-02",
        dueAt: "2026-01-09",
        pointsPossible: 10,
        source: "assignments",
        attachments: [{ kind: "file", key: linked, name: "sheet.txt", type: "text/plain" }],
      });
      const out = await admin.pruneFiles({ school: a, graceHours: 24 });
      expect(out.schools).toEqual([{ id: a, removed: [orphan] }]);
      expect((await storage.list(a)).toSorted()).toEqual([linked, recent].toSorted());
      await expect(admin.pruneFiles({ school: a, graceHours: 0 })).rejects.toMatchObject({
        reason: "missing_option",
      });
      // Later tests back school a up and restore it; leave it as they expect.
      await db.delete(s.lineItem);
      await db.delete(s.category);
      await db.delete(s.section);
      await db.delete(s.gradingPeriod);
    } finally {
      config.FILE_STORAGE_DIR = saved;
    }
  });

  it("keeps the school's data when a restore fails partway", async () => {
    const backup = await admin.backup({ school: b, dir });
    const file = backup.schools[0]!.file;
    const content = JSON.parse(await readFile(file, "utf8"));
    content.tables.person[0].grade_level = "not a number";
    const broken = join(dir, "broken-backup.json");
    await writeFile(broken, seal(content));
    await expect(admin.restore({ file: broken, yes: true })).rejects.toMatchObject({
      reason: "restore_failed",
    });
    expect(await names(b)).toEqual(["Amal"]);
    // A good restore still works afterwards: nothing was left half set aside.
    await admin.restore({ file, yes: true });
    expect(await names(b)).toEqual(["Amal"]);
    // Two restores: 1.7 to 3.8 s in passing runs, over 5 s on a busy CI runner (issue 712).
  }, 60_000);

  it("refuses to restore over data an interrupted restore set aside", async () => {
    const file = (await admin.backup({ school: b, dir })).schools[0]!.file;
    const conn = await admin.connect(b);
    await conn.db.execute("create schema public_before_restore");
    try {
      await expect(admin.restore({ file, yes: true })).rejects.toMatchObject({
        reason: "interrupted_restore",
      });
      const left = await conn.db.execute(
        "select 1 from information_schema.schemata where schema_name = 'public_before_restore'",
      );
      expect(left.rows).toHaveLength(1);
      expect(await names(b)).toEqual(["Amal"]);
    } finally {
      await conn.db.execute("drop schema public_before_restore");
    }
  });

  it("leaves schools an upgrade never reached alone", async () => {
    let failed: string | undefined;
    const upgrading = admin.upgrade({
      dir,
      migrateSchool: async (id) => {
        // Writes that land after the backup, while the upgrade runs.
        for (const school of [a, b]) {
          const conn = await admin.connect(school);
          await conn.db
            .insert(index.schoolSchema.person)
            .values(person(`${school}-p9`, school, "Dina"));
        }
        failed = id;
        throw new Error("boom");
      },
    });
    await expect(upgrading).rejects.toMatchObject({ reason: "upgrade_failed" });
    // The failing school was restored; the upgrade stopped there, so the others kept their writes.
    const kept = [];
    for (const id of [a, b]) {
      kept.push([id, (await names(id)).includes("Dina")]);
      const conn = await admin.connect(id);
      await conn.db.delete(index.schoolSchema.person).where(sql`id = ${`${id}-p9`}`);
    }
    expect(kept).toEqual([a, b].map((id) => [id, id !== failed]));
  });

  it("refuses to restore without --yes", async () => {
    const backup = await admin.backup({ school: b, dir });
    await expect(admin.restore({ file: backup.schools[0]!.file })).rejects.toMatchObject({
      reason: "confirmation_required",
    });
  });

  it("rolls an upgrade back when a migration fails", async () => {
    const conn = await admin.connect(a);
    await conn.db.insert(index.schoolSchema.person).values(person(`${a}-p3`, a, "Carim"));
    await expect(
      admin.upgrade({
        dir,
        migrateSchool: async (id) => {
          if (id === a) {
            await conn.db.delete(index.schoolSchema.person);
            throw new Error("boom");
          }
        },
      }),
    ).rejects.toMatchObject({ reason: "upgrade_failed" });
    expect(await names(a)).toEqual(["Amal", "Carim"]);
  });

  it("grants principal access to a locked-out person and logs it", async () => {
    const conn = await admin.connect(a);
    // A teacher with no admin role: the grant must give the role too, or access.ts ignores it.
    await conn.db
      .insert(index.schoolSchema.person)
      .values({ ...person(`${a}-p4`, a, "Dawud"), roles: ["teacher"] });
    await admin.grantPrincipal({ school: a, person: `${a}-p4`, reason: "ticket 42" });
    const people = await conn.db.select().from(index.schoolSchema.person);
    const granted = people.find((p) => p.id === `${a}-p4`)!;
    const { hasFullAccess } = await import("@school-os/contract");
    const { withAccess } = await import("./access.ts");
    expect((await withAccess(conn.db, [granted])).map(hasFullAccess)).toEqual([true]);
    expect(granted.roles).toEqual(["teacher", "admin"]);
    await conn.db.delete(index.schoolSchema.roleGrant).where(sql`person_id = ${`${a}-p4`}`);
    await conn.db.delete(index.schoolSchema.person).where(sql`id = ${`${a}-p4`}`);
    const rows = await conn.db.select().from(index.schoolSchema.auditEntry);
    expect(rows.map((r) => r.action)).toEqual(
      expect.arrayContaining(["staffRole.given", "host.accessed"]),
    );
    const change = rows.find((r) => r.action === "staffRole.given" && r.subjectId === `${a}-p4`);
    expect(change?.details).toMatchObject({
      roleName: "Principal",
      before: null,
      after: { kind: "school" },
    });
  });

  it("adds a school's first Principal once, through the command line", async () => {
    const args = [
      "add-principal",
      ...["--school", b, "--email", "Head@Example.org"],
      ...["--given-name", "Sara", "--family-name", "Haddad", "--json"],
      ...["--idempotency-key", `p-${run}`],
    ];
    const adminRun = index.controlSchema.adminRun;
    // A run kept past 30 days is deleted the next time a key is claimed (docs/privacy.md).
    await index.controlDb
      .insert(adminRun)
      .values({ key: `old-${run}`, command: "migrate", result: {}, at: "2000-01-01T00:00:00Z" });
    expect(await admin.main(args, () => {})).toBe(0);
    expect(await admin.main(args, () => {})).toBe(0);
    // The idempotency log keeps no email or name: only hashes of the options (issue 526).
    const [stored] = await index.controlDb
      .select()
      .from(adminRun)
      .where(sql`${adminRun.key} = ${`p-${run}`}`);
    expect(JSON.stringify(stored)).not.toMatch(/head@example\.org|Sara|Haddad/i);
    const old = await index.controlDb
      .select()
      .from(adminRun)
      .where(sql`${adminRun.key} = ${`old-${run}`}`);
    expect(old).toEqual([]);
    // A read command stores nothing, not even with a key: its result is people's data.
    const read = ["feedback", "--school", b, "--idempotency-key", `f-${run}`];
    expect(await admin.main(read, () => {})).toBe(0);
    expect(
      await index.controlDb
        .select()
        .from(adminRun)
        .where(sql`${adminRun.key} = ${`f-${run}`}`),
    ).toEqual([]);
    const conn = await admin.connect(b);
    const heads = (await conn.db.select().from(index.schoolSchema.person)).filter(
      (p) => p.email === "head@example.org",
    );
    expect(heads).toHaveLength(1);
    const { withAccess } = await import("./access.ts");
    const [head] = await withAccess(conn.db, heads);
    expect(head!.access.map((r) => r.roleName)).toEqual(["Principal"]);
  });

  it("revokes sessions and prints JSON through the command line", async () => {
    const feeds = async (id: string) =>
      (await admin.connect(id)).db.select().from(index.schoolSchema.calendarFeed);
    for (const id of [a, b])
      await (
        await admin.connect(id)
      ).db
        .insert(index.schoolSchema.calendarFeed)
        .values({ personId: PersonId.parse(`${id}-p1`), token: `feed-${id}` });
    const lines: string[] = [];
    const code = await admin.main(["revoke-sessions", "--school", b, "--json"], (l) =>
      lines.push(l),
    );
    expect(code).toBe(0);
    const out = JSON.parse(lines.join("\n"));
    expect(out.schools).toEqual([{ id: b, sessionsRevokedAt: expect.any(String) }]);
    // A private feed link reads without sign-in, so it stops working too, in that school only.
    expect(await feeds(b)).toEqual([]);
    expect(await feeds(a)).toHaveLength(1);
  });

  const cli = async (...argv: string[]) => {
    const lines: string[] = [];
    const code = await admin.main(argv, (l) => lines.push(l));
    return { code, out: lines.join("\n") };
  };

  it("prints --help for each command with a runnable example", async () => {
    for (const command of ["backup", "doctor", "export", "admin grant-principal"]) {
      const { code, out } = await cli(...command.split(" "), "--help");
      expect([command, code]).toEqual([command, 0]);
      expect(out).toContain(`school-os ${command} `);
    }
  });

  it("doctor reports every database healthy and up to date", async () => {
    const { code, out } = await cli("doctor", "--json");
    expect(code).toBe(0);
    const { checks } = z
      .object({ checks: z.array(z.object({ name: z.string(), ok: z.boolean() })) })
      .parse(JSON.parse(out));
    expect(checks.map((c) => c.name)).toEqual(
      expect.arrayContaining(["control database", `school ${a}`, `school ${b}`]),
    );
    expect(checks.every((c) => c.ok)).toBe(true);
  });

  it("exports one school's data to a file and logs it", async () => {
    const { code, out } = await cli("export", "--school", a, "--dir", dir, "--json");
    expect(code).toBe(0);
    const [school] = JSON.parse(out).schools;
    expect(school).toEqual(expect.objectContaining({ id: a }));
    expect(await hostEntries(a)).toContain("export");
    // Sessions, OAuth tokens and push keys aren't the school's data and never leave in an export.
    const tables = Object.keys(JSON.parse(await readFile(school.file, "utf8")).tables);
    expect(tables).toContain("person");
    expect(
      tables.filter((name) => name.startsWith("auth_") || name === "push_subscription"),
    ).toEqual([]);
  });

  it("runs a command once per idempotency key", async () => {
    const id = `cli-c-${run}`;
    const args = ["add-school", "--id", id, "--hostname", `${id}.test`, "--name", id];
    const first = await cli(
      ...args,
      "--database-url",
      url(id),
      "--idempotency-key",
      `k-${run}`,
      "--json",
    );
    // A retry may drop --json; it is still the same command, so it replays instead of adding again.
    const again = await cli(...args, "--database-url", url(id), "--idempotency-key", `k-${run}`);
    expect([first.code, again.code]).toEqual([0, 0]);
    // The log keeps a hash of the database URL, never its password.
    const [stored] = await index.controlDb
      .select()
      .from(index.controlSchema.adminRun)
      .where(sql`${index.controlSchema.adminRun.key} = ${`k-${run}`}`);
    expect(stored?.command).not.toContain(url(id));
    expect(stored?.command).toMatch(/--database-url=hmac:/);
    const { inArray } = await import("drizzle-orm");
    await index.controlDb
      .delete(index.controlSchema.school)
      .where(inArray(index.controlSchema.school.id, [id]));
    extraDbs.push(url(id));
  });

  it("an upgrade rollback also rolls back the migration journal", async () => {
    // A release whose new migration fails: rollback must not re-run it while restoring.
    const broken = join(dir, "broken-migrations");
    await cp((await import("./db/migrate.ts")).SCHOOL_MIGRATIONS, broken, { recursive: true });
    const journalFile = join(broken, "meta", "_journal.json");
    const journal = await (await import("./db/migrate.ts")).readJournal(broken);
    const last = journal.entries.at(-1)!;
    journal.entries.push({
      ...last,
      idx: Number(last["idx"]) + 1,
      when: Number(last["when"]) + 1,
      tag: "9999_broken",
    });
    await writeFile(journalFile, JSON.stringify(journal));
    await writeFile(join(broken, "9999_broken.sql"), "select 1/0;");
    const journalRows = async () =>
      (
        await (
          await admin.connect(a)
        ).db.execute(sql`select count(*)::int as n from drizzle.__drizzle_migrations`)
      ).rows[0]!["n"];
    const before = await journalRows();
    await expect(admin.upgrade({ dir, migrationsFolder: broken })).rejects.toMatchObject({
      reason: "upgrade_failed",
    });
    expect(await journalRows()).toBe(before);
    expect(await names(a)).toContain("Amal");
  });

  it("prints a reason, message and next step on failure", async () => {
    const lines: string[] = [];
    const code = await admin.main(["restore", "--file", "nope.json", "--json"], (l) =>
      lines.push(l),
    );
    expect(code).toBe(1);
    expect(JSON.parse(lines.join("\n"))).toMatchObject({
      reason: "confirmation_required",
      next: expect.any(String),
    });
  });

  it("sets up staff, classes and enrolments from a file, once, and writes nothing from a bad file", async () => {
    const c = `cli-setup-${run}`;
    extraDbs.push(url(c));
    await admin.addSchool({ id: c, hostname: `${c}.test`, name: c, databaseUrl: url(c) });
    const conn = await admin.connect(c);
    const t = index.schoolSchema;
    // The CSV import brings students in first; setup only enrols them.
    await conn.db.insert(t.person).values({
      id: PersonId.parse(`${c}-yusuf`),
      schoolId: c,
      givenName: "Yusuf",
      familyName: "النجار",
      gradeLevel: 3,
      roles: ["student"],
    });
    const file = join(dir, "setup.json");
    const good = {
      timeZone: "America/New_York",
      gradingPeriods: [
        { id: "q1", name: "Quarter 1", startsOn: "2026-09-01", endsOn: "2026-11-06" },
      ],
      staff: [
        { givenName: "Huda", familyName: "Saleh", email: "Huda@Example.org", roles: ["teacher"] },
        {
          givenName: "Omar",
          familyName: "Ali",
          email: "office@example.org",
          roles: ["admin"],
          permissions: ["office"],
        },
      ],
      sections: [
        {
          id: "math-3",
          courseName: "Math 3",
          subject: "math",
          gradeLevel: 3,
          room: "12",
          startsAt: "08:30",
          endsAt: "09:15",
          days: [1, 2, 3, 4, 5],
          teachers: ["huda@example.org"],
          categories: [
            { name: "Homework", weight: 40 },
            { name: "Tests", weight: 60 },
          ],
          students: [{ givenName: "yusuf", familyName: "النجار", gradeLevel: 3 }],
        },
      ],
    };
    await writeFile(file, JSON.stringify(good));
    const first = await cli("setup", "--school", c, "--file", file, "--json");
    expect(first.code).toBe(0);
    expect(JSON.parse(first.out).report).toEqual({
      staffAdded: 2,
      staffUpdated: 0,
      sectionsAdded: 1,
      sectionsUpdated: 0,
      teachersAssigned: 1,
      categoriesAdded: 2,
      studentsEnrolled: 1,
    });
    const again = await cli("setup", "--school", c, "--file", file, "--json");
    expect(Object.values(JSON.parse(again.out).report).every((n) => n === 0)).toBe(true);

    const [school] = await conn.db.select().from(t.school);
    expect(school!.timeZone).toBe("America/New_York");
    const members = await conn.db.select().from(t.sectionMember);
    expect(
      members
        .map((m) => [m.kind, m.startsOn])
        .toSorted((x, y) => String(x[0]).localeCompare(String(y[0]))),
    ).toEqual([
      ["student", "2026-09-01"],
      ["teacher", null],
    ]);
    const office = (await conn.db.select().from(t.person)).find(
      (p) => p.email === "office@example.org",
    );
    const { withAccess } = await import("./access.ts");
    const [withRoles] = await withAccess(conn.db, [office!]);
    expect(withRoles!.access.map((r) => r.roleName)).toEqual(["Office"]);
    // Percentages in the file, fractions in the gradebook (Category.weight is 0–1).
    const weights = (await conn.db.select().from(t.category)).map((k) => k.weight);
    expect(weights.toSorted((x, y) => x - y)).toEqual([0.4, 0.6]);

    // A class the file gives no categories starts with the school's own (issue 861).
    const plain = structuredClone(good);
    Object.assign(plain.sections[0]!, { id: "art-3", categories: undefined, students: [] });
    await writeFile(file, JSON.stringify(plain));
    const added = await cli("setup", "--school", c, "--file", file, "--json");
    expect(JSON.parse(added.out).report).toMatchObject({ sectionsAdded: 1, categoriesAdded: 3 });
    const art = await conn.db
      .select()
      .from(t.category)
      .where(sql`${t.category.sectionId} = 'art-3'`);
    expect(art.toSorted((x, y) => x.position - y.position).map((k) => [k.name, k.weight])).toEqual(
      school!.gradeCategories.map((k) => [k.name, k.weight]),
    );

    // An unknown teacher and student: every problem is listed and nothing is saved.
    const bad = structuredClone(good);
    bad.sections[0]!.id = "science-3";
    bad.sections[0]!.teachers = ["nobody@example.org"];
    bad.sections[0]!.students = [{ givenName: "Zaid", familyName: "Nobody", gradeLevel: 3 }];
    bad.staff.push({ ...bad.staff[0]!, givenName: "Twin" });
    bad.sections[0]!.categories = [{ name: "Homework", weight: 40 }];
    await writeFile(file, JSON.stringify(bad));
    const failed = await cli("setup", "--school", c, "--file", file, "--json");
    expect(failed.code).toBe(1);
    const out = JSON.parse(failed.out);
    expect(out.reason).toBe("bad_setup");
    expect(out.message).toContain("nobody@example.org");
    expect(out.message).toContain("Zaid Nobody");
    expect(out.message).toContain("huda@example.org is listed more than once");
    expect(out.message).toContain("category weights add up to 40");
    // Names the gradebook would refuse (issue 861).
    const twice = structuredClone(good);
    twice.sections[0]!.categories = [
      { name: "Homework", weight: 40 },
      { name: "homework", weight: 60 },
    ];
    const long = structuredClone(good);
    long.sections[0]!.categories = [{ name: "x".repeat(101), weight: 100 }];
    for (const [content, problem] of [
      [twice, "category homework is listed more than once"],
      [long, "sections.0.categories.0.name"],
    ] as const) {
      await writeFile(file, JSON.stringify(content));
      const refused = await cli("setup", "--school", c, "--file", file, "--json");
      expect(refused.code).toBe(1);
      expect(JSON.parse(refused.out).message).toContain(problem);
    }
    expect(await conn.db.select().from(t.section)).toHaveLength(2);
    expect(await conn.db.select().from(t.category)).toHaveLength(5);
  });

  it("backs nothing up on a start with no migrations to apply", async () => {
    const empty = await mkdtemp(join(tmpdir(), "school-os-upgrade-"));
    const out = await admin.upgrade({ dir: empty });
    expect(out.schools).toEqual([]);
    expect(await readdir(empty)).toEqual([]);
    await rm(empty, { recursive: true, force: true });
  });

  it("checksums each backup, refuses a damaged one, and keeps backing up past it", async () => {
    const out = await mkdtemp(join(tmpdir(), "school-os-damaged-"));
    try {
      const { file } = (await admin.backup({ school: b, dir: out })).schools[0]!;
      const text = await readFile(file, "utf8");
      // The control entry's host name comes along; its database URL (with a password) never does.
      expect(JSON.parse(text).control).toMatchObject({ hostname: `${b}.test` });
      expect(text).not.toContain(url(b));
      expect((await readdir(out)).filter((n) => n.endsWith(".partial"))).toEqual([]);

      // A write cut short (a crash, a full disk) and an edit both fail the check.
      const cut = join(out, `${b}-cut.json`);
      await writeFile(cut, text.slice(0, text.length / 2));
      const edited = join(out, `${b}-edited.json`);
      await writeFile(edited, text.replace("Amal", "Zara"));
      for (const f of [cut, edited])
        await expect(admin.restore({ file: f, yes: true })).rejects.toMatchObject({
          reason: "bad_backup",
        });
      // The damaged files in the folder don't stop the next backup, which names them and only them.
      const log = vi.spyOn(console, "error").mockImplementation(() => undefined);
      expect((await admin.backup({ school: b, dir: out })).schools).toHaveLength(1);
      const skipped = log.mock.calls.map(([line]) => String(line).split(":")[0]);
      log.mockRestore();
      expect(new Set(skipped)).toEqual(
        new Set([`Skipping ${b}-cut.json`, `Skipping ${b}-edited.json`]),
      );
      expect(await names(b)).toContain("Amal");
    } finally {
      await rm(out, { recursive: true, force: true });
    }
  });

  it("backs up every row of a table longer than one page, in order", async () => {
    const { db } = await admin.connect(b);
    // Two whole pages, so the last read finds nothing left.
    await db.execute(sql`create table two_pages as select generate_series(1, 2000) as n`);
    const out = await mkdtemp(join(tmpdir(), "school-os-pages-"));
    try {
      const { file } = (await admin.backup({ school: b, dir: out })).schools[0]!;
      const { tables } = await admin.readBackup(file);
      expect(tables["two_pages"]).toEqual(Array.from({ length: 2000 }, (_, i) => ({ n: i + 1 })));
    } finally {
      await db.execute(sql`drop table two_pages`);
      await rm(out, { recursive: true, force: true });
    }
  });

  it("refuses a second schema change while one holds the lock", async () => {
    const { drizzle } = await import("drizzle-orm/node-postgres");
    const other = drizzle(index.CONTROL_DATABASE_URL);
    const client = await other.$client.connect();
    try {
      await client.query("select pg_advisory_lock($1)", [0x5c4001]);
      await expect(admin.migrate()).rejects.toMatchObject({ reason: "busy" });
      await expect(admin.upgrade({ dir })).rejects.toMatchObject({ reason: "busy" });
    } finally {
      client.release();
      await other.$client.end();
    }
    // Released with its connection: the next run goes ahead.
    expect((await admin.migrate()).schools.length).toBeGreaterThan(0);
  });

  it("refuses to downgrade a school with migrations this release doesn't know", async () => {
    const { db } = await admin.connect(a);
    await db.execute(
      sql`insert into drizzle.__drizzle_migrations (hash, created_at) values ('future', 0)`,
    );
    try {
      await expect(admin.upgrade({ dir })).rejects.toMatchObject({ reason: "newer_schema" });
      await expect(admin.migrate()).rejects.toMatchObject({ reason: "newer_schema" });
    } finally {
      await db.execute(sql`delete from drizzle.__drizzle_migrations where hash = 'future'`);
    }
  });

  it("stores host names in lowercase and drops the database when registering fails", async () => {
    const c = `cli-host-${run}`;
    extraDbs.push(url(c));
    await admin.addSchool({
      id: c,
      hostname: ` ${c.toUpperCase()}.Test`,
      name: c,
      databaseUrl: url(c),
    });
    const [row] = await index.controlDb
      .select()
      .from(index.controlSchema.school)
      .where(sql`${index.controlSchema.school.id} = ${c}`);
    expect(row?.hostname).toBe(`${c}.test`);

    // Same host name, different case: registration fails, and no orphan database is left behind.
    const d = `cli-dup-${run}`;
    extraDbs.push(url(d));
    await expect(
      admin.addSchool({ id: d, hostname: `${c}.TEST`, name: d, databaseUrl: url(d) }),
    ).rejects.toBeDefined();
    const left = await index.controlDb.execute(
      sql`select 1 from pg_database where datname = ${new URL(url(d)).pathname.slice(1)}`,
    );
    expect(left.rows).toEqual([]);
    await index.controlDb
      .delete(index.controlSchema.school)
      .where(sql`${index.controlSchema.school.id} = ${c}`);
    // Creates and migrates two school databases, which takes longer than 5 seconds on a busy CI runner.
  }, 60_000);

  it("restores as the database owner, without a superuser", async () => {
    const role = `cli_owner_${run}`;
    const c = `cli-owner-${run}`;
    const owned = new URL(url(c));
    owned.username = role;
    owned.password = "owner";
    await index.controlDb.execute(
      sql.raw(`create role ${role} login password 'owner' createdb nosuperuser`),
    );
    try {
      await admin.addSchool({
        id: c,
        hostname: `${c}.test`,
        name: c,
        databaseUrl: owned.toString(),
      });
      const conn = await admin.connect(c);
      await conn.db.insert(index.schoolSchema.person).values(person(`${c}-p1`, c, "Huda"));
      const { file } = (await admin.backup({ school: c, dir })).schools[0]!;
      await conn.db.delete(index.schoolSchema.person);
      await admin.restore({ file, yes: true });
      expect(await names(c)).toEqual(["Huda"]);
    } finally {
      await index.controlDb
        .delete(index.controlSchema.school)
        .where(sql`${index.controlSchema.school.id} = ${c}`);
      await index.closeSchoolDb(owned.toString());
      const { dropDatabase } = await import("./db/migrate.ts");
      await dropDatabase(url(c));
      await index.controlDb.execute(sql.raw(`drop role if exists ${role}`));
    }
    // Migrates a school database, then restores it: 2 to 4.4 s in passing CI runs, over 5 s on a busy one.
  }, 60_000);
});
