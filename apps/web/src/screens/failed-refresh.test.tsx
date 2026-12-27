// @vitest-environment happy-dom-server
// A background refresh that fails, as on weak Wi-Fi, must not throw away what someone typed (issue 981).
import { PersonId, SectionId } from "@school-os/contract";
import { act } from "react";
import { expect, it } from "vitest";
import {
  buttons,
  click,
  DEMO,
  describeServer,
  fakeSchool,
  findButton,
  findField,
  findText,
  queryText,
  renderApp,
  type,
  waitFor,
} from "../testing/app.tsx";

type School = ReturnType<typeof fakeSchool>;
type App = Awaited<ReturnType<typeof renderApp>>;

/** Every screen asks again, and no answer comes. */
async function failRefresh(school: School, { queryClient }: App) {
  school.network.offline = true;
  await act(() => queryClient.invalidateQueries());
  await act(() => new Promise((r) => setTimeout(r, 50)));
  school.network.offline = false;
}

/** Types into a field, fails the refresh: what the same field holds, or that it was thrown away. */
async function typedThenRefreshed(
  school: School,
  app: App,
  field: HTMLInputElement | HTMLTextAreaElement,
  value: string,
) {
  await type(field, value);
  await failRefresh(school, app);
  return field.isConnected ? field.value : "the editor was closed";
}

async function geometry(viewer = DEMO.teacher) {
  const school = fakeSchool(viewer);
  const sections = await school.client.core.sections({});
  const sectionId = SectionId.parse(sections.find((s) => s.courseName === "Geometry")!.id);
  return { school, sectionId, quizId: `${sectionId}-quiz-1` };
}

/** An assignment in the class that isn't a quiz. */
async function plainAssignment(school: School, sectionId: SectionId) {
  const { assignments } = await school.client.assignments.list({ sectionId });
  return assignments.find((a) => a.assignment.submission !== "quiz")!.assignment.lineItem.id;
}

const field = (selector: string) =>
  waitFor(() => document.querySelector<HTMLInputElement | HTMLTextAreaElement>(selector), selector);

