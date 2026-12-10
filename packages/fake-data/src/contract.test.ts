// Contract test: the fake implementation must return exactly what the contract promises.
// shortcut: runs in-process against the fake only; move into a shared suite over HTTP (OpenAPILink) when a real server exists.
import { describe, expect, it } from "vitest";
import { hasRole } from "@school-os/contract";
import {
  CalendarEvent,
  CalendarFeedLink,
  Person,
  Project,
  RecipientClass,
  School,
  ThreadWithPeople,
} from "@school-os/contract";
import { DEMO, TODAY, createFakeClient, generateDataset } from "./index.ts";

describe("core follows the View as switch", () => {
  const as = (id: string) => createFakeClient({ getViewerId: () => id });

  it("signs in as the demo teacher by default", async () => {
    const client = createFakeClient();
    const { person, school, students } = await client.core.me();
    expect(Person.parse(person).id).toBe(DEMO.teacher);
    School.parse(school);
    expect(students).toEqual([]);
  });

  it("gives a parent their children and a student themself", async () => {
    const parent = await as(DEMO.parent).core.me();
    expect(parent.students.map((s) => s.id).sort()).toEqual(
      [DEMO.student612, DEMO.studentHigh, DEMO.studentK5].sort(),
    );
    const student = await as(DEMO.student612).core.me();
    expect(student.students.map((s) => s.id)).toEqual([DEMO.student612]);
  });

  it("offers every demo person, each with a valid role", async () => {
    const viewers = await createFakeClient().core.viewers();
    expect(viewers.map((v) => v.id)).toEqual(Object.values(DEMO));
    const principal = viewers.find((v) => v.id === DEMO.principal);
    expect(principal?.permissions).toEqual(["principal"]);
  });

  it("gives a teacher who is also a parent one account with both roles (issue 119)", async () => {
    const { person, students } = await as(DEMO.teacherParent).core.me();
    expect(Person.parse(person).roles).toEqual(["teacher", "parent"]);
    expect(students.length).toBeGreaterThan(0);
  });

  it("lets a teacher-parent see their child only as a parent, never edit them as staff (issue 119)", async () => {
    const client = as(DEMO.teacherParent);
    const children = (await client.core.me()).students;
    const classes = await client.core.sections({});
    const child = children.find((c) => classes.some((s) => s.studentIds.includes(c.id)));
    const shared = classes.find((s) => s.studentIds.includes(child!.id))!;
    expect(shared).toBeDefined();
    expect(await client.gradebook.studentGrades({ studentId: child!.id })).not.toEqual([]);
    const { lineItems, students } = await client.gradebook.section({ sectionId: shared.id });
    const classmate = students.find((s) => s.id !== child!.id)!;
    const lineItemId = lineItems[0]!.id;
    await expect(
      client.gradebook.setResult({ lineItemId, studentId: child!.id, score: 10 }),
    ).rejects.toThrow(/forbidden/i);
    await expect(
      client.attendance.take({
        sectionId: shared.id,
        entries: [{ studentId: child!.id, status: "present" }],
        date: TODAY,
      }),
    ).rejects.toThrow(/forbidden/i);
    await client.gradebook.setResult({ lineItemId, studentId: classmate.id, score: 10 });
  });

  it("saves the language on the account", async () => {
    const client = as(DEMO.parent);
    await client.core.setLanguage({ language: "ar" });
    expect((await client.core.me()).person.language).toBe("ar");
  });

  it("refuses an unknown viewer", async () => {
    await expect(as("nobody").core.me()).rejects.toThrow(/unauthorized/i);
  });
});

