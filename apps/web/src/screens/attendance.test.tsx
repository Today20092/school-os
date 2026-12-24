// @vitest-environment happy-dom-server
import { PersonId, SectionId, type AttendanceStatus } from "@school-os/contract";
import { act } from "react";
import { expect, it, onTestFinished } from "vitest";
import { z } from "zod";
import {
  click,
  DEMO,
  describeServer,
  fakeSchool,
  findButton,
  findField,
  findGroup as findNamed,
  findText,
  queryText,
  renderApp,
  type,
  waitFor,
} from "../testing/app.tsx";

/** A student's row of marks: its name is the student's, then the mark they have. */
const findGroup = (name: string) => findNamed(new RegExp(`^${name}(?: |$)`));
/** One mark's button. Its name also says whose it is. */
const findMark = (mark: string, row: Element) => findButton(new RegExp(`^${mark}, `), row);
/** The mark a row tells a screen reader, and the one it shows as pressed: none for present. */
const shownIn = (row: Element) => {
  const said = row.closest("li")?.querySelector('[id^="mark-"]')?.textContent;
  const pressed = row.querySelector('[aria-pressed="true"]')?.textContent;
  expect(pressed ?? "Present").toBe(said || "Present");
  return said || "none";
};

/** The register once the server has this mark; an earlier test's "saved" message can still show. */
async function savedOnce<
  Register extends { entries: { student: { id: PersonId }; status: AttendanceStatus | null }[] },
>(read: () => Promise<Register>, studentId: PersonId, status: AttendanceStatus) {
  for (let tries = 0; tries < 100; tries++) {
    const register = await read();
    if (register.entries.find((e) => e.student.id === studentId)?.status === status)
      return register;
    await act(() => new Promise((done) => setTimeout(done, 20)));
  }
  throw new Error(`The ${status} mark was never saved.`);
}

describeServer("taking attendance", () => {
  it("marks absent, late and excused, counts them on the save button, and saves", async () => {
    const school = fakeSchool(DEMO.teacher);
    // The fake school has taken the first classes' registers already; the last one waits.
    const section = (await school.client.core.sections({})).at(-1);
    const register = await school.client.attendance.sectionToday({ sectionId: section!.id });
    const [a, b, c] = register.entries.map((e) => `${e.student.givenName} ${e.student.familyName}`);
    await renderApp(`/classes/${section!.id}/attendance`, school);

    await findButton("Save: everyone present");
    await findText("Not taken yet");
    for (const { student } of register.entries) {
      const row = await findGroup(`${student.givenName} ${student.familyName}`);
      expect(shownIn(row)).toBe("Present");
      expect([...row.querySelectorAll("button")].map((x) => x.getAttribute("aria-label"))).toEqual(
        ["Absent", "Late", "Excused"].map(
          (mark) => `${mark}, ${student.givenName} ${student.familyName}`,
        ),
      );
    }
    for (const [name, mark] of [
      [a!, "Absent"],
      [b!, "Late"],
      [c!, "Excused"],
    ] as const)
      await click(await findMark(mark, await findGroup(name)));
    expect((await findMark("Absent", await findGroup(a!))).getAttribute("aria-pressed")).toBe(
      "true",
    );
    // Another mark replaces the first one, and pressing it again makes the student present.
    const last = await findGroup(c!);
    await click(await findMark("Late", last));
    expect(shownIn(last)).toBe("Late");
    await click(await findMark("Late", last));
    expect(shownIn(last)).toBe("Present");
    await click(await findButton("Save: 2 not present"));

    await findText("Attendance saved");
    const saved = await school.client.attendance.sectionToday({ sectionId: section!.id });
    expect(saved.taken).toBe(true);
    expect(saved.entries.slice(0, 3).map((e) => e.status)).toEqual(["absent", "tardy", "present"]);
    await findText("Already taken today");
  });

  it("says a child left out by their own parent isn't marked yet", async () => {
    const school = fakeSchool("staff-homeroom-4");
    const sectionId = SectionId.parse("section-21");
    const { date, entries } = await school.client.attendance.sectionToday({ sectionId });
    const child = entries.find((e) => e.ownChild)!.student;
    await school.client.attendance.take({
      sectionId,
      date,
      entries: entries
        .filter((e) => !e.ownChild)
        .map((e) => ({ studentId: e.student.id, status: "present" })),
    });
    school.viewAs(DEMO.office);
    await renderApp(`/classes/${sectionId}/attendance`, school);
    const row = (await findGroup(`${child.givenName} ${child.familyName}`)).closest("li")!;
    expect(row.textContent).toContain("Not marked yet");
    // It stays until the mark is saved, also after tapping one mark and back (issue 815).
    await click(await findMark("Absent", row));
    await click(await findMark("Absent", row));
    expect(row.textContent).toContain("Not marked yet");
    await click(await findButton("Save: everyone present"));
    await waitFor(() => !queryText("Not marked yet"), "the child to be marked");
  });
});