describeServer("a failed refresh keeps editors open", () => {
  it("the quiz builder", async () => {
    const { school, sectionId, quizId } = await geometry();
    const app = await renderApp(`/classes/${sectionId}/assignments/${quizId}/questions`, school);
    expect(
      await typedThenRefreshed(school, app, await findField("Question"), "Half a question"),
    ).toBe("Half a question");
  });

  it("the rubric builder", async () => {
    const { school, sectionId } = await geometry();
    const id = await plainAssignment(school, sectionId);
    const app = await renderApp(`/classes/${sectionId}/assignments/${id}/rubric`, school);
    await findText("Add a criterion");
    expect(await typedThenRefreshed(school, app, await field("form input"), "Shows the work")).toBe(
      "Shows the work",
    );
  });

  it("the lunch weeks, with the deadline they opened with", async () => {
    const school = fakeSchool(DEMO.office);
    const app = await renderApp("/lunch/manage", school);
    expect(await typedThenRefreshed(school, app, await findField("Meal"), "Lentil soup")).toBe(
      "Lentil soup",
    );
    const deadline = await field("input[name=deadline]");
    const opened = deadline.value;
    const week = (await school.client.lunch.menus({})).weeks[0]!;
    await school.client.lunch.saveWeek({ ...week, deadline: `${week.startsOn}T07:00` });
    await act(() => app.queryClient.invalidateQueries());
    await act(() => new Promise((r) => setTimeout(r, 50)));
    expect(deadline.value).toBe(opened);
  });

  it.each([
    ["quizzes/get", "The quiz didn't load"],
    ["rubrics/get", "The rubric didn't load"],
    ["lunch/menus", "Try again"],
  ])("still says so when the first load fails (%s)", async (procedure, message) => {
    const lunch = procedure === "lunch/menus";
    const { school, sectionId, quizId } = await geometry(lunch ? DEMO.office : DEMO.teacher);
    const path = {
      "quizzes/get": `/classes/${sectionId}/assignments/${quizId}/questions`,
      "rubrics/get": `/classes/${sectionId}/assignments/${quizId}/rubric`,
    }[procedure];
    school.network.refuse = procedure;
    await renderApp(path ?? "/lunch/manage", school);
    await findText(message);
    expect(buttons(/^(Save questions|Save rubric|Save menu)$/)).toHaveLength(0);
  });

  it("any editor on a class page", async () => {
    const { school, sectionId } = await geometry();
    const app = await renderApp(`/classes/${sectionId}/grades`, school);
    await click(await findButton("Grading rules"));
    expect(
      await typedThenRefreshed(school, app, await findField("Missing work: percent given"), "60"),
    ).toBe("60");
  });

  it("a new assignment", async () => {
    const { school, sectionId } = await geometry();
    const app = await renderApp(`/classes/${sectionId}/assignments`, school);
    await click(await findButton("New assignment"));
    expect(await typedThenRefreshed(school, app, await findField("Title"), "Essay draft")).toBe(
      "Essay draft",
    );
  });

  it("an essay mark", async () => {
    const { school, sectionId, quizId } = await geometry();
    const quiz = (await school.client.quizzes.get({ assignmentId: quizId }))!;
    await school.client.quizzes.save({
      ...quiz,
      timeLimit: null,
      questions: [{ kind: "essay", id: "essay-981", prompt: "Explain a proof.", points: 10 }],
    });
    const [student] = await school.client.core.roster({ sectionId });
    school.viewAs(student!.id);
    await school.client.quizzes.start({ assignmentId: quizId });
    await school.client.quizzes.submit({
      assignmentId: quizId,
      answers: [{ kind: "essay", text: "Because." }],
    });
    school.viewAs(DEMO.teacher);
    const app = await renderApp(`/classes/${sectionId}/assignments/${quizId}`, school);
    await click(await findButton(new RegExp(student!.familyName)));
    await findText("Because.");
    expect(await typedThenRefreshed(school, app, await findField("Points"), "7")).toBe("7");
  });

  it("a student's quiz attempt", async () => {
    const { school, sectionId } = await geometry();
    const quizId = `${sectionId}-quiz-1`;
    const quiz = (await school.client.quizzes.get({ assignmentId: quizId }))!;
    await school.client.quizzes.save({
      ...quiz,
      timeLimit: null,
      oneAtATime: false,
      attempts: 10,
      questions: [{ kind: "essay", id: "essay-take", prompt: "Explain a proof.", points: 10 }],
    });
    school.viewAs(DEMO.studentHigh);
    const app = await renderApp(`/work/${quizId}`, school);
    await click(await findButton(/^(Start the quiz|Try again)$/));
    expect(
      await typedThenRefreshed(school, app, await field("textarea"), "First, the angles"),
    ).toBe("First, the angles");
  });

  it("a new message", async () => {
    const school = fakeSchool(DEMO.teacher);
    const app = await renderApp("/inbox?compose=true", school);
    expect(await typedThenRefreshed(school, app, await findField("Subject"), "Field trip")).toBe(
      "Field trip",
    );
  });

  it("a new message to a group's families", async () => {
    const school = fakeSchool(DEMO.principal);
    const { groups } = await school.client.groups.list({});
    let groupId = "";
    for (const { id } of groups) {
      const { students } = await school.client.messaging.groupRecipients({ groupId: id });
      if (students.some((s) => s.guardians.length)) groupId = id;
    }
    const app = await renderApp(`/inbox?compose=true&group=${groupId}`, school);
    expect(
      await typedThenRefreshed(school, app, await findField("Subject"), "Practice moved"),
    ).toBe("Practice moved");
  });

  it("a reply in a conversation", async () => {
    const school = fakeSchool(DEMO.teacher);
    const [thread] = await school.client.messaging.threads({});
    const app = await renderApp(`/inbox?c=${thread!.id}`, school);
    expect(await typedThenRefreshed(school, app, await field("#reply"), "See you then")).toBe(
      "See you then",
    );
  });

  it("conference times being offered", async () => {
    const school = fakeSchool(DEMO.teacher);
    const app = await renderApp("/conferences", school);
    expect(await typedThenRefreshed(school, app, await findField("Minutes each"), "25")).toBe("25");
  });

  it("calendar feed settings not yet saved", async () => {
    const school = fakeSchool(DEMO.principal);
    const app = await renderApp("/calendar", school);
    await findText("Public school events feed");
    const box = await waitFor(
      () =>
        [...document.querySelectorAll("label")]
          .find((l) => l.textContent === "Parent")
          ?.querySelector<HTMLElement>("[role=checkbox]"),
      "the parent checkbox",
    );
    const before = box.getAttribute("aria-checked");
    await click(box);
    await failRefresh(school, app);
    expect(box.isConnected).toBe(true);
    expect(box.getAttribute("aria-checked")).not.toBe(before);
  });

  it("a memo time being typed", async () => {
    const school = fakeSchool(DEMO.principal);
    const app = await renderApp("/school-settings", school);
    expect(await typedThenRefreshed(school, app, await field("input[id$=-time]"), "07:45")).toBe(
      "07:45",
    );
  });

  it("a note sending a memo item back", async () => {
    const school = fakeSchool(DEMO.teacher);
    const { weekOf } = await school.client.memo.week({});
    await school.client.memo.add({
      weekOf,
      heading: "Picture day",
      body: "Friday.",
      audience: { scope: "school", to: "parents" },
    });
    school.viewAs(DEMO.principal);
    const app = await renderApp("/memo", school);
    await click(await findButton("Send back"));
    expect(await typedThenRefreshed(school, app, await field("textarea"), "Add the time")).toBe(
      "Add the time",
    );
  });

  it("an inline reply in Staff Hub's activity", async () => {
    const school = fakeSchool(DEMO.teacher);
    const app = await renderApp("/staff-hub?view=mentions", school);
    await click(await findButton(/^Reply/));
    expect(await typedThenRefreshed(school, app, await field("textarea"), "Wednesday works")).toBe(
      "Wednesday works",
    );
  });

  it("a message added to a similar conversation", async () => {
    const school = fakeSchool(DEMO.teacher);
    const { topics } = await school.client.staffHub.inbox({ phrase: "" });
    const { channels } = await school.client.staffHub.directory();
    const startable = channels.filter((c) => c.joined && c.canStart).map((c) => c.id);
    const topic = topics.find((t) => t.canReply && startable.includes(t.channelId ?? ""))!;
    const app = await renderApp("/staff-hub", school);
    await click(await findButton("New message"));
    const at = startable.indexOf(topic.channelId!);
    await click(
      await waitFor(
        () => document.querySelectorAll<HTMLElement>("[role=dialog] [role=option]")[at],
        "the channel",
      ),
    );
    await type(await findField("Topic title (optional)"), topic.title);
    await click(await findButton(topic.title, document.querySelector("[role=dialog]")!));
    await findText(`· ${topic.title}`);
    expect(
      await typedThenRefreshed(
        school,
        app,
        await field("[role=dialog] textarea"),
        "One more thing",
      ),
    ).toBe("One more thing");
  });

  it("a reason for reviewing a report", async () => {
    const school = fakeSchool(DEMO.teacher);
    const hub = school.client.staffHub;
    const { topics } = await hub.inbox({ filter: "recent" });
    const { messages } = await hub.history({ topicId: topics[0]!.id });
    await hub.act({
      messageId: messages[0]!.id,
      action: { kind: "report", reason: "Please check this" },
    });
    school.viewAs(DEMO.principal);
    const app = await renderApp("/staff-hub", school);
    await click(await findButton("More options"));
    await click(await findButton("Review reports"));
    await click(await findButton(/Case/));
    expect(
      await typedThenRefreshed(
        school,
        app,
        await field("[role=dialog] textarea"),
        "Checking a complaint",
      ),
    ).toBe("Checking a complaint");
  });

  it("a scheduled message being edited", async () => {
    const school = fakeSchool(DEMO.teacher);
    const { channels } = await school.client.staffHub.directory();
    const channel = channels.find((c) => c.id === "group:demo-grade-six")!;
    await school.client.staffHub.send({
      clientId: crypto.randomUUID(),
      senderId: PersonId.parse(DEMO.teacher),
      target: { kind: "channel", channelId: channel.id, audience: channel.audience, title: "" },
      body: "Bring the projector",
      files: [],
      poll: null,
      quote: null,
      mentions: [],
      everyone: false,
      silent: false,
      scheduledAt: "2027-01-05T15:00:00.000Z",
    });
    const app = await renderApp("/staff-hub", school);
    await click(await findButton("More options"));
    await click(await findButton(/Pending and scheduled/));
    expect(
      await typedThenRefreshed(
        school,
        app,
        await field("[role=dialog] textarea"),
        "Bring two projectors",
      ),
    ).toBe("Bring two projectors");
  });

  it("a reason for opening another person's conversation, and what it opened", async () => {
    const teacher = fakeSchool(DEMO.teacher);
    const principal = fakeSchool(DEMO.principal);
    const mine = await principal.client.messaging.threads({});
    const thread = (await teacher.client.messaging.threads({})).find(
      (t) => !mine.some((m) => m.id === t.id),
    )!;
    const app = await renderApp(`/inbox?c=${thread.id}`, principal);
    const reason = await findField("Why are you opening it?");
    await type(reason, "A parent asked");
    // A healthy refetch too: the thread only ever answers "not found".
    await act(() => app.queryClient.invalidateQueries());
    expect(reason.isConnected).toBe(true);
    expect(await typedThenRefreshed(principal, app, reason, "A parent asked")).toBe(
      "A parent asked",
    );
    await click(await findButton("Open conversation"));
    const read = await findText("You're reading this conversation as staff.");
    await act(() => app.queryClient.invalidateQueries());
    await failRefresh(principal, app);
    expect(read.isConnected).toBe(true);
  });

  it("shows someone who may not oversee only that it isn't found", async () => {
    const app = await renderApp("/inbox?c=nobody-knows", fakeSchool(DEMO.teacher));
    await findText("This conversation doesn't exist");
    await act(() => app.queryClient.invalidateQueries());
    expect(queryText("Why are you opening it?")).toBe(false);
  });

  it("the edit pop-up of a notice opened by link, but never an old notice on a new visit", async () => {
    const school = fakeSchool(DEMO.principal);
    const app = await renderApp("/?announcement=ann-conferences", school);
    const [notice] = await school.client.announcements.list({ announcementId: "ann-conferences" });
    await click(await findButton(new RegExp(notice!.title)));
    await click(await findButton("Edit announcement"));
    const urgent = await waitFor(
      () => document.querySelector<HTMLElement>("[role=dialog] [role=checkbox]"),
      "the urgent box",
    );
    const before = urgent.getAttribute("aria-checked");
    await click(urgent);
    await act(() => app.queryClient.invalidateQueries());
    await failRefresh(school, app);
    expect(urgent.isConnected).toBe(true);
    expect(urgent.getAttribute("aria-checked")).not.toBe(before);

    await act(() => app.router.navigate({ to: "/memo" }));
    await act(() => new Promise((r) => setTimeout(r, 50)));
    school.network.offline = true;
    await act(() => app.router.navigate({ to: "/", search: { announcement: "ann-conferences" } }));
    await findButton("Try again");
    expect(queryText(notice!.title)).toBe(false);
  });

  it("a nickname being typed", async () => {
    const school = fakeSchool(DEMO.teacher);
    const app = await renderApp("/", school);
    await click(await findButton(/Search or jump to/));
    await click(await findButton("My nicknames"));
    expect(await typedThenRefreshed(school, app, await findField("Nickname"), "Ms. Sara")).toBe(
      "Ms. Sara",
    );
  });

  it.each([
    ["conferences", DEMO.teacher, "/conferences", "conferences/list", "[name=minutes]"],
    ["lunch management", DEMO.office, "/lunch/manage", "lunch/menus", "[name=deadline]"],
    ["the memo", DEMO.principal, "/memo", "memo/week", "main h2"],
    ["school settings", DEMO.principal, "/school-settings", "memo/settings", "input[id$=-time]"],
    ["the quiz builder", DEMO.teacher, "questions", "quizzes/get", "textarea"],
    ["the rubric builder", DEMO.teacher, "rubric", "rubrics/get", "form input"],
    ["nicknames", DEMO.teacher, "names", "core/names", "#school-nickname"],
  ])("forgets %s when a refresh is refused", async (_name, viewer, page, procedure, selector) => {
    const { school, sectionId, quizId } = await geometry(viewer);
    const path = {
      questions: `/classes/${sectionId}/assignments/${quizId}/questions`,
      rubric: `/classes/${sectionId}/assignments/${quizId}/rubric`,
      names: "/",
    }[page];
    const app = await renderApp(path ?? page, school);
    if (page === "names") {
      await click(await findButton(/Search or jump to/));
      await click(await findButton("My nicknames"));
    }
    const shown = await field(selector);
    school.network.refuse = procedure;
    await act(() => app.queryClient.invalidateQueries());
    await waitFor(() => !shown.isConnected, "the page to forget it");
    // A dropped connection afterwards doesn't bring it back.
    school.network.refuse = undefined;
    await failRefresh(school, app);
    expect(document.querySelector(selector)).toBeNull();
  });

  it("forgets the class list a refresh refused, also from the quiz questions page", async () => {
    // The class page and the quiz's accommodations both read the roster.
    const { school, sectionId, quizId } = await geometry();
    const [student] = await school.client.core.roster({ sectionId });
    const app = await renderApp(`/classes/${sectionId}/assignments/${quizId}/questions`, school);
    const question = await findField("Question");
    school.network.refuse = "core/roster";
    await act(() => app.queryClient.invalidateQueries());
    await waitFor(() => !question.isConnected, "the page to close");
    // It asks once, not again and again.
    const asked = () => school.network.calls.filter((c) => c === "core/roster").length;
    const before = asked();
    await act(() => new Promise((r) => setTimeout(r, 300)));
    expect(asked()).toBe(before);
    school.network.refuse = undefined;
    await failRefresh(school, app);
    school.network.offline = true;
    await act(() => app.router.navigate({ to: `/classes/${sectionId}/people` }));
    await act(() => new Promise((r) => setTimeout(r, 50)));
    expect(queryText(student!.familyName)).toBe(false);
  });

  it("forgets a conversation a refresh refused", async () => {
    const school = fakeSchool(DEMO.teacher);
    const [thread] = await school.client.messaging.threads({});
    const app = await renderApp(`/inbox?c=${thread!.id}`, school);
    const reply = await field("#reply");
    school.network.refuse = "messaging/history";
    await act(() => app.queryClient.invalidateQueries());
    await waitFor(() => !reply.isConnected, "the conversation to close");
    school.network.refuse = undefined;
    await failRefresh(school, app);
    expect(document.querySelector("#reply")).toBeNull();
  });

  it.each(["rubrics/get", "quizzes/get", "core/roster"])(
    "keeps the page when the server fails (%s)",
    async (procedure) => {
      const { school, sectionId, quizId } = await geometry();
      const page = procedure === "rubrics/get" ? "rubric" : "questions";
      const app = await renderApp(`/classes/${sectionId}/assignments/${quizId}/${page}`, school);
      const shown = await field("form input, textarea");
      school.network.broken = procedure;
      await act(() => app.queryClient.invalidateQueries());
      await act(() => new Promise((r) => setTimeout(r, 50)));
      expect(shown.isConnected).toBe(true);
    },
  );
});
