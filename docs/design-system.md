# Design system

Read this before any styling, colour, theme, layout or shared-component change. Decided in [ADR 0001](adr/0001-frontend-stack.md) (shadcn in `packages/ui`, now on UI SDK per [ADR 0012](adr/0012-ui-sdk-instead-of-base-ui.md)) and [ADR 0006](adr/0006-school-theming-with-semantic-oklch-tokens.md) (semantic OKLCH tokens).

Tokens live in [`packages/ui/src/styles/tokens.css`](../packages/ui/src/styles/tokens.css). Components use semantic tokens only. A theme is a complete set of values for these names, so theme changes are token swaps, never component edits.

Check: `pnpm check:ui` (raw-colour ban + contrast for every token pair, both themes; `primary` must reach 4.5:1 because it is link text) and `pnpm check:rtl` (no physical left/right in Tailwind classes or CSS files).

## Tokens

Tier 1 primitives (`--neutral-*`, `--brand-*`, `--red-*`, `--green-*`, `--amber-*`, `--blue-*`, `--paper-*`) appear only in `tokens.css`. Tier 2 semantic tokens below are what components use, as Tailwind utilities (`bg-primary`, `text-muted-foreground`).

| Token | Role | Light | Dark |
| --- | --- | --- | --- |
| `background` / `foreground` | Page surface, body text | `neutral-0` / `neutral-950` | `neutral-950` / `neutral-50` |
| `card`, `popover` (+ `-foreground`) | Raised surfaces, menus | `neutral-0` / `neutral-950` | `neutral-900` / `neutral-50` |
| `primary` / `primary-foreground` | Main action, links, active nav | `brand-600` / `neutral-0` | `brand-400` / `neutral-950` |
| `secondary`, `muted`, `accent` (+ `-foreground`) | Quiet buttons, subdued surfaces, hover | `neutral-100` / `neutral-900` (muted text `neutral-600`) | `neutral-800` / `neutral-50` (muted text `neutral-400`) |
| `own-message` / `-foreground` | The viewer's own chat bubble in Messages and Staff Hub; other people's use `muted` | `brand-100` / `neutral-950` | `brand-900` / `neutral-50` |
| `destructive` / `-foreground` | Errors, absent, delete | `red-600` / `neutral-0` | `red-400` / `neutral-950` |
| `warning` / `-foreground` | Late, due soon | `amber-300` / `amber-800` | `amber-300` / `neutral-950` |
| `border`, `input`, `ring` | Dividers, field edges (3:1), focus | `neutral-200`, `neutral-500`, `brand-600` | `neutral-800`, `neutral-500`, `brand-400` |
| `overlay` | Scrim behind sheets and dialogs | black 30% | black 30% |
| `chart-1`…`chart-5` | Chart series | brand, green, amber, blue, red | lighter steps of the same |
| `sidebar-*` | Sidebar surface, mirrors the set above | `neutral-50` surface | `neutral-900` surface |
| `paper` / `paper-foreground` | The public website's page (`apps/site`); the app keeps `background`. `muted-foreground` and `primary` are checked on it too | `paper-50` (Meadow's `#FFF8EE`) / `neutral-950` | `neutral-950` / `neutral-50` |

### School accent

A school sets one value: `--brand-hue` (OKLCH hue 0–360, from `school.accentHue`). Lightness and chroma stay fixed, so contrast holds; `pnpm check:ui` proves it for every hue from 0 to 359. Print every pair for one hue: `BRAND_HUE=165 node scripts/check-contrast.mjs packages/ui/src/styles/tokens.css`.

The default is hue 47, Meadow's Sunlit Apricot: burnt apricot `brand-600` in light theme, bright apricot `brand-400` in dark. It shows before sign-in and for a new school (`school-os add-school`) until the school's own hue replaces it.

### Theme seeds

The accent hue is a theme seed ([ADR 0013](adr/0013-theme-seeds-for-schools-classes-and-people.md)): a bounded value that `tokens.css` turns into tokens. Only `applyTheme()` from `@school-os/ui/lib/theme` writes seeds. To add one (a font, a radius, a class colour): add it to `ThemeSeeds` and `applyTheme`, read it in `tokens.css`, make `scripts/check-contrast.mjs` sweep its allowed values, and offer only those values in the picker.

## Which token for…

