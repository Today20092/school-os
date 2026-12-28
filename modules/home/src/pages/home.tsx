import { lazy } from "react";
import { hasRole } from "@school-os/contract";
import type { ModuleManifest, Person } from "@school-os/contract";
import { useMe } from "../hooks.ts";

// Each role's home is its own chunk, so a parent's phone never downloads the office screens.
const AnnouncementSource = lazy(() => import("./announcement-source.tsx"));
const ParentHome = lazy(() => import("./parent-home.tsx").then((m) => ({ default: m.ParentHome })));
const StudentHome = lazy(() =>
  import("./student-home.tsx").then((m) => ({ default: m.StudentHome })),
);
const K5Home = lazy(() => import("./k5-home.tsx").then((m) => ({ default: m.K5Home })));
const TeacherHome = lazy(() =>
  import("./teacher-home.tsx").then((m) => ({ default: m.TeacherHome })),
);
const OfficeHome = lazy(() => import("./office-home.tsx").then((m) => ({ default: m.OfficeHome })));

/** Kindergarten to 5th grade get the simpler student home. */
const isK5 = (person: Person) => hasRole(person, "student") && (person.gradeLevel ?? 0) <= 5;

/**
 * Each person opens to what needs their attention now (docs/features.md, "Home screen per role").
 * `studentId` is the child a parent picked with the switcher.
 */
export function HomePage({
  studentId,
  announcementId,
  manifests,
}: {
  /** Every module's manifest, for the widgets on Home (ADR 0005). */
  manifests: readonly ModuleManifest[];
  studentId?: string | undefined;
  announcementId?: string | undefined;
}) {
  const { person } = useMe();
  if (announcementId) return <AnnouncementSource id={announcementId} />;
  if (hasRole(person, "student")) return isK5(person) ? <K5Home /> : <StudentHome />;
  if (hasRole(person, "teacher")) return <TeacherHome manifests={manifests} />;
  // Staff who are also parents open to their work; their children are under Grades (issue 119),
  // except a child of theirs who is away today, whom each staff Home shows (issue 769).
  if (hasRole(person, "parent") && !hasRole(person, "admin"))
    return <ParentHome studentId={studentId} manifests={manifests} />;
  return <OfficeHome />;
}
