// Full-response contract test (ADR 0010, #86): every procedure's whole response must parse
// with the contract's own output schema. The oRPC client does not check responses, so this
// is what catches a server that drops or renames a field.
//
// Runs against the fake school. Set CONTRACT_URL to also run it against a real server over
// oRPC's OpenAPI transport; that server must be seeded from generateDataset()'s default seed.
import { createORPCClient } from "@orpc/client";
import { OpenAPILink } from "@orpc/openapi-client/fetch";
import { type ApiClient, type Contract, contract } from "@school-os/contract";
import { describe, expect, it } from "vitest";
import { DEMO, TODAY, createFakeClient, generateDataset } from "./index.ts";

type As = (viewerId: string) => ApiClient;
// The type makes a procedure without a case fail `tsc`; the runtime check below fails Vitest.
type Cases = { [G in keyof Contract]: { [P in keyof Contract[G]]: (as: As) => Promise<unknown> } };

const data = generateDataset();
const mine = data.sections.find((s) => s.teacherIds.includes(DEMO.teacher))!;
const item = data.lineItems.find((li) => li.sectionId === mine.id)!;
const csv = [
  "student_given_name,student_family_name,grade_level,guardian_given_name,guardian_family_name,guardian_email,guardian_phone",
  "Omar,Test,7,Rania,Test,rania@example.com,",
].join("\n");
const rich = (text: string) => ({
  type: "doc" as const,
  content: [{ type: "paragraph", content: [{ type: "text", text }] }],
});
const discussion = {
  title: "Slope in sports",
  prompt: rich("Where do you see slope?"),
  minWords: 0,
};
const draft = {
  sectionId: mine.id,
  categoryId: data.categories.find((c) => c.sectionId === mine.id)!.id,
  title: "Contract check",
  kind: "homework" as const,
  description: "",
  dueAt: "2099-01-01T23:59:00",
  pointsPossible: 10,
  submission: "online" as const,
  attachments: [],
};
const hook = { url: "https://hooks.example.org/school", events: ["alert.sent" as const] };