| Need | Use |
| --- | --- |
| Page background | `bg-background text-foreground` (set on `body`) |
| Card or panel | `<Card>` (uses `bg-card text-card-foreground`) |
| Hover or selected row | `bg-accent text-accent-foreground` |
| Secondary text | `text-muted-foreground` |
| Status label | `<Badge variant="warning \| destructive">` (adds the status icon), for something unusual only. Finished: a gray tick and words. See "When to use what". |
| Kind of thing in a row | `<IconTile icon={…} tone="quiet">` with an icon from `@school-os/ui/lib/icons`; `<WorkKindIcon kind>` for work |
| Callout | `<Alert>` |
| Final step of a serious action (send an alert, delete) | `<Button variant="danger">` (solid red). The way into it uses `variant="destructive"` (tinted), so it doesn't alarm people every day. |
| Selected option | `ToggleGroup` / `Toggle`: selected shows a 2px `primary` ring and a light tint. Don't override it with `className`. |
| Link | `text-primary` |
| Focus | `ring-ring` (outline kept for forced colours) |

## When to use what

One vocabulary for every screen, so people learn it once ([ADR 0015](adr/0015-one-interface-vocabulary.md), [sources](research/2026-12-22-interface-rules.md)). Before you add anything, ask:

1. Would anyone miss it? If not, leave it out.
2. What is the one thing to see first? Make that loudest and everything around it quieter.
3. Do we already have a way to do this? Use the same one, in the same place.

### The parts of a page

Every page below the menu has these, in this order:

1. **Path**: where you are and the way back. On a phone, one link back to the page above.
2. **Heading**: icon, name, one line of facts, and at most one main button.
3. **The answer** the person came for, in one large panel, on pages that have one (a grade, how much is graded, the class that is on now).
4. **Sections** of rows. A row is an icon when kinds differ, a name, one gray line, a status when something is unusual, and an arrow when it opens a page.

Messages and Staff Hub keep the list beside the open conversation on a computer.

### Things people press

| Use | When | Why |
| --- | --- | --- |
| Main button (filled) | One per page, named with a verb. When the job is done it becomes a quiet line with "Change" or "Undo". On a phone it stays at the bottom of the screen, just above the phone menu. | Two make people stop and choose, and one that stays loud gets ignored. |
| Outlined button | Something else you can do on this page. | It looks as strong as it is needed. |
| Text button in `primary` | A small tool inside one section, such as "Edit plan". | |
| Row with an arrow | Opens a page, and goes straight to the thing itself: a comment opens that conversation, a score opens that test. | Nobody should have to find it a second time. |
| Underlined link | Only inside a sentence. | Rows and buttons already look pressable. |
| Tabs | One thing with several separate tools, such as a class. Six at most, always the same ones, one row, never tabs inside tabs. | Tabs that come and go stop being a map. |
| Chips | Change what this page shows, such as which child. They never open another page. | Keeps "filter" and "go" apart. |
| Menu | One quick choice about the thing pressed, such as react, mute or resolve. It opens at the mouse, or at its button from the keyboard. | |
| Dialog | A short task or a quick look that returns to the same place, such as adding or opening an event. Centered, full screen on phones. It closes with Escape, keeps what was typed, and never opens a second dialog on top. If it can be linked to, it has its own address. | |
| Side panel (`Sheet`) | Reference information about the page that is open, such as who can read a conversation, its files and its pins. It opens at the side and fills the screen on phones. Not for a task or a form: use a dialog. | The page stays where it was, and there is room for a long list. |
| Page | Work people stay in, that leads to more pages or needs the room, such as a class, a student or a conversation. | |

Everything pressable is at least 44px tall on a phone.

**Phone menu**: on a phone, the menu is a bar at the bottom of the screen, where a thumb reaches, with an icon and a word for each place. It has five places at most, and the last one is More, which opens a page with the rest. Computers keep the side menu. The bar goes away while a full-screen dialog is open and while the keyboard is up. An open Staff Hub conversation also takes its place and the top bar's, until Back. Tabs inside a page (Today, Work, Grades) stay under the page title, because they change that page and don't take people somewhere else. Two bars at the bottom would look like one menu. The button left at the top holds only the school, the colour theme and the account.

### Things that inform

