# Screen feature map

Every route of the web app: who may open it, who may not, and what each of them should see. Use it with `pnpm verify:screen` (steps in the [`verify-school-os` skill](../../.claude/skills/verify-school-os/SKILL.md)). A pull request that adds or changes a screen updates its row; `scripts/architecture.test.ts` fails when a route in `apps/web/src/router.tsx` has no row. CI runs `pnpm verify:screen --all`, which opens every row as each person named in it ("everyone" is a principal, a teacher, a parent and a student) and fails when a page shows nothing below its header; the `$` parts are filled in as below, and the empty cases it also opens are in `scripts/feature-map.ts`.

**Allowed** and **blocked** are fake people for `--as` ([the fake school](../development.md#the-fake-school) says who they are). "None" under Blocked means everyone with a role may open the screen, and it shows each person only their own records: check that instead. To try a route with a `$` part, fill it in:

- `$sectionId`: `section-49`, Sara Mansour's Geometry class.
- `$assignmentId` inside a class: `section-49-item-10` (homework) or `section-49-quiz-1` (quiz).
- `$groupId`: `group-soccer`, the soccer team `staff-math` runs.
- `/work/$assignmentId`: `/work/section-51-item-1` as `student-demo-10`, or `/work/section-10-item-10?student=student-demo-k5` as `guardian-demo-1`.

## Screens in the menu

| Route | Screen | Allowed | Blocked | Check |
| --- | --- | --- | --- | --- |
| `/` | Home | everyone | None | Heading greets the person by name. Staff see today's classes or absences, a Links section ("Add link" for the principal and office only), and staff or class announcements sent to them (the sender of a staff notice sees who has read it; "New announcement" for those the school lets post to all staff or to their own staff groups), a parent sees their own children only, a student sees their own work |
| `/memo` | Weekly memo | everyone | None | Heading "Memo, week of …". A reader sees only published items meant for them (`guardian-demo-1` not staff items). `staff-principal` also sees "Waiting for review" and Publish; a staff member with a contributor role sees "Your items" and "Add item"; `staff-math` sees neither |
| `/work/$assignmentId` | One assignment, for a student or parent | `student-demo-10`, `guardian-demo-1`, `staff-principal` | `staff-homeroom-2`, `student-demo-k5` | Heading is the assignment title. Blocked: "You don't have permission to do that." or "Assignment not found" |
| `/classes` | Classes | `staff-math`, `staff-principal`, `student-demo-10` | None | Heading "Your classes"; a teacher sees only classes they teach |
| `/calendar` | Calendar | everyone | None | Heading "Calendar"; a parent sees only their children's classes and school events; a teacher sees an "Other teachers' events" section to pick grades and classes; Principal and Office see "Add school event" (issue 360); a group's meetings show to its staff, students and their families, with the child's name ("Reading intervention (Library)" for guardian-demo-1 and staff-homeroom-2, none for staff-principal; issue 510) |
| `/lunch` | Lunch | `guardian-demo-1`, `staff-math` | `student-demo-10` (no menu entry) | Heading "Lunch"; a parent sees only their own children, staff only themself; `student-demo-10` sees "doesn't take lunch orders from you" |
| `/lunch/manage` | Lunch menus and orders | `staff-office`, `staff-principal` | `staff-math`, `guardian-demo-1` | Week of December 14 with totals and the hand-out list. Blocked: "Only staff who manage lunch" |
| `/conferences` | Conferences | `staff-math`, `guardian-demo-1` | `staff-office`, `student-demo-10` | Teacher: "Offer times". Parent: "Book a time". Blocked: "Conferences are for" teachers and parents |
| `/inbox` | Messages | `staff-math`, `staff-office`, `guardian-demo-1` | `staff-billing`, `student-demo-10` | Heading "Messages"; only the person's own conversations. Blocked: "No conversations" and no New message button |
| `/surveys` | Surveys | everyone | None | Heading "Surveys"; "For you to answer" lists only surveys the person was asked and hasn't answered. Only `staff-principal` sees "New survey" and "Surveys sent" (counts only, results after closing); `staff-office` and `staff-math` see neither |
| `/projects` | Projects | `staff-principal`, `staff-math` | `guardian-demo-1`, `student-demo-10` | Blocked: "Projects are for school staff." |
| `/groups` | Groups that aren't classes | `staff-principal`, `staff-homeroom-2`, `guardian-demo-1` | None | Heading "Groups". The principal sees all three groups with every student and the New group and Group kinds buttons (Group kinds: rename, add, remove, mark private; warns before making a private kind open); `staff-math` sees no Reading intervention; `guardian-demo-1` sees only their own children in each |
| `/groups/$groupId/attendance` | A group's register (issue 511) | `staff-math`, once the principal turns on "Groups can take attendance" on Groups | `staff-principal` (manages groups, doesn't run it) | Heading "Attendance: Soccer team" and a register, or "This group doesn't meet today". With either switch off, its staff get "not found"; anyone who doesn't run the group is refused |
| `/grades` | Grades, for a student or parent | `student-demo-10`, `guardian-demo-1` | `staff-math` | Heading "How am I doing", or "How <child> is doing" with only their own children to pick. Blocked: "This page is for students and parents." |
| `/units` | Units, for a student or parent | `student-demo-10`, `guardian-demo-1` | `staff-math` | Heading "Units", or "<child>'s units". Blocked: "This page is for students and parents." |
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
| `/drills` | Drills and training | `staff-principal` | `staff-office`, `staff-math`, `guardian-demo-1` | "Record a drill or training", "This school year" and the log. Blocked: "Only staff whose role includes recording drills can open this page." |

## Inside a class

All of these are for the class's own teacher, the office and the principal. `staff-assistant` has the Teaching assistant role for Math 7 (`section-36`) only: there, the pages that show grades or students' work say "Your role doesn't include this part of the class.", `/classes/section-36` opens People, and every other class is "Class not found". Everyone else, including the class's students and parents and other teachers, sees "Class not found" and the server refuses `core.roster`.

| Route | Screen | Allowed | Blocked | Check |
| --- | --- | --- | --- | --- |
| `/classes/$sectionId` | At a glance | `staff-math`, `staff-principal`, `staff-office` | `staff-homeroom-2`, `staff-billing`, `guardian-demo-1`, `student-demo-10`, `staff-assistant` | Heading is the class name; who is falling behind and the grade spread |
| `/classes/$sectionId/announcements` | Announcements | `staff-math`, `staff-principal`, `staff-office`, `staff-assistant` | `staff-homeroom-2`, `guardian-demo-1`, `student-demo-10` | "New announcement" |
| `/classes/$sectionId/syllabus` | Syllabus | `staff-math`, `staff-principal`, `staff-office`, `staff-assistant` | `staff-homeroom-2`, `guardian-demo-1`, `student-demo-10` | "Edit syllabus" for the teacher and the principal only |
| `/classes/$sectionId/units` | Units | `staff-math`, `staff-principal`, `staff-office`, `staff-assistant` | `staff-homeroom-2`, `guardian-demo-1`, `student-demo-10` | "New unit" for the teacher and the principal only; hidden units show only here, never on `/units` |
| `/classes/$sectionId/assignments` | Assignments | `staff-math`, `staff-principal`, `staff-office`, `staff-assistant` | `staff-homeroom-2`, `guardian-demo-1`, `student-demo-10` | "New assignment" for the teacher and the principal only; each row says how many turned it in |
| `/classes/$sectionId/assignments/$assignmentId` | Grading one assignment | `staff-math`, `staff-principal`, `staff-office` | `staff-homeroom-2`, `guardian-demo-1`, `student-demo-10`, `staff-assistant` | Each student's work and score |
| `/classes/$sectionId/assignments/$assignmentId/questions` | Quiz questions | `staff-math`, `staff-principal`, `staff-office` | `staff-homeroom-2`, `guardian-demo-1`, `student-demo-10`, `staff-assistant` | Use `section-49-quiz-1`. The questions with their answers, which students must never reach; only staff who may change grades can edit them |
| `/classes/$sectionId/assignments/$assignmentId/rubric` | Rubric | `staff-math`, `staff-principal`, `staff-office` | `staff-homeroom-2`, `guardian-demo-1`, `student-demo-10`, `staff-assistant` | The assignment's criteria and levels; only staff who may change grades can edit them |
| `/classes/$sectionId/discussions` | Class discussions | `staff-math`, `staff-principal`, `staff-office` | `staff-homeroom-2`, `guardian-demo-1`, `student-demo-10`, `staff-assistant` | "New discussion" appears only for staff who may change grades; students use `/discussions` |
| `/classes/$sectionId/grades` | Gradebook | `staff-math`, `staff-principal`, `staff-office` | `staff-homeroom-2`, `guardian-demo-1`, `student-demo-10`, `staff-assistant` | Scores for each student and assignment |
| `/classes/$sectionId/attendance` | Attendance | `staff-math`, `staff-principal`, `staff-office`, `staff-assistant` | `staff-homeroom-2`, `guardian-demo-1`, `student-demo-10` | The day's register for the class |
| `/classes/$sectionId/people` | People | `staff-math`, `staff-principal`, `staff-office`, `staff-assistant` | `staff-homeroom-2`, `guardian-demo-1`, `student-demo-10` | The class's students and teachers |
