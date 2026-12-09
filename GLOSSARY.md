# Glossary

Domain terms used in school-os. Gradebook terms follow OneRoster 1.2 ([ADR 0005](docs/adr/0005-small-core-everything-else-a-module.md)).

| Term | Meaning |
|---|---|
| Category | A group of line items that counts for a set share of the grade, for example tests or homework. |
| Line item | One gradebook column. An assignment, quiz, Hifdh session, outside tool or import creates it. Teachers mostly see it as "an assignment". |
| Result | One student's score on one line item. It records its source and keeps the original if a teacher overrides it. |
| Score scale | The letter grades or levels a score maps to, set by the school. |
| Section | One class of a course, with its teachers, students, room and times. Screens call it "a class". |
| School agent policy | The school's settings for AI agents: whether they may connect, which roles, which agent apps, which modules and data, and whether they may change anything. Off by default. |
