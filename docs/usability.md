# Usability checks

What each main task should achieve, what has been checked, and what still needs a real person to try it. Update a row when you change a flow or watch someone use it.

**No real user has tried any of these flows yet.** Every "checked" below is an agent walking through the fake school in a browser, at desktop width and at 320 px, in English and Arabic. That finds broken steps and unclear labels. It can't tell us what a parent, teacher or office manager expects, so each flow lists the test still needed.

| Task | Who | Done when | Checked | Still needs |
| --- | --- | --- | --- | --- |
| See what needs me today | Parent | They act on the top item (absence reason, unread message, missing work) without hunting | Walkthrough: absence item first, reply goes to the office thread | A parent with 2+ children: do they notice the child switcher? Do they read the absence item as "tell the office why"? |
| Know what to do next | Student 6–12 | They open the next due item | Walkthrough | A student: is "How am I doing" understood without a teacher explaining the chart? |
| Know what's today | Student K–5 | A child, or a parent reading with them, finds today's work | Walkthrough | A K–2 child with a parent: are the cards readable? |
| Take attendance | Teacher | One class marked in under a minute | Walkthrough; the next untaken class is the only primary button | A teacher at the start of a real class, on a phone: time it. Is "Everyone present" trusted, or do they tap each name? |
| Enter grades | Teacher | A column entered with the keyboard only | Walkthrough: Enter saves and moves down | A teacher entering a 25-student column: compare with their current tool |
| Follow up absences | Office | Every unexplained absence has a call or message | Walkthrough: unexplained first, phone shown | The office manager on a busy morning: is the list order right? |
| Import students (#22) | Office | All rows in, families correct, nothing merged by mistake | Walkthrough with the sample file: two decisions, then import is allowed; report totals match; Arabic at 320 px, phone numbers in the right order | The office manager with a real export from the old system (on the school's machine, never in this repo): are the family questions clear? Do they trust "One family" vs "Separate families"? How long does a 300-row file take to review? |
| Send an emergency alert (#23) | Principal | Families get the text within minutes; the principal knows who wasn't reached | Walkthrough: template → review (reach, cost, segments) → send → report → home shows "still open" until "All clear" | A timed drill with the principal: from deciding to sent, how long? Do they use "Send a test to me" first? Do they understand the multi-text warning? |
| See an emergency alert | Parent | The alert is the first thing on the home page | Walkthrough: principal sends "Closure", the parent home shows it first under "Needs your attention", above the absence | Watch a parent open the home page after an alert, on a phone |
| Add school dates to my calendar (#36) | Parent, student, teacher | Due dates and events appear in the calendar app they already use | Walkthrough: the download builds a 201-event feed for the demo parent; unit tests check RFC 5545 line folding, escaping and time zones | A parent importing the file into Google Calendar on a computer and Apple Calendar on a phone: do the steps make sense? Do edits arrive (needs the live link)? |
| Send rosters to learning tools (#35) | Principal | Clever accepts the files | Walkthrough; Python's zipfile opens the zip and reads all eight files | A test upload to Clever's SFTP from fake data (acceptance criterion); the principal deciding on the email and parent switches |
| Track a school project (#31) | Staff | Each project has a stage, an owner and a next step; nothing stalls unnoticed | Walkthrough by keyboard only: "Move to…" menu, the panel asks for the missing next step or "waiting on", the card moves; stale badge after 14 days; 320 px and dark mode pass axe | Whether staff want this at all (not decided). If yes: do they keep next steps current? Is a list or a board their default on a computer? |
| Change what staff can do (#26) | Principal | The right person has the right sets, and the change is recorded | Walkthrough: tick Billing for the office manager, save, "Saved" message, entry under "Recent changes"; the only principal's box is locked with the reason beside it; 320 px, light and dark pass axe | The principal: are the one-line descriptions enough to choose? Do they expect the person to be told? |
| Use the app in my language (#25) | Everyone | The language they chose is there on every device | Walkthrough: switching people loads each person's saved language (Arabic for one, English for another); a server test keeps the choice | A family member who shares a tablet with another: is "the account wins over the device" what they expect? |
| Read and reply to messages | Parent, teacher | Reply sent; unread count drops | Walkthrough | A parent replying from a phone notification link |

## Automated checks that run

- `pnpm check`: types, lint, unit tests (permissions, grading, import matching, SMS segment counting), translation key parity, colour tokens and contrast.
- axe-core (WCAG 2.2 A and AA tags) across 12 screens in light and dark mode: 0 violations when last run. The import (with the sample file loaded) and alert screens also pass in both themes. One earlier scan of the alert screen, taken 2.5 s after load, flagged the red `destructive` button's contrast; it didn't recur with a 4 s wait, so it was probably caught mid colour transition. Recheck if it comes back.
- No screen-reader test has been done (VoiceOver, TalkBack or NVDA).
