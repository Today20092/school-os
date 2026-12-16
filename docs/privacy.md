# Privacy rules

How school-os protects student and family data: who sees what, how long records are kept, photo consent, and what to do after a breach. The decisions are in [ADR 0007](adr/0007-privacy-defaults.md) and issue #24. The legal reasons and sources are in [the privacy research note](research/2026-12-08-privacy-rules.md). This is not legal advice: an attorney must review it before the pilot.

Status: draft. "Enforced now" means the server (`apps/server`, rules in `src/access.ts`) already enforces the row and has a test. Everything else is still to build.

## Who sees what

"Own" means the person's own record, or their own child's. "Class" means students in sections the teacher teaches this term, including co-teachers. Every cell is a permission. A school can narrow any cell. Widening a cell past this table shows a warning in settings and writes an audit log entry. The Principal, Office and Billing columns are the starting staff roles; a school can add its own ([#285](https://github.com/Today20092/school-os/issues/285)). A teacher's own classes and a parent's own children never depend on a staff role.

| Data | Principal | Office | Billing | Teacher | Parent | Student |
| --- | --- | --- | --- | --- | --- | --- |
| Name, grade, class list, photo | All | All | Name and grade only | Class | Own; classmates' names only in shared class spaces | Own; classmates' names in class |
| Family contacts | All | All | Billing contact only | Class (phone and email) | Own | No |
| Custody and pick-up limits | All | All | No | Class: a flag, with the office as contact | Own | No |
| Attendance | All | All | No | Class | Own | Own |
| Assignments, grades, feedback | All | All, **read-only** (#26) | No | Class | Own | Own |
| Report cards and transcripts | All | All | No | Class, current term | Own | Own |
| Health notes and allergies | All | All | No | Class: alert flag and care steps only | Own | Own (read) |
| Quiz accommodations, such as 504 or IEP extra time (#201) | All | All, read-only | No | Class | Own, as their own time, attempts and due date | Same as Parent |
| Discipline notes | All | All | No | Own entries, plus class flags | Own, once shared | Own, once shared |
| Messages | Threads they are in; others need a recorded reason | Same as Principal | Threads they are in | Threads they are in | Threads they are in | Threads they are in |
| Emergency alerts (#23) | Send | No | No | No | Receive | No |
| Student import (#22) | Yes | Yes | No | No | No | No |
| OneRoster export to learning tools (#35) | Yes | No | No | No | No | No |
| Full school data export (#132): an explicit list of record tables, audit-logged with the files it gave; sign-in secrets, notices and uploaded files are left out. Private messages, and the audit entries that give a reason for opening a thread, go in only when the principal writes a reason; the audit entry records it and that messages were included (#283) | Yes | No | No | No | No | No |
| Projects board (#31) | Everything | See all, add; edit and move own or helped | Same as Office | Same as Office | No | No |
| Calendar feed (#36) | Own | Own | Own | Own classes | Own children, named | Own |
| Calendar feed switches (#36): private feeds off school-wide or by role, public feed on or off | Yes | No | No | No | No | No |
| Invoices and payments | All | View only | All | No | Own | No |
| Audit log | All | Own actions | Own actions | Own actions | Disclosures of own child's record | No |
| School settings and roles | All | No | No | No | No | No |

Also:

- Students under 13 have no student-to-student messages. A school can't turn this on for them.
- A former student keeps only permanent-record fields, seen by the Principal and the Office.
- A teacher may opt in on the in-app calendar to section events across grades, including class work and due dates. Personal events remain visible only to their owner; the calendar feed remains limited to the teacher's own classes.
- The help site and the admin settings both show this table, generated from the same permission definitions.

### Enforced now

| Rule | Test |
| --- | --- |
| A parent sees only their own children; a student only themself | `apps/server/src/contract-suite.test.ts`: "gives a parent their children and a student themself" |
| An unknown viewer gets nothing | `apps/server/src/contract-suite.test.ts`: "refuses no session and an unknown viewer" |
| A staff role limited to grades or classes reaches only those; an ability for the whole school (`SCHOOL_ABILITIES`) does nothing through a limited role | `apps/server/src/security.test.ts`, `packages/contract/src/abilities.test.ts` |
| A teaching assistant (the ready-made role) sees the class list, attendance and assignments of their own classes, and no grades, students' work or family messages | `apps/server/src/security.test.ts`, `apps/web/e2e/server.e2e.ts` |
| Being in a staff group gives its roles and leaving ends them on the next request; full access never comes from a group, and a role that manages roles only from one filled by hand | `apps/server/src/security.test.ts`: the groups tests (issue 382) |
| Someone who manages roles can't import themselves as a class's teacher, or move a class they teach to another grade; full access can | `apps/server/src/security.test.ts`: the import test (issue 407) |
| A role past the table above needs a confirmation and is logged; someone who only manages roles can't change their own access or give full access; someone always keeps full access | `apps/server/src/security.test.ts` |
| Each role and admin set sees only its own menu entries | `apps/web/src/menu.test.ts` |
| Messages: a conversation holds at most one family | `apps/server/src/communication.test.ts`: "starts one thread per household, so a separate-household guardian is alone with the teacher" |
| Full export: private messages and the reasons for opening threads go in only with a written reason, which the audit entry records | `apps/server/src/exports.test.ts` |
| Projects: staff only (no student details on cards) | the projects manifest roles; the card form's warning |
| Calendar: a teacher sees their own classes, a parent their children's, the office school and grade events; personal events only their owner | `apps/server/src/communication.test.ts`: each person's calendar, pinned in its snapshots |
| Conferences: a parent sees their children's teachers' open times and only their own children's bookings, never another family's; a booking shows only on the teacher's and that family's calendar | `apps/server/src/contract-suite.test.ts` (conferences), `apps/server/src/communication.test.ts`: "puts a booked conference on both calendars, and a teacher's cancelling messages each guardian (issue 303)" |
| Calendar feed: a parent's names each child, with no grades; the public feed names no students; a class feed only for people in it | `apps/server/src/communication.test.ts` (feeds) |
| Grades, work and attendance: a parent sees only their children, a student only themself; Billing sees none, and no class lists. Students and parents see a score only once the teacher posts it | `apps/server/src/security.test.ts`: "parents see only their own children, and a second home sees no custody note", "the gradebook, grades, to-do and to-grade refuse everyone outside the rules (issue 129)" |
| A teacher opens, grades and takes attendance only in their own classes; the principal grades any class; the office reads but can't change grades | `apps/server/src/security.test.ts`: "the gradebook, grades, to-do and to-grade refuse everyone outside the rules (issue 129)" |
| Quiz accommodations: only the class's staff see the list; a student or parent sees only that student's own time limit, attempts and due date, never a classmate's | `apps/server/src/server.test.ts`: "starts one attempt at a time and keeps it, with codes, limits, accommodations, the log and marks" |
| Assignments: students and parents see scores and comments only once the teacher posts them; a stored file downloads only through the assignment or submission that links it, for people who may see that record | `apps/server/src/server.test.ts` (assignments) |
| Assignments: work a teacher schedules for a later day stays hidden from students and parents (their assignment page, to-do list, units and grades) until that day; a copy to another class takes none of the original's students' own due dates | `apps/server/src/server.test.ts` (issue 198) |
| Gradebook: a held score reaches the class's teachers but never the student's or parent's grades; a changed score is audit-logged | `apps/server/src/server.test.ts`: "families see a grade only once posted, and every score change is audited (issue 129)" |
| Attendance: only the class's teachers, a covering substitute and the office take it; the office corrects a past day only with a reason, audit-logged; only people who keep the register export it | `apps/server/src/attendance.test.ts`: "only the class's teachers, a substitute covering today, and the office may take it", "the office corrects a past day with a reason, audited, and exports the register" |
| Messages, announcements and calendar feeds: a thread holds one household; a class announcement reaches only its families; a private feed, and each class feed, works only by its own current secret link and stops when the person leaves the class; the public feed is off until the principal turns it on and names no students; the principal can turn private feeds off school-wide or for a role, which kills those links at once | `apps/server/src/communication.test.ts` |

The rules for imports, alerts, exports and permissions come with each area's port to the new data model, each with its test.

A person can hold several roles (#119): a teacher who is also a parent sees their own child only as a parent, never with staff powers (`contract-suite.test.ts`: "a teacher-parent gets no staff powers over their child's other classes"). A person can also hold no role (#284): staff a staff import adds start with none, see only a "No access yet" page, and the server refuses them every procedure but their own account and language (`security.test.ts`: "staff with no role see who they are and nothing else"). Only the principal gives or takes the teacher role, on the Permissions page, and each change is logged. The server's audit log records permission changes, cover grants and host access (#123), changed grades (#129) and attendance corrections (#130).

Unsent attendance marks stay in the teacher's browser (`localStorage`, per class and day) so a refresh or a dropped connection keeps them (ADR 0003). They hold student IDs and statuses, no names. A student's answers to an open quiz attempt, and its leave-the-tab log, stay in the same way, per attempt, until the hand-in reaches the server (issue 522). Every draft belongs to the signed-in person, so on a shared device nobody sees another person's, and signing out wipes them all (`apps/web/src/lib/device.ts`).

Not built yet: emailing the person whose permissions changed, health, custody, discipline and billing data. On the server, every score change writes a `grade.changed` audit entry (issue 129) and every attendance correction an `attendance.changed` one (issue 130). Changing the calendar feed switches writes `feeds.changed` (issue 218).

## Retention

Defaults from ADR 0007. A school can shorten any period and lengthen it within limits. Each module declares its record kinds and periods in its manifest; one nightly purge job in core deletes what is due.

| Record | Kept for |
| --- | --- |
| Permanent record (identity, parents' names, enrollment dates, yearly attendance totals, final grades, graduation) | Permanently |
| Daily attendance marks | 3 school years, then only the yearly totals |
| Assignment grades and gradebooks | 3 school years after the course ends |
| Student submissions | 1 school year after the course ends; students can export first |
| Health notes | While enrolled, then 7 years |
| Messages and announcements | 2 school years |
| Emergency alert reports | 2 school years, like messages |
| Photos and media | 1 school year, unless saved to a yearbook album |
| Disclosure log | As long as the student record exists |
| Routine access log | 3 years |
| Breach records | 5 years |
| Accounts of people who left | Disabled at once; personal data deleted after 1 year, except permanent-record fields |
| Saved answers to resent changes (`idempotent_request`: who sent which change, and the reply) | 30 days; the server deletes older ones whenever a change comes in |
| Unexpected errors (`incident`: code, time, route with IDs masked, error name, stack frames; never a person, an error message or a query value) | 90 days; the server deletes older ones whenever a new one is saved |
| Feedback notes (who sent it, the note, the page without its query, and the error code, version, language and screen size) | 90 days; the server deletes older ones whenever a new one is saved |
| Uploaded import files (CSV) | At most 30 days after the import (owner, 2026-12-10); a school can shorten it. Today the server keeps none: it reads the CSV from the request and keeps only the imported records, where each came from (`import_ref`: source and source ID), and the audit entry (who, when, source, file name, counts) |

How deletion works:

- Principals get a notice 30 days before a purge, with an "Export first" button.
- Deletion has two steps: hidden at once, purged 30 days later. Backups age out on their own cycle (proposed: 35 days).
- Nothing is purged during a legal hold or while an access request is open.
- When a parent asks for deletion, everything goes except permanent-record fields and required logs, and the parent is told what was kept and why.

## Photo consent

Proposed, needs the owner's OK. Each student has one of three states, set by a guardian or the office:

| State | Meaning |
| --- | --- |
| Allowed | School use and public, for example the school website |
| School only | Inside school-os and printed school materials, not public |
| No photos | No photos of this student are shown to other families |

Until a guardian answers, a student counts as **School only**. Each change is logged. The wording parents see is still open.

## Processors

Every outside service that receives family data is listed on the school's parent notice page. Each one needs a signed agreement first (school use only, no training, no ads, deletion on request, breach notice within 10 days).

| Processor | Data sent | Used by |
| --- | --- | --- |
| SMS: Twilio, when the host sets its keys | Guardian mobile numbers and the alert text | Emergency alerts (#23, #124) |
| Email: the host's SMTP server (`SMTP_URL`) | Names, email addresses, notice text, one-time sign-in links | Notices, sign-in links, messages, announcements (#124) |
| Web Push: the browser maker's push service (Google, Apple, Mozilla) for each device a person installs the app on | The notice title and text, and the device's push address | Notices (#124) |
| Rostering tools via Clever or ClassLink (#35) | Names, usernames, class lists, roles; email and parents only if switched on | OneRoster export |
| Calendar apps (Google, Apple, Outlook) | Event titles and times, due-date titles with a child's first name | Calendar feed (#36) |
| AI vendors | None: AI features are off by default | — |

## Breach response plan

Draft runbook. The named contacts are open questions for the owner.

| Role | Who |
| --- | --- |
| School contact | _To be named by the school_ |
| Host contact (hosted service) | _To be named_ |
| Attorney | _To be arranged before the pilot_ |

1. **Contain (hour 0).** Revoke all sessions and keys with the admin command (#11). Keep the logs. Open an incident record with the time of discovery: in Florida the 30-day clock starts when a breach is found or suspected.
2. **Scope (days 1 to 5).** Which schools, people and fields. Whether the data was encrypted. Whether it includes legal "personal information" such as health notes, logins or ID numbers. Query the audit log for what that time window touched.
3. **Tell the school (by day 10).** The hosted service tells each affected school, with everything it needs to send its own notices.
4. **Decide notices (by day 20).** Families by email and mail. The state Attorney General if 500 or more residents are affected; credit bureaus if more than 1,000. Check other states' rules for out-of-state families. If no notice is sent, write down why and keep it for 5 years.
5. **Notify (by day 30).** Say when it happened, what was accessed, what we are doing, and who to contact.
6. **Review.** Root cause, fixes, and an update to the written security program.

## Open questions

- Photo consent: three states, unknown counts as School only? And the wording parents see.
- Backups ageing out after 35 days?
- Who is named in the breach runbook?
- Not checked yet: whether a nonprofit private school counts as a "commercial entity" under Florida breach law; whether a self-hosting school is a COPPA operator; HIPAA for nurse notes; billing retention.
- Who arranges the attorney review before the pilot?