describeServer("a school's own marks", () => {
  /** The school uses only these marks from now on. */
  async function setCodes(codes: AttendanceStatus[]) {
    const db = await import("../../../server/src/db/index.ts");
    const [{ url } = { url: "" }] = await db.controlDb
      .select({ url: db.controlSchema.school.databaseUrl })
      .from(db.controlSchema.school);
    await db.schoolDb(url).update(db.schoolSchema.school).set({ attendanceCodes: codes });
  }

  it("offers them in the school's order, and shows a saved one the school stopped using", async () => {
    const school = fakeSchool(DEMO.teacher);
    const sectionId = (await school.client.core.sections({})).at(-1)!.id;
    const read = () => school.client.attendance.sectionToday({ sectionId });
    const { date, entries } = await read();
    const [first, second] = [entries[0]!.student, entries[1]!.student];
    await school.client.attendance.take({
      sectionId,
      date,
      entries: [
        { studentId: first.id, status: "excused" },
        { studentId: second.id, status: "present" },
      ],
    });
    const marksOf = (row: Element) => [...row.querySelectorAll("button")].map((b) => b.textContent);
    try {
      await setCodes(["tardy", "present", "absent"]);
      await renderApp(`/classes/${sectionId}/attendance`, school);
      const row = await findGroup(`${first.givenName} ${first.familyName}`);
      expect(marksOf(row)).toEqual(["Late", "Absent", "Excused"]);
      expect(shownIn(row)).toBe("Excused");
      const other = await findGroup(`${second.givenName} ${second.familyName}`);
      expect(marksOf(other)).toEqual(["Late", "Absent"]);
      expect(shownIn(other)).toBe("Present");
      // Pressing the old mark again makes the student present, as with any mark.
      await click(await findMark("Excused", row));
      expect(shownIn(row)).toBe("Present");
      await click(await findButton(/^Save: /));
      await savedOnce(read, first.id, "present");
      expect(marksOf(row)).toEqual(["Late", "Absent"]);
    } finally {
      await setCodes(["present", "absent", "tardy", "excused"]);
    }
  });
});

