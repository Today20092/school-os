# Design system

Read this before any styling, colour, theme, layout or shared-component change. Decided in [ADR 0001](adr/0001-frontend-stack.md) (shadcn on Base UI in `packages/ui`) and [ADR 0006](adr/0006-school-theming-with-semantic-oklch-tokens.md) (semantic OKLCH tokens).

Tokens live in [`packages/ui/src/styles/tokens.css`](../packages/ui/src/styles/tokens.css). Components use semantic tokens only. A theme is a complete set of values for these names, so theme changes are token swaps, never component edits.

Check: `pnpm validate:ui` (raw-colour ban + contrast for every token pair, both themes).

## Tokens

Tier 1 primitives (`--neutral-*`, `--brand-*`, `--red-*`, `--green-*`, `--amber-*`, `--blue-*`) appear only in `tokens.css`. Tier 2 semantic tokens below are what components use, as Tailwind utilities (`bg-primary`, `text-muted-foreground`).

| Token | Role | Light | Dark |
| --- | --- | --- | --- |
| `background` / `foreground` | Page surface, body text | `neutral-0` / `neutral-950` | `neutral-950` / `neutral-50` |
| `card`, `popover` (+ `-foreground`) | Raised surfaces, menus | `neutral-0` / `neutral-950` | `neutral-900` / `neutral-50` |
| `primary` / `primary-foreground` | Main action, links, active nav | `brand-600` / `neutral-0` | `brand-400` / `neutral-950` |
| `secondary`, `muted`, `accent` (+ `-foreground`) | Quiet buttons, subdued surfaces, hover | `neutral-100` / `neutral-900` (muted text `neutral-600`) | `neutral-800` / `neutral-50` (muted text `neutral-400`) |
| `destructive` / `-foreground` | Errors, absent, delete | `red-600` / `neutral-0` | `red-400` / `neutral-950` |
| `success` / `-foreground` | Present, done, passing | `green-700` / `neutral-0` | `green-300` / `neutral-950` |
| `warning` / `-foreground` | Late, due soon | `amber-300` / `amber-800` | `amber-300` / `neutral-950` |
| `info` / `-foreground` | Excused, notices | `blue-700` / `neutral-0` | `blue-300` / `neutral-950` |
| `border`, `input`, `ring` | Dividers, field edges (3:1), focus | `neutral-200`, `neutral-500`, `brand-600` | `neutral-800`, `neutral-500`, `brand-400` |
| `overlay` | Scrim behind sheets and dialogs | black 30% | black 30% |
| `chart-1`…`chart-5` | Chart series | brand, green, amber, blue, red | lighter steps of the same |
| `sidebar-*` | Sidebar surface, mirrors the set above | `neutral-50` surface | `neutral-900` surface |

### School accent

A school sets one value: `--brand-hue` (OKLCH hue 0–360, from `school.accentHue`). The app sets it on `<html>` at runtime; lightness and chroma stay fixed, so contrast holds. Every hue from 0 to 330 in 30° steps passes. Check one: `BRAND_HUE=165 pnpm validate:ui`.

## Which token for…

| Need | Use |
| --- | --- |
| Page background | `bg-background text-foreground` (set on `body`) |
| Card or panel | `<Card>` (uses `bg-card text-card-foreground`) |
| Hover or selected row | `bg-accent text-accent-foreground` |
| Secondary text | `text-muted-foreground` |
| Status label | `<Badge variant="success \| warning \| info \| destructive \| secondary">` |
| Callout | `<Alert>` |
| Final step of a serious action (send an alert, delete) | `<Button variant="danger">` (solid red). The way into it uses `variant="destructive"` (tinted), so it doesn't alarm people every day. |
| Selected option | `ToggleGroup` / `Toggle`: selected shows a 2px `primary` ring and a light tint. Don't override it with `className`. |
| Link | `text-primary` |
| Focus | `ring-ring` (outline kept for forced colours) |

## Components and layout

All shared UI lives in `packages/ui` and is imported as `@workspace/ui/components/<name>`. Apps and modules never build their own header, sidebar, page wrapper or styled `div` that a component already covers.

| Component | Use for |
| --- | --- |
| `AppShell` (`app-shell`) | The frame of every signed-in screen: skip link, sidebar nav (sheet on phones), top bar, `<main id="main">`, footer, tooltip provider. Pass `renderLink` for the router. |
| `Page` (`page`) | Width and gutters. `width="narrow"` for forms, `"wide"` for tables like the gradebook. |
| `PageHeader` (`page`) | The page's single `h1`, description, actions (primary action last). |
| `PageSection` (`page`) | A labelled region with an `h2`. |
| `ThemeToggle` (`theme-toggle`) | System/Light/Dark switch. Pass translated `labels`. |
| shadcn components | alert, avatar, badge, breadcrumb, button, card, dialog, dropdown-menu, empty, field, input, input-group, item, label, progress, scroll-area, select, separator, sheet, sidebar, skeleton, spinner, table, tabs, textarea, toast, toggle, toggle-group, tooltip |

Add a shadcn component from the repo root: `pnpm dlx shadcn@latest add -c apps/web <name>`. It lands in `packages/ui`. Then run `pnpm validate:ui` and swap any raw colour it reports for a token (as done for `bg-overlay` in sheet and dialog).

Follow the shadcn rules: `gap-*` not `space-*`, full Card composition, `FieldGroup` + `Field` for forms, `Empty` for empty states, `Skeleton` for loading, icons in buttons with `data-icon`, `render` (Base UI) for custom triggers.

## Theme

System/Light/Dark. An inline script in [`apps/web/index.html`](../apps/web/index.html) resolves it before first paint (no flash), sets `.dark` and `color-scheme` on `<html>`, and exposes `window.__theme`. The choice is stored in `localStorage.theme`; no stored value means System. React reads it with `useTheme()` from `@workspace/ui/hooks/use-theme`. Do not add another theme provider, per-page theme scripts, or a pinned `class="light"`.

## Forbidden (enforced by `pnpm validate:ui`)

- `Tailwind palette class "bg-white". Use a semantic token utility: bg-background, bg-card, bg-muted, text-foreground, …`
- `Hex color #3b82f6 outside the token file. Reference a semantic token: var(--background), var(--primary), …`
- `dark: variant in feature code. Dark mode comes from token values; use semantic utilities so the .dark token set applies automatically.`
- `.dark selector outside the token file. Move the value into a semantic token defined under :root and .dark.`

`dark:` is allowed only in `packages/ui/src/components` (vendored shadcn code). Exempt a justified line with `design-system-allow: <reason>`. Current exemptions: the `@custom-variant dark` line in `globals.css`, and the `COLORS` line of the theme boot script in `apps/web/index.html` (the `theme-color` meta cannot read CSS variables). Exemptions match on the same line, so keep the comment on that line when reformatting.

## Adding a token

1. Define it under `:root` and `.dark` in `tokens.css`, referencing primitives.
2. Expose it in `@theme inline`.
3. Run `pnpm validate:ui`; both themes must pass. Add the pair to `scripts/check-contrast.mjs` if it is a new text pair.
4. Add its row above.
