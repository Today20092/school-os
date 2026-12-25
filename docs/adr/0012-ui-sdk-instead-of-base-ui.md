# UI SDK instead of Base UI under shadcn

Our shadcn components in `packages/ui` are now built on [UI SDK](https://ui-sdk.dev) (`@ui-sdk/react`, shadcn style `ui-sdk-nova`) instead of Base UI. This replaces the "on Base UI" part of [ADR 0001](0001-frontend-stack.md); the rest of that decision stands. UI SDK keeps keyboard, focus, dismissal and ARIA behaviour in a framework-free core, renders popups in the browser's top layer, and is written for agents to build and drive, which suits how we work.

## Consequences

- UI SDK is in beta (pinned to `0.1.0-beta.24`). Expect breaking changes on upgrade; read its changelog first.
- Components keep their names and props, with these differences: Button has no `nativeButton` (pass `render={<Link />}` alone), there is no Portal part or direction provider (`AppShell` takes `dir`), `toast` is a function (`toast.add` is kept as an alias), and popups report `data-side` as top, right, bottom or left only.
- `Calendar` stayed on react-day-picker until its one use, Calendar's small month, was removed (issue 818).
- Cnippet components are written for Base UI. Port them to UI SDK before adding them.
