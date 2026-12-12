---
name: verify-school-os
description: Verify a school-os screen in a real browser as an allowed and a blocked role, with `pnpm verify:screen` and the feature map. Use after changing a screen, route, permission or the server data a screen shows, and before opening its pull request.
---

# Verify a screen

1. **Find the rows.** Open [the feature map](../../../docs/agents/feature-map.md) and pick the row of every route your change reaches, including screens that read data you changed. Done when each changed page, hook and procedure maps to a row.
2. **Run each route as an allowed person and a blocked one**, in one run:

   ```sh
   pnpm db:up
   pnpm verify:screen --route /exports --as staff-principal --as staff-math
   ```

   Without `--url` it starts `pnpm dev:agent` and stops it afterwards. For several routes, keep one `pnpm dev:agent` running and pass its URL with `--url`. The first page on a new server compiles the app, so allow it a few minutes on a busy machine.

3. **Read what each person saw**, not only the exit code. The run exits 1 on a console error, a crash, a 5xx, a page that never finished loading, or the wrong person signed in. It can't know who should see what: compare `text` and the snapshot file with the map's "Check" column. A blocked person must see the refusal and none of the data. Done when every allowed and blocked person in the row matches.
4. **Check the other layouts** when you changed how the screen looks: `--lang ar` and `--viewport phone`, with `--screenshot <file.png>` to judge them.
5. **Update the map.** A pull request that adds or changes a screen updates its row in `docs/agents/feature-map.md` in the same pull request. `pnpm check` fails when a route has no row; only you can tell when a role or check has changed.

`refused` lists 4xx answers. They are how the server turns a blocked person away, so they don't fail the run; for an allowed person, one is a bug.
