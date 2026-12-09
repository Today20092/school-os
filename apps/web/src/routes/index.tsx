import { lazy } from "react"
import { createFileRoute } from "@tanstack/react-router"
import * as z from "zod"

import { isK5 } from "@/lib/roles"
import { useMe } from "@/modules/hooks"

// Each role's home is its own chunk, so a parent's phone never downloads the office screens.
const ParentHome = lazy(() =>
  import("@/modules/core/home/parent-home").then((m) => ({
    default: m.ParentHome,
  }))
)
const StudentHome = lazy(() =>
  import("@/modules/core/home/student-home").then((m) => ({
    default: m.StudentHome,
  }))
)
const K5Home = lazy(() =>
  import("@/modules/core/home/k5-home").then((m) => ({ default: m.K5Home }))
)
const TeacherHome = lazy(() =>
  import("@/modules/core/home/teacher-home").then((m) => ({
    default: m.TeacherHome,
  }))
)
const OfficeHome = lazy(() =>
  import("@/modules/core/home/office-home").then((m) => ({
    default: m.OfficeHome,
  }))
)

export const Route = createFileRoute("/")({
  validateSearch: z.object({ student: z.string().optional() }),
  component: Home,
})

/** Each person opens to what needs their attention now (docs/features.md, "Home screen per role"). */
function Home() {
  const { person } = useMe()
  const { student } = Route.useSearch()
  if (person.role === "parent") return <ParentHome studentId={student} />
  if (person.role === "student")
    return isK5(person) ? <K5Home /> : <StudentHome />
  if (person.role === "teacher") return <TeacherHome />
  return <OfficeHome />
}