| Use | When | Why |
| --- | --- | --- |
| Tag (`Badge`) | Only something unusual that is true now, one per row. No tag means all is well. | When every row has one, none stands out. |
| Gray line | Facts that could change what someone does next. | The rest is noise while scanning. |
| Icon | To tell kinds apart, or with a status or a button, always with words. If every row would have the same icon, leave it out. | The same icon everywhere says nothing. |
| Empty state | Say what is true and what to do next: "Not graded yet", never a 0. | A blank or a zero looks like a bad grade or a broken page. |

### After someone presses

- Show the result where they pressed: the button itself changes. Use a toast only when that place is gone.
- A toast that only says something is done never holds up the page's own buttons: it leaves on time under a resting pointer, and a press goes straight to the page. While a form dialog or side panel is open, actionable notifications have their own space below it. The shared dialog sets its height and shrinks to make that room, so a form dialog keeps its Save in `DialogFooter` and sets no `max-h` of its own. An error, or a toast with its own button, stays while it is hovered. Hovering a saved one on purpose, away from those buttons, or focusing it keeps it open. The shared `Toaster` does this (issue 902), so pages add nothing.
- Offer "Undo" or "Change". Ask "Are you sure?" only when it can't be taken back.

## What colour, shape and size mean

Every visual property carries one meaning, the same on every screen, so people learn it once. If a property has no meaning in a place, leave it neutral.

**Hue says status, nothing else.** A status colour always appears with its status icon (`statusIcon` in `@school-os/ui/lib/icons`), so colour is never the only cue. `<Badge>` adds the icon for you.

| Hue | Means | Examples |
| --- | --- | --- |
| `destructive` (red) | Wrong now, or needs action now | Missing work, absent, failed delivery, urgent alert, error |
| `warning` (amber) | Becomes a problem soon if ignored | Due today, late, tardy, stale project |
| `primary` (school colour) | You can act here | Main button, links, active nav, selected option |
| `tint-*` | Which class | Class name, class colour bar. Never a status. |
| `foreground` as a fill (near-black, near-white in dark) | Happening now | The time line, the "Now" tag, the current step |
| neutral (`muted-*`) | Everything else: finished, fine, worth knowing, and categories. Finished gets a gray tick and words. | Turned in, attendance taken, excused, event kinds, counts, "Coming up" |

Don't use a status hue for a category. A test is not "warning" and a holiday is not "primary". Categories get a shape instead. Green is never "done", because a school may pick green as its own colour, which means "you can act here".

**Contrast and size say how much it matters.** Rank on one scale wherever it applies:

| Level | Text | Icon tile (`IconTile` tone) |
| --- | --- | --- |
| Act now | The attention list on home screens, and only there | status tone (`destructive`, `warning`) |
| Prepare for | `font-medium` title | `medium`: tests and quizzes still to come |
| Routine | `font-medium` title, `text-sm text-muted-foreground` meta line | `quiet`: homework, classwork, events, and any past work |

The largest thing on a page is the answer the person came for. Use bold for what people scan for and gray for what supports it. Keep what belongs together close, and add a line or a box only when space alone doesn't show it.

Type sizes: `h1` page title (`PageHeader`), `h2` section (`PageSection`), row title `font-medium`, meta `text-sm text-muted-foreground`, fine print `text-xs text-muted-foreground`. Icon tiles are `md` (32px) in lists, `sm` in dense tables, and `lg` only on the K–5 home.

**Shape says what kind of thing it is.** Each noun has one icon, taken from `@school-os/ui/lib/icons`. Never use one shape for two meanings (homework is a backpack because the house is Home):

| Map | Shapes |
| --- | --- |
| `workKindIcon` | test clipboard-check, quiz list-checks, homework backpack, classwork pencil |
| `eventKindIcon` | event, holiday sun, exam (the test shape), due clock, trip bus, meeting, project kanban, personal |
| `attendanceIcon` | present check, absent x (red), tardy clock (amber), excused file |
| `messageIcon` | announcement megaphone, urgent siren, message speech bubble (also the Messages nav icon) |
| `coverageIcon` | curriculum standards in a class: assessed circle-check, taught circle-dot, planned dashed circle, not covered circle. Gray, always with the word |
| `senderIcon` | who wrote: student graduation cap, staff briefcase (also the Staff Hub nav, palette and alert icon). A family's message takes the speech bubble. Always with the word: "Parent · name", "Student", "Staff Hub" |
| `feedbackIcon` | feedback about the app: the button that sends it and the page that reads it |
| `statusIcon` | destructive circle-alert, warning triangle-alert, done circle-check (gray), info (gray) |

