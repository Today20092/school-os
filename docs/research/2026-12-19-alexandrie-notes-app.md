# What can school-os take from Alexandrie, the open-source notes app?

Checked 2026-12-19. Question: [Alexandrie](https://github.com/Smaug6739/Alexandrie) is an open-source, self-hosted notes and knowledge-base app. What does it do and how is it built? Which of its features or screen patterns would help teachers, students, parents or the office in school-os? Compare each one with what school-os has or plans, and say whether we may copy its code.

Alexandrie paths below are in its repository at commit [`33e4bb2`](https://github.com/Smaug6739/Alexandrie/tree/33e4bb2dcbe41c8edc36239f6db013850576ff8a) (2026-11-08, tag v8.14.4). Prefix a path with that link to open it; a path starting `components/`, `stores/`, `services/`, `pages/`, `composables/` or `styles/` is under `frontend/app/`. school-os paths are at `57fb19de` (2026-12-18). The code was read only. Nothing was installed, built or run.

## Answer

1. **Alexandrie is a personal and team notes app, not school software.** It is a Markdown knowledge base: a Go server, a Nuxt (Vue) app, MySQL and S3 storage. Documents sit in a tree of teams, workspaces, categories and documents. It has strong maths and formatting, a Ctrl+K command centre, an offline app and ZIP backups. It has no roles, classes, grades or families. It has no Arabic and no right-to-left support.
2. **Licence: MIT, so it is compatible with school-os's AGPL-3.0.** We may copy its code if we keep its copyright notice. In practice we will copy little or nothing: it is Vue and Go, and school-os is React with Tiptap. Take its ideas, not its files.
3. **Adopt these four ideas, in this order:**
   - **Maths in the editor.** Teachers write formulas, and students and parents read them, with KaTeX inside the Tiptap editor. school-os has no maths today, and no issue plans it.
   - **A few callout blocks.** Note, tip, warning, and a collapsible "details" block for unit pages. This is a small, fixed set, not Alexandrie's dozens of containers.
   - **A table of contents and a print layout for long pages.** For syllabi, handbooks and unit pages. It fits the planned `documents` module and the existing print work.
   - **The two-tier command palette.** A quick filter over what the screen has already loaded, then a server search after a pause. This confirms the plan in [#471](https://github.com/Today20092/school-os/issues/471), [#474](https://github.com/Today20092/school-os/issues/474) and [#628](https://github.com/Today20092/school-os/issues/628).
4. **Borrow the shape, not the code, for the `documents` module (stage 1.0).** One tree of folders and documents. Grants that pass down the tree and can only add access. Invite codes. Pinned items.
5. **Leave these out:**
   - The Markdown source editor with a split preview. Teachers and parents need what-you-see editing.
   - Raw HTML in notes, and Alexandrie's permissive sanitiser.
   - Mermaid and draw.io diagrams. The draw.io editor loads from an outside site.
   - Editable public links.
   - Per-document visual themes.
   - Document tabs.
   - Its offline sync, which can lose data.
6. **school-os already does several things better.** Its editor works in Arabic and right to left. Saved text is drawn only through the editor's schema. Unsent offline changes are kept until the server saves them. Version history is planned ([#658](https://github.com/Today20092/school-os/issues/658)). Alexandrie has none of these.

## Could not verify

- **The live site and demo.** On 2026-12-19, https://alexandrie-hub.fr served an expired TLS certificate (`curl`: `SEC_E_CERT_EXPIRED`), so its pages and any demo were not read. Screen descriptions come from the repo's docs, source and screenshot file names (§2.7). No screenshot was viewed.
- **Runtime behaviour.** Nothing was built or run. No browser, screen-reader or phone test was done.
- **Sanitiser gaps.** Allowing `style` and `<style>`, form elements and iframe attributes looks risky (§2.9). We did not test whether a shared document can actually change another person's page.
- **Every save path.** We did not check that backup import, offline replay and public-link edits all go through the server's sanitiser.
- **Inherited permissions.** We did not trace how the permission service resolves grants for team, shared and public nodes beyond the owner check (`backend/permissions/service.go`).
- **Tiptap maths in right-to-left text.** We did not check how `@tiptap/extension-mathematics` behaves inside Arabic text.

## 1. The project in numbers

| Fact | Value (2026-12-19) | Source |
|---|---|---|
| Description | "The open-source, offline-first Notion, Obsidian & Confluence alternative" | `gh repo view Smaug6739/Alexandrie` |
| Stars, forks | 4,028 stars, 307 forks | same |
| Created | 2022-08-21 | same |
| Licence | MIT, "Copyright (c) 2021 Alexandrie" | `LICENSE` |
| Latest release | v8.14.4, 2026-11-08 (50 releases; v8.0.0 on 2025-10-18) | `gh release list` |
| Activity | Over 200 commits on `main` since 2026-06-19; 30 contributors; 63 open issues and pull requests; last push 2026-12-03 | GitHub API `commits?since=`, `contributors`, `repos` |
| Size | About 9,000 lines of Go, 42,000 lines of Vue and TypeScript, 12,600 lines of translations | `wc -l` on the clone |

It is active and popular, and mostly the work of one maintainer. It aims at students and creators: `frontend/nuxt.config.ts` lines 38–40.

## 2. What Alexandrie is and does

### 2.1 Stack and how it is deployed

**Server**: Go 1.26 with Gin, sqlx, MySQL 8 and golang-migrate (`backend/go.mod`). It is a REST API under `/api` with layered routes, controllers, services and repositories (`backend/router/router.go`, `backend/router/routes/*.go`). IDs are Snowflakes (`backend/pkg/snowflake/snowflake.go`).

**App**: Nuxt 4, Vue 3.5 and Pinia, with @nuxtjs/i18n, @nuxtjs/color-mode and @vite-pwa/nuxt (`frontend/package.json`). The components are its own, with no outside UI kit (`frontend/app/components/`).

**Deploy**: one `docker-compose.yml` with MySQL, RustFS (an S3-compatible store), and the server and app images from ghcr.io. The README's quick start downloads `.env.example` and the compose file, then runs `docker compose up -d` (`README.md`, "Quick Start"). The compose file ships default secrets and `ALLOW_UNSECURE=true` (`docker-compose.yml`).

**Sign-in**:
- Password (bcrypt), TOTP two-factor with recovery codes, and an admin switch that forces TOTP (`backend/services/auth.service.go`; migrations `000019_totp`, `000020_users`).
- Up to 10 OIDC providers set through `OIDC_{i}_*` variables (`backend/oidc/config.go` lines 89–160).
- A JWT in an HttpOnly cookie, valid 30 minutes, with a 7-day refresh token (`backend/config.toml` lines 63–65).
- A session list with IP, location and browser (`000015_oidc_session_refactor`).

### 2.2 Data model: everything is a "node"

One table, `nodes`, holds workspaces, categories, documents and uploaded files. A `role` column tells them apart (1–4), and `parent_id` links each to its parent (`backend/app/migrations/000010_nodes.up.sql`). Each node has:

- `content`: Markdown.
- `content_compiled`: HTML.
- `tags`: a flat string.
- `color`, `icon`, `thumbnail` and `theme`.
- `accessibility`: public, private or unlisted.
- `order`: -1 pins the node, -2 bookmarks it.

These meanings are in `backend/models/node.model.go`. Grants are rows in `permissions`, one per node and user (`000011`). Invitations carry a 6-digit code and a level (`000018`). Each person's settings are JSON columns (`000016`). There is **no version or history table** in the 21 migrations.

### 2.3 The editor

**Source editing with a preview.** The editor is CodeMirror 6 with Markdown highlighting. The preview pane sits beside it, scrolls in step and can be hidden (`frontend/app/components/MarkdownEditor/MarkdownEditor.vue`; `components/MarkdownEditor/modules/scrollSync.ts`). It is not a what-you-see editor.

**How Markdown is drawn.** `markdown-it` with `html: true` (`frontend/app/helpers/markdown/index.ts` line 22), plus plugins for:
- KaTeX maths, with mhchem for chemistry
- Mermaid diagrams
- code highlighting, footnotes, task boxes, sub- and superscript, emoji, coloured text, tooltips, counters
- links between documents, and `:::` containers

The draw.io editor loads from embed.diagrams.net in a side panel (`components/MarkdownEditor/DrawioSidebar.vue`, `composables/useDrawioIframe.ts`).

**Containers** (`docs/content/4.markdown/2.containers.md`):
- coloured callouts
- `details`
- `no-print`
- `center` and columns
- framed cards and panels with border, shadow and title options
- "definition" boxes

**Toolbar and keys.**
- The toolbar has four groups, and each button has an `aria-label` (`components/MarkdownEditor/Toolbar.vue`).
- There are about 30 key shortcuts, such as Mod-M for maths and Mod-Shift-D for a diagram (`components/MarkdownEditor/modules/editorKeymaps.ts`).
- An autocomplete offers personal snippets, KaTeX commands and emoji (`components/MarkdownEditor/modules/editorState.ts` lines 36–44). There is no slash-command menu.

**Saving and extras.** Autosave is a setting with a debounce (`MarkdownEditor.vue` lines 150–191). The editor also has voice dictation (`VoiceRecognition.vue`).

### 2.4 Organisation, sharing and permissions

- **The tree** is team → workspace → category → document. Categories and documents can nest to any depth (`docs/content/3.use/1.organization.md`).
- **Permission levels** are None, Read, Write, Admin and Owner. Read lets a person open a node, Write lets them change it, and Admin lets them delete, share or manage grants (`backend/permissions/constants.go`).
- **Grants pass down the tree and only add access.** A grant can never take away access a person already has from higher up (`docs/content/3.use/2.collaboration.md`).
- **Public links** can be read-only or editable, and can be revoked. Invite links and 6-digit codes give a set level (same doc; `GET /nodes/public/:nodeId`).
- **Teams** have members, an "insights" page, uploads and settings (`frontend/app/pages/dashboard/teams/[id]/*.vue`).
- **Each category can show a Kanban board** with assignees (`docs/content/3.use/5.kanban.md`).

### 2.5 Search, offline, export

**Search** has two tiers:
- The server uses MySQL full-text search (`MATCH … AGAINST`) over name, description, tags and content, with a score and a snippet (`000013_fulltext_search`; `backend/repositories/node.repository.go` lines 301–322).
- The Command Center (Ctrl/Cmd+K or `/`) filters what is already in memory at once. Its "advanced" tab asks the server after a 300 ms pause (`components/CommandCenter/QuickSearchTab.vue`, `AdvancedSearchTab.vue` line 117).

**Offline**:
- A Workbox service worker gives network-first pages and API with a 3-second timeout, and a share target (`frontend/nuxt.config.ts` lines 206–310; `frontend/app/sw.ts`).
- Offline edits are stored as deltas in IndexedDB (`services/localDB.ts`).
- On reconnect, it **clears all deltas before sending them**, then replays them. A failure part-way loses the rest, and the last write wins with no conflict check (`stores/nodes.store.ts` lines 64–85; the comment on line 67 says so).

**Export and backup**:
- PDF is the browser's print, with a print stylesheet (`components/Node/Document/HeaderActionRow.vue` line 63; `styles/themes/print.scss`).
- Each document downloads as Markdown (`HeaderActionRow.vue` line 76).
- Backups are ZIP files built by background jobs: a manifest, the documents, a file index, settings and `files/`. Each is downloaded through a 24-hour link, and backups need S3 (`backend/services/backup.service.go`; `docs/content/3.use/3.import-export.md`).
- Import can restore parts of a backup, or take a bulk upload of files and folders (`frontend/app/pages/dashboard/import/`).

### 2.6 Look, languages and accessibility

**Themes and looks**:
- Light and dark, a "glassmorphism" style, an accent colour and free custom CSS for the app (`docs/content/3.use/4.design.md`).
- Seven looks for documents, including a "LaTeX" one with LM Roman fonts (same doc; `app/assets/fonts/LMRoman`).

**Languages**: 8, namely English, French, German, Ukrainian, Korean, Italian and two kinds of Chinese (`nuxt.config.ts` lines 139–151). There is **no Arabic and no right-to-left support**: a search for `rtl`, `dir=` and `ar` found nothing. The page `lang` is fixed to `en` (`nuxt.config.ts` line 14).

**Accessibility**: about 47 `aria-*` and 8 `role=` attributes across all `.vue` files. The Command Center and a shortcuts settings page exist (`pages/dashboard/settings/_views/shortcuts.vue`). A phone layout starts below 768 px (`composables/useDevice.ts` line 23).

### 2.7 Screens

The shell has these parts:
- **A sidebar**, resizable, with a workspace switcher, a collapsible document tree and a dock (`components/Sidebar/*`, `components/Node/Tree/*`).
- **Tabs** for open documents, saved between visits (`stores/tabs.stores.ts`).
- **Breadcrumbs and right-click menus** (`components/Navigation/BreadCrumbs.vue`, `ContextMenuManager.vue`).
- **The document page**: a header with actions, a table of contents, and boxes for metadata and permissions (`components/Node/Document/*`, `Node/TOC/*`, `Node/Modals/*`).
- **Settings**: 14 pages, among them appearance, editor, snippets, shortcuts, backups and security (`pages/dashboard/settings/_views/`).

Screenshots are in `.github/assets/` and `docs/public/assets/` (for example `command-center.png`, `editor.png`, `kanban.png`, `sharing.png`).

### 2.8 Other features

- **Collaboration**: no live co-editing (no WebSocket, Yjs or CRDT code) and no comments.
- **Uploads**: 20 MB a file and 1 GB a person; an allow-list of images (SVG too), media, PDF, Office files and archives (`backend/config.toml` lines 8–61). The file type is taken from the type the browser declares, with no content check (`backend/controllers/resources.controller.go` lines 71, 116). PDFs open in-app (`components/PDFViewer.vue`).
- **Admin screens**: an admin panel for users and statistics (`pages/dashboard/admin/`). No outside analytics.
- **Learning tools**: none (no flashcards, quizzes or spaced repetition).

### 2.9 Code quality and safety

- **Tests**: few. 537 lines of Go tests and two app test files. CI runs lint, Stylelint and a type check, plus CodeQL, but no tests and no Go checks (`.github/workflows/pr-check.yml`).
- **Sanitising**: Markdown is turned into HTML in the browser with raw HTML on. The server cleans `content_compiled` with bluemonday on save (`backend/services/node.service.go` lines 136–138, 227–229). Its policy starts from the user-content policy and then allows `style` everywhere, `<style>` and form elements, SVG, MathML and iframe attributes (`backend/utils/escape-html.go`). The saved HTML is shown with `v-html` (`components/Node/Document/ContentCompiled.vue` line 9).

## 3. What school-os has today

- **One shared editor.** `RichTextEditor` in `packages/ui/src/components/rich-text-editor.tsx` is Tiptap 3.35 with bold, italic, underline, two heading levels, lists, quotes, links, images and file attachments.
  - It sets `textDirection: "auto"` (line 140), so each Arabic or English line takes its own direction.
  - Markdown pasted as plain text turns into formatting (lines 150–156).
  - It saves Tiptap JSON (line 160), and `RichTextView` draws saved text only through the same schema (lines 286–296).
  - Units, the syllabus, discussions, rubrics and quiz questions use it.
- **No maths, tables, callouts, code blocks or table of contents.** `docs/features.md` and `docs/roadmap.md` never mention maths. The [frontend stack note](2026-12-08-school-platform-frontend-stack.md) found that Tiptap's `extension-mathematics` is MIT and uses KaTeX.
- **Offline changes.** `apps/web/src/lib/offline-queue.ts` and `device.ts` keep each unsent change until the server saves it. They keep refused changes visible with a retry (`retryRefused`) and lock so one tab sends at a time. The app installs as a web app (`apps/web/public/manifest.webmanifest`).
- **Printing**: the weekly memo has a print view (`modules/home/src/pages/memo.tsx`). Lunch print is [#534](https://github.com/Today20092/school-os/issues/534).
- **Planned and relevant**:
  - The `documents` module, "one place for policies, handbooks and forms", stage 1.0 (`docs/features.md`, roadmap row 10).
  - `lesson-planning`, stage 1.0.
  - The palette and search: [#471](https://github.com/Today20092/school-os/issues/471), [#474](https://github.com/Today20092/school-os/issues/474), [#477](https://github.com/Today20092/school-os/issues/477), [#628](https://github.com/Today20092/school-os/issues/628), [#622](https://github.com/Today20092/school-os/issues/622).
  - Private files: [#629](https://github.com/Today20092/school-os/issues/629), [#623](https://github.com/Today20092/school-os/issues/623), [#630](https://github.com/Today20092/school-os/issues/630).
  - Document versions: [#658](https://github.com/Today20092/school-os/issues/658), and the [Staff Hub note](2026-12-13-staff-assistant-board-and-document-versioning.md).
  - Theme and text size saved to the account: [#93](https://github.com/Today20092/school-os/issues/93).
  - The read cache: [#442](https://github.com/Today20092/school-os/issues/442), [#446](https://github.com/Today20092/school-os/issues/446), [#451](https://github.com/Today20092/school-os/issues/451).
  - Other sign-in providers (OIDC), stage later.
  - Projects board: working (`modules/projects`).

## 4. Feature by feature

"Who" names the person who needs it and why. "school-os" says whether it **has** it, has it **planned**, or **lacks** it.

| Alexandrie feature | school-os | Who needs it, and why | Recommendation |
|---|---|---|---|
| **KaTeX maths** (inline and block, plus chemistry via mhchem) | Lacks | Maths and science teachers write formulas in units, assignments and quiz questions. Students and parents must read them on a phone, so typing "x^2" in plain text is not enough. | **Adopt** with Tiptap's MIT `extension-mathematics` in the shared editor, so every module gets it at once. Teachers type `$…$` or click a toolbar button, and the formula shows in place. Check it inside Arabic lines, and check that screen readers read the formula (KaTeX outputs MathML). Open an issue. |
| **Callouts and `details`** | Lacks | Teachers mark "Remember", "Warning: due Friday" or a hidden answer to reveal later. Students scan a unit page faster. | **Adopt a small fixed set**: note, tip, warning and a collapsible block, with Tiptap's Details extension. Skip frames, columns, colours and card modifiers: they add choices that slow simple users ([principles](../principles.md#easy-for-anyone-deep-enough-for-experts)). |
| **Table of contents** from headings | Lacks | Parents and students reading a long syllabus or handbook jump to a section. | **Adopt** for the syllabus and the `documents` module. Build it from the h2 and h3 headings the editor already allows. |
| **Print stylesheet and `no-print` blocks** | Has it for the memo | A teacher prints a unit for a student without a device; the office prints a handbook. | **Adopt** a print layout for unit and syllabus pages, with the same approach as the memo. Skip `no-print` blocks until someone asks. |
| **Command Center**: an instant local filter, then a server search after a pause | Planned: [#471](https://github.com/Today20092/school-os/issues/471), [#474](https://github.com/Today20092/school-os/issues/474), [#628](https://github.com/Today20092/school-os/issues/628) | Teachers and the office jump to a class, person or screen without the menu. | **The plan already matches.** The pattern of an instant tier plus a debounced server tier is confirmed. Do not copy Alexandrie's in-memory list of every document: [the palette note](2026-12-15-keyboard-shortcuts-and-command-palette.md) says not to cache names in the browser. |
| **Full-text search with snippets** | Planned: [#628](https://github.com/Today20092/school-os/issues/628), [#622](https://github.com/Today20092/school-os/issues/622) | Teachers find "that worksheet on fractions" across their units. | **Idea only.** Use PostgreSQL full-text search with a snippet, filtered to what the person may see. MySQL `MATCH … AGAINST` has no Arabic stemming, and neither does PostgreSQL's `simple` setting. [#622](https://github.com/Today20092/school-os/issues/622) is where to measure that. |
| **Document tree** (workspace → folder → document, any depth), pins | Planned: `documents` module, 1.0 | The office keeps one copy of each policy, form and handbook. Staff find the current one. | **Borrow the shape** when `documents` starts: one tree, pins, and grants that pass down and only add access. School roles grant access, not single people, and who may publish is a permission ([the school decides its own rules](../principles.md#the-school-decides-its-own-rules)). |
| **Invite codes and public links** | Lacks | A school might want its public handbook readable without signing in. | **Read-only public links only, and only for documents the school marks public.** Never editable public links, and never for anything with student data ([privacy rules](../privacy.md)). Decide when `documents` starts. |
| **Kanban per category** | Has it: projects board | Staff track school work. | **Nothing to add.** |
| **Markdown source editor with a split preview, snippets, rainbow brackets** | Has a what-you-see editor | Only technical users want this. | **Leave out.** Parents, grandparents and young students must not see Markdown syntax. school-os already turns pasted Markdown into formatting, which helps the few who write Markdown. |
| **Raw HTML in notes, and a permissive sanitiser** | Has schema-only rendering | Nobody in a school needs it, and it puts every reader at risk. | **Leave out.** school-os draws saved text only through the Tiptap schema, which is safer. |
| **Mermaid and draw.io diagrams** | Lacks | Some teachers would use them. Most draw on paper or in Google Drawings and attach an image. | **Leave out for now.** Mermaid is code, which is too hard for most teachers. draw.io loads from embed.diagrams.net, an outside site, which the privacy rules would have to clear. Pictures and attachments already cover the need. |
| **Offline write queue** (deltas in IndexedDB) | Has it, done more safely | Teachers taking attendance on bad Wi-Fi. | **Do not copy.** Alexandrie clears the queue before sending, so a failure loses changes. school-os keeps each change until it is saved and shows refused ones. |
| **Version history** | Planned: [#658](https://github.com/Today20092/school-os/issues/658) | Staff restore last year's policy, or see who changed it. | Alexandrie has **none**. Nothing to learn here. |
| **ZIP backup with a manifest; selective restore** | Has full export and admin backups | A teacher leaving wants their own unit content; a school moves servers. | **Leave out as a new feature.** Full export and the admin command line cover the school. A teacher's own course export is "Course and quiz import and export" (Common Cartridge), stage later. |
| **Per-document looks** (LaTeX, Academic…), glassmorphism, custom CSS | Planned: school theming, [#88](https://github.com/Today20092/school-os/issues/88), [#93](https://github.com/Today20092/school-os/issues/93) | No school role needs seven looks per page. | **Leave out.** Custom CSS breaks the contrast checks in the [design system](../design-system.md). |
| **Document tabs and a resizable sidebar** | Lacks | Power users with many documents. | **Leave out.** Tabs add a second way to navigate that young and older users find confusing. The browser already has tabs. |
| **Upload limits and quotas per person** | Planned: [#629](https://github.com/Today20092/school-os/issues/629), [#630](https://github.com/Today20092/school-os/issues/630) | The host keeps the disk from filling up. | **Make limits a school setting with a default**, because how much space each person gets is the school's choice. Do not copy the trust in the browser's declared file type: [#629](https://github.com/Today20092/school-os/issues/629) checks the content. |
| **TOTP two-factor and a session list** | Lacks (Google sign-in and an email link; `revoke-sessions` on the command line) | The principal and office hold the most data. A parent who lost a phone wants to sign out everywhere. | **Idea for later.** A "signed-in devices" list with "sign out" is useful for everyone. Two-factor for staff with passwords matters little while staff use Google sign-in. |
| **Several OIDC providers** | Planned (stage later) | Schools on Microsoft or another sign-in. | **Already planned.** Alexandrie's numbered `OIDC_{i}_*` variables are a simple pattern for the admin command line. |
| **Voice dictation** | Lacks | Students who find typing hard. | **Leave out.** Phones and Chromebooks have dictation built in. |
| **8 languages, no Arabic or right-to-left** | Has English and Arabic | Arabic-speaking families and teachers. | **Poor fit.** Nothing to borrow for languages. |

## 5. Licence

Alexandrie is MIT (`LICENSE`). MIT code may be included in an AGPL-3.0 work if the MIT copyright and permission notice stay with it. The combined work is then shared under the AGPL. So **copying is allowed**: put the notice in the copied file or in a third-party notices file.

There is little worth copying, because the stacks differ:

- Its Markdown plugins work on markdown-it, and school-os uses Tiptap nodes.
- Its components are Vue, and school-os uses React.
- Its server is Go, and school-os's is TypeScript.

The one candidate is the KaTeX autocomplete list (`frontend/app/components/MarkdownEditor/katex-snippets.ts`, which is data), if the maths toolbar wants suggestions. KaTeX itself and Tiptap's maths extension are MIT already.

## 6. Checked against the principles

- **"Easy for anyone, deep enough for experts"**: maths, callouts and a table of contents add depth without new screens, because they live inside the one editor. The source editor, tabs, looks and diagrams fail this test.
- **"The school decides its own rules"**: upload limits, who may publish to `documents` and public handbook links become settings or permissions with defaults.
- **Privacy**: no outside diagram site, no editable public links, no raw HTML.
- **"Fast, responsive and light"**: KaTeX adds weight. Load it only on pages that contain a formula. Its size and load cost were not measured.