// Each case calls one procedure as someone allowed to. A case that needs a record first
// creates it on the same client, so it works on a fresh fake and on a shared server.
const cases: Cases = {
  core: {
    me: (as) => as(DEMO.teacher).core.me(),
    viewers: (as) => as(DEMO.teacher).core.viewers(),
    setLanguage: (as) => as(DEMO.parent).core.setLanguage({ language: "en" }),
    permissions: (as) => as(DEMO.principal).core.permissions(),
    setPermissions: (as) =>
      as(DEMO.principal).core.setPermissions({ personId: DEMO.office, permissions: ["office"] }),
    sections: (as) => as(DEMO.teacher).core.sections({}),
    roster: (as) => as(DEMO.teacher).core.roster({ sectionId: mine.id }),
    grantCover: (as) =>
      as(DEMO.office).core.grantCover({
        sectionId: mine.id,
        teacherId: DEMO.homeroomTeacher,
        startsOn: TODAY,
        endsOn: TODAY,
      }),
    teachers: (as) => as(DEMO.office).core.teachers(),
    inbox: (as) => as(DEMO.parent).core.inbox(),
    savePushSubscription: (as) =>
      as(DEMO.parent).core.savePushSubscription({
        endpoint: "https://fcm.googleapis.com/fcm/send/device",
        keys: { p256dh: "key", auth: "secret" },
      }),
  },
  gradebook: {
    studentGrades: (as) => as(DEMO.parent).gradebook.studentGrades({ studentId: DEMO.student612 }),
    section: (as) => as(DEMO.teacher).gradebook.section({ sectionId: mine.id }),
    setResult: (as) =>
      as(DEMO.teacher).gradebook.setResult({
        lineItemId: item.id,
        studentId: mine.studentIds[0]!,
        score: 7,
      }),
    trend: (as) => as(DEMO.parent).gradebook.trend({ studentId: DEMO.student612 }),
    glance: (as) => as(DEMO.teacher).gradebook.glance({ sectionId: mine.id }),
  },
  assignments: {
    todo: (as) => as(DEMO.parent).assignments.todo({ studentId: DEMO.student612 }),
    toGrade: (as) => as(DEMO.teacher).assignments.toGrade(),
    list: (as) => as(DEMO.teacher).assignments.list({ sectionId: mine.id }),
    get: (as) => as(DEMO.teacher).assignments.get({ assignmentId: item.id }),
    save: (as) => as(DEMO.teacher).assignments.save(draft),
    // Seeded work is handed in online; each `as` may be a fresh fake, so nothing is created first.
    submit: (as) =>
      as(mine.studentIds[0]!).assignments.submit({
        assignmentId: item.id,
        text: "Done",
        attachments: [{ kind: "link", url: "https://example.org/work" }],
      }),
    queue: (as) => as(DEMO.teacher).assignments.queue({ assignmentId: item.id }),
    grade: (as) =>
      as(DEMO.teacher).assignments.grade({
        assignmentId: item.id,
        studentId: mine.studentIds[0]!,
        score: 1,
        comment: "Fine",
      }),
    setPosted: (as) =>
      as(DEMO.teacher).assignments.setPosted({ assignmentId: item.id, posted: true }),
  },
  attendance: {
    forStudent: (as) => as(DEMO.parent).attendance.forStudent({ studentId: DEMO.student612 }),
    sectionToday: (as) => as(DEMO.teacher).attendance.sectionToday({ sectionId: mine.id }),
    take: (as) =>
      as(DEMO.teacher).attendance.take({
        sectionId: mine.id,
        entries: [{ studentId: mine.studentIds[0]!, status: "present" }],
        date: TODAY,
      }),
    absencesToday: (as) => as(DEMO.office).attendance.absencesToday(),
    correct: (as) =>
      as(DEMO.office).attendance.correct({
        studentId: DEMO.student612,
        date: "2026-01-05",
        sectionId: null,
        status: "excused",
        reason: "Doctor's note",
      }),
    register: (as) => as(DEMO.office).attendance.register({ from: "2025-08-01", to: "2026-12-31" }),
  },
  announcements: {
    list: (as) => as(DEMO.parent).announcements.list({}),
    reach: (as) =>
      as(DEMO.teacher).announcements.reach({ audience: { scope: "section", sectionId: mine.id } }),
    create: (as) =>
      as(DEMO.teacher).announcements.create({
        title: "Field trip",
        body: "Bring a packed lunch.",
        audience: { scope: "section", sectionId: mine.id },
      }),
    update: async (as) => {
      const c = as(DEMO.teacher);
      const a = await c.announcements.create({
        title: "Field trip",
        body: "Bring a packed lunch.",
        audience: { scope: "section", sectionId: mine.id },
      });
      return c.announcements.update({ id: a.id, title: "Field trip moved", body: "Now Friday." });
    },
    delete: async (as) => {
      const c = as(DEMO.teacher);
      const a = await c.announcements.create({
        title: "Field trip",
        body: "Bring a packed lunch.",
        audience: { scope: "section", sectionId: mine.id },
      });
      return c.announcements.delete({ id: a.id });
    },
  },
  discussions: {
    list: (as) => as(DEMO.teacher).discussions.list({ sectionId: mine.id }),
    get: async (as) => {
      const c = as(DEMO.teacher);
      const d = await c.discussions.create({ ...discussion, sectionId: mine.id });
      return c.discussions.get({ id: d.id });
    },
    create: (as) => as(DEMO.teacher).discussions.create({ ...discussion, sectionId: mine.id }),
    reply: async (as) => {
      const c = as(DEMO.teacher);
      const d = await c.discussions.create({ ...discussion, sectionId: mine.id });
      return c.discussions.reply({ id: d.id, body: rich("Good start."), attachments: [] });
    },
  },
  projects: {
    list: (as) => as(DEMO.teacher).projects.list(),
    create: (as) => as(DEMO.teacher).projects.create({ title: "Book fair", ownerId: DEMO.teacher }),
    update: async (as) => {
      const c = as(DEMO.teacher);
      const p = await c.projects.create({ title: "Book fair", ownerId: DEMO.teacher });
      return c.projects.update({ id: p.id, title: "Spring book fair" });
    },
    move: async (as) => {
      const c = as(DEMO.teacher);
      const p = await c.projects.create({ title: "Book fair", ownerId: DEMO.teacher });
      return c.projects.move({ id: p.id, stage: "doing", nextStep: "Book the hall" });
    },
    comment: async (as) => {
      const c = as(DEMO.teacher);
      const p = await c.projects.create({ title: "Book fair", ownerId: DEMO.teacher });
      return c.projects.comment({ id: p.id, body: "Hall is free in March." });
    },
    delete: async (as) => {
      const c = as(DEMO.teacher);
      const p = await c.projects.create({ title: "Book fair", ownerId: DEMO.teacher });
      return c.projects.delete({ id: p.id });
    },
  },
  calendar: {
    events: (as) => as(DEMO.teacher).calendar.events({ from: "2026-12-07", to: "2027-01-17" }),
    sections: (as) => as(DEMO.parent).calendar.sections(),
    createPersonal: (as) =>
      as(DEMO.teacher).calendar.createPersonal({ title: "Dentist", date: "2026-12-11" }),
    feed: (as) => as(DEMO.teacher).calendar.feed({ scope: "me" }),
    feedLink: (as) => as(DEMO.teacher).calendar.feedLink(),
    resetFeed: (as) => as(DEMO.teacher).calendar.resetFeed(),
    feedSettings: (as) => as(DEMO.principal).calendar.feedSettings(),
    setFeedSettings: (as) =>
      as(DEMO.principal).calendar.setFeedSettings({
        enabled: true,
        offForRoles: ["student"],
        publicFeed: true,
      }),
  },
  messaging: {
    threads: (as) => as(DEMO.teacher).messaging.threads(),
    recipients: (as) => as(DEMO.teacher).messaging.recipients(),
    start: async (as) => {
      const c = as(DEMO.teacher);
      const [first] = await c.messaging.recipients();
      return c.messaging.start({
        sectionId: first!.section.id,
        studentIds: [first!.students[0]!.student.id],
        subject: "Project",
        body: "Due Friday.",
      });
    },
    send: (as) => as(DEMO.teacher).messaging.send({ threadId: "thread-geometry", body: "Hi" }),
    update: (as) =>
      as(DEMO.teacher).messaging.update({ threadId: "thread-geometry", starred: true }),
    oversee: (as) =>
      as(DEMO.principal).messaging.oversee({ threadId: "thread-geometry", reason: "Complaint" }),
  },
  webhooks: {
    list: (as) => as(DEMO.principal).webhooks.list(),
    create: (as) => as(DEMO.principal).webhooks.create(hook),
    setPaused: async (as) => {
      const c = as(DEMO.principal);
      const { endpoint } = await c.webhooks.create(hook);
      return c.webhooks.setPaused({ id: endpoint.id, paused: true });
    },
    delete: async (as) => {
      const c = as(DEMO.principal);
      const { endpoint } = await c.webhooks.create(hook);
      return c.webhooks.delete({ id: endpoint.id });
    },
    test: async (as) => {
      const c = as(DEMO.principal);
      const { endpoint } = await c.webhooks.create(hook);
      return c.webhooks.test({ id: endpoint.id });
    },
    resend: async (as) => {
      const c = as(DEMO.principal);
      const { endpoint } = await c.webhooks.create(hook);
      const delivery = await c.webhooks.test({ id: endpoint.id });
      return c.webhooks.resend({ deliveryId: delivery.id });
    },
  },
  alerts: {
    audience: (as) => as(DEMO.principal).alerts.audience(),
    send: (as) =>
      as(DEMO.principal).alerts.send({ template: "closure", message: "Test", test: true }),
    // Sends a real alert first, so the response is a whole alert and not null.
    latest: async (as) => {
      const c = as(DEMO.principal);
      await c.alerts.send({ template: "allClear", message: "All clear.", test: false });
      return c.alerts.latest();
    },
  },
  feedback: {
    send: (as) => as(DEMO.parent).feedback.send({ page: "/", note: "The menu is hard to find." }),
    list: async (as) => {
      await as(DEMO.teacher).feedback.send({ page: "/classes", note: "Love the roster." });
      return as(DEMO.principal).feedback.list();
    },
  },
  exports: {
    oneRoster: (as) => as(DEMO.principal).exports.oneRoster({ email: false, parents: true }),
  },
  imports: {
    preview: (as) => as(DEMO.office).imports.preview({ csv }),
    commit: (as) => as(DEMO.office).imports.commit({ csv, decisions: {} }),
  },
};

