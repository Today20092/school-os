# Screen prototypes

`screens.html` is one clickable page with the redesigned screens: Home, Classes, Messages, Staff Hub, Calendar, Conferences, Lunch, Projects, the Weekly memo, Groups, Surveys and Students (who is leaving the school), as a parent, student, teacher and office. Open it in a browser; it needs no server. The buttons at the top switch the person.

It is for trying a design before anyone builds it. The names and dates are made up, nothing is saved, and it is in English only. The code is throwaway: copy the behaviour and the words from it, never the markup. The app's own components and [the design system](../../docs/design-system.md) decide how a screen is built. Where an issue and the prototype differ, the issue wins.

| Area | Issues |
| --- | --- |
| Rules for every screen | [design system](../../docs/design-system.md) |
| Home | #765 |
| Classes and grades | #787, #794, #798 |
| Messages | #757 |
| Staff Hub | #746 |
| Calendar | #817 |
| Conferences | #822 |
| Lunch | #830 |
| Projects | #841 |
| Weekly memo | #481 |
| Students who leave | #945 |
| Groups | #483 |
| Surveys | #571, #517 |
| Phone menu | #840 |

- `node build.mjs` puts the icons in, after you add one to its list.
- `node check.mjs` clicks through every screen at computer and phone width and in dark mode. It needs `pnpm install` first.
