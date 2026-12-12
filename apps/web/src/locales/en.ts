// Every piece of text on screen comes from the files joined here, one per area in en/ (docs/features.md, "Translation-ready from day one").
// Plurals use i18next suffixes: _one and _other in English; Arabic also has _zero, _two, _few and _many.
// Screens not yet ported keep their English in place; each area's port moves it into en/<area>.ts and one line here (ADR 0011).

import { shell } from "./en/shell.ts";
import { calendar } from "./en/calendar.ts";
import { classes } from "./en/classes.ts";
import { home } from "./en/home.ts";
import { todo } from "./en/todo.ts";
import { work } from "./en/work.ts";
import { grades } from "./en/grades.ts";
import { attendance } from "./en/attendance.ts";
import { announcements } from "./en/announcements.ts";
import { messages } from "./en/messages.ts";
import { projects } from "./en/projects.ts";
import { importStrings } from "./en/import.ts";
import { exports } from "./en/exports.ts";
import { cover } from "./en/cover.ts";
import { permissions } from "./en/permissions.ts";
import { feedbackList } from "./en/feedbackList.ts";
import { webhooks } from "./en/webhooks.ts";
import { alerts } from "./en/alerts.ts";
import { conferences } from "./en/conferences.ts";
import { editor } from "./en/editor.ts";
import { discussions } from "./en/discussions.ts";
import { units } from "./en/units.ts";
import { rubrics } from "./en/rubrics.ts";
import { quizzes } from "./en/quizzes.ts";

export const en = {
  ...shell,
  calendar,
  classes,
  home,
  todo,
  work,
  grades,
  attendance,
  announcements,
  messages,
  projects,
  import: importStrings,
  exports,
  cover,
  permissions,
  webhooks,
  feedbackList,
  alerts,
  conferences,
  editor,
  discussions,
  units,
  rubrics,
  quizzes,
};