const url = process.env["CONTRACT_URL"];
const targets: [string, As][] = [
  ["fake", (viewerId) => createFakeClient({ getViewerId: () => viewerId })],
];
if (url)
  targets.push([
    "http",
    // Signs in with the server's development picker (issue 109), then sends its session cookie.
    (viewerId) => {
      const cookie = fetch(new URL("/auth/dev/sign-in", url), {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ personId: viewerId }),
      }).then((res) =>
        res.headers
          .getSetCookie()
          .map((c) => c.split(";")[0])
          .join("; "),
      );
      return createORPCClient(
        new OpenAPILink(contract, { url, headers: async () => ({ cookie: await cookie }) }),
      );
    },
  ]);

const procedures = Object.entries(contract).flatMap(([group, procs]) =>
  Object.entries(procs).map(([name, proc]) => ({
    path: `${group}.${name}`,
    schema: proc["~orpc"].outputSchema!,
    call: (cases as Record<string, Record<string, ((as: As) => Promise<unknown>) | undefined>>)[
      group
    ]?.[name],
  })),
);

it("has a full-response case for every procedure", () => {
  expect(procedures.filter((p) => !p.call).map((p) => p.path)).toEqual([]);
});

describe.each(targets)("every response parses with its output schema (%s)", (_, as) => {
  it.each(procedures.filter((p) => p.call))("$path", async ({ schema, call }) => {
    const result = await schema["~standard"].validate(await call!(as));
    expect(result.issues ?? []).toEqual([]);
  });
});
