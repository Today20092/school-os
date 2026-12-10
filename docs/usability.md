# Usability checks

What each main task should achieve, what has been checked, and what still needs a real person to try it. Update a row when you change a flow or watch someone use it.

**No real user has tried any of these flows yet.** Every "checked" below is an agent walking through the fake school in a browser, at desktop width and at 320 px, in English and Arabic. That finds broken steps and unclear labels. It can't tell us what a parent, teacher or office manager expects, so each flow lists the test still needed.

| Task | Who | Done when | Checked | Still needs |
| --- | --- | --- | --- | --- |
| Add school dates to my calendar (#36) | Parent, student, teacher | Due dates and events appear in the calendar app they already use | Not checked since the WIP port | A parent importing the file into Google Calendar on a computer and Apple Calendar on a phone: do the steps make sense? Do edits arrive (needs the live link)? |
| Track a school project (#31) | Staff | Each project has a stage, an owner and a next step; nothing stalls unnoticed | Not checked since the WIP port | Whether staff want this at all (not decided). If yes: do they keep next steps current? Is a list or a board their default on a computer? |
| Use the app in my language (#25) | Everyone | The language they chose is there on every device | Walkthrough: switching people loads each person's saved language (Arabic for one, English for another); a server test keeps the choice | A family member who shares a tablet with another: is "the account wins over the device" what they expect? |
| Read and reply to messages | Parent, teacher | Reply sent; unread count drops | Walkthrough | A parent replying from a phone notification link |

Rows for the other tasks (role homes, attendance, grades, imports, alerts, exports, permissions) come back with each screen's port.

## Pilot speed bar

"The technology should not get in the way" ([principles](principles.md)) as numbers. Each daily Pilot flow has a budget: the most clicks or entries it may take, and the most time a person should need. Every flow starts on the person's home page, already signed in, because that is where the app opens.

`pnpm check:speed` walks each flow on the fake school at 1280 px and at 320 px phone width. It counts every click and typed entry, and fails when a flow breaks, takes more interactions than its budget, or takes longer than its time budget. **This table is the budget**: the check reads it from this file, so change a number here and the check follows. Keep the flow names in the first column as they are; each one matches a flow in `apps/web/e2e/speed.e2e.ts`.

| Flow | Who | The steps | Done when | Clicks | Seconds |
| --- | --- | --- | --- | --- | --- |
| `attendance` | Teacher (Sara Mansour) | Tap "Take attendance" on a class, mark one student absent, save | "Attendance saved" shows | 3 | 20 |
| `parent-week` | Parent on a phone (Nadia) | Pick a child | That child's work due this week shows | 1 | 10 |
| `student-todo` | Student (Abdur-Rahman) | Read the To do list, open the next item | The item's page opens | 1 | 10 |
| `message-reply` | Teacher (Sara Mansour) | Open a new message from home, type a reply, send | The reply shows in the conversation | 3 | 30 |
| `grading` | Teacher (Sara Mansour) | Open a class, its assignments, the quiz; then for each of 4 students type a score and save | "4 of 4 graded", without leaving the grading screen | 11 | 60 |

The seconds are for a person. The check holds the automated run to the same limit, so a slow page load or a stuck screen fails it, but a machine is always faster, so the seconds still need a real person with a stopwatch. A typed entry counts as one interaction however long the text is.

What the counts show today:

- Grading is 3 clicks to reach the screen, then 2 per student (score, "Save and next"; Ctrl+Enter also saves). The "Waiting to be graded" links on the teacher home open the gradebook, not this grading screen, so they don't shorten the trip yet.
- Attendance starts everyone as present, so a class with no absences is 2 clicks.
- The first run caught a real break: on the grading screen the "Saved for …" toast covered "Save and next", at 1280 px and partly at 320 px, so the next save could not be clicked. That toast is gone; the progress line ("2 of 4 graded") now announces each save to screen readers, and the screen moves to the next student.

Run it:

```sh
pnpm exec playwright install chromium --only-shell   # once per machine, inside apps/web (about 290 MB)
pnpm check:speed
```

It builds the app and serves it on port 4291 with `vite preview`, in fake-data mode, then prints each flow's clicks and seconds. CI runs it after `pnpm check`. When a flow needs more steps on purpose, raise its budget here in the same pull request and say why.

## Layout check

`pnpm check:layout` opens every main screen at 375, 768, 1024 and 1440 px, as a fake person who sees content there (`apps/web/e2e/layout.e2e.ts`). It fails when:

- the page scrolls sideways (content wider than the window);
- a fixed or sticky part of the frame, such as the sidebar, covers `<main>`;
- an element inside `<main>` spills out of it, for example under the sidebar. Content inside a scroll container (`overflow-x-auto`, as on wide tables) doesn't count.

It reuses the speed bar's build on port 4291 (same Chromium install), and CI runs it after `pnpm check:speed`. When you add a route, add a line to `screens` in that file. If it finds a real break you can't fix in the same pull request, file an issue and skip only that screen and width with a `TODO(#issue)`; don't loosen the check.

## Automated checks that run

- `pnpm check`: format, lint, types, unit tests (fake server rules, menus by role, board moves, calendar dates), translation key parity, colour tokens and contrast, logical left/right classes.
- `pnpm check:speed`: the Pilot speed bar above, at desktop and 320 px.
- `pnpm check:layout`: the layout check above, every main screen at four widths.
- axe-core: not run since the port; run it on each ported screen in light and dark mode.
- No screen-reader test has been done (VoiceOver, TalkBack or NVDA).
