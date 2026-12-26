// Arabic. Machine-drafted for the mockups; a fluent speaker at the pilot school should review it before families see it.
// Arabic plural forms: _zero, _one, _two, _few (3–10), _many (11–99), _other.

import { shell } from "./ar/shell.ts";
import { calendar } from "./ar/calendar.ts";
import { classes } from "./ar/classes.ts";
import { home } from "./ar/home.ts";
import { todo } from "./ar/todo.ts";
import { work } from "./ar/work.ts";
import { grades } from "./ar/grades.ts";
import { attendance } from "./ar/attendance.ts";
import { announcements } from "./ar/announcements.ts";
import { memo } from "./ar/memo.ts";
import { messages } from "./ar/messages.ts";
import { staffHub } from "./ar/staffHub.ts";
import { projects } from "./ar/projects.ts";
import { groups } from "./ar/groups.ts";
import { importStrings } from "./ar/import.ts";
import { exports } from "./ar/exports.ts";
import { cover } from "./ar/cover.ts";
import { permissions } from "./ar/permissions.ts";
import { feedbackList } from "./ar/feedbackList.ts";
import { schoolSettings } from "./ar/schoolSettings.ts";
import { standards } from "./ar/standards.ts";
import { drills } from "./ar/drills.ts";
import { form } from "./ar/form.ts";
import { webhooks } from "./ar/webhooks.ts";
import { alerts } from "./ar/alerts.ts";
import { quietHours } from "./ar/quietHours.ts";
import { conferences } from "./ar/conferences.ts";
import { editor } from "./ar/editor.ts";
import { discussions } from "./ar/discussions.ts";
import { saveProblem } from "./ar/saveProblem.ts";
import { units } from "./ar/units.ts";
import { rubrics } from "./ar/rubrics.ts";
import { quizzes } from "./ar/quizzes.ts";
import { surveys } from "./ar/surveys.ts";
import { lunch } from "./ar/lunch.ts";
import { students } from "./ar/students.ts";

export const ar = {
  ...shell,
  calendar,
  classes,
  home,
  todo,
  work,
  grades,
  attendance,
  announcements,
  memo,
  messages,
  staffHub,
  projects,
  groups,
  import: importStrings,
  exports,
  cover,
  permissions,
  webhooks,
  feedbackList,
  schoolSettings,
  standards,
  drills,
  form,
  alerts,
  quietHours,
  conferences,
  editor,
  discussions,
  saveProblem,
  units,
  rubrics,
  quizzes,
  surveys,
  lunch,
  students,
};