describeServer("a register two people have open", () => {
  type Entries = { studentId: PersonId; status: AttendanceStatus }[];

  /** A class of this teacher's: by default their last, else their first with nobody marked. */
  async function classRegister(teacher: string = DEMO.teacher, unmarked = false) {
    const school = fakeSchool(teacher);
    school.queue.setOwner(teacher);
    const { attendance, core } = school.client;
    const taught = (await core.sections({})).filter((s) => s.teacherIds.some((x) => x === teacher));
    let sectionId = taught.at(-1)!.id;
    if (unmarked)
      for (const s of taught) {
        const { entries } = await attendance.sectionToday({ sectionId: s.id });
        if (entries.length > 2 && entries.every((e) => !e.status && !e.ownChild)) sectionId = s.id;
      }
    return {
      school,
      path: `/classes/${sectionId}/attendance`,
      read: () => attendance.sectionToday({ sectionId }),
      take: (date: string, entries: Entries) => attendance.take({ sectionId, date, entries }),
    };
  }

  /** A group's register, as the teacher who runs it, or as the office when only a parent does (issue 815). */
  async function groupRegister(as: "runner" | "office") {
    const school = fakeSchool("staff-homeroom-4");
    const { attendance, core, groups } = school.client;
    const { person, students } = await core.me();
    const studentIds = students.slice(0, 3).map((s) => s.id);
    school.viewAs(DEMO.principal);
    await groups.allowAttendance({ allowed: true });
    const { id: groupId } = await groups.save({
      name: `Robotics ${as}`,
      kindId: (await groups.list()).kinds[0]!.id,
      ownerId: as === "runner" ? PersonId.parse(DEMO.teacher) : person.id,
      staffIds: [],
      studentIds,
      schedule: null,
    });
    await groups.setAttendance({ id: groupId, on: true });
    school.viewAs(as === "runner" ? DEMO.teacher : DEMO.office);
    return {
      school,
      path: `/groups/${groupId}/attendance`,
      read: () => attendance.groupToday({ groupId }),
      take: (date: string, entries: Entries) => attendance.takeGroup({ groupId, date, entries }),
    };
  }

  const nameOf = (e: { student: { givenName: string; familyName: string } }) =>
    `${e.student.givenName} ${e.student.familyName}`;

  it.each([
    ["a class", () => classRegister()],
    ["a group, by who runs it", () => groupRegister("runner")],
    ["a group, by the office", () => groupRegister("office")],
  ])("saves only the marks changed here, in %s", async (_, open) => {
    const { school, path, read, take } = await open();
    const { date, entries } = await read();
    await take(
      date,
      entries.map((e) => ({ studentId: e.student.id, status: "present" })),
    );
    await renderApp(path, school);
    const [first, second] = [entries[0]!, entries[1]!];
    await findGroup(nameOf(second));
    // Someone else marks the first student absent; this screen still shows present.
    await take(date, [{ studentId: first.student.id, status: "absent" }]);
    await click(await findMark("Late", await findGroup(nameOf(second))));
    await click(await findButton("Save: 1 not present"));
    const saved = await savedOnce(read, second.student.id, "tardy");
    expect(saved.entries.find((e) => e.student.id === first.student.id)?.status).toBe("absent");
  });

  it.each([
    ["a class", () => classRegister("staff-homeroom-3", true)],
    ["a group, by who runs it", () => groupRegister("runner")],
    ["a group, by the office", () => groupRegister("office")],
  ])("keeps a mark made elsewhere for a student not touched here, in %s", async (_, open) => {
    const { school, path, read, take } = await open();
    const { date, entries } = await read();
    expect(entries.every((e) => e.status === null)).toBe(true);
    const [first, second, third] = [entries[0]!, entries[1]!, entries[2]!];
    await renderApp(path, school);
    await findGroup(nameOf(second));
    await take(date, [{ studentId: first.student.id, status: "absent" }]);
    await click(await findMark("Late", await findGroup(nameOf(second))));
    await click(await findButton("Save: 1 not present"));
    const saved = await savedOnce(read, second.student.id, "tardy");
    const statusOf = (id: PersonId) => saved.entries.find((e) => e.student.id === id)?.status;
    expect([statusOf(first.student.id), statusOf(third.student.id)]).toEqual(["absent", "present"]);
    // The screen shows what the server kept.
    const absent = await findMark("Absent", await findGroup(nameOf(first)));
    await waitFor(() => absent.getAttribute("aria-pressed") === "true", "the kept mark to show");
    await findButton("Save: 2 not present");
  });

  it.each([
    [
      "a class",
      async () => {
        const register = await classRegister("staff-homeroom-2");
        register.school.viewAs(DEMO.office);
        return register;
      },
    ],
    ["a group", () => groupRegister("office")],
  ])("shows the office a mark changed meanwhile before it replaces it, in %s", async (_, open) => {
    const { school, path, read, take } = await open();
    const { date, entries } = await read();
    const first = entries[0]!;
    const mark = (status: AttendanceStatus) =>
      take(date, [{ studentId: first.student.id, status }]);
    await take(
      date,
      entries.map((e) => ({ studentId: e.student.id, status: "present" })),
    );
    await renderApp(path, school);
    const row = await findGroup(nameOf(first));
    await mark("tardy");
    await click(await findMark("Excused", row));
    expect(queryText("Already saved as")).toBe(false);
    await click(await findButton("Save: 1 not present"));
    await findText("Someone else changed a mark, so yours isn't saved yet.");
    await findText("Already saved as Late. Your mark replaces it when you save.");
    expect((await read()).entries[0]?.status).toBe("tardy");
    expect(shownIn(await findGroup(nameOf(first)))).toBe("Excused");
    await click(await findButton("Save: 1 not present"));
    await savedOnce(read, first.student.id, "excused");
    await waitFor(() => !queryText("Already saved as"), "the note to go");
  });

  const Left = z.object({
    entries: z.array(z.object({ studentId: z.string(), status: z.string() })),
  });
  /** The office's register open and, by default, everyone present; `elsewhere` marks from another device. */
  async function officeOffline(taken = true) {
    const { school, path, read, take } = await groupRegister("office");
    school.queue.setOwner(DEMO.office);
    const { date, entries } = await read();
    const all = entries.map((e) => ({ studentId: e.student.id, status: "present" as const }));
    if (taken) await take(date, all);
    await renderApp(path, school);
    await findGroup(nameOf(entries[0]!));
    const other = fakeSchool(DEMO.office).client;
    const groupId = path.split("/")[2]!;
    const ids = entries.map((e) => e.student.id);
    let waiting = 0;
    return {
      school,
      ids,
      press: async (student: number, mark: string) =>
        click(await findMark(mark, await findGroup(nameOf(entries[student]!)))),
      /** Saves while nothing gets an answer. */
      save: async () => {
        await click(await findButton(/^Save: /));
        waiting += 1;
        await waitFor(() => school.queue.pending().length === waiting, "the save to wait");
      },
      elsewhere: (student: number, status: AttendanceStatus) =>
        other.attendance.takeGroup({
          groupId,
          date,
          entries: [{ studentId: ids[student]!, status }],
        }),
      reconnect: async () => {
        school.network.offline = false;
        school.network.lost = undefined;
        await act(() => school.queue.flush());
        expect(school.queue.pending()).toEqual([]);
        return (await read()).entries.map((e) => e.status);
      },
      /** The marks the person is told weren't saved. */
      told: () =>
        school.queue
          .refused()
          .map((r) => [
            r.kind,
            Left.parse(r.change.input).entries.map((e) => [e.studentId, e.status]),
          ]),
    };
  }

  it("keeps a teacher's mark made after the office saved everyone present offline, and says so", async () => {
    const { school, ids, press, save, elsewhere, reconnect, told } = await officeOffline(false);
    school.network.offline = true;
    await save();
    await press(0, "Absent");
    await save();
    await elsewhere(0, "tardy");
    expect(await reconnect()).toEqual(["tardy", "present", "present"]);
    expect(told()).toEqual([["recordChanged", [[ids[0], "absent"]]]]);
  });

  it.each([
    ["back to present", ["Absent"], "present"],
    ["to late, then excused", ["Late", "Excused"], "excused"],
  ])(
    "takes the office's own correction %s after a saved mark whose answer was lost",
    async (_, presses, last) => {
      const { school, press, save, reconnect, told } = await officeOffline();
      school.network.lost = "attendance/takeGroup";
      await press(0, "Absent");
      await save();
      school.network.offline = true;
      for (const mark of presses) {
        await press(0, mark);
        await save();
      }
      expect(await reconnect()).toEqual([last, "present", "present"]);
      expect(told()).toEqual([]);
    },
  );

  it("saves the rest of the office's late save when one of its marks changed meanwhile", async () => {
    const { school, ids, press, save, elsewhere, reconnect, told } = await officeOffline();
    school.network.offline = true;
    await press(0, "Absent");
    await press(1, "Excused");
    await press(2, "Late");
    await save();
    await elsewhere(0, "tardy");
    expect(await reconnect()).toEqual(["tardy", "excused", "tardy"]);
    expect(told()).toEqual([["recordChanged", [[ids[0], "absent"]]]]);
    // Marked again from here, there is nothing left to tell.
    await press(0, "Absent");
    await click(await findButton(/^Save: /));
    await waitFor(() => told().length === 0, "the notice to go");
  });

  it("still tells the office which mark stayed when the first answer was lost", async () => {
    const { school, ids, press, save, elsewhere, reconnect, told } = await officeOffline();
    await elsewhere(0, "tardy");
    school.network.lost = "attendance/takeGroup";
    await press(0, "Absent");
    await press(1, "Absent");
    await save();
    school.network.offline = true;
    await press(1, "Late");
    await save();
    expect(await reconnect()).toEqual(["tardy", "tardy", "present"]);
    expect(told()).toEqual([["recordChanged", [[ids[0], "absent"]]]]);
  });

  it("leaves a mark corrected after the office's save arrived, though its answer was lost", async () => {
    const { school, ids, press, save, elsewhere, reconnect, told } = await officeOffline();
    school.network.lost = "attendance/takeGroup";
    await press(0, "Absent");
    await press(1, "Absent");
    await save();
    await elsewhere(0, "present");
    school.network.offline = true;
    await press(1, "Late");
    await save();
    expect(await reconnect()).toEqual(["present", "tardy", "present"]);
    expect(told()).toEqual([["recordChanged", [[ids[0], "absent"]]]]);
  });

  it("tells a class's teacher when the office set the day, so their mark counts for the class only", async () => {
    const { school, path, read, take } = await classRegister("staff-homeroom-2");
    const { date, entries } = await read();
    const { student } = entries[1]!;
    const { attendance } = fakeSchool(DEMO.office).client;
    const { records } = await attendance.forStudent({ studentId: student.id });
    const was = records.find((r) => r.date === date)?.status ?? null;
    const day = { studentId: student.id, date, sectionId: null, reason: "Letter on file" };
    await attendance.correct({ ...day, status: "excused", was });
    await renderApp(path, school);
    await findText("The office set Excused for the whole day.");
    await take(date, [{ studentId: student.id, status: "present" }]);
    const after = await attendance.forStudent({ studentId: student.id });
    expect(after.records.find((r) => r.date === date)?.status).toBe("excused");
  });

  it("keeps newer marks when a save that waited offline arrives, unless its mark was chosen", async () => {
    const { school, path, read } = await groupRegister("runner");
    school.queue.setOwner(DEMO.teacher);
    const { entries } = await read();
    const [first, second, third] = [entries[0]!, entries[1]!, entries[2]!];
    await renderApp(path, school);
    await click(await findMark("Late", await findGroup(nameOf(second))));
    school.network.offline = true;
    await click(await findButton("Save: 1 not present"));
    await waitFor(() => school.queue.pending().length === 1, "the save to wait");
    // Tapped there and back, "present" is a choice, though it is what the waiting save shows.
    await click(await findMark("Absent", await findGroup(nameOf(third))));
    await click(await findMark("Absent", await findGroup(nameOf(third))));
    await findText("Changes are waiting to be sent");
    await click(await findButton("Save: 1 not present"));
    await waitFor(() => school.queue.pending().length === 2, "both saves to wait");

    // Another device, with nothing waiting on it.
    const groupId = path.split("/")[2]!;
    const { attendance } = fakeSchool(DEMO.teacher).client;
    const { date } = await attendance.groupToday({ groupId });
    await attendance.takeGroup({
      groupId,
      date,
      entries: [first, second, third].map((e) => ({ studentId: e.student.id, status: "absent" })),
    });
    school.network.offline = false;
    await act(() => school.queue.flush());
    expect((await read()).entries.map((e) => e.status)).toEqual(["absent", "tardy", "present"]);
    const absent = await findMark("Absent", await findGroup(nameOf(first)));
    await waitFor(() => absent.getAttribute("aria-pressed") === "true", "the kept mark to show");
  });

  it.each(["never arrived", "arrived, and only its answer was lost"])(
    "tells families about an absence once and not one corrected while waiting, when the first save %s",
    async (first) => {
      const lost = first !== "never arrived";
      // Notices are saved, as on a real server, and delivered to nobody.
      const { createNotifications } = await import("../../../server/src/notifications.ts");
      (await import("../../../server/src/app.ts")).setNotifications(
        createNotifications({
          schoolFor: () => Promise.reject(new Error("not delivering in this test")),
          enqueue: async () => {},
          email: async () => {},
          signInLink: async () => "",
        }),
      );
      // A class each, so neither run sees the other's marks.
      const teacher = lost ? "staff-homeroom-3" : "staff-homeroom-1";
      const { school, path, read } = await classRegister(teacher, true);
      const { date, entries } = await read();
      const [wrong, away, other] = [entries[0]!, entries[1]!, entries[2]!];
      const families = new Map(
        (await school.client.messaging.recipients()).flatMap((c) =>
          c.students.map((s) => [s.student.id, s.guardians[0]!.id]),
        ),
      );
      const noticesOf = async (id: PersonId) => {
        const { givenName } = entries.find((e) => e.student.id === id)!.student;
        const inbox = await fakeSchool(families.get(id)).client.core.inbox();
        return inbox.filter((n) => n.title === `${givenName} was marked absent on ${date}`).length;
      };
      await renderApp(path, school);
      await click(await findMark("Absent", await findGroup(nameOf(wrong))));
      await click(await findMark("Absent", await findGroup(nameOf(away))));
      if (lost) school.network.lost = "attendance/take";
      else school.network.offline = true;
      await click(await findButton("Save: 2 not present"));
      await waitFor(() => school.queue.pending().length === 1, "the save to wait");
      await findText("Saved on this device");
      school.network.lost = undefined;
      school.network.offline = true;
      await click(await findMark("Absent", await findGroup(nameOf(wrong))));
      await click(await findButton("Save: 1 not present"));
      await waitFor(() => school.queue.pending().length === 2, "the correction to wait");
      // Another device's mark since then: a resend of what already arrived must not undo it.
      if (lost)
        await fakeSchool(teacher).client.attendance.take({
          sectionId: SectionId.parse(path.split("/")[2]),
          date,
          entries: [{ studentId: away.student.id, status: "excused" }],
        });
      school.network.offline = false;
      await act(() => school.queue.flush());
      expect([school.queue.pending(), school.queue.refused()]).toEqual([[], []]);
      const statusOf = async (id: PersonId) =>
        (await read()).entries.find((e) => e.student.id === id)?.status;
      expect(await statusOf(wrong.student.id)).toBe("present");
      expect(await statusOf(away.student.id)).toBe(lost ? "excused" : "absent");
      expect(await statusOf(other.student.id)).toBe("present");
      expect(await noticesOf(away.student.id)).toBe(1);
      expect(await noticesOf(wrong.student.id)).toBe(lost ? 1 : 0);
    },
  );

  it("doesn't take a default for saved while the register can't be reloaded", async () => {
    const { school, path, read, take } = await groupRegister("runner");
    const { date, entries } = await read();
    const [first, second, third] = [entries[0]!, entries[1]!, entries[2]!];
    await renderApp(path, school);
    await findGroup(nameOf(first));
    await take(date, [{ studentId: first.student.id, status: "absent" }]);
    school.network.refuse = "attendance/groupToday";
    await click(await findMark("Late", await findGroup(nameOf(second))));
    await click(await findButton("Save: 1 not present"));
    // The server kept Absent and the screen can't know, so it says so and offers a reload.
    const retry = await findButton("Try again");
    const row = await findGroup(nameOf(first));
    const pressed = () => [...row.querySelectorAll('[aria-pressed="true"]')].length;
    expect(pressed()).toBe(0);
    const why = document.getElementById(row.getAttribute("aria-describedby") ?? "");
    expect(why?.textContent).toContain("Couldn't check the saved mark");
    await findText("Some marks couldn't be checked");
    expect(queryText("Attendance saved")).toBe(false);
    await click(await findMark("Excused", await findGroup(nameOf(third))));
    await click(await findMark("Present", row));
    expect(pressed()).toBe(1);
    // Marks not saved yet outlive the reload, which shows what the server has.
    school.network.refuse = undefined;
    await click(retry);
    await waitFor(() => !queryText("Try again"), "the register to reload");
    const excused = await findMark("Excused", await findGroup(nameOf(third)));
    expect(excused.getAttribute("aria-pressed")).toBe("true");
    school.network.refuse = "attendance/groupToday";
    await click(await findButton("Save: 2 not present"));
    await findButton("Try again");
    school.network.refuse = undefined;
    expect((await read()).entries.map((e) => e.status)).toEqual(["present", "tardy", "excused"]);
  });

  /** The first student is Absent on the server; the screen saved a default for all, and can't reload. */
  async function cannotReload() {
    // Another register of the same students.
    const other = (await groupRegister("runner")).path;
    const { school, path, read, take } = await groupRegister("runner");
    school.queue.setOwner(DEMO.teacher);
    const { date, entries } = await read();
    const names = entries.map(nameOf);
    const { router } = await renderApp(path, school);
    await findGroup(names[0]!);
    await take(date, [{ studentId: entries[0]!.student.id, status: "absent" }]);
    school.network.refuse = "attendance/groupToday";
    await click(await findButton("Save: everyone present"));
    await findButton("Try again");
    /** The mark each row shows; none for a row nobody could check. */
    const shown = async () => {
      const rows = await Promise.all(names.map((n) => findGroup(n)));
      return rows.map(shownIn);
    };
    expect(await shown()).toEqual(["none", "none", "none"]);
    return { school, router, path, other, names, shown };
  }

  it("keeps marks nobody could check blank while a second save sends, waits and arrives", async () => {
    const { school, router, path, other, names, shown } = await cannotReload();
    let answer = () => {};
    school.network.held = new Promise((resolve) => (answer = resolve));
    await click(await findMark("Late", await findGroup(names[1]!)));
    await click(await findButton("Save chosen marks"));
    expect(await shown()).toEqual(["none", "Late", "none"]);
    await findButton("Try again");
    school.network.offline = true;
    school.network.held = undefined;
    answer();
    await findText("Saved on this device");
    expect(await shown()).toEqual(["none", "Late", "none"]);
    await findButton("Try again");

    // To another register of these students, which has none of this, and back.
    Object.assign(school.network, { offline: false, refuse: undefined });
    await act(() => router.navigate({ to: other }));
    await findButton("Save: everyone present");
    expect(await shown()).toEqual(["Present", "Present", "Present"]);
    expect(queryText("Try again")).toBe(false);
    Object.assign(school.network, { offline: true, refuse: "attendance/groupToday" });
    await act(() => router.navigate({ to: path }));
    expect(await shown()).toEqual(["none", "Late", "none"]);
    await findButton("Try again");

    // Sent, but still no reload: the queue has let go of Late, so nothing here vouches for it.
    school.network.offline = false;
    await act(() => school.queue.flush());
    expect(school.queue.pending()).toEqual([]);
    expect(await shown()).toEqual(["none", "none", "none"]);

    school.network.refuse = undefined;
    await click(await findButton("Try again"));
    await waitFor(() => !queryText("Try again"), "the register to reload");
    expect(await shown()).toEqual(["Absent", "Late", "Present"]);
  });

  it("keeps marks nobody could check blank when a second save is refused", async () => {
    const { school, names, shown } = await cannotReload();
    await click(await findMark("Late", await findGroup(names[1]!)));
    school.network.refuse = "attendance/takeGroup";
    await click(await findButton("Save chosen marks"));
    await findText("Attendance wasn't saved");
    // Late is the teacher's own unsaved choice again.
    expect(await shown()).toEqual(["none", "Late", "none"]);
    await click(await findButton("Try again"));
    await waitFor(() => !queryText("Try again"), "the register to reload");
    expect(await shown()).toEqual(["Absent", "Late", "Present"]);
  });

  /** A mark waits on this device, then another tab takes it out: sent there, or refused. */
  async function otherTab(outcome: "sent" | "refused") {
    const { QUEUE_KEY } = await import("../lib/offline-queue.ts");
    const { school, path, read, take } = await groupRegister("runner");
    school.queue.setOwner(DEMO.teacher);
    const { date, entries } = await read();
    const names = entries.map(nameOf);
    const { router } = await renderApp(path, school);
    await click(await findMark("Excused", await findGroup(names[0]!)));
    school.network.offline = true;
    await click(await findButton("Save: 1 not present"));
    await findText("Saved on this device");
    school.network.offline = false;
    if (outcome === "sent")
      await take(date, [
        { studentId: entries[0]!.student.id, status: "excused" },
        ...entries.slice(1).map((e) => ({ studentId: e.student.id, status: "present" as const })),
      ]);
    const takeOut = () =>
      act(async () => {
        const oldValue = localStorage.getItem(QUEUE_KEY);
        localStorage.removeItem(QUEUE_KEY);
        school.queue.storageChanged({ key: QUEUE_KEY, oldValue, newValue: null });
      });
    const row = () => findGroup(names[0]!);
    const mark = async () => shownIn(await row());
    return { school, router, path, read, takeOut, mark, row };
  }

  it("reloads a register whose waiting save another tab sent, with no blanks meanwhile", async () => {
    const { school, takeOut, mark } = await otherTab("sent");
    let answer = () => {};
    school.network.held = new Promise((resolve) => (answer = resolve));
    await takeOut();
    expect(await mark()).toBe("Excused");
    expect(queryText("Try again")).toBe(false);
    school.network.held = undefined;
    answer();
    await findButton("Save: 1 not present");
    expect(await mark()).toBe("Excused");
    expect(queryText("Try again")).toBe(false);
  });

  it("shows no mark for a save another tab took out while the register can't reload", async () => {
    const { school, takeOut, mark } = await otherTab("refused");
    school.network.refuse = "attendance/groupToday";
    await takeOut();
    const retry = await findButton("Try again");
    expect(await mark()).toBe("none");
    // The other tab's save was refused, so the school has no mark: Present is only the default.
    school.network.refuse = undefined;
    await click(retry);
    await waitFor(() => !queryText("Try again"), "the register to reload");
    expect(await mark()).toBe("Present");
    await findButton("Save: everyone present");
  });

  it("reloads a register that was closed when another tab's save was refused", async () => {
    const { router, path, takeOut, mark } = await otherTab("refused");
    await act(() => router.navigate({ to: "/groups" }));
    await waitFor(() => !queryText("Save: 1 not present"), "the register to close");
    await takeOut();
    await act(() => router.navigate({ to: path }));
    await findButton("Save: everyone present");
    expect(await mark()).toBe("Present");
    expect(queryText("Try again")).toBe(false);
  });

  it("starts the next day's register afresh after a day nobody could check", async () => {
    const { school, shown } = await cannotReload();
    const { setNow } = await import("../../../server/src/clock.ts");
    const { FAKE_SCHOOL_NOW } = await import("../../../server/src/test-databases.ts");
    setNow(new Date(new Date(FAKE_SCHOOL_NOW).getTime() + 24 * 60 * 60 * 1000));
    try {
      school.network.refuse = undefined;
      await click(await findButton("Try again"));
      await findText("December 10");
      expect(await shown()).toEqual(["Present", "Present", "Present"]);
      await findButton("Save: everyone present");
      expect(queryText("Try again")).toBe(false);
    } finally {
      setNow(FAKE_SCHOOL_NOW);
    }
  });

  it("shows what was sent, not blanks, while the first reload is on its way", async () => {
    const { school, path, read } = await groupRegister("runner");
    const { entries } = await read();
    await renderApp(path, school);
    const row = await findGroup(nameOf(entries[0]!));
    const blanks: boolean[] = [];
    const seen = new MutationObserver(() =>
      blanks.push(shownIn(row) === "none" || queryText("Try again")),
    );
    seen.observe(document.body, { subtree: true, childList: true, attributes: true });
    await click(await findButton("Save: everyone present"));
    await findText("Attendance saved");
    seen.disconnect();
    expect(blanks.length).toBeGreaterThan(0);
    expect(blanks).not.toContain(true);
  });

  it("saves a present chosen after a default the server skipped, with no reload in between", async () => {
    const { school, path, read, take } = await groupRegister("runner");
    const { date, entries } = await read();
    const first = entries[0]!;
    await renderApp(path, school);
    await findGroup(nameOf(first));
    await take(date, [{ studentId: first.student.id, status: "absent" }]);
    school.network.refuse = "attendance/groupToday";
    await click(await findButton("Save: everyone present"));
    await findButton("Try again");
    await click(await findMark("Present", await findGroup(nameOf(first))));
    await click(await findButton("Save chosen marks"));
    school.network.refuse = undefined;
    const saved = await savedOnce(read, first.student.id, "present");
    expect(saved.taken).toBe(true);
  });

  it("sends a save waiting offline, and then the one made after it", async () => {
    const { school, path, read } = await groupRegister("runner");
    school.queue.setOwner(DEMO.teacher);
    const { entries } = await read();
    const [first, second] = [entries[0]!, entries[1]!];
    await renderApp(path, school);
    await click(await findMark("Absent", await findGroup(nameOf(first))));
    school.network.offline = true;
    await click(await findButton("Save: 1 not present"));
    await waitFor(() => school.queue.pending().length === 1, "the first save to wait");
    await click(await findMark("Late", await findGroup(nameOf(second))));
    await click(await findButton("Save: 2 not present"));
    await waitFor(() => school.queue.pending().length === 2, "both saves to wait");
    school.network.offline = false;
    await act(() => school.queue.flush());
    const saved = await read();
    expect(saved.entries.map((e) => e.status)).toEqual(["absent", "tardy", "present"]);
  });
});