A row that lists things of mixed kinds starts with an `IconTile` (or `WorkKindIcon`) and names the kind in its meta line, so the tile stays decorative (`aria-hidden`). Rows that are all the same kind don't need a tile.

## Product identity and school identity

[Meadow](../brand/README.md) is the product's default identity. A school's name and accent always come first on its own screens.

| Where | What shows |
| --- | --- |
| Browser tab, home-screen shortcut, installed app | Meadow icons and `manifest.webmanifest` in `apps/web/public`, copied from `brand/`. Copy them again when the brand files change. The tab title is the school's short name once someone signs in. |
| Sign-in and first access without a role | `WelcomeFrame`: Meadow logo and petals |
| Top of the sidebar | The school's initial on its accent, and its name. Schools can't upload a logo yet; when they can, it goes here. |
| Bottom of the sidebar | `MeadowLogo`, small, hidden when the sidebar is collapsed to icons |
| Loading a whole screen, empty states | `MeadowLoader` and the petals inside `Empty`, in `primary`, so they take the school's accent |

`MeadowLogo`, `MeadowLoader` and `MeadowPetals` come from `@school-os/ui/components/meadow`. Never recolour or mirror the logo. Petals are decoration: `aria-hidden`, 8% opacity, behind the text. Leave them off errors (`<Empty petals={false}>`). The loader stays still with reduced motion.

## Type

| Role | Utility | Face |
| --- | --- | --- |
| Page title (27px, 24px on phones), section heading (18px), card, dialog and sheet titles | `font-heading font-bold` | Rubik Bold |
| Buttons, names, scores and key values | `font-semibold` | Geist |
| Navigation, labels, body | `font-medium` or normal | Geist |
| Arabic text in every role | the same classes | Noto Sans Arabic |

Only Rubik's bold Latin files load, so `font-heading` always goes with `font-bold`. Use `tabular-nums` for scores, and don't add letter spacing: it breaks joined Arabic letters.

## Components and layout

All shared UI lives in `packages/ui` and is imported as `@school-os/ui/components/<name>`. Apps and modules never build their own header, sidebar, page wrapper or styled `div` that a component already covers.

