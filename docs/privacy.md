# Privacy rules

How school-os protects student and family data: who sees what, how long records are kept, photo consent, and what to do after a breach. The decisions are in [ADR 0007](adr/0007-privacy-defaults.md) and issue #24. The legal reasons and sources are in [the privacy research note](research/2026-12-08-privacy-rules.md). This is not legal advice: an attorney must review it before the pilot.

Status: draft. "Enforced now" means the fake server in `packages/fake-data/src/server.ts` already enforces the row and has a test. Everything else is the target for the real server.

## Who sees what

"Own" means the person's own record, or their own child's. "Class" means students in sections the teacher teaches this term, including co-teachers. Every cell is a permission. A school can narrow any cell. Widening a cell past this table shows a warning in settings and writes an audit log entry.

| Data | Principal | Office | Billing | Teacher | Parent | Student |
| --- | --- | --- | --- | --- | --- | --- |
| Name, grade, class list, photo | All | All | Name and grade only | Class | Own; classmates' names only in shared class spaces | Own; classmates' names in class |
| Family contacts | All | All | Billing contact only | Class (phone and email) | Own | No |
| Custody and pick-up limits | All | All | No | Class: a flag, with the office as contact | Own | No |
| Attendance | All | All | No | Class | Own | Own |
| Assignments, grades, feedback | All | All, **read-only** (#26) | No | Class | Own | Own |
| Report cards and transcripts | All | All | No | Class, current term | Own | Own |
| Health notes and allergies | All | All | No | Class: alert flag and care steps only | Own | Own (read) |
| Discipline notes | All | All | No | Own entries, plus class flags | Own, once shared | Own, once shared |
| Messages | Threads they are in; others need a recorded reason | Same as Principal | Threads they are in | Threads they are in | Threads they are in | Threads they are in |
| Emergency alerts (#23) | Send | No | No | No | Receive | No |
| Student import (#22) | Yes | Yes | No | No | No | No |
| OneRoster export to learning tools (#35) | Yes | No | No | No | No | No |
| Projects board (#31) | Everything | See all, add; edit and move own or helped | Same as Office | Same as Office | No | No |
| Calendar feed (#36) | Own | Own | Own | Own classes | Own children, named | Own |
| Invoices and payments | All | View only | All | No | Own | No |
| Audit log | All | Own actions | Own actions | Own actions | Disclosures of own child's record | No |
| School settings and roles | All | No | No | No | No | No |

Also:

- Students under 13 have no student-to-student messages. A school can't turn this on for them.
- A former student keeps only permanent-record fields, seen by the Principal and the Office.
- The help site and the admin settings both show this table, generated from the same permission definitions.

### Enforced now (fake server)

| Rule | Test |
| --- | --- |
| A parent sees only their own children | `server.test.ts`: "lets a parent see only their own children" |
| Billing sees no grades | "keeps grades from the billing permission" |
| The office sees grades but can't change them | "lets the office see grades but not change them" |
| A teacher grades and takes attendance only in their own classes | "lets a teacher grade only their own classes" |
| Messages: only threads you are in | `ownThread()` in `server.ts` |
| An admin with several permission sets gets their union (office + billing: grades readable, not changeable) | "combined admin permissions" |
| Each role and admin set sees only its own menu entries | `apps/web/src/modules/registry.test.ts` |
| Import: office and principal only | "is for the office and principal only" |
| Emergency alerts: principal only | "only the principal can send them" |
| OneRoster export: principal only; no parents, office or billing staff unless asked | "is for the principal only"; `oneroster.test.ts` |
| Projects: staff only; only owners, helpers or the principal move a project | "projects board (#31)" tests |
| Granting or removing permission sets: principal only, each change logged, the last principal can't be removed | "granting permissions (#26)"; the **Staff permissions** screen locks the last principal's box |
| Calendar feeds: no student names in the public feed; class feed only for people in the class | "calendar feeds" tests |

Not built yet: emailing the person whose permissions changed, a staff member who is also a parent (a person has one role today), an audit log beyond permission changes, recorded reasons for opening others' threads, health, custody, discipline and billing data.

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
| SMS provider (to be chosen) | Guardian mobile numbers and the alert text | Emergency alerts (#23) |
| Email provider (to be chosen) | Names, email addresses, message text | Messages, announcements |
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