describe("messaging shows each person only the threads they are in", () => {
  // One school for the whole block, as with View as: what one person does, the next one sees.
  let viewer: string = DEMO.teacher;
  const client = createFakeClient({ getViewerId: () => viewer });
  const as = (id: string) => {
    viewer = id;
    return client;
  };

  it("lists a person's threads newest first, with everyone in them resolved", async () => {
    for (const id of Object.values(DEMO)) {
      const threads = (await as(id).messaging.threads()).map((t) => ThreadWithPeople.parse(t));
      for (const t of threads) {
        expect(t.participantIds).toContain(id);
        expect(t.participants.map((p) => p.id)).toEqual(t.participantIds);
      }
      const times = threads.map((t) => t.messages.at(-1)!.sentAt);
      expect(times).toEqual([...times].sort().reverse());
    }
    const teacher = await as(DEMO.teacher).messaging.threads();
    expect(teacher.length).toBeGreaterThan(4);
    expect(teacher.some((t) => t.archived) && teacher.some((t) => t.starred)).toBe(true);
    expect(await as(DEMO.billing).messaging.threads()).toEqual([]);
  });

  it("keeps read, star and archive per person", async () => {
    const unread = (await as(DEMO.parent).messaging.threads()).find(
      (t) => t.id === "thread-missing-work",
    )!;
    expect(unread.unread).toBe(true);
    await as(DEMO.parent).messaging.update({ threadId: unread.id, unread: false, starred: true });
    await as(DEMO.parent).messaging.update({ threadId: unread.id, archived: true });
    const after = (await as(DEMO.parent).messaging.threads()).find((t) => t.id === unread.id)!;
    expect([after.unread, after.starred, after.archived]).toEqual([false, true, true]);
    const theirs = (await as(DEMO.teacher).messaging.threads()).find((t) => t.id === unread.id)!;
    expect([theirs.starred, theirs.archived]).toEqual([false, false]);
    // Marking unread works even when you wrote last.
    await as(DEMO.teacher).messaging.update({ threadId: unread.id, unread: true });
    expect(
      (await as(DEMO.teacher).messaging.threads()).find((t) => t.id === unread.id)!.unread,
    ).toBe(true);
  });

  it("puts a reply at the end and brings the thread back to everyone's inbox", async () => {
    await as(DEMO.parent).messaging.update({ threadId: "thread-geometry", archived: true });
    const t = await as(DEMO.teacher).messaging.send({ threadId: "thread-geometry", body: "Hi" });
    expect(t.messages.at(-1)).toMatchObject({ authorId: DEMO.teacher, body: "Hi" });
    const theirs = (await as(DEMO.parent).messaging.threads()).find((x) => x.id === t.id)!;
    expect([theirs.unread, theirs.archived]).toEqual([true, false]);
  });

  it("refuses threads the person is not in, as if they did not exist", async () => {
    await expect(
      as(DEMO.office).messaging.send({ threadId: "thread-geometry", body: "x" }),
    ).rejects.toMatchObject({
      code: "NOT_FOUND",
    });
    await expect(
      as(DEMO.office).messaging.update({ threadId: "nope", starred: true }),
    ).rejects.toMatchObject({
      code: "NOT_FOUND",
    });
  });

  it("offers a teacher their own classes, the office every class, and parents none", async () => {
    const teacher = (await as(DEMO.teacher).messaging.recipients()).map((r) =>
      RecipientClass.parse(r),
    );
    expect(teacher.map((r) => r.section.courseName)).toContain("Geometry");
    expect(teacher.map((r) => r.section.courseName)).not.toContain("Biology");
    expect((await as(DEMO.office).messaging.recipients()).length).toBeGreaterThan(teacher.length);
    expect(await as(DEMO.parent).messaging.recipients()).toEqual([]);
    expect(await as(DEMO.billing).messaging.recipients()).toEqual([]);
    for (const s of teacher.flatMap((r) => r.students))
      expect(s.guardians.length).toBeGreaterThan(0);
  });

  it("starts one conversation per family, so families never see each other", async () => {
    const geometry = (await as(DEMO.teacher).messaging.recipients()).find(
      (r) => r.section.courseName === "Geometry",
    )!;
    const picked = geometry.students.slice(0, 3);
    const threads = await as(DEMO.teacher).messaging.start({
      sectionId: geometry.section.id,
      studentIds: picked.map((s) => s.student.id),
      subject: "Project",
      body: "Due Friday.",
    });
    expect(threads.length).toBeGreaterThanOrEqual(picked.length);
    const families = threads.map((t) => t.participantIds.filter((id) => id !== DEMO.teacher));
    expect(new Set(families.flat()).size).toBe(families.flat().length);
    for (const t of threads) expect(t.sectionName).toBe("Geometry");
    await expect(
      as(DEMO.teacher).messaging.start({
        sectionId: geometry.section.id,
        studentIds: [DEMO.studentK5],
        subject: "x",
        body: "x",
      }),
    ).rejects.toMatchObject({ code: "FORBIDDEN" });
    await expect(
      as(DEMO.parent).messaging.start({
        sectionId: geometry.section.id,
        studentIds: [DEMO.studentHigh],
        subject: "x",
        body: "x",
      }),
    ).rejects.toMatchObject({ code: "FORBIDDEN" });
  });
});