describeServer("absences the office and parents see", () => {
  async function unexplainedAbsence() {
    const school = fakeSchool(DEMO.office);
    const { absences } = await school.client.attendance.absencesToday({});
    const absence = absences.find((a) => !a.record.reason && a.record.status === "absent");
    if (!absence) throw new Error("The fake school has no unexplained absence today.");
    return { school, ...absence };
  }

  it("shows a parent today's unexplained absence first", async () => {
    const { school, student, guardians } = await unexplainedAbsence();
    school.viewAs(guardians[0]!.id);
    await renderApp(`/?student=${student.id}`, school);
    const alert = await findText(`${student.givenName} was marked absent today`);
    expect(alert.closest("section")?.textContent).toContain("Needs your attention");
    expect(alert.closest("li")?.textContent).toContain("Tell the office why");
  });

  it("keeps what a parent wrote when it can't be sent, and says sent only once the office has it", async () => {
    const { school, student, guardians } = await unexplainedAbsence();
    const parent = guardians[0]!;
    school.viewAs(parent.id);
    await renderApp(`/?student=${student.id}`, school);
    await click(await findButton(`Give a reason: ${student.givenName}`));
    const box = await findField("Or write another reason");
    const form = box.closest("form")!;
    expect(form.textContent).toContain("This goes to the school office");
    await type(box, "  ");
    await act(async () => form.requestSubmit());
    await type(box, "Dentist");
    school.network.offline = true;
    await act(async () => form.requestSubmit());
    await findText("We couldn't confirm that the office has it");
    expect(queryText("Sent to the office:")).toBeFalsy();
    // A ready-made reason that fails lands in the box, so it can be sent again.
    await click(await findButton("Appointment"));
    await waitFor(() => box.value === "Appointment", "the reason to stay");
    await findText("We couldn't confirm that the office has it");
    school.network.offline = false;
    await act(async () => form.requestSubmit());
    await findText("Sent to the office:");
    const { mine } = await school.client.attendance.myAbsence({ studentId: student.id });
    expect(mine).toBe("Appointment");
  });

  it("opens the office's message about the absence from the same row, not from a second one", async () => {
    const school = fakeSchool(DEMO.parent);
    await renderApp("/?student=student-demo-k5", school);
    const link = await findText("Read the office's message");
    expect(link.closest("li")?.textContent).toContain("was marked absent today");
    expect(queryText("New message: Maryam absent today")).toBeFalsy();
  });

  /** Marks the child in their first class of the day, as its teacher would. */
  async function markInClass(studentId: PersonId, status: AttendanceStatus) {
    const { client } = fakeSchool(DEMO.principal);
    const [section] = await client.core.sections({ studentId });
    const { today: date } = await client.core.me();
    await client.attendance.take({
      sectionId: section!.id,
      date,
      entries: [{ studentId, status }],
    });
  }

  it("starts a new day closed and empty, whether yesterday's reason was only typed or sent", async () => {
    const { setNow } = await import("../../../server/src/clock.ts");
    onTestFinished(() => setNow("2026-12-09T15:00:00Z"));
    const { school, student, guardians } = await unexplainedAbsence();
    school.viewAs(guardians[0]!.id);
    await renderApp(`/?student=${student.id}`, school);
    const opener = new RegExp(`^(Give a reason|Change): ${student.givenName}$`);
    for (const [day, words, send] of [
      ["2026-12-10", "Typed and left", false],
      ["2026-12-11", "Sent the day before", true],
    ] as const) {
      await click(await findButton(opener));
      const box = await findField("Or write another reason");
      await type(box, words);
      if (send) {
        await act(async () => box.closest("form")!.requestSubmit());
        await findText(`Sent to the office: ${words}`);
      }
      setNow(`${day}T15:00:00Z`);
      await markInClass(student.id, "absent");
      await act(async () => {
        await school.sent.refresh();
      });
      const give = await findButton(`Give a reason: ${student.givenName}`);
      await waitFor(() => give.getAttribute("aria-expanded") === "false", "the form to be closed");
      await click(give);
      expect((await findField("Or write another reason")).value).toBe("");
      await click(await findButton(`Close: ${student.givenName}`));
    }
  });

  it("asks staff about their own child on their Home, only while the child is away", async () => {
    const child = PersonId.parse("student-1"); // Layla, whose father teaches 4th grade
    const asked = async (viewer: string) => {
      const school = fakeSchool(viewer);
      await renderApp("/", school);
      await findText("Announcements");
      await waitFor(() => !document.querySelector("[data-slot=skeleton]"), "Home to load");
      return school;
    };
    await asked("staff-homeroom-4");
    expect(queryText("Your family today")).toBe(false);

    await markInClass(child, "absent");
    onTestFinished(() => markInClass(child, "present"));
    const school = await asked("staff-homeroom-4");
    const row = (await findText("Layla was marked absent today")).closest("li")!;
    expect(row.closest("section")?.textContent).toContain("Your family today");
    await click(await findButton("Give a reason: Layla"));
    await click(await findButton("Appointment"));
    await findText("Sent to the office: Appointment");
    expect((await school.client.attendance.myAbsence({ studentId: child })).mine).toBe(
      "Appointment",
    );
  });

  it("asks an office person who is a parent, and never one who isn't", async () => {
    const { student } = await unexplainedAbsence();
    const title = `${student.givenName} was marked absent today`;
    await renderApp("/", DEMO.office);
    await findText("Today's absences");
    expect(queryText(title)).toBe(false);

    // No office person in the fake school is a parent, so make one.
    const { schoolForHost } = await import("../../../server/src/db/index.ts");
    const { db } = (await schoolForHost("localhost"))!;
    onTestFinished(async () => {
      await db.execute("delete from guardianship where id = 'test-office-parent'");
      await db.execute(
        `update person set roles = array_remove(roles, 'parent') where id = '${DEMO.office}'`,
      );
    });
    await db.execute(
      `update person set roles = array_append(roles, 'parent') where id = '${DEMO.office}'`,
    );
    await db.execute(`insert into guardianship
      (id, school_id, guardian_id, student_id, sees_grades, receives_notices, can_pick_up, separate_household)
      select 'test-office-parent', school_id, '${DEMO.office}', id, true, true, true, true
      from person where id = '${student.id}'`);
    await renderApp("/", DEMO.office);
    const row = (await findText(title)).closest("li")!;
    expect(row.closest("section")?.textContent).toContain("Your family today");
    await findButton(`Give a reason: ${student.givenName}`);
  });

  it("keeps Call and Message on an absence whose reason is given", async () => {
    await renderApp("/", DEMO.office);
    const explained = (await findText("Reason given")).closest("li")!;
    await findButton(/^Correct: /, explained);
    await findButton(/^Call /, explained);
    expect(await findButton(/^Message .+'s family$/, explained)).toBeTruthy();
  });

  it("lets the office record a reason, trimmed, and shows the absence as explained", async () => {
    const { school, student, record } = await unexplainedAbsence();
    await renderApp("/", school);
    const reason = await findField(`Reason ${student.givenName} ${student.familyName} is away`);
    const form = reason.closest("form")!;
    // Spaces alone are no reason, so nothing is sent.
    await type(reason, "   ");
    await act(async () => form.requestSubmit());
    // The reason may be saved as the day's record rather than the class's, so look by student.
    const reasonOf = async () =>
      (await school.client.attendance.absencesToday({})).absences
        .filter((a) => a.student.id === student.id && a.record.date === record.date)
        .map((a) => a.record.reason)
        .find(Boolean);
    expect(await reasonOf()).toBeFalsy();
    await type(reason, "  Dentist  ");
    await act(async () => form.requestSubmit());
    await findText("Reason saved");
    await waitFor(() => queryText("Reason given"), "the absence to show as explained");
    expect(await reasonOf()).toBe("Dentist");
  });

  it("saves the office's reason without the mark its page still shows, and says the mark changed", async () => {
    const child = PersonId.parse("student-1");
    await markInClass(child, "absent");
    onTestFinished(() => markInClass(child, "present"));
    const school = fakeSchool(DEMO.office);
    await renderApp("/", school);
    // Her father gave a reason above, so the office adds its own under Correct.
    await click(await findButton("Correct: Layla Zaman"));
    const reason = await findField("Reason Layla Zaman is away");
    await markInClass(child, "tardy");
    await type(reason, "Bus was late");
    await act(async () => reason.closest("form")!.requestSubmit());
    await findText("Layla Zaman's mark changed after you opened this page. It is now Late.");
    const { records } = await school.client.attendance.forStudent({ studentId: child });
    expect(records[0]).toMatchObject({ status: "tardy", reason: "Bus was late" });
  });
});
