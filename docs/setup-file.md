# The setup file

`school-os setup --school oak --file setup.json` sets a school's year from one JSON file. Every part is optional, so a file can hold only the classes, or only new staff.

Bring students and families in first, through the **Import** screen. Setup doesn't create students; it enrols the ones already there.

```json
{
  "timeZone": "America/New_York",
  "gradingPeriods": [
    { "id": "q1", "name": "Quarter 1", "startsOn": "2026-09-01", "endsOn": "2026-11-06" },
    { "id": "q2", "name": "Quarter 2", "startsOn": "2026-11-09", "endsOn": "2027-01-29" }
  ],
  "staff": [
    { "givenName": "Huda", "familyName": "Saleh", "email": "huda@school.example.org", "roles": ["teacher"], "title": "Ms." },
    { "givenName": "Omar", "familyName": "Ali", "email": "office@school.example.org", "roles": ["admin"], "permissions": ["office"] }
  ],
  "sections": [
    {
      "id": "math-3a",
      "courseName": "Math 3",
      "subject": "math",
      "gradeLevel": 3,
      "room": "12",
      "startsAt": "08:30",
      "endsAt": "09:15",
      "days": [1, 2, 3, 4, 5],
      "teachers": ["huda@school.example.org"],
      "categories": [
        { "name": "Homework", "weight": 40 },
        { "name": "Tests", "weight": 60 }
      ],
      "students": [{ "givenName": "Yusuf", "familyName": "Najjar", "gradeLevel": 3 }]
    }
  ]
}
```

## Fields

- **timeZone**: the school's time zone, such as `America/New_York`. It decides what "today" is for attendance and due dates. A new school starts in UTC, so set this first.
- **gradingPeriods**: each period's `id`, `name` and first and last day. A period with an existing `id` is updated.
- **staff**: matched by email, ignoring case. `roles` is `teacher`, `admin` or both. `permissions` (`principal`, `office`, `billing`) apply only with the `admin` role. People sign in with this email, through Google or an email link.
- **sections**: one per class. A class with an existing `id` is updated.
  - `gradeLevel`: `0` is kindergarten, `-1` pre-K.
  - `startsAt` and `endsAt`: 24-hour school time.
  - `days`: 1 is Monday and 7 is Sunday.
  - `teachers`: emails of people with the teacher role, in this file or already in the school.
  - `categories`: the gradebook's weighted categories. Each `weight` is a percentage of the grade, and a class's weights must add up to 100. A category with the same name gets the new weight.
  - `students`: matched by given name, family name and grade, ignoring case. Exactly one student must match each line.
  - `startsOn`: the enrolments' first day. It defaults to the earliest grading period in the file.

## What it won't do

- It only adds. Nobody loses a role or permission, and nobody leaves a class, because their line is missing from the file. Change permissions on the **Permissions** screen.
- It checks the whole file before saving anything. With any problem, such as an unknown teacher email or a student who matches no one or more than one person, it saves nothing and lists every problem.
