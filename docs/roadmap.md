# Roadmap

This roadmap puts the modules in [features.md](features.md) into the stages from [releasing.md](releasing.md). It is a proposal. The open decisions on the map ([#1](https://github.com/Today20092/school-os/issues/1)) can change it, and the pilot decision ([#4](https://github.com/Today20092/school-os/issues/4)) sets the pilot's contents.

The roadmap has no dates, except one: the pilot starts after the principal approves it.

Within each stage, modules are in order of the pain they remove at the pilot school. The order comes from the v1 module list in the roles note ([`research/2026-12-08-school-platform-roles-and-sis-features.md`](research/2026-12-08-school-platform-roles-and-sis-features.md)).

## Alpha

**Who uses it:** developers and agents, with fake data only.

**What is in it:** the core, with no module that a school would use yet.

1. Many schools on one install: a school ID on every record.
2. Sign-in, people, families, roles and permissions.
3. School years, terms, classes and enrolment.
4. Module switches per school. A module a person cannot use never shows and never loads.
5. Notifications: in-app inbox, email and push.
6. Audit log and file uploads.
7. The admin command line: install, upgrade, back up, restore and roll back.
8. A fake-data generator.

**Done means:**

- An agent installs school-os on a clean server, upgrades it, and restores a backup, using only the command line.
- Two fake schools on one install cannot see each other's data.
- A fake parent, student, teacher and admin each see only their own menus.

## Browser tests

The last step of alpha. Agents check every task, not the owner: each feature has a browser test that does its tasks as each role, on the fake school, and CI runs them all on every change (see `AGENTS.md`). There is no separate owner rehearsal or sign-off.

## Pilot

**Who uses it:** a few teachers at the pilot school and their families. They keep the old tools at the same time.

**Starts:** after the principal approves the pilot.

**What is in it:**

| Order | Module | Headline features | Pain it removes |
|---|---|---|---|
| 1 | `gradebook`, `assignments`, `courses` | Enter each grade once; weighted categories and the school's grading scale; grades by quarter; live grades for parents; simple class pages | Teachers enter grades twice |
| 2 | Core: people, families and sign-in | Google sign-in for staff and students; email-link sign-in for parents; sibling switcher; a home screen for each role; import of students, families, classes and grades from School Pro, Classroom and CSV | Separate logins; no parent login in Classroom; retyping records |
| 3 | `attendance` | Daily and class attendance; alerts to parents; the office's list of today's absences | Attendance in two places; the office phones parents |
| 4 | `messaging`, `announcements` | Household conversations with audited, authorised oversight; notices to a class, grade or school, by email and push | Notices split between email and WhatsApp |
| 5 | `calendar` | School and class calendars; a to-do list of due work; a calendar feed for Google Calendar | Nobody knows where to check for assignments and events |

Also in the pilot: a small lesson plan on each class's Today tab ([#794](https://github.com/Today20092/school-os/issues/794)); emergency text alerts to every parent; the privacy rules (who can see what, retention and deletion, photo consent, breach plan, no student data to AI vendors without a contract); translation-ready text and right-to-left layouts; the feedback button on every screen, the pilot school's logo and colours, the installable web app, mixed Arabic and English text, backups before each upgrade, and full data export.

**Rollout:** short workshops for pilot teachers and for pilot parents, covering sign-in, adding the app to the home screen and turning on alerts.

**Done means:**

- Pilot teachers enter grades only in school-os. Grades for School Pro come from a school-os export, not from retyping.
- Pilot families sign in and see grades, attendance and messages for each child.
- Pilot families get alerts: each family has the app on its home screen with alerts on, or gets email copies.
- No school data is lost, and a backup exists from every day of the pilot.
- Feedback from the button is read and sorted every week.

## Beta

**Who uses it:** the whole pilot school, then a few other schools.

**What is in it:** the pilot modules, complete, plus:

| Order | Module | Headline features | Pain it removes |
|---|---|---|---|
| 5 | `timetable`, `islamic-calendar` | One master timetable with teacher, room and class views made from it; cover list; Hijri dates on the school calendar; prayer times and the Ramadan timetable | About 45 Word schedules that disagree |
| 6 | `hifdh` | Session record with ayah ranges and mistake counts; same-day view for parents; class progress | Hifdh progress hard for parents to see |
| 7 | `report-cards` | Report cards from the gradebook, which also serve as the scholarship quarterly progress report; honour roll | Each term's report cards and honour roll compiled by hand |
| — | `arabic` | Right-to-left writing in the editor; Arabic on printed report cards | Arabic and Qur'an teachers need right-to-left text |
| — | `google-workspace` | Directory sync; a Drive copy for each student | Accounts made by hand; work stuck in Classroom |

Also in beta: the `staff-records` module (contracts, certifications and background checks with expiry reminders), the help site and help from each screen, the translate button, the test and homework load warning, contributor docs and runbooks, custom roles, notification settings, the new school year rollover, OneRoster export, the system health screen, the progress charts ("How am I doing" for students and parents, "Class at a glance" for teachers), and the permanent student record rules.

**Done means:**

- Every pilot-school teacher, student and family uses school-os for grades, attendance, messages, schedules, Hifdh and report cards.
- Teachers stop using Google Classroom for grades. School Pro is still used for billing and admissions only.
- Each upgrade is tested by restoring a backup of the previous version.
- At least one other school runs school-os on its own install.
- The feedback button is removed at the end of beta.

## 1.0

**Who uses it:** any school. A release candidate (`1.0.0-rc.N`) comes first and goes to the same schools as beta.

**What is in it:**

| Order | Module | Headline features | Pain it removes |
|---|---|---|---|
| 7 | `report-cards` (rest) | Transcripts with credits and three GPAs; Bright Futures checklist; service hours log; test scores (scholarship test, SAT, ACT, CLT, PERT); certificates | High school transcripts and Bright Futures tracking done by hand |
| 8 | `billing` | Fee schedule; family accounts; payment plans; online payment; scholarship portion; discounts, deposits, refunds and late fees; aftercare and summer billing; receipts and year-end statements; donations on the family record; money report; export to accounting software | Chasing payments; checking scholarship payments by hand; money tracked in several places |
| 9 | `admissions` | Online application; review queue; accepting a student creates the records; re-enrolment | Application data retyped after acceptance |
| 10 | `behaviour`, `health`, `documents`, `state-reports` | Incident log with parent notice; health records; one document library and online forms; Florida and scholarship report numbers | About 12 copies of the incident form; paper health records; state reports built by hand |
| — | `lesson-planning` | Weekly lesson plans and principal review | Lesson plans now in School Pro |
| — | `quizzes` | Auto-graded quizzes that send scores to the gradebook | Quizzes in Google Forms outside the gradebook |
| — | `reports` | A school dashboard | Numbers gathered by hand |

Also in 1.0: agent-ready actions through an MCP server, "ask about my class", bulk changes and reports by agent, the school agent policy and the in-app helper (with the agent safety rules); AI drafting help under the same rules; LTI 1.3 for one tool the school already uses; e-signature permission slips, the public API and webhooks, late and missing rules, rubrics with "strengths and weak spots", conference booking, and parent updates to their own details.

**Done means:**

- The pilot school stops using School Pro.
- The promises in [releasing.md](releasing.md) hold: data survives every upgrade, and the admin command line, integrations and module manifests keep their shape.
- A new school installs and runs school-os from the documentation, without help.
- The project is open source under AGPL-3.0, and outside contributors can follow the contributor docs.
- Known limits are listed in the release notes.

## Later

**Who uses it:** schools that ask for these features after 1.0.

**What is in it:**

- **Learning tools:** more LTI 1.3 tools, course and quiz import and export, question banks, discussions, standards-based grading, group assignments.
- **Google and Microsoft:** Google Classroom sync, Google Calendar push, the `microsoft-365` module, other sign-in providers.
- **Editing files in the app:** possibly, free open-source editors for documents, sheets and slides (the ArtCraft apps), if a trial passes ([#1014](https://github.com/Today20092/school-os/issues/1014)).
- **Messages:** the `sms-whatsapp` module for ordinary texts and WhatsApp, and an optional Zulip connector. [Staff Hub](communications/README.md) is the planned built-in staff workspace.
- **Attendance:** pickup and early dismissal notices, if the school wants them.
- **Staff work:** the `projects` board, if it is decided (it may come in beta instead).
- **School-specific:** Hifdh page markup.
- **Office:** custom reports, class analytics, visit booking, vaccination and medication logs, positive behaviour notes.
- **Smaller modules:** `volunteers`, `library`, `cafeteria`.
- **Hosting:** a live OneRoster API and a store-installed phone app, if parents need one.

**Done means:** each feature here gets its own done line when a school asks for it and it moves into a release.
