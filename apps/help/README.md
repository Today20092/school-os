# Help pages

The help site (#29), built with Starlight. One task per page, titled as the question people ask, in plain Markdown that the app's Help panel and later the in-app helper (#30) also read.

Run it with `pnpm --filter @school-os/help dev` (port 4321, on all interfaces). `pnpm build` builds it with the app. Search and Arabic right to left come from Starlight.

- English pages live in `src/content/docs/`, Arabic in `src/content/docs/ar/`. Every page has both; the file name is the page's slug and the title is in frontmatter. The app shows the Arabic page to Arabic readers.
- Each menu entry in a module's `manifest.ts` names its page in `helpSlug`; a screen off the menu names it on its `pages` entry. `helpSlugFor()` in `apps/web/src/menu.ts` picks the page for the current screen. A test fails if a page is missing in either language.
- The app's **Help** button opens the page for the current screen in a side panel, using only headings, lists and **bold** (see `apps/web/src/lib/help-markdown.ts`). Keep pages to that subset; a test fails if marks are left over.
- Write the answer first, in short numbered steps, with the same words as the app and `GLOSSARY.md`.
- Screenshots come later, made from the fake school, so they never show real people.

| Page | For |
| --- | --- |
| [Getting started](src/content/docs/getting-started.md) | Everyone |
| [How do I see my child's grades?](src/content/docs/see-grades.md) | Parents, students |
| [How do I tell the school why my child is absent?](src/content/docs/explain-absence.md) | Parents |
| [How do I give a quiz?](src/content/docs/quizzes.md) | Teachers |
| [How do I grade with a rubric?](src/content/docs/rubrics.md) | Teachers |
| [How do class discussions work?](src/content/docs/discussions.md) | Teachers, students |
| [How do I use units?](src/content/docs/units.md) | Everyone |
| [How do I take attendance?](src/content/docs/take-attendance.md) | Teachers |
| [How do I enter grades?](src/content/docs/enter-grades.md) | Teachers |
| [How do I read and answer messages?](src/content/docs/messages.md) | Parents, staff |
| [How do I put school dates in my calendar?](src/content/docs/add-to-your-calendar.md) | Everyone |
| [How do I import students and families?](src/content/docs/import-students.md) | Office, principal |
| [How do I send an emergency alert?](src/content/docs/send-emergency-alert.md) | Principal |
| [How do I send class lists to our learning tools?](src/content/docs/export-rosters.md) | Principal |
| [How do I track a school project?](src/content/docs/projects.md) | Staff |
| [How do I change what a staff member can do?](src/content/docs/staff-permissions.md) | Principal |
| [How do I send school events to another system?](src/content/docs/webhooks.md) | Principal |
| [How do I read the feedback people send?](src/content/docs/read-feedback.md) | Principal |