describe("calendar", () => {
  const as = (id: string) => createFakeClient({ getViewerId: () => id });
  const range = { from: "2026-12-07", to: "2027-01-17" };

  it("gives a teacher school events and their own classes' tests, soonest first", async () => {
    const data = generateDataset();
    const mine = new Set(
      data.sections.filter((s) => s.teacherIds.includes(DEMO.teacher)).map((s) => s.id),
    );
    const events = (await as(DEMO.teacher).calendar.events(range)).map((e) =>
      CalendarEvent.parse(e),
    );
    expect(events.some((e) => e.audience.scope === "school")).toBe(true);
    expect(events.some((e) => e.audience.scope === "section")).toBe(true);
    const classIds = events.flatMap((e) =>
      e.audience.scope === "section" ? [e.audience.sectionId] : [],
    );
    expect(classIds.filter((id) => !mine.has(id))).toEqual([]);
    expect(events.map((e) => e.startsAt)).toEqual(events.map((e) => e.startsAt).toSorted());
  });

  it("gives a parent only their children's classes and grade events", async () => {
    const data = generateDataset();
    const kids = [DEMO.studentK5, DEMO.student612, DEMO.studentHigh];
    const theirs = new Set(
      data.sections.filter((s) => kids.some((k) => s.studentIds.includes(k))).map((s) => s.id),
    );
    const events = await as(DEMO.parent).calendar.events(range);
    expect(events.map((e) => e.id)).toContain("event-trip"); // grade 7: Abdur-Rahman
    const classIds = events.flatMap((e) =>
      e.audience.scope === "section" ? [e.audience.sectionId] : [],
    );
    expect(classIds.filter((id) => !theirs.has(id))).toEqual([]);
    const sections = await as(DEMO.parent).calendar.sections();
    expect(new Set(sections.map((s) => s.id))).toEqual(theirs);
    for (const s of sections) expect(s.studentIds.every((id) => kids.includes(id))).toBe(true);
    // A child's own view: grade 2 has no museum trip.
    const maryam = await as(DEMO.parent).calendar.events({ ...range, studentId: DEMO.studentK5 });
    expect(maryam.map((e) => e.id)).not.toContain("event-trip");
  });

  it("shows project due dates to staff only (#31)", async () => {
    const kinds = async (id: string) => (await as(id).calendar.events(range)).map((e) => e.kind);
    expect(await kinds(DEMO.teacher)).toContain("project");
    expect(await kinds(DEMO.parent)).not.toContain("project");
    expect(await kinds(DEMO.student612)).not.toContain("project");
  });

  it("refuses another family's child", async () => {
    await expect(
      as(DEMO.parent).calendar.events({ ...range, studentId: "student-1" }),
    ).rejects.toMatchObject({ code: "FORBIDDEN" });
  });

  it("shows a personal event to its owner only", async () => {
    const client = createFakeClient();
    const created = CalendarEvent.parse(
      await client.calendar.createPersonal({
        title: "  Dentist  ",
        date: "2026-12-10",
        time: "15:30",
      }),
    );
    expect(created).toMatchObject({
      kind: "personal",
      title: "Dentist",
      startsAt: "2026-12-10T15:30:00",
      allDay: false,
    });
    const day = { from: "2026-12-10", to: "2026-12-10" };
    expect((await client.calendar.events(day)).map((e) => e.id)).toContain(created.id);
    const allDay = await client.calendar.createPersonal({ title: "Trip", date: "2026-12-11" });
    expect(allDay.allDay).toBe(true);
  });

  it("rejects a bad range, an empty title and a bad time", async () => {
    const client = createFakeClient();
    await expect(
      client.calendar.events({ from: "2026-12-10", to: "2026-12-09" }),
    ).rejects.toMatchObject({ code: "BAD_REQUEST" });
    await expect(
      client.calendar.events({ from: "2026-12-10", to: "2027-12-10" }),
    ).rejects.toMatchObject({ code: "BAD_REQUEST" });
    await expect(
      client.calendar.createPersonal({ title: "   ", date: "2026-12-10" }),
    ).rejects.toMatchObject({ code: "BAD_REQUEST" });
    await expect(
      client.calendar.createPersonal({ title: "Late", date: "2026-12-10", time: "25:00" }),
    ).rejects.toMatchObject({ code: "BAD_REQUEST" });
  });

  it("resets a person's feed link so the old one stops working", async () => {
    const client = createFakeClient();
    const before = CalendarFeedLink.parse(await client.calendar.feedLink());
    const after = CalendarFeedLink.parse(await client.calendar.resetFeed());
    expect(after.url).not.toBe(before.url);
    expect((await client.calendar.feedLink()).url).toBe(after.url);
  });
});

