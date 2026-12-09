# Translations with i18next, Arabic from the first screen

Every string on screen comes from a translation file in `apps/web/src/locales/`, read through react-i18next. English and Arabic ship together from the first screen (#25), and the page direction follows the language: `<html dir>` and Base UI's direction provider flip together, and components use logical CSS (`ps-`, `ms-`, `start-`) so layouts mirror without separate styles. We chose i18next because it handles Arabic's six plural forms, is widely known to people and agents, and needs no build step. Numbers and dates in Arabic use Western digits, so grades and dates match what the school prints in English.

## Consequences

- A test fails when the Arabic file is missing an English key, or an Arabic plural lacks one of its six forms.
- School content (course names, assignment titles, messages) is not translated; it shows as the school wrote it. Names show in Arabic when the school has an Arabic spelling.
- The Arabic text is machine-drafted until a fluent speaker at the pilot school reviews it.

## Considered options

- **Paraglide**: compiles messages to typed functions and is lighter, but adds a compile step and a less familiar format. Revisit if bundle size or typed keys become a problem.
- **Lingui**: good ICU support, but needs a macro and extraction step.
