# School OS communications

Approved product direction, 17 December 2026. [Delivery board #398](https://github.com/Today20092/school-os/issues/398) · [Work and dependencies](delivery.md) · [Architecture](../adr/0014-communications.md) · [Privacy rules](../privacy.md)

A teacher should be able to ask the right colleagues for lunch cover, put the phone away, return to the answer and mark the decision resolved. A parent should reach the right person without knowing the organisation chart. Neither should need to monitor every channel or run an AI assistant.

**Staff messaging.** Open **Staff Hub** for channels, topics, direct chats and inline polls. Use **Messages** to reach a household and **Announcements** for an official notice. It opens on one front page: Needs you, then channels and people. The [layout comparison](../research/2026-12-18-staff-chat.md) records the earlier choice of three layouts, which issue #748 replaced. The [staff verification record](staff-verification.md) covers access, delivery, review, performance and the remaining checks before a pilot.

The numbered ranges below trace the twelve decision rounds. They describe the full plan. The staff milestone leaves [#398](https://github.com/Today20092/school-os/issues/398) open for the remaining communications work, including expanded family contacts, integrations and automation.

## Where communication belongs (Q1–12)

Make School OS sufficient for internal and external communication. Keep three entries with a common composer, identity, file handling and alerts.

- **Staff Hub** is the built-in, optional staff workspace. Use group channels with named topics for parallel discussions, and continuous direct or small group chats for informal work. Calls and video meetings are outside scope.
- **Messages** holds private school and household conversations. Keep staff conversations out of family views, including when staff act as guardians. Moderated family and learner groups start disabled.
- **Announcements** holds authoritative, correctable notices. Allow no replies, private responses or separate approved discussions. Keep corrections and acknowledgment on the original. Link relevant calendar events and memo items.

Deliver human chat first, live and asynchronous. Make mobile and desktop equally capable. The installed web app comes first, followed by Android and iOS (#399). Bots can participate only under explicit policy. Everyday use must work without AI.

## Finding the right people (Q13–41, Q206–207)

A channel defines an audience, a topic names a conversation, a message belongs to one topic. Quote a message within the conversation without nesting another thread. Prefer a few enduring audiences. Automatically follow school groups, allow managed committees and discoverable opt-in groups. Grant creation separately. Suggest existing audiences before creating channels. Explain purpose, membership and reach. Allow continuous or academic-year channels, archive and roll over with explicit access review.

Open **New message** from anywhere without losing current work. Offer the current record as context. Ask who first, with channels ("the whole group sees it") and people ("only they see it") in two groups; # shows only channels and @ only people. Several people share one private group chat, and one message never goes to both people and a channel. Say by Send who will see it, and keep what was typed when that changes (issue 750). Show the destination, profiles, visibility and recipient count in both composer and header. Suggest related topics without rerouting. Use the typed title, associated record, first meaningful line or sentence shortened at a word boundary, then attachment name. Ask only if nothing serves. Preview and allow renaming without AI.

A channel opens to pinned and active topics with unread counts, optional chronological feed and searchable resolved history. Resolve with an optional summary or selected answer, resolver and time. Allow a human to approve an AI draft. Permit reactions on resolved topics. Require **Reopen and reply** or a related new topic. Locks prevent changes until authorised unlocking. Support optional dates or linked event endings. Tidy inactive items without deletion. Inactivity alone leaves topics open unless configured otherwise. Authorised organisers can rename, split, merge, link and move with access checks and audit. Preserve old links safely. Direct chats can promote work into a named topic after checking the audience.

Start on a front page with Needs you (mentions, direct messages and replies to conversations you started), channels and people, and a way to see all conversations. A mention or direct message stays until the person replies or says no reply is needed. Let people expand, reply, react and vote inline with the destination visible. Filter mentions, followed, unread, saved, recent and direct activity. Allow personal pins, reminders, unread, topic and channel mute with follow exceptions. Keep shared pins distinct. Profiles throughout the app show permitted roles, classes, department, contact actions and optional availability, photo or initials and an unmistakable bot label.

Global and local search rank familiar names, context and recency. Support partial matches, typos, Arabic variants and keyboard selection. Filter messages by author, channel, date, files, polls, mentions, saved or resolved state. A link highlights the exact message with surrounding context, jump to latest and return. One event can have separate logistics, guardian and classroom discussions. Each appears in both its record and the appropriate inbox with one read state. Hide even counts from outsiders.

## Composing and sharing (Q42–57)

Study Telegram selection, jumps, media and gestures. Keep a simple composer with optional formatting on selection, keyboard shortcuts, emoji and an add menu. Support bold, italic, underline, strike, monospace, quotes, lists, links and code blocks. Quote selected passages and return to the exact text. Provide visible keyboard-accessible menus alongside long press and right click for reply, selection, copy, link, forward, edit, delete, pin, save, remind and report.

Use platform-wide autocomplete with equivalent buttons. **@** mentions people, groups or bots. **#** links channels and topics. **$** finds school records. **/** invokes actions. Pasted school links immediately offer a card, inline reference or plain URL. Warn about inaccessible recipients without disclosing hidden data. Prefer links. Allow attributed multi-forward only when source, destination and policy permit copying. Apply the same checks to quotes and previews.

Offer full standard Unicode reactions, search, skin tones, configurable favourites, multiple reactions and removal. Distinguish deliberate acknowledgment from a reaction or opening a message. Defer custom emoji and sticker packs. Show edited and deletion markers. Preserve controlled revisions.

Support drag, paste, camera, gallery, multiple uploads, captions, PDFs, video, files and optional recorded voice with preview and speed controls. The information panel gathers members, permissions, pins, media, voice, links, files, polls, related records and resolved topics. Save per-conversation drafts including formatting, quotes and recoverable uploads. Offer silent send, editable schedules, cancellation and a drafts list. Use transient typing indicators and optional availability with precise last-seen off. Show pending, sent, failed and retry immediately.

## Interactive messages (Q58–74, Q209)

A staff member can post a lunch poll from the composer or /poll. One card updates in the inbox and topic as people vote. Keep formal multi-question surveys separate and reuse #594 privacy rules.

- Support one, many, yes/no/maybe and availability. Anonymous by default. Disclose named voting before participation, gate named student voting by school policy and freeze anonymity after the first answer. Only an eligible subset of readers may vote. Protect membership.
- Offer immediate, after-vote, after-close or organiser-only results subject to privacy. Preserve small-group suppression and delayed anonymous results where live changes could expose votes. Separate participation from answers. Disable targeted reminders if anonymity cannot be preserved.
- Default to changeable and withdrawable votes. Allow fixed votes, opt-in suggestions or additions without changing existing meanings, deadlines, extensions, manual close and controlled reopen. Keep final results visible to permitted readers.
- Show common availability and private conflict warnings. Confirm event creation once. RSVP changes update the calendar directly. Sign-ups enforce capacity, withdrawals, optional waitlists and concurrency safety.
- Convert messages into assignable standalone or project tasks with due date and protected backlink. Extend Projects (#31) with My tasks. Share completion across the board, Home, calendar, record, conversation and Needs attention. A private task never inherits staff-wide visibility.
- Other modules and authorised bots use the same typed actions and cards. Update in place. Announce meaningful transitions only.

## Attention (Q75–92)

The notification center covers all modules. Staff Hub organises conversations. Needs attention gathers overdue, today and upcoming actions without creating a task for every alert. Keep unread, read, explicitly acknowledged and completed independent. Acknowledge, reply, vote, snooze or complete inline. Open a review screen for consequential decisions.

| Default | Behaviour |
| --- | --- |
| Emergency | Only authorised emergency actions use emergency delivery (#23). They bypass quiet hours. So does ordinary news about today, such as an absence, a meeting called off or a conference cancelled (#759, `atOnce` in `apps/server/src/notifications.ts`). |
| Important | Prominent schedule changes or required notices follow school policy. |
| Personal | Direct messages, individual mentions, replies and assignments normally alert immediately. |
| Routine | Ordinary channel activity, reactions and routine bot updates stay in the inbox or digest. Following is configurable. |

Offer school defaults, disclosed mandatory categories and individual overrides per category, channel, topic and delivery route. Scope group, department, channel and everyone mentions to authorised recipients. Warn on broad reach. Separate individual, group and reply filters. Consolidate bursts, suppress alerts while reading, sync across devices and coordinate email fallback. Hide sensitive lock-screen content. Respect timezones, holidays, working schedules, personal pauses, end-of-class snooze and optional timetable silencing. Provide a structured daily briefing on Home and optional email or push without AI.

Continue with [trust, family communication and automation](people.md) and [experience, reliability and release checks](delivery.md).
