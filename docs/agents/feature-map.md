# Screen feature map

Every route of the web app: who may open it, who may not, and what each of them should see. Use it with `pnpm verify:screen` (steps in the [`verify-school-os` skill](../../.claude/skills/verify-school-os/SKILL.md)). A pull request that adds or changes a screen updates its row; `scripts/architecture.test.ts` fails when a route in `apps/web/src/router.tsx` has no row.

**Allowed** and **blocked** are fake people for `--as` ([the fake school](../development.md#the-fake-school) says who they are). "None" under Blocked means everyone with a role may open the screen, and it shows each person only their own records: check that instead. To try a route with a `$` part, fill it in:

- `$sectionId`: `section-49`, Sara Mansour's Geometry class.
- `$assignmentId` inside a class: `section-49-item-10` (homework) or `section-49-quiz-1` (quiz).
- `/work/$assignmentId`: `/work/section-51-item-1` as `student-demo-10`, or `/work/section-10-item-10?student=student-demo-k5` as `guardian-demo-1`.

## Screens in the menu

| Route | Screen | Allowed | Blocked | Check |
| --- | --- | --- | --- | --- |
| `/` | Home | everyone | None | Heading greets the person by name. Staff see today's classes or absences, a parent sees their own children only, a student sees their own work |
| `/work/$assignmentId` | One assignment, for a student or parent | `student-demo-10`, `guardian-demo-1`, `staff-principal` | `staff-homeroom-2`, `student-demo-k5` | Heading is the assignment title. Blocked: "You don't have permission to do that." or "Assignment not found" |
| `/classes` | Classes | `staff-math`, `staff-principal`, `student-demo-10` | None | Heading "Your classes"; a teacher sees only classes they teach |
| `/calendar` | Calendar | everyone | None | Heading "Calendar"; a parent sees only their children's classes and school events |
| `/conferences` | Conferences | `staff-math`, `guardian-demo-1` | `staff-office`, `student-demo-10` | Teacher: "Offer times". Parent: "Book a time". Blocked: "Conferences are for" teachers and parents |
| `/inbox` | Messages | `staff-math`, `staff-office`, `guardian-demo-1` | `staff-billing`, `student-demo-10` | Heading "Messages"; only the person's own conversations. Blocked: "No conversations" and no New message button |
| `/projects` | Projects | `staff-principal`, `staff-math` | `guardian-demo-1`, `student-demo-10` | Blocked: "Projects are for school staff." |
| `/grades` | Grades, for a student or parent | `student-demo-10`, `guardian-demo-1` | `staff-math` | Heading "How am I doing", or "How <child> is doing" with only their own children to pick. Blocked: an empty page, which the tool reports as "not ready" (#387) |
| `/units` | Units, for a student or parent | `student-demo-10`, `guardian-demo-1` | `staff-math` | Heading "Units", or "<child>'s units". Blocked: an empty page, which the tool reports as "not ready" (#387) |
| `/discussions` | Discussions, for a student | `student-demo-10` | `guardian-demo-1`, `staff-billing` | Pick a class, then its discussions. Blocked: "No classes to show." |

## Screens for the principal and the office

| Route | Screen | Allowed | Blocked | Check |
| --- | --- | --- | --- | --- |
| `/import` | Import | `staff-principal`, `staff-office` | `staff-billing`, `guardian-demo-1` | Students, staff and classes from a spreadsheet. A teacher (`staff-math`) gets only "Import from Google Classroom". Blocked: "Only the office and the principal can import." |
| `/exports` | Data exports | `staff-principal` | `staff-office`, `staff-math`, `guardian-demo-1` | Blocked: "Only the principal can export data" |
| `/permissions` | Staff permissions | `staff-principal` | `staff-office`, `staff-math`, `guardian-demo-1` | Blocked: "Only the principal can change staff permissions." |
| `/cover` | Cover | `staff-principal`, `staff-office` | `staff-billing`, `staff-math`, `guardian-demo-1` | Blocked: "Only the principal and office staff can arrange cover." |
| `/webhooks` | Webhooks | `staff-principal` | `staff-office`, `staff-math`, `guardian-demo-1` | Blocked: "Only the principal can manage webhooks." |
| `/feedback` | Feedback received | `staff-principal` | `staff-office`, `staff-math`, `guardian-demo-1` | Blocked: "Only the principal can read feedback." |
| `/alerts` | Emergency alert | `staff-principal` | `staff-office`, `staff-math`, `guardian-demo-1` | Blocked: "Only the principal can send emergency alerts." |

## Inside a class

All of these are for the class's own teacher, the office and the principal. Everyone else, including the class's students and parents and other teachers, sees "Class not found" and the server refuses `core.roster`.

| Route | Screen | Allowed | Blocked | Check |
| --- | --- | --- | --- | --- |
| `/classes/$sectionId` | At a glance | `staff-math`, `staff-principal`, `staff-office` | `staff-homeroom-2`, `staff-billing`, `guardian-demo-1`, `student-demo-10` | Heading is the class name; who is falling behind and the grade spread |
| `/classes/$sectionId/announcements` | Announcements | `staff-math`, `staff-principal`, `staff-office` | `staff-homeroom-2`, `guardian-demo-1`, `student-demo-10` | "New announcement" |
| `/classes/$sectionId/syllabus` | Syllabus | `staff-math`, `staff-principal`, `staff-office` | `staff-homeroom-2`, `guardian-demo-1`, `student-demo-10` | "Edit syllabus" |
| `/classes/$sectionId/units` | Units | `staff-math`, `staff-principal`, `staff-office` | `staff-homeroom-2`, `guardian-demo-1`, `student-demo-10` | "New unit"; hidden units show only here, never on `/units` |
| `/classes/$sectionId/assignments` | Assignments | `staff-math`, `staff-principal`, `staff-office` | `staff-homeroom-2`, `guardian-demo-1`, `student-demo-10` | "New assignment"; each row says how many turned it in |
| `/classes/$sectionId/assignments/$assignmentId` | Grading one assignment | `staff-math`, `staff-principal`, `staff-office` | `staff-homeroom-2`, `guardian-demo-1`, `student-demo-10` | Each student's work and score |
| `/classes/$sectionId/assignments/$assignmentId/questions` | Quiz questions | `staff-math`, `staff-principal`, `staff-office` | `staff-homeroom-2`, `guardian-demo-1`, `student-demo-10` | Use `section-49-quiz-1`. The questions with their answers, which students must never reach |
| `/classes/$sectionId/assignments/$assignmentId/rubric` | Rubric | `staff-math`, `staff-principal`, `staff-office` | `staff-homeroom-2`, `guardian-demo-1`, `student-demo-10` | The assignment's criteria and levels |
| `/classes/$sectionId/discussions` | Class discussions | `staff-math`, `staff-principal`, `staff-office` | `staff-homeroom-2`, `guardian-demo-1`, `student-demo-10` | "New discussion"; students use `/discussions` |
| `/classes/$sectionId/grades` | Gradebook | `staff-math`, `staff-principal`, `staff-office` | `staff-homeroom-2`, `guardian-demo-1`, `student-demo-10` | Scores for each student and assignment |
| `/classes/$sectionId/attendance` | Attendance | `staff-math`, `staff-principal`, `staff-office` | `staff-homeroom-2`, `guardian-demo-1`, `student-demo-10` | The day's register for the class |
| `/classes/$sectionId/people` | People | `staff-math`, `staff-principal`, `staff-office` | `staff-homeroom-2`, `guardian-demo-1`, `student-demo-10` | The class's students and teachers |
