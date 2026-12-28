import { isContractProcedure } from "@orpc/contract";
import { expect, it } from "vitest";
import { contract } from "./index.ts";

const posts: { path: string; reads: boolean }[] = [];
const walk = (node: object, path: string[]) => {
  for (const [name, value] of Object.entries(node)) {
    if (!isContractProcedure(value)) walk(value, [...path, name]);
    else if ((value["~orpc"].route.method ?? "POST") === "POST")
      posts.push({ path: [...path, name].join("."), reads: "reads" in value["~orpc"].meta });
  }
};
walk(contract, []);

// A new POST fails here until someone decides. If it only reads, build it with `postRead`, not `api`:
// the server keeps the replies of changes for resends, and a read's must never be kept (issue 720).
// If it changes something, add it below.
it("knows every POST that changes something", () => {
  expect(posts.filter((p) => !p.reads).map((p) => p.path)).toMatchInlineSnapshot(`
    [
      "core.changeName",
      "core.saveRole",
      "core.saveGroup",
      "core.grantCover",
      "assignments.save",
      "assignments.copy",
      "attendance.correct",
      "announcements.create",
      "announcements.markRead",
      "announcements.remind",
      "discussions.create",
      "discussions.reply",
      "quizzes.start",
      "quizzes.submit",
      "quizzes.log",
      "quizzes.mark",
      "units.save",
      "units.move",
      "projects.create",
      "projects.move",
      "projects.comment",
      "projects.addStep",
      "projects.undoStep",
      "groups.save",
      "groups.restore",
      "groups.changeStudents",
      "groups.undoStudents",
      "groups.callOff",
      "groups.putBack",
      "calendar.createPersonal",
      "calendar.restoreEvent",
      "calendar.resetFeed",
      "messaging.start",
      "messaging.send",
      "staffHub.policy",
      "staffHub.preferences",
      "staffHub.channel",
      "staffHub.send",
      "staffHub.organise",
      "staffHub.state",
      "staffHub.act",
      "staffHub.forward",
      "staffHub.reschedule",
      "staffHub.review",
      "webhooks.create",
      "webhooks.test",
      "webhooks.resend",
      "alerts.send",
      "drills.record",
      "drills.mark",
      "conferences.offer",
      "conferences.book",
      "conferences.cancel",
      "imports.commit",
      "imports.commitRecords",
      "imports.commitClassroom",
      "feedback.send",
      "feedback.setStatus",
      "incidents.reportClient",
      "links.create",
      "surveys.create",
      "surveys.answer",
      "surveys.close",
      "memo.add",
      "memo.review",
      "memo.remove",
      "memo.undo",
      "memo.publish",
      "standards.import",
      "students.undoLeaving",
    ]
  `);
});
