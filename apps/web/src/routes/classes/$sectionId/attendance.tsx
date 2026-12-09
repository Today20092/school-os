import { useState } from "react"
import type { AttendanceStatus } from "@workspace/contract"
import { createFileRoute, useNavigate } from "@tanstack/react-router"
import { useTranslation } from "react-i18next"
import { Button } from "@workspace/ui/components/button"
import { Page, PageHeader } from "@workspace/ui/components/page"
import {
  ToggleGroup,
  ToggleGroupItem,
} from "@workspace/ui/components/toggle-group"
import { toast } from "@workspace/ui/components/toast"

import { longDate, personName } from "@/lib/format"
import { ListSkeleton } from "@/modules/core/list-skeleton"
import {
  useMe,
  useSectionAttendance,
  useSectionGradebook,
  useTakeAttendance,
} from "@/modules/hooks"

export const Route = createFileRoute("/classes/$sectionId/attendance")({
  component: TakeAttendance,
})

const statuses: AttendanceStatus[] = ["present", "absent", "tardy", "excused"]

/**
 * Everyone starts as present, so the teacher only taps the exceptions and saves.
 * The save button says how many are marked absent or late, so the count can be checked first.
 */
function TakeAttendance() {
  const { t } = useTranslation()
  const { sectionId } = Route.useParams()
  const me = useMe()
  const navigate = useNavigate()
  const today = useSectionAttendance(sectionId)
  const section = useSectionGradebook(sectionId).data?.section
  const [marks, setMarks] = useState<Record<string, AttendanceStatus>>({})
  const save = useTakeAttendance({
    onSuccess: () => {
      toast.add({ title: t("attendance.saved") })
      void navigate({ to: "/" })
    },
    onError: () =>
      toast.add({ title: t("attendance.notSaved"), type: "error" }),
  })

  const entries = today.data?.entries ?? []
  const statusOf = (id: string) =>
    marks[id] ?? entries.find((e) => e.student.id === id)?.status ?? "present"
  const exceptions = entries.filter(
    (e) => statusOf(e.student.id) !== "present"
  ).length

  return (
    <Page width="narrow">
      <PageHeader
        title={t("attendance.title", { course: section?.courseName ?? "" })}
        description={
          today.data?.taken ? t("attendance.alreadyTaken") : longDate(me.today)
        }
      />
      {!today.data ? (
        <ListSkeleton rows={6} />
      ) : (
        <form
          onSubmit={(e) => {
            e.preventDefault()
            save.mutate({
              sectionId,
              entries: entries.map((en) => ({
                studentId: en.student.id,
                status: statusOf(en.student.id),
              })),
            })
          }}
          className="flex flex-col gap-4"
        >
          <ul className="flex flex-col divide-y rounded-xl border bg-card">
            {entries.map(({ student }) => (
              <li
                key={student.id}
                className="flex flex-wrap items-center justify-between gap-3 p-3"
              >
                <span className="font-medium" id={`name-${student.id}`}>
                  {personName(student)}
                </span>
                <ToggleGroup
                  aria-labelledby={`name-${student.id}`}
                  value={[statusOf(student.id)]}
                  onValueChange={(v) =>
                    v[0] &&
                    setMarks((m) => ({
                      ...m,
                      [student.id]: v[0] as AttendanceStatus,
                    }))
                  }
                  variant="outline"
                  size="sm"
                >
                  {statuses.map((s) => (
                    <ToggleGroupItem key={s} value={s}>
                      {t(`attendance.status.${s}`)}
                    </ToggleGroupItem>
                  ))}
                </ToggleGroup>
              </li>
            ))}
          </ul>
          <div className="sticky bottom-4 flex justify-end">
            <Button type="submit" size="lg" disabled={save.isPending}>
              {exceptions === 0
                ? t("attendance.saveAllPresent")
                : t("attendance.save", { count: exceptions })}
            </Button>
          </div>
        </form>
      )}
    </Page>
  )
}