| Component | Use for |
| --- | --- |
| `AppShell` (`app-shell`) | The frame of every signed-in screen: skip link, sidebar nav (sheet on phones), top bar, `<main id="main">`, footer, tooltip provider. Pass `renderLink` for the router. |
| `Page` (`page`) | Width and gutters. `width="narrow"` for forms, `"wide"` for tables like the gradebook. |
| `PageHeader` (`page`) | The page's single `h1`, description, actions (primary action last). |
| `PageSection` (`page`) | A labelled region with an `h2`. |
| `MeadowLogo`, `MeadowLoader`, `MeadowPetals` (`meadow`) | The product's logo, whole-screen loading and petal decoration. See "Product identity and school identity". |
| `ThemeToggle` (`theme-toggle`) | System/Light/Dark switch. Pass translated `labels`. |
| shadcn components | alert, avatar, badge, breadcrumb, button, card, dialog, dropdown-menu, empty, field, input, input-group, item, label, progress, scroll-area, select, separator, sheet, sidebar, skeleton, spinner, table, tabs, textarea, toast, toggle, toggle-group, tooltip |
| Older components | `calendar`, `checkbox`, `data-table`, `menu`, `sortable` (drag and drop), restyled to these tokens. Prefer `dropdown-menu` over `menu` in new code. |
| Formatted text people write | `RichTextEditor` / `RichTextView` (`rich-text-editor`, Tiptap). [shadcn Typeset](https://ui.shadcn.com/docs/typeset), vendored in `styles/typeset.css`, styles the content with the `typeset-post` preset (links in `primary`). Use `typeset typeset-post` only for text people write (posts, replies, messages, announcements), never for app screens. Inside it, don't add size or spacing classes; tune the preset's `--typeset-*` values instead. |
| Class colours | `tint` from `@school-os/ui/lib/tint`: one of six `--tint-*` tokens per class, checked at 4.5:1 on card and page. |

Add a shadcn component from the repo root: `pnpm ui:add <name>`. It lands in `packages/ui`. Then run `pnpm check:ui` and swap any raw colour it reports for a token (as done for `bg-overlay` in sheet and dialog).

Follow the shadcn rules: `gap-*` not `space-*`, full Card composition, `FieldGroup` + `Field` for forms, `Empty` for empty states, `Skeleton` for loading, icons in buttons with `data-icon`, `render` (UI SDK) for custom triggers.

## Forms

Use the form module (`@school-os/ui/components/form`, on TanStack Form) for any form that checks what was typed against a contract schema, or edits saved data that can change while it is open. A form with one to five independent boxes and no rules stays plain `Field`s.

```tsx
const form = useSchoolForm({
  values: { title: saved?.title ?? "" }, // as typed; numbers are text
  schema: ThingDraft, // from the contract
  toInput: (typed) => typed, // turn text into what the schema takes (`typedNumber`)
  onSubmit: (checked) => save.mutateAsync(checked), // return the promise
});
<Form of={form}>
  <form.Text name="title" label={t("thing.title")} />
</Form>;
```

- Parts: `Text`, `LongText`, `Number`, `DateTime`, `Checkbox`, `Choice`. Wrap anything else in `form.Control`, read `form.values` and write with `form.set`. Its wrong boxes need `aria-invalid`, or a `Mistake`, so the first mistake can be found. A form that stays on screen once sent goes back with `form.reset(values)`.
- The module does the rest: problems show on the first save and then on each change, in words from `locales/*/form.ts`; the first one gets the focus; a second save waits for the first; the starting values are held, so a refresh can't change an open form.
- `check` adds a rule the contract doesn't have; to show it before a save, give the part the same text as `error`.
- Put what closes the form in the mutation's `onSuccess` option (`save.mutateAsync(x, { onSuccess })`), never in `.then` or after `await`. That is enough only if closing unmounts the form (`{open && <Editor />}`): then a late answer is dropped. A form that stays mounted when closed must reset and close only if `unchanged()` (the third argument of `onSubmit`) is true, and otherwise only show the toast; keep everything it sends in `values`, so the answer is right.
- Don't type a contract limit again (`maxLength`, `min`, `max`); the schema refuses and the module says so.

### Someone else changed it

An editor of a saved record, which two people can have open, saves with `useVersionedSave` and shows `<SaveProblem>` (`@school-os/ui/components/save-problem`); wrap it in `<Reopenable>` when "load theirs" should start it again. The server returns the record's `version` to people who may edit it and refuses an older one (`apps/server/src/versions.ts`). Keep the editor mounted when its query drops a deleted record (`useKeptWhenGone`), or what was typed is lost.

## Large text

`large-text:` styles apply only while `<html>` has `data-large-text`: the text is larger than 16px and the window is narrower than 40rem. [`large-text.ts`](../packages/ui/src/lib/large-text.ts) sets it, because a media or container query never sees the root font size.

Use it for a change that only large text needs, such as a title on its own line, a wrapping button or a stacked form. At normal size the layout stays as it was, so write the normal classes first and add `large-text:` ones. In a row that wraps, give the text column a minimum width (`large-text:min-w-24`), or it can shrink to nothing.

It follows the browser's default font size and, on Android Chrome 146 or later, the text size set on the phone, through `<meta name="text-scale" content="scale">` in [`index.html`](../apps/web/index.html). Chrome on the emulator stopped at 200% (a 32px root) however much larger the phone was set. A phone set smaller than usual gets smaller text too (a 14px root at 0.82). There is no floor on purpose: a media query's rem would ignore it, so the breakpoints and the layout would disagree. Never set a font size in px or `%` on `html`: it would override the phone's setting. Write a breakpoint that JavaScript reads in rem, as Tailwind's do. Android Chrome reloads the page when the setting changes, with or without the tag.

On Windows the tag changes what Windows' "Text size" setting does in Chrome (and probably Edge): instead of scaling the whole page, it scales only sizes in rem.

The limits: page zoom goes further (300%) and the media queries handle that, not `large-text:`. It does not follow Firefox's "zoom text only". iOS Safari ignores the tag; that and Android were not tried on a real phone.

## Keyboard shortcuts

Register every shortcut with `useShortcut` from `@school-os/ui/lib/shortcuts` (UI SDK's shortcuts, [research](research/2026-12-15-keyboard-shortcuts-and-command-palette.md)). It matches letters by physical key, so Ctrl+B works on an Arabic layout. It pauses page shortcuts while a dialog is open, and `shortcuts.list()` lists them for a help sheet. A test refuses a `keydown` listener on `window` or `document`. Keys inside one focused widget, such as grid cells or the editor, use that widget's own `onKeyDown`.

```tsx
useShortcut("alt+arrowdown", () => move(1), { description: t("work.next") });
useShortcut(readOnly ? null : "mod+enter ctrl+enter", save, { description: t("work.saveNext") });
```

- Give each shortcut a `description` through `t()`, in English and Arabic. Pass `null` as the keys to turn it off.
- Write `mod` for Command on a Mac and Ctrl elsewhere. Keys separated by a space are alternatives: if text on screen says Ctrl+, register `ctrl+…` too, or a Mac only takes Command.
- Don't use Ctrl+Shift or Alt+Shift: Windows switches the keyboard layout with them, and Arabic-English typists press them all the time.
- No new plain-letter shortcuts. The only ones are `?` (the shortcut sheet) and `g` then a letter (a nav entry's `sequence` in its manifest), in `apps/web/src/components/keyboard-shortcuts.tsx`. Each person can turn them off (`core.setSingleKeyShortcuts`, WCAG 2.2 SC 2.1.4), so a new one must check `useMe().singleKeyShortcuts` too.
- The `?` sheet lists every shortcut with a `description` that works on the screen; ones the shell registers go under "Everywhere".
- Every shortcut needs a visible button or menu route that does the same thing. The shortcut is only a faster way.

### Commands in the palette

A module lists what the palette offers in its manifest's `commands` (issue 474); `commandsFor` filters them by role and ability, like the menu. A `navigate` command goes to a path, a `navigate-in-class` command first asks which of the person's classes, and an `action` command is offered under "On this screen" only while its screen calls `useScreenCommand`:

```tsx
useScreenCommand(gradeCommands.next, () => move(1), { repeat: true });
```

That hook registers the command's `shortcut` too, so use it instead of `useShortcut` for anything the palette should list. Each command has a `labelKey` and a `keywordsKey`, comma-separated words in English and Arabic that the search also matches.

## Theme

System/Light/Dark. An inline script in [`apps/web/index.html`](../apps/web/index.html) resolves it before first paint (no flash), sets `.dark` and `color-scheme` on `<html>`, and exposes `window.__theme`. The choice is stored in `localStorage.theme`; no stored value means System. React reads it with `useTheme()` from `@school-os/ui/hooks/use-theme`. Do not add another theme provider, per-page theme scripts, or a pinned `class="light"`.

## Forbidden (enforced by `pnpm check:ui`)

- `Tailwind palette class "bg-white". Use a semantic token utility: bg-background, bg-card, bg-muted, text-foreground, …`
- `Hex color #3b82f6 outside the token file. Reference a semantic token: var(--background), var(--primary), …`
- `dark: variant in feature code. Dark mode comes from token values; use semantic utilities so the .dark token set applies automatically.`
- `.dark selector outside the token file. Move the value into a semantic token defined under :root and .dark.`
- `CSS variable written from script (.setProperty("--brand-hue…). Theme values go through applyTheme() in @school-os/ui/lib/theme; …`

`dark:` is allowed only in `packages/ui/src/components` (vendored shadcn code). Exempt a justified line with `design-system-allow: <reason>`. Current exemptions: the `@custom-variant dark` line in `globals.css`, and the `COLORS` line of the theme boot scripts in `apps/web/index.html` and `apps/site/src/components/layout/ThemeBoot.astro` (the `theme-color` meta cannot read CSS variables), and the `setProperty` line in `packages/ui/src/lib/theme.ts` (the one writer of theme seeds). Exemptions match on the same line, so keep the comment on that line when reformatting.

## Adding a token

1. Define it under `:root` and `.dark` in `tokens.css`, referencing primitives.
2. Expose it in `@theme inline`.
3. Run `pnpm check:ui`; both themes must pass. Add the pair to `scripts/check-contrast.mjs` if it is a new text pair.
4. Add its row above.