describe("calendar feeds", () => {
  const as = (id: string) => createFakeClient({ getViewerId: () => id });

  it("gives a parent their children's class dates, named, with no grades", async () => {
    const feed = await as(DEMO.parent).calendar.feed({ scope: "me" });
    expect(feed.ics).toMatch(/^BEGIN:VCALENDAR\r\n/);
    expect(feed.ics).toContain("SUMMARY:Abdur-Rahman: ");
    expect(feed.ics).not.toMatch(/score|grade:|%/i);
  });

  it("keeps student names out of the public feed", async () => {
    const data = generateDataset();
    const feed = await as(DEMO.parent).calendar.feed({ scope: "public" });
    for (const s of data.people.filter((p) => hasRole(p, "student")))
      expect(feed.ics).not.toContain(`${s.givenName} ${s.familyName}`);
  });

  it("lets only people in a class read its feed", async () => {
    const data = generateDataset();
    const notMine = data.sections.find((s) => !s.teacherIds.includes(DEMO.teacher))!;
    await expect(
      as(DEMO.teacher).calendar.feed({ scope: "section", sectionId: notMine.id }),
    ).rejects.toMatchObject({ code: "FORBIDDEN" });
  });
});

describe("projects (#31)", () => {
  const as = (id: string) => createFakeClient({ getViewerId: () => id });
  const order = (projects: Project[], stage: Project["stage"]) =>
    projects.filter((p) => p.stage === stage).map((p) => p.id);
  const expectConsistent = (projects: Project[]) => {
    for (const stage of new Set(projects.map((p) => p.stage))) {
      const positions = projects.filter((p) => p.stage === stage).map((p) => p.position);
      expect(positions).toEqual(positions.map((_, i) => i));
    }
  };

  it("is never visible to parents or students", async () => {
    await expect(as(DEMO.parent).projects.list()).rejects.toThrow(/forbidden/i);
    await expect(as(DEMO.studentHigh).projects.list()).rejects.toThrow(/forbidden/i);
    const { projects, staff } = await as(DEMO.billing).projects.list();
    expect(projects.length).toBeGreaterThan(0);
    for (const p of projects) Project.parse(p);
    for (const s of staff)
      expect(Person.parse(s).roles).toContainEqual(expect.stringMatching(/^(teacher|admin)$/));
    expectConsistent(projects);
  });

  it("lets owners and helpers move a project, and asks for what each stage needs", async () => {
    const teacher = as(DEMO.teacher);
    await expect(
      teacher.projects.move({ id: "project-science-fair", stage: "doing" }),
    ).rejects.toThrow(/next step/);
    const moved = await teacher.projects.move({
      id: "project-science-fair",
      stage: "doing",
      nextStep: "Book the gym",
    });
    expect(moved).toMatchObject({ stage: "doing", nextStep: "Book the gym" });
    // Not hers, and she isn't a helper: only a comment.
    await expect(
      teacher.projects.move({ id: "project-winter-concert", stage: "done" }),
    ).rejects.toThrow(/forbidden/i);
    const commented = await teacher.projects.comment({
      id: "project-winter-concert",
      body: "Happy to help.",
    });
    expect(commented.comments.at(-1)?.authorId).toBe(DEMO.teacher);
  });

  it("drops a project at a position and keeps every stage in order", async () => {
    const principal = as(DEMO.principal);
    const before = (await principal.projects.list()).projects;
    const ideas = order(before, "idea");
    const last = ideas.at(-1)!;
    await principal.projects.move({ id: last, stage: "idea", position: 0 });
    let after = (await principal.projects.list()).projects;
    expect(order(after, "idea")).toEqual([last, ...ideas.slice(0, -1)]);
    expectConsistent(after);

    const done = order(after, "done");
    await principal.projects.move({ id: last, stage: "done", position: 0 });
    after = (await principal.projects.list()).projects;
    expect(order(after, "done")).toEqual([last, ...done]);
    expect(order(after, "idea")).toEqual(ideas.slice(0, -1));
    expectConsistent(after);
  });

  it("adds and edits a project with labels and a due date", async () => {
    const teacher = as(DEMO.teacher);
    const created = await teacher.projects.create({
      title: "Book the bus",
      ownerId: DEMO.teacher,
      dueOn: "2026-12-20",
      labels: ["event"],
    });
    expect(created).toMatchObject({ stage: "idea", labels: ["event"] });
    const { projects } = await teacher.projects.list();
    expect(order(projects, "idea").at(-1)).toBe(created.id);
    const edited = await teacher.projects.update({
      id: created.id,
      title: "Book two buses",
      dueOn: null,
      labels: ["event", "urgent"],
    });
    expect(edited).toMatchObject({ title: "Book two buses", labels: ["event", "urgent"] });
    expect(edited.dueOn).toBeUndefined();
    await expect(teacher.projects.update({ id: created.id, ownerId: DEMO.parent })).rejects.toThrow(
      /owner must be staff/i,
    );
  });

  it("records stage changes and deletions; only the owner or principal deletes", async () => {
    let viewerId: string = DEMO.teacher;
    const client = createFakeClient({ getViewerId: () => viewerId });
    await client.projects.move({
      id: "project-science-fair",
      stage: "doing",
      nextStep: "Book the gym",
    });
    await expect(client.projects.delete({ id: "project-winter-concert" })).rejects.toThrow(
      /owner or the principal/,
    );
    await client.projects.delete({ id: "project-science-fair" });
    const { projects, log } = await client.projects.list();
    expect(projects.some((p) => p.id === "project-science-fair")).toBe(false);
    expectConsistent(projects);
    expect(log.map((e) => e.action)).toEqual(["project.deleted", "project.moved"]);
    expect(log[1]).toMatchObject({ actorId: DEMO.teacher, from: "idea", to: "doing" });

    viewerId = DEMO.principal;
    await client.projects.delete({ id: "project-winter-concert" });
  });
});
