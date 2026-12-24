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
| Changing grades once their quarter has closed ([#893](https://github.com/Today20092/school-os/issues/893)): scores, final grades, and the points, category and dates of the work. Staff who read a class's gradebook see the names of who may; families don't | Yes, unless the school lets no one | No, unless a role gives `changeClosedGrades` | No | No, unless a role gives it or the school lets teachers, in their own classes | No | No |
| Report cards and transcripts | All | All | No | Class, current term | Own | Own |
| Health notes and allergies | All | All | No | Class: alert flag and care steps only | Own | Own (read) |
| Quiz accommodations, such as 504 or IEP extra time (#201) | All | All, read-only | No | Class | Own, as their own time, attempts and due date | Same as Parent |
| Discipline notes | All | All | No | Own entries, plus class flags | Own, once shared | Own, once shared |
| Changing who is in a group (#963): find, add and remove students; delete a group and undo it | All | All, where the school gives the role `manageGroups` | No | Open groups they run, while the school lets them: add only students they already see | No | No |
| Groups that aren't classes (#483): who is in a group; a private kind, such as a support group, shows teachers only their class's students unless they run it | All | All | No | Groups they run and open groups; otherwise their class's students only | Own | Own |
| A group's attendance (#511), off until the school and the group turn it on; kept apart from the daily register, with no notice to families | Through the school's export; in a group only a student's own parent runs, that student's marks ([#815](https://github.com/Today20092/school-os/issues/815)) | Same as Principal | No | Groups they run | No | No |
| Messages | Threads they are in; others need a recorded reason | Same as Principal | Threads they are in | Threads they are in | Threads they are in | Threads they are in |
| Staff notices (#566): post to all staff, any staff group or a group's staff (`postAllStaff`); a staff group's notices and channel only while in that group (`postStaffChannel`, the starting Department head role); make Staff Hub channels (`createStaffChannels`). Being in a group gives none of these; starting and replying to topics is not publishing | All | All staff and any group | No | No, unless the school gives them a role | No | No |
| Staff Hub conversations ([#398](https://github.com/Today20092/school-os/issues/398)) | Joined conversations only | Joined conversations only | Joined conversations only | Joined conversations only | No | No |
| Moderate joined channels (`moderateStaffChat`). A creator can manage their own channel while they hold creation rights. A report requires an independent reviewer with `overseeMessages` and a recorded reason. Redaction from a case also requires moderation. | Yes, including case export with a recorded reason and legal holds | Review only | No | Only by explicit grant | No | No |
| Emergency alerts (#23): the text families were sent. Staff see it in the app unless the school setting was off when it was sent (#734); then only those who may read every notice (`readNotices`) find it. Who it didn't reach, and other delivery results, stay with whoever sends alerts | Send | Read in the app | Read in the app | Read in the app | Receive | Read in the app |
| Safety drills and training log (#485): kind, date, time, who ran it, minutes, notes, who recorded it. No student data | Yes | No, unless the school gives the role `recordDrills` | Same as Office | Same as Office | No | No |
| Drill and training attendance and follow-up actions (#541): who was marked present, who marked them, each staff member's follow-up action, and the report of who missed. Staff data only | All | Own, unless the school gives the role `recordDrills`: then all | Same as Office | Same as Office | No | No |
| Students list and each student's page (#946): every student, those who left included, with parents' names, brothers and sisters, and classes with teachers. Needs `managePeople`. A parent's phone and email show only with `keepRegister` too, and only while the parent and student are at the school. No custody or pick-up details | All | All | No | No | No | No |
| Messages stopped between the school and one guardian about one child, and the reason ([#789](https://github.com/Today20092/school-os/issues/789)): seeing it and changing it are the same permission, `setNoContact`, which needs `managePeople`. Nobody sees or changes it for their own child. A teacher sees only that the person can't be written to. See [Stopped messages](#stopped-messages-with-one-parent-about-one-child) | All | All | No | No | No | No |
| Student import (#22) | Yes | Yes | No | No | No | No |
| OneRoster export to learning tools (#35) | Yes | No | No | No | No | No |
| Full school data export (#132): an explicit list of record tables, audit-logged with the files it gave; sign-in secrets, notices and uploaded files are left out. Private messages, and the audit entries that give a reason for opening a thread, go in only when the principal writes a reason; the audit entry records it and that messages were included (#283). Records of stopped messages and their audit entries go in only for someone who may set it (#789) | Yes | No | No | No | No | No |
| Projects board (#31) | Everything | See all, add; edit and move own or helped | Same as Office | Same as Office | No | No |
| Staff links on the home page (#486) | Add and remove; see all | Same as Principal | Links for all staff and their groups | Same as Billing | No | No |
| Calendar feed (#36) | Own | Own | Own | Own classes | Own children, named | Own |
| Curriculum standard sets ([#606](https://github.com/Today20092/school-os/issues/606)): import, update, download, turn on or off (`manageStandards`). Public or school-written text, no student data | Yes | No, unless the school gives the role `manageStandards` | Same as Office | Same as Office | No | No |
| Curriculum standards on units and assignments ([#607](https://github.com/Today20092/school-os/issues/607)): see them wherever the unit or assignment itself shows, and tag them if you may edit it. No student data | See and tag, any class | See | No | See and tag, own classes | See, own children's work | See, own work |
| A class's standards coverage ([#608](https://github.com/Today20092/school-os/issues/608)): each standard as assessed, taught, planned or not covered, with its units and assignments. "Assessed" says only that a grade exists: no names, scores or counts of students | Any class | Any class | No | Own classes; not an assistant or a substitute | No | No |
| Shared calendar events (#360): add, change and delete school, grade and class events; each audience sees its events, as do those who manage them; school-wide ones go on the public feed when it is on | Yes | Yes | No | No | No | No |
| Group meetings on the calendar (#510): each meeting of a group with a schedule, on the calendar and private feed of its staff, its students and their families; someone who already sees a student sees that student's groups on that student's calendar | Own | Own | Own | Groups they run | Own children's groups | Own groups |
| Calendar feed switches (#36): private feeds off school-wide or by role, public feed on or off | Yes | No | No | No | No | No |
| Lunch orders (#487) | All, with the menus | All, with the menus | Own lunch | Own lunch | Own children's | No |
| Invoices and payments | All | View only | All | No | Own | No |
| Audit log | All | Own actions | Own actions | Own actions | Disclosures of own child's record | No |
| School settings and roles | All | No | No | No | No | No |

Also:

- Students under 13 have no student-to-student messages. A school can't turn this on for them.
- A former student keeps only permanent-record fields, seen by the Principal and the Office.
- A conversation about a child is for that child's own parents and guardians ([#972](https://github.com/Today20092/school-os/issues/972)). Being in the same family isn't enough: a parent who joined it for one child never gets messages about a brother or sister who isn't theirs. Old conversations follow the same rule. See [Conversations about a child](#conversations-about-a-child).
- Families of a student who left get no more news ([#925](https://github.com/Today20092/school-os/issues/925)). See [When a student leaves](#when-a-student-leaves).
- A teacher may opt in on the in-app calendar to section events across grades, including class work and due dates. Personal events remain visible only to their owner; the calendar feed remains limited to the teacher's own classes.
- The help site and the admin settings both show this table, generated from the same permission definitions.

### Conversations about a child

The rule is fixed in the code, because it protects a child's privacy. The server applies it when it chooses who gets a message, and again on every read, reply, count, search and notice.

- A conversation about a child is open to that child's own guardians and to the staff member who started it. A guardian's link decides, not the family record, and a link added or removed counts from the next request.
- A notice of a message goes with the conversation: someone who can't read it any more no longer sees the notice, and an email or phone notification still waiting isn't sent.
- A guardian who isn't the child's can't find an older conversation about them, even one they wrote in. The people still in it keep seeing those messages with the writer's name. Staff see who a reply reaches now.
- A message to several children of one family makes one conversation only when they have the same guardians. Otherwise each group of children with the same guardians gets its own. A guardian must be allowed to see every child it is about, so losing the link to one of them closes it. Conversations started before migration 0078 know only their first child, so for those only that child's link counts. Stopping messages with one parent hides more of them: see below.
- A conversation about no particular child stays with everyone in it.
- Separate homes still get separate conversations. When the records of two brothers or sisters disagree about whether a guardian lives apart, the guardian counts as living apart. Conversations already shared stay as they are. A guardian who takes no school notices still gets personal messages.
- What is for the whole family stays with the family: emergency alerts, school-wide announcements and the count of families an announcement reaches. Those say nothing about one child.

### Stopped messages with one parent about one child

The office can close every conversation about one child to one of the child's guardians, for example after a court order (#789). It is set on the student's page, with a reason, and the page says what will change before it is saved. The software never sets it by itself: a custody note, a pick-up limit or separate homes change nothing here.

- That guardian can't start, find, open, count, search, answer or be told about a conversation about that child, old ones included. To them it is as if there were no conversation. A conversation about several children closes if it is about that child too. This holds when the guardian also works at the school, even for one they started.
- The rule is part of the one that decides who is in a conversation (`inConversation` in `apps/server/src/access.ts`), so every read, reply, count and search uses it, and a waiting notice, email or phone notification is checked again right before each one goes out. Saving it waits for a reply or a new conversation already being saved; anything later finds it closed. An email or phone notification already sent can't be taken back.
- Conversations from before migration 0080 that name one child or none can be about a child they don't name; one that names more names them all. Those close if that child has been in the conversation's class: when it names a child, only for a child of the same family, so it can close one that is only about a brother or sister; when it names none, for any child of that class. A place in the class that starts later doesn't count. One with no class and no child named stays open. The page says so before saving.
- Their conversations about other children stay open. Everyone else keeps theirs, nothing is deleted, and turning it off brings everything back, with the messages written meanwhile.
- Teachers see "You can't write to" and the name, the same words as for a guardian who left the school. The restriction and its reason are never sent to teachers, to the guardian or to the family. Only people with `setNoContact` see them, on the student's page and in the audit log, which records every change. Someone it closes a conversation to doesn't see the log's entries about opening it either, since their reason can quote it.
- It closes conversations only. Emergency alerts, school news, absence and other notices, grades, attendance and conference booking stay as they were for that guardian. When a conference is cancelled, they get the school's plain notice instead of a message from the teacher. When the teacher is that guardian, the whole family gets the plain notice.
- Restoring a backup brings back the restrictions of that day. One set after the backup is lost, so check them after a restore. A backup from before this existed gives the Office role the permission, as the upgrade did.

Question for the school's lawyer, not advice: hiding a conversation doesn't end a parent's right to ask for the child's records, so the office answers such a request separately. Is hiding old conversations, and not only stopping new ones, right?

### When a student leaves

A student has left from their leaving date, by the school's time zone, or at once when their account is disabled (`disable-person`). Those who manage people set the date on the student's page, where it is shown as the last day at school; the host can with `school-os admin set-leaving-date`. "Came back to school" clears the date, and `enable-person` clears it and unlocks the account: clearing a date never unlocks one. A class enrolment that ends is not leaving: the student is still at the school.

From then on, one rule (`atSchool` in `apps/server/src/access.ts`) applies to every feature, and the notice store and delivery apply it again whatever a feature listed:

- The student gets no notice of any kind, in the app, by email, by text or on a phone.
- Nobody gets school, grade, class or group news through that student: announcements, the memo, emergency alerts, surveys, absence notices, group meetings, shared calendar events, open conference times, lunch ordering, and class units and syllabus. Reach lines and alert counts leave them out.
- A parent or guardian keeps all of it for a child who is still at the school. With none left, they also get no school-wide news. Staff keep their staff news whatever happens to their children.
- The parent still reads the records of the child who left: grades, work, attendance and reports.
- Saving the date cancels the student's conferences and lunch orders after the last day, and no new ones can be booked or ordered. The teacher of a cancelled conference is told, and that child's parents who get the child's notices get a notice from the school by email and on their devices (not a message in the teacher's name): the teacher, day and time, without the child's name, the leaving or its reason. Both are told again when it is booked again; nothing is sent about a time already past. Moving the date later or "Not leaving" books again what was cancelled, unless the time was taken since.
- Only those who manage people, the whole school, set or clear the date; a role limited to some grades can't. The audit log records who changed it, for which student, and both last days.
- Staff whose role starts conversations still find the family under "New message"; a teacher no longer does (#947). Existing conversations stay open to both sides. Saving the date cancels only what is after the last day: an earlier conference stays on both calendars and on Conferences, where the parent can cancel it, and `disable-person`, which sets no date, cancels nothing.
- The reason (graduated, moved away, another school, other) is optional. Only people who manage people see it, on the student's page. It is in no export, webhook, notice or audit entry. It is deleted when the date is cleared; the previous value is kept only so Undo can take back the last change, until the next change to that student's date.
- What one child's leaving closes is closed on that child's page only: the family's school-wide news still shows there while another child attends.
- Home says the child has left and asks for nothing about them (work due, missing work, today's absence), and Grades and class pages keep missing work as a record without asking for it; Units and Discussions say why they are closed. Children still at the school are listed first.
- The student is off the class list, registers (class and group), gradebook, class averages, "to grade", "falling behind" and group lists (#947). Registers and grading periods from before still show them: a past quarter lists everyone who was there for any part of it, disabled since or not. Work due before they left stays open to correction, and the running quarter's gradebook lists those who left during it under "Left the school", for their final grade. No new turn-in, score or mark is saved for a day from the leaving date on. Membership rows are kept, so clearing the date puts them back.
- Who may see the class roster finds them under "Left the school" with their last day, and those who may see the class's work can open it. Before the date, the roster shows "Leaves" and the last day, to that class's staff only. No reason is shown.
- Pages also hide older news they got only through that child, such as the old grade's announcements, and school-wide news once no child is left. A disabled account has no date to tell old from new.

### Enforced now

| Rule | Test |
| --- | --- |
| Only group managers, or those who run an open group while the school allows it, change its students; a runner finds and adds only students they already see; a private group's name never goes by email or push; the family message follows the child's notice setting, and a guardian whose messages are stopped still gets it, as with other school notices (#963) | `apps/server/src/group-students.test.ts`, `apps/web/e2e/journeys.groups.e2e.ts` |
| Only who runs a group, or manages groups, calls off a meeting. Its students, the parents who get notices and the other people who run it are told; a parent reads only their own children's names, and no name or reason goes by email or push, nor a private group's name. Putting it back reaches only people who were told (#964) | `apps/server/src/group-call-off.test.ts`, `apps/web/e2e/journeys.groups.e2e.ts` |
| A student who left gets no notice, and nobody gets school, grade, class or group news through them; a parent keeps their records and their personal messages (#925) | `apps/server/src/departed.test.ts`, `apps/web/e2e/journeys.departed.e2e.ts` |
| A student who left is off today's class lists, registers, gradebook and group lists, nothing new is saved about them for later days, and clearing the date restores them (#947) | `apps/server/src/departed-lists.test.ts`, `apps/web/e2e/journeys.departed.e2e.ts` |
| Students list and a student's page (#946): only `managePeople`; anyone else is refused whether or not the student exists. Parents who live apart are never listed as one household, no custody details are sent, and contact details follow who already sees them. The search text travels by POST and stays out of the address and browser storage | `apps/server/src/students.test.ts`, `apps/web/e2e/journeys.students.e2e.ts` |
| A parent sees only their own children; a student only themself | `apps/server/src/contract-suite.test.ts`: "gives a parent their children and a student themself" |
| An unknown viewer gets nothing | `apps/server/src/contract-suite.test.ts`: "refuses no session and an unknown viewer" |
| A staff role limited to grades or classes reaches only those; an ability for the whole school (`SCHOOL_ABILITIES`) does nothing through a limited role | `apps/server/src/security.test.ts`, `packages/contract/src/abilities.test.ts` |
| A teaching assistant (the ready-made role) sees the class list, attendance and assignments of their own classes, and no grades, students' work or family messages | `apps/server/src/security.test.ts`, `apps/web/e2e/server.e2e.ts` |
| A grade in a closed quarter changes only for the people the school chose, whichever way the change comes in; a hand-in after the close is kept and moves no grade; a save or an import that waits while the choice or a role changes follows the new one; each correction and each change of the setting is logged | `apps/server/src/closed-periods.test.ts` |
| Being in a staff group gives its roles and leaving ends them on the next request; full access never comes from a group, and a role that manages roles only from one filled by hand | `apps/server/src/security.test.ts`: the groups tests (issue 382) |
| Someone who manages roles can't import themselves as a class's teacher, or move a class they teach to another grade; full access can | `apps/server/src/security.test.ts`: the import test (issue 407) |
| A role past the table above needs a confirmation and is logged; someone who only manages roles can't change their own access or give full access; someone always keeps full access | `apps/server/src/security.test.ts` |
| Each role and admin set sees only its own menu entries | `apps/web/src/menu.test.ts` |
| Command palette and School map (#476, #628, #687). Return up to ten results. Check the original record’s access rules before ranking, excerpts, suggestions or links. Recheck recent items and validate again at the destination. A denied lookup looks like a miss. A parent can find their children, never a classmate through a child's roster. Household conversations stay between participants. Staff Hub checks membership, message history, edits and deletions. | `apps/server/src/search.test.ts`, `apps/server/src/search-quality.test.ts`, `apps/server/src/staff-hub.test.ts` |
| Search text travels by POST. Keep it out of logs, replay records, URLs and persistent browser storage. Clear the query and results when the palette closes. Keep up to six recent record references in component memory for the current viewer, with no titles or snippets. A failed refresh clears old results. | `apps/server/src/security.test.ts`, `apps/web/src/screens/palette-search.test.tsx` |
| Nicknames (#684). A person may add or withdraw their own. Staff who manage people can name records they can manage. Suggestions remain hidden from search until approved. Record who added, approved or revoked a name and when. A nickname never grants access. | `apps/server/src/nicknames.ts`, `apps/server/src/search.test.ts` |
| Decision sources (#688). The resolver selects messages in the topic. A resolution and its history retain the references, without a separate copy of a message. Show a link and excerpt only if that revision is still readable. | `apps/server/src/staff-hub.test.ts` |
| Text from uploaded files inherits the file's audience. The school database keeps the extracted text in `file_text` for local search. Restrict backups as for the files. Check a readable, current reference before returning any content. File cleanup also removes its text. No external extraction service receives a file. | `apps/server/src/attachment-text.ts`, `apps/server/src/staff-hub.test.ts`, `apps/server/src/server.test.ts` |
| A new message notification, in the app, by email and on a phone, says only who wrote: never the subject, a child's name or the message's words ([#790](https://github.com/Today20092/school-os/issues/790)) | `apps/server/src/communication.test.ts`: "starts one thread per household, so a separate-household guardian is alone with the teacher" |
| Messages: a conversation holds at most one family | `apps/server/src/communication.test.ts`: "starts one thread per household, so a separate-household guardian is alone with the teacher" |
| A conversation about a child, its notices, search results and unread count, and a cancelled conference's message reach only that child's own guardians; the OneRoster export lists only those as the student's parents (#972) | `apps/server/src/shared-family.test.ts`, `apps/web/e2e/journeys.shared-family.e2e.ts` |
| Messages stopped with a guardian about a child: the guardian has no way into a conversation about that child, by list, count, search, link, reply, notice, waiting email, download or a repeated request, and only those who may set it can tell it exists (#789) | `apps/server/src/no-contact.test.ts`, `apps/server/src/security.test.ts`, `apps/web/e2e/journeys.no-contact.e2e.ts` |
| Full export: private messages and the reasons for opening threads go in only with a written reason, which the audit entry records | `apps/server/src/exports.test.ts` |
| A read sent with an Idempotency-Key is never saved: a resend checks access and runs again, and an export or an opened thread is logged again, since the data was given out again (#720) | `apps/server/src/idempotency.test.ts`, `apps/server/src/exports.test.ts` |
| A new webhook's signing secret and a reset calendar feed link are never saved for an Idempotency-Key. A resend runs again and gives a new one; a resent webhook is a second one that also gets events, so delete the extra in the list (#723) | `apps/server/src/idempotency.test.ts` |
| Projects: staff only (no student details on cards) | the projects manifest roles; the card form's warning |
| Calendar: a teacher sees their own classes, a parent their children's, the office school and grade events; personal events only their owner | `apps/server/src/communication.test.ts`: each person's calendar, pinned in its snapshots |
| Conferences: a parent sees their children's teachers' open times and only their own children's bookings, never another family's; a booking shows only on the teacher's and that family's calendar | `apps/server/src/contract-suite.test.ts` (conferences), `apps/server/src/communication.test.ts`: "puts a booked conference on both calendars, and a teacher's cancelling messages each guardian (issue 303)" |
| Staff links: staff only; a link to a staff group reaches its members, and none shows after its last day; pins are each person's own | `apps/server/src/contract-suite.test.ts`: "staff links: staff see theirs until the last day, and pins are each person's own (issue 486)" |
| Curriculum standards (#606): only staff the school gives `manageStandards` see, import or switch sets, and each import and switch is audit-logged. The server opens a pasted link itself, so a private, loopback or link-local address is refused, in the link, in what its name resolves to and in every redirect; a link with a user name or password in it is refused, because links are stored; the read stops at 15 seconds or 15 MB, and the other server's own error text is never shown. The link and what the school imports are stored; no school data is sent to the link | `apps/server/src/standards.test.ts` |
| Standards on units and assignments (#607): only people who may edit the class's work search the school's standards or change tags; everyone else sees them only on a unit or assignment they may already open, so hidden units and work scheduled for a later day show none | `apps/server/src/standard-tags.test.ts` |
| Standards coverage (#608): only people who may read the class's grades (its teachers, co-teachers included, Principal and Office); an assistant, a substitute, a parent and a student are refused, and the answer has no student in it. A teacher or admin whose own child is in the class gets no hidden unit in it, and no count changed by one, as on the Units tab | `apps/server/src/standard-tags.test.ts` |
| Lunch orders: a parent orders and sees only their own children's lunches and staff only their own; only people who manage lunch (Principal and Office) set menus and see every order, and the school chooses whether families and staff may order | `apps/server/src/lunch.test.ts` |
| Calendar feed: a parent's names each child, with no grades; the public feed names no students; a class feed only for people in it | `apps/server/src/communication.test.ts` (feeds) |
| Grades, work and attendance: a parent sees only their children, a student only themself; Billing sees none, and no class lists. Students and parents see a score only once the teacher posts it | `apps/server/src/security.test.ts`: "parents see only their own children, and a second home sees no custody note", "the gradebook, grades, to-do and to-grade refuse everyone outside the rules (issue 129)" |
| A teacher opens, grades and takes attendance only in their own classes; the principal grades any class; the office reads but can't change grades | `apps/server/src/security.test.ts`: "the gradebook, grades, to-do and to-grade refuse everyone outside the rules (issue 129)" |
| Quiz accommodations: only the class's staff see the list; a student or parent sees only that student's own time limit, attempts and due date, never a classmate's | `apps/server/src/server.test.ts`: "starts one attempt at a time and keeps it, with codes, limits, accommodations, the log and marks" |
| Every procedure has an expected answer for a parent, a student, a teacher, the Office, Billing and staff with no role, each asking for a record that isn't theirs; one without an answer fails the test. Signed-out calls and another school's Principal are checked for every procedure too, and a file link, calendar link or session from one school does nothing on another's address (#875) | `apps/server/src/security.test.ts`: "every served procedure answers each person as the table says (issue 875)", "refuses every served procedure without a session", "School B's Principal, naming School A's records in every procedure, reads and changes none of them (issue 312)", "another family's child and another teacher's class stay closed for each kind of record (issue 875)" |
| A class sent to a parent, or to a teacher who teaches its student only in another class, lists only the students they may see, never the class's other student IDs (#875) | `apps/server/src/security.test.ts`: "a parent's or other teacher's view of a class never lists its students (issue 875)" |
| Class discussions: students in the class and those who grade its work post; the Office reads only, like the rest of the class's work (#875) | `apps/server/src/security.test.ts`: "every served procedure answers each person as the table says (issue 875)" |
| Assignments: students and parents see scores and comments only once the teacher posts them; a stored file downloads only through the assignment or submission that links it, for people who may see that record | `apps/server/src/server.test.ts` (assignments) |
| Assignments: work a teacher schedules for a later day stays hidden from students and parents (their assignment page, to-do list, units and grades) until that day; a copy to another class takes none of the original's students' own due dates | `apps/server/src/server.test.ts` (issue 198) |
| Gradebook: a held score reaches the class's teachers but never the student's or parent's grades, nor the score an import first brought; a changed score is audit-logged | `apps/server/src/server.test.ts`: "families see a grade only once posted, and every score change is audited (issue 129)"; `apps/server/src/closed-periods.test.ts`: "families never get the score a file brought, held or posted after a correction" |
| Attendance: only the class's teachers, a covering substitute and the office take it; the office corrects a past day only with a reason, audit-logged; only people who keep the register export it | `apps/server/src/attendance.test.ts`: "only the class's teachers, a substitute covering today, and the office may take it", "the office corrects a past day with a reason, audited, and exports the register" |
| Cover (#121, #732): a substitute gets the class list and the register on the covered days only, never the gradebook. Whoever may arrange cover sees who covers what, names only, and can take it back; the substitute's next request is refused, for days already covered too, and attendance already saved stays. Names already loaded stay on the substitute's device until the page asks the server again. Giving and taking back are both audit-logged with the person, the class and the days | `apps/server/src/contract-suite.test.ts`: "takes cover back: the substitute is refused at once, and a second grant for the class stays (issue 732)" |
| Groups (#483): a private kind's group shows each student only to its staff, people who manage groups, and people who already see that student; an open kind's group shows whole to teachers and people who see every student, and to everyone else (Billing, families) only the students they already see; only manageGroups changes groups or kinds, each change audit-logged | `apps/server/src/groups.test.ts` |
| A group's own page (#962) answers someone who may not see the group exactly as it answers an unknown group; its parent names and "Message the families" come only when the sender runs or manages the group and may already write to every family in it, so a group never widens who a person may write to; each household gets its own conversation | `apps/server/src/groups.test.ts`, `apps/server/src/security.test.ts` |
| Group meetings (#510): only the group's staff, its students and their families get its meetings on their own calendar; managing groups or seeing the group isn't enough; a shared calendar never shows them | `apps/server/src/groups.test.ts` |
| Surveys: an anonymous survey's answers are stored with no person, time or order, and any question fewer than 5 people answered is hidden; only a survey sent as named stores and shows who answered, everyone asked is told first, and students can be asked by name only when the school allows it (#594); no survey's answers reach the audit log, the saved-replay table or the full export; results show only after a survey closes, to staff who run surveys; the results CSV and the printed report hold no written answer and no name; surveys are deleted 2 years after their last day | `apps/server/src/surveys.test.ts`, `modules/surveys/src/csv.test.ts`, `modules/surveys/src/pages/results-report.test.tsx` |
| Posting to staff (#566): the school decides who posts to all staff and who to their own staff groups; a head posts only to the groups they are in today and loses that the moment they leave; nobody posts to staff through being a member, a teacher or sending family announcements | `apps/server/src/communication.test.ts`: "posts to staff only as the school grants: all staff, or a head's own groups (issue 566)" |
| Group announcements (#509): a notice to a group's families reaches only the families of its students as the group stands now, and the people who run it; a notice to its staff reaches only those staff; a reader sees the group's name, never who else is in it, so a private kind's group stays private; only those who send family announcements school-wide pick a group's families, and only those who post to all staff its staff | `apps/server/src/groups.test.ts` |
| Group memo items (#609): only who may post an announcement to a group's families or staff picks it for a memo item; a sent item reaches the group as it stands, by the announcements rule; anyone else, a memo checker or someone who reads every notice included, is given neither the item nor the group unless the Groups page shows them that group (as if the item weren't there), except its own writer, who loses the group's name; no notice names the group; a writer's or checker's printed memo leaves out private groups' items; an item whose group was deleted is held | `apps/server/src/memo-groups.test.ts`, `apps/web/e2e/journeys.memo.e2e.ts` |
| A group's attendance (#511): off until someone who manages groups lets groups take it and the group's owner or a manager turns it on, each switch audit-logged; only the staff who run the group read or take its register, only on its meeting days; it never changes the daily register. When everyone who runs the group is a student's parent, whoever keeps the school's register (Principal and Office) reads and marks that student there, never another one, and each such mark is audit-logged (#815); with one more person running it, they are refused | `apps/server/src/groups.test.ts`: "keeps attendance off until the school and the group turn it on"; `apps/server/src/attendance.test.ts`: "a group only a student's own parent runs" |
| Messages, announcements and calendar feeds: a thread holds one household; a class announcement reaches only its families, and no notice of any kind (an emergency alert included) reaches a guardian who has left the school, nor counts them in an announcement's reach (#537); an emergency alert shows staff its text only, and the school's setting when it was sent decides whether they see it (#734, `apps/server/src/staff-tools.test.ts`); a staff announcement (all staff, or one of the school's staff groups as it stands today) reaches only those staff, never families or students, and never shows in a staff member's view of a child (#492); only a staff notice keeps read marks (who opened it, and when), and only its sender and those who may change any notice see them, never families, students or other staff (#470); all staff may add a weekly memo item unless the school limits that to roles with `contributeToMemo` (a school that had such a role keeps the limit), and only where items are checked first; an item from anyone else than those roles and reviewers stays waiting for a reviewer even after the school turns checking off, by the writer's roles on the day it would be sent, so nobody unchosen ever reaches a reader unchecked; only those roles and reviewers may address a staff group; a memo item reaches only its author and reviewers (and, as a preview, those reviewers) until it is published, then only the readers its audience reaches, the same as an announcement, narrowed to parents or students when the part is for only one of them; a part shows a linked calendar event's day only to readers who see that event, and a button only to readers who can use its page (#856); a reviewer's note goes only to the item's author and those who check, never to a reader, and is cleared when the item is changed or goes out (#481, #858); a removed item leaves every page, search and send, stays on record, and its removal and restoring are audit-logged; only a reviewer undoes a checking action, and a writer only their own removal, never once the memo has gone out (#857); previewing "what people will get" needs the memo's review ability and is worked out for a made-up parent, student or staff member, never a real person; a memo that goes out by itself holds only checked parts where the school checks them (#858); the one notice that an item needs a change goes only to its writer (#858); a private feed, and each class feed, works only by its own current secret link and stops when the person leaves the class; after a memo goes out only a reviewer changes, takes out or puts back a part (#859); readers who had a part that was taken out or narrowed away see only that an item was taken out: a removed part still addressed to them shows its day, and its heading unless the remover turned that off, never its text; a change notice goes only to those the part reaches (and, for a lost part, those it reached), names no part narrowed away from the reader, and gives a linked event's day only to those who see that event: anything about a sent part's past (an old day, "no longer on", the taken-out line, its name, the old day in a notice) reaches only someone who was in the part's audience when it was told and may see that day: each telling keeps the audience and the day together, a day with nothing recorded is shown to nobody, and one query answers the page and the preview (`memo-changes.test.ts` checks this over random chains of changes); a change notice follows the leaving rule below; "Changed" shows only to someone who had the part before that change; each sent part keeps what its readers were last told; changes after sending and the notices about them are audit-logged (#859); the public feed is off until the principal turns it on and names no students; the principal can turn private feeds off school-wide or for a role, which kills those links at once | `apps/server/src/communication.test.ts` |

The rules for imports, alerts, exports and permissions come with each area's port to the new data model, each with its test.

A person can hold several roles (#119): a teacher who is also a parent sees their own child only as a parent, never with staff powers (`contract-suite.test.ts`: "a teacher-parent gets no staff powers over their child's other classes"). A person can also hold no role (#284): staff a staff import adds start with none, see only a "No access yet" page, and the server refuses them every procedure but their own account and language (`security.test.ts`: "staff with no role see who they are and nothing else"). Only the principal gives or takes the teacher role, on the Permissions page, and each change is logged. The server's audit log records permission changes, cover grants and host access (#123), changed grades (#129) and attendance corrections (#130).

Unsent attendance marks stay in the teacher's browser (`localStorage`, per class and day) so a refresh or a dropped connection keeps them (ADR 0003). They hold student IDs and statuses, no names. A student's answers to an open quiz attempt, and its leave-the-tab log, stay in the same way, per attempt, until the hand-in reaches the server (issue 522). Every draft belongs to the signed-in person, so on a shared device nobody sees another person's, and signing out wipes them all (`apps/web/src/lib/device.ts`). Each emergency alert without a definite answer leaves only the time it was started, per sender, until the sender hides the warning about that alert, never its text or who it goes to (issue 738).

The service worker (`apps/web/sw.js`, #450) caches only the app's static files: the page, its scripts, styles, fonts and icons, the same for every person. API, sign-in and file responses never pass through it, so they keep `private, no-store` and nothing personal lands in its cache (`apps/web/e2e/server.offline-shell.e2e.ts`).

Not built yet: emailing the person whose permissions changed, health, custody, discipline and billing data. On the server, every score change writes a `grade.changed` audit entry (issue 129) and every attendance correction an `attendance.changed` one (issue 130). Changing the calendar feed switches writes `feeds.changed` (issue 218). Adding or changing a shared calendar event writes `calendarEvent.saved`, and deleting one `calendarEvent.deleted` (issue 360). Importing curriculum standards writes `standards.imported`, and turning a set on or off `standards.switched` (issue 606).

### Staff conversations

Staff Hub is for work between current staff. Students and guardians cannot look up staff through it. A principal can moderate a channel they belong to. That grant does not make them a participant in every conversation. A channel member count can be larger than the audience for an older topic.

- The server checks membership and the history window on reads, searches, links, downloads and delivery. “Since joining” uses database order so that a new member cannot see an earlier post with the same timestamp. A split keeps the original history window. A merge requires the same readers. A narrower move can remove access. Inviting someone to see earlier work requires confirmation. A link alone never grants access.
- On departure, the school removes private channel invitations and cancels the departing person's scheduled sends. Messages scheduled to that person stop for the sender to review. Giving the person a staff role again does not reinstate those invitations or release the stopped sends. A device that is offline cannot receive a revocation until it reconnects.
- A report lets an independent reviewer with `overseeMessages` inspect that case for a recorded reason. The author, sender and anyone who reported the message cannot review it. Case redaction also requires `moderateStaffChat`. Readers see a removal marker. Reviewers can inspect prior text and the reactions recorded at the time of the report.
- Only a principal can place or release a hold. Case export requires principal access, `exportRecords` and a reason. It excludes the complaint, reporter identity, file storage keys and ballots. Audit entries record the action, actor, target and reason. Keep conversation text out of reasons. The [retention rules](#retention) give messages two school years and media its own period. The general purge job is pending. A hold or an open access request blocks purging.
- In an anonymous poll, readers and the organiser get totals only after voting closes and the minimum turnout is met. The higher of the original and current school minimum applies. The server stores voters separately from ballots, with a link so each person can see their own vote and change it when allowed. Someone with database access could join the two. For feedback that must be stored without a link to a person, use [Surveys](#surveys).
- On a shared browser, turn on shared device mode to stop saving Staff Hub drafts and require a connection to send. Sign-out clears local drafts, unsent changes and cached answers. Session expiry clears the displayed data and keeps unsent work for the same account to recover after signing back in.
- To recheck a draft quotation, a connected device sends the destination, source message ID and edit time. The draft text and selected passage stay on the device. A change to the source removes the quote from the draft and keeps the writer's reply. A scheduled item that can no longer quote its source stays hidden and can be cancelled. Removing a message also removes any automatic title it supplied, including after a merge.
- When a queued quotation changes, the school checks the reply ID against the signed-in sender and the conversation they can still read. If the school already received that reply, the device clears its copy without a failure notice. A colleague cannot use the same ID to check the sender’s receipt.
- After a merge, a draft stays at its original address if the writer can still read the combined topic. The writer must review the readers before sending. A queued send keeps its original request ID so the server can acknowledge an earlier delivery. The server never redirects an unaccepted send. A writer who still has access can recover their own text. A scheduled reply to the old topic stays unavailable and can be cancelled.

See the [staff verification record](communications/staff-verification.md) and [server checks](../apps/server/src/staff-hub.test.ts).

### Surveys

Surveys (issue 484). A survey asks families (each guardian who gets notices), students or staff, optionally by grade. Staff with the "Send surveys" ability (the Principal to start with) send them and read the results.

The sender makes each survey **anonymous** or **named** (issue 594). Anonymous is the default. The choice is fixed when the survey is sent: there is no way to edit a sent survey. Surveys sent before the choice existed stay anonymous.

Anonymous surveys:

- An answer is saved as its own row with a random ID: no person, no time and no order. A separate list records who was asked and whether they answered, for the response rate and one answer each. That list never says what anyone answered.
- While a survey is open, staff see only how many answered. Results show once it closes: otherwise a total that moved right after one person answered would reveal their answer.
- An anonymous survey with fewer answers than its minimum group shows no results; a question fewer people answered than that stays hidden. Above that, staff read each written answer in full, without a name, sorted and not in the order they came. The invite and the survey say so.
- The minimum group is 5. The principal may raise it for the school, never lower it, and each survey keeps the size it was sent with, so changing the rule later can't uncover a closed survey's small groups (issue 516).
- Known limit: someone with direct access to the database (the host, or anyone holding a backup) could match an anonymous answer to a person, because the answer and the mark on the invite are saved together. The app, its API and its exports can't. The owner accepted this limit and chose no extra cryptography (issue 594, which replaces #518).

Named surveys:

- Each answer is saved with the person who gave it. Staff who run surveys see each person's answers by name once the survey closes. The minimum group doesn't apply, since there is nobody to hide.
- The invite (inbox, email and push), the survey's card and the top of the survey itself say that the person's name is shown, before they answer. The page sends back that it said so; the server refuses an answer without that, such as from a page loaded before named surveys existed, and stores nothing.
- Students can be asked by name only when the principal turns on "Allow named surveys of students". It is off to start with, the server enforces it, and turning it off doesn't change surveys already sent. Staff and families can always be asked by name.
- When a person leaves, their named answers stay until the survey is deleted. The purge of departed people's data, not built yet, must cover them. The app has no way to merge or delete a person.

Every survey:

- Answering writes no audit entry, and the server never saves a replay of it (Idempotency-Key), since that would keep the person beside a hash of the answers. Results, like every read, are never saved for replay either, so each request checks access again. Server logs and search never hold an answer.
- The principal may set the youngest grade whose students can be asked. Younger students, and students with no grade, aren't asked; their families still can be. Only someone with full access (the Principal) changes these rules, not a role manager or whoever runs surveys, and each change writes an audit entry. A rule applies to surveys sent after it changes: students already asked can still answer an open survey.
- Staff who run surveys can download a closed survey's results as CSV (issue 517): how many picked each point or option and the percentage, per question. Written answers aren't in it, only how many wrote one, since each is one person's answer; a question the results hide stays hidden. A named survey's CSV holds the same counts and no names: a file leaves the school's control.
- The printed results report (issue 584) holds the same counts as the CSV: written answers are left out, only how many wrote one, and hidden questions stay hidden. A named survey's report has no names either, but its counts can cover one person, so it carries the confidentiality line.
- Survey tables stay out of the full data export (decided in issue 517): the answer rows are single responses, with the person's name for a named survey, and the invites say who answered. The results CSV is how a school keeps a survey's counts.
- A survey, its invites and its answers are deleted 2 years after its last day (`SURVEY_KEPT_YEARS`). The results sheet says until when it is kept.
- Backups hold the whole database, named answers and who gave them included, and a restore brings back each survey as it was sent, anonymous or named.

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
| A called-off group meeting (#964): the day, the reason as typed, and the IDs of the people who were told | Not deleted yet: they come with the purge job. In the full school export |
| A deleted group (#963), with its student list and nicknames, kept so Undo can bring it back; and the last change to each student's place in a group | Not deleted yet: they come with the purge job. No screen shows them, and they are not in the full school export |
| Safety drills and training log (#485) | Not deleted yet: accreditation and state reports ask about past years. A school-set period comes with the purge job. A drill staff remove (#542) is hidden at once with its attendance, keeping who removed it and when, until the purge job erases it. The full school export still includes it, with `removed_at` and `removed_by_id` set |
| Drill and training attendance and follow-up actions (#541) | Kept with the drill it belongs to, as the log is |
| Photos and media | 1 school year, unless saved to a yearbook album |
| Disclosure log | As long as the student record exists |
| Routine access log | 3 years |
| Breach records | 5 years |
| Accounts of people who left | Disabled at once; personal data deleted after 1 year, except permanent-record fields |
| Surveys, who was asked, and the answers | 2 years after the survey's last day; the server's five-minute sweep deletes them (issue 517) |
| Saved answers to resent changes (`idempotent_request`: who sent which change, and the reply; never a read's, a survey answer's, a new webhook's or a feed link's) | 30 days; the server deletes older ones whenever a change comes in |
| Admin command runs with `--idempotency-key` (`admin_run` in the control database: the command, a hash of each option value keyed with the server's secret, and the result, which names no person) | 30 days; the command line deletes older ones whenever a key is claimed. Read commands (`doctor`, `backup-status`, `feedback`, `incidents`) keep nothing |
| Unexpected errors (`incident`: code, time, route with IDs masked, error name, stack frames; never a person, an error message or a query value) | 90 days; the server deletes older ones whenever a new one is saved |
| Feedback notes (who sent it, the note, the page without its query, and the error code, version, language and screen size) | 90 days; the server deletes older ones whenever a new one is saved |
| Uploaded import files (CSV) | At most 30 days after the import (owner, 2026-12-10); a school can shorten it. Today the server keeps none: it reads the CSV from the request and keeps only the imported records, where each came from (`import_ref`: source and source ID), and the audit entry (who, when, source, file name, counts) |

The public website is separate from any school's data. A founding school application there (#877: school, name, role, email, student count, plan and note, never a student) is deleted after 12 months; see [Applications](site-structure.md#applications).

How deletion works:

- Principals get a notice 30 days before a purge, with an "Export first" button.
- Deletion has two steps: hidden at once, purged 30 days later. Backups age out on their own cycle: `BACKUP_KEEP_DAYS` (14) on the server, and about twice that in [the off-server copy](deploy.md#backups-off-the-server).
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
| Backup storage: the S3-compatible company the host chooses, when set up | Every record and uploaded file, encrypted before it leaves the server; the company has no password for it | [Backups off the server](deploy.md#backups-off-the-server) (#879) |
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
- Backups ageing out after 14 days on the server and about 28 days off it?
- Who is named in the breach runbook?
- Not checked yet: whether a nonprofit private school counts as a "commercial entity" under Florida breach law; whether a self-hosting school is a COPPA operator; HIPAA for nurse notes; billing retention.
- Who arranges the attorney review before the pilot?
- May the Office post in class discussions? The table doesn't name discussions, so the Office reads them and can't post (#875).
