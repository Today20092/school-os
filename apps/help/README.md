# Help pages

The help site (#29), built with Starlight (proposed in #29; **needs the owner's OK**, delete this folder if not). One task per page, titled as the question people ask, in plain Markdown that the app's Help panel and later the in-app helper (#30) also read.

Run it with `pnpm --filter help dev` (port 4321, on all interfaces). Search and Arabic right to left come from Starlight; an Arabic page that doesn't exist yet shows the English one with a notice.

- English pages live in `src/content/docs/`, Arabic in `src/content/docs/ar/`. The file name is the page's slug; the title is in frontmatter.
- Each menu entry in `apps/web/src/modules/registry.ts` names its page in `helpSlug`; `helpSlugFor()` there also covers screens off the menu. A test fails if a page is missing.
- The app's **Help** button opens the page for the current screen in a side panel, using only headings, lists and **bold** (see `apps/web/src/lib/help-markdown.ts`). Keep pages to that subset; a test fails if marks are left over.
- Write the answer first, in short numbered steps, with the same words as the app and `GLOSSARY.md`.
- Screenshots come later, made from the fake school, so they never show real people.

| Page | For |
| --- | --- |
| [Getting started](src/content/docs/getting-started.md) | Everyone |
| [How do I see my child's grades?](src/content/docs/see-grades.md) | Parents, students |
| [How do I tell the school why my child is absent?](src/content/docs/explain-absence.md) | Parents |
| [How do I take attendance?](src/content/docs/take-attendance.md) | Teachers |
| [How do I enter grades?](src/content/docs/enter-grades.md) | Teachers |
| [How do I read and answer messages?](src/content/docs/messages.md) | Parents, staff |
| [How do I put school dates in my calendar?](src/content/docs/add-to-your-calendar.md) | Everyone |
| [How do I import students and families?](src/content/docs/import-students.md) | Office, principal |
| [How do I send an emergency alert?](src/content/docs/send-emergency-alert.md) | Principal |
| [How do I send class lists to our learning tools?](src/content/docs/export-rosters.md) | Principal |
| [How do I track a school project?](src/content/docs/projects.md) | Staff |
