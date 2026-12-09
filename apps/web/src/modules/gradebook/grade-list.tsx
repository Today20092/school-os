import type { ClassGrade } from "@workspace/contract"
import { Link } from "@tanstack/react-router"
import { ChevronRightIcon } from "lucide-react"
import { useTranslation } from "react-i18next"
import { Badge } from "@workspace/ui/components/badge"

import { percent } from "@/lib/format"

/** One row per class: the letter grade is the loudest thing, missing work next. */
export function GradeList({
  grades,
  studentId,
}: {
  grades: ClassGrade[]
  studentId: string
}) {
  const { t } = useTranslation()
  return (
    <ul className="flex flex-col divide-y rounded-xl border bg-card">
      {grades.map((g) => (
        <li key={g.section.id}>
          <Link
            to="/grades"
            search={{ student: studentId, class: g.section.id }}
            className="flex items-center gap-3 p-3 outline-none hover:bg-muted/60 focus-visible:ring-2 focus-visible:ring-ring"
          >
            <span className="flex size-11 shrink-0 items-center justify-center rounded-lg bg-secondary font-heading text-lg font-semibold text-secondary-foreground">
              {g.letter ?? "–"}
            </span>
            <span className="flex min-w-0 flex-1 flex-col">
              <span className="truncate font-medium">
                {g.section.courseName}
              </span>
              <span className="truncate text-sm text-muted-foreground">
                {g.percent === null ? t("grades.noneYet") : percent(g.percent)}{" "}
                · {g.teacherNames.join(", ")}
              </span>
            </span>
            {g.missingCount > 0 && (
              <Badge variant="destructive">
                {t("grades.missing", { count: g.missingCount })}
              </Badge>
            )}
            <ChevronRightIcon
              className="size-4 shrink-0 text-muted-foreground rtl:rotate-180"
              aria-hidden
            />
          </Link>
        </li>
      ))}
    </ul>
  )
}
