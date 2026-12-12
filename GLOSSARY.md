# Glossary

Domain terms used in school-os. Gradebook terms follow OneRoster 1.2 ([ADR 0005](docs/adr/0005-small-core-everything-else-a-module.md)).

| Term | Meaning |
|---|---|
| Category | A group of line items that counts for a set share of the grade, for example tests or homework. |
| Line item | One gradebook column. An assignment, quiz, Hifdh session, outside tool or import creates it. Teachers mostly see it as "an assignment". |
| Result | One student's score on one line item. It records its source and keeps the original if a teacher overrides it. |
| Score scale | The letter grades or levels a score maps to, set by the school. |
| School agent policy | The school's settings for AI agents: whether they may connect, which roles, which agent apps, which modules and data, and whether they may change anything. Off by default. |
| Role | What a person is to the school: student, parent, teacher or admin. It sets which modules they see. |
| Permission | One thing a person may do, such as "edit attendance" or "view balances". The server checks it on every request. |
| Ability | The name a permission has in the code and in a staff role, such as `takeAttendance` or `managePeople` (`packages/contract/src/abilities.ts`). |
| Staff role | A named list of abilities a school gives to admins. Principal, Office and Billing are the starting ones; schools add, rename and copy their own. One person can hold several, and they add up ([#285](https://github.com/Today20092/school-os/issues/285)). |
| Role scope | How far a staff role reaches for one person: the whole school, some grades or some classes. |
| Full access | The one staff role that can do everything, including what is added later. It can be renamed, never reduced or deleted, and someone always holds it. |
| Emergency alert | An urgent message to families by text, push and email that ignores quiet hours and personal settings ([#23](https://github.com/Today20092/school-os/issues/23)). |
