# Building screens on the fake school

The app runs entirely in the browser against a fake school, so you can build and click through every screen without a server ([ADR 0002](adr/0002-screens-talk-only-to-the-api-contract.md)). This page is for anyone, person or agent, adding or changing a screen.

## Run it

```sh
pnpm install
pnpm dev
```

Open the address Vite prints. Use the account menu at the bottom of the sidebar to **view as** another fake person. The choice is kept in the browser until you change it.

## The fake school

`packages/fake-data` builds Cedar Hill Academy, a small K–12 school, from a fixed seed, so every run has the same people, grades and messages. The school's "today" is **Wednesday, December 9, 2026**, in quarter 2.

| View as | Who | What to look at |
|---|---|---|
| Nadia Haddad-Al-Rashidi | Parent of three: Maryam (grade 2), Abdur-Rahman (grade 7), Layla (grade 10) | Maryam is absent today with no reason; Abdur-Rahman has missing work and a message from his math teacher; the sibling switcher |
| Maryam | Student, grade 2 | The K–5 home: big cards, few words |
| Abdur-Rahman | Student, grade 7 | The 6–12 home and "How am I doing" |
| Layla | Student, grade 10 | A student doing well |
| Sara Mansour | Math teacher, six classes from grade 6 to Algebra II | Today's classes and attendance, work to grade, the gradebook, "Class at a glance"; Projects, where she owns the science fair and the museum trip |
| Leila Barakat | 2nd grade homeroom teacher | A K–5 teacher's day |
| Khadija Abdullah-Rahman | Principal | Everything, plus the red "Send emergency alert" button: write, check reach and cost, send, see who wasn't reached, then send "All clear" (#23); "Data exports" for the OneRoster files (#35) |
| Dina Kamal | Office | Today's absences, unexplained first; "Import students" with a sample file that needs two family decisions (#22) |
| Samir Latif | Billing | No grades: billing stays in the current tool until 1.0 |

The data also has the hard cases: Arabic names, long names, a family with four children, a child with parents in two homes, and a student who joined last week with no grades yet. Changes you make (a score, attendance, a reply) last until you reload.

## How a screen gets its data

1. The **contract** (`packages/contract`) defines every request and response with Zod and oRPC. The real server will answer the same contract.
2. The **fake server** (`packages/fake-data/src/server.ts`) answers it in the browser and enforces who may see what: a parent sees only their children, a teacher only their classes, Billing sees no grades ([ADR 0007](adr/0007-privacy-defaults.md), #26).
3. Screens call **data hooks** in `apps/web/src/modules/hooks.ts`, never the client. `pnpm check` fails if a screen imports the client.

To add data a screen needs: add a procedure to the contract, answer it in the fake server with a test in `server.test.ts`, add a hook, then use the hook in the screen.

## Where things go

- `apps/web/src/routes/`: one file per page (TanStack Router, file-based).
- `apps/web/src/modules/<module>/`: pieces a module owns, such as the gradebook grid or the to-do list. `modules/registry.ts` lists each module's menu entries and who sees them.
- `apps/web/src/modules/core/home/`: one home screen per role, each loaded only for that role.
- `apps/web/src/locales/`: every string, in English and Arabic. A test fails if Arabic is missing a key ([ADR 0009](adr/0009-translations-with-i18next.md)).
- Styles use logical sides (`ms-`, `pe-`, `start-`, `text-end`) so Arabic mirrors. `pnpm validate:rtl` fails on `ml-`, `left-`, `text-left` and similar unless a `physical-ok: <reason>` comment explains it.
- Text people write (messages, announcements, subjects) gets `dir="auto"` on its block, or `<bdi>` when it sits inside a sentence, so Arabic in an English screen (and the reverse) reads in the right direction.
- `packages/ui`: shared components, tokens and the app shell ([design system](design-system.md)).
- `apps/help/`: the help site (Starlight), one page per task (#29); the app's Help button shows the same pages. Each menu entry names its page in `helpSlug`; a test fails if the page is missing. When you change a screen's steps or labels, update its page. Set `VITE_HELP_URL` to the published help site to show an "Open the full page" link in the panel; unset, the link is hidden. Search (Pagefind) only works in a build: `pnpm --filter help exec astro build && pnpm --filter help exec astro preview`. It matches words on the page, so write the words people will search for.
- Language: the switch saves the choice on the person's account (`core.setLanguage`, #25), and the saved choice wins over the device's stored one when they sign in.
- `packages/contract/src/openapi.ts`: the public API description, generated from the contract as OpenAPI 3.1 (#33). Its test fails if a procedure is missing from it.

## Known shortcuts

- The fake school and server ship in the app bundle (about 800 kB). They go once a real server exists (#6).
- Grading rules live in `packages/fake-data/src/grading.ts` until the real server exists; they move to the gradebook module then.
- Import rules (`packages/fake-data/src/import.ts`) and SMS delivery outcomes are made up in the fake server; they move to core and an SMS adapter with the real server.
- The fake school lives in memory: a page reload resets it, so an import or an alert lasts until you reload. Switching "View as" keeps it.
- Calendar feeds (#36) are a downloaded file for now; the secret, self-updating link needs the server. OneRoster (#35) is a download; the nightly SFTP push needs the server.
- The projects board (#31) is built so the owner can try it; the module itself is **not decided**. To remove it: delete `apps/web/src/routes/projects.tsx`, the `projects` entries in the contract, schema, fake server, registry, locales and help site, and `apps/help/src/content/docs/projects.md`.
- Webhooks (#34): signing (Standard Webhooks, with two signatures while a secret rotates), the retry schedule and the private-address check are tested logic in `packages/fake-data/src/webhooks.ts`. The outbox, the sender, the endpoint screen and the delivery log need the real server.
- The Zulip sync plan and the morning attendance post (#28) are tested logic in `packages/fake-data/src/zulip.ts`; the connection settings and API calls wait on whether the school hosts Zulip itself or uses Zulip Cloud.
- The feedback button shows a thank-you but sends the note nowhere yet.
- The Arabic text is machine-drafted. A fluent speaker at the pilot school should review it before families see it.
