import { useRef, useState } from "react"
import type { LineItem, Person, Result } from "@workspace/contract"
import { useTranslation } from "react-i18next"
import { toast } from "@workspace/ui/components/toast"

import { percent, personName, shortDate } from "@/lib/format"
import { useSetResult } from "@/modules/hooks"

type Book = {
  lineItems: LineItem[]
  students: Person[]
  results: Result[]
  averages: Record<string, number | null>
  categories: { id: string; name: string; weight: number }[]
}

/**
 * Students down the side, newest work first across the top, like the
 * spreadsheet teachers already use. Type a score and press Enter: it saves and
 * moves down to the next student. Work waiting to be graded is marked.
 */
export function GradebookGrid({ book, today }: { book: Book; today: string }) {
  const { t } = useTranslation()
  // Work that is due, newest first. Work not yet due joins the grid on its due date.
  const items = book.lineItems
    .filter((li) => li.dueAt.slice(0, 10) <= today)
    .reverse()
  const byKey = new Map(
    book.results.map((r) => [`${r.lineItemId}:${r.studentId}`, r])
  )
  const categoryName = new Map(book.categories.map((c) => [c.id, c.name]))
  const grid = useRef<HTMLTableElement>(null)

  /** Focus the cell input below (or above) this one. */
  function move(row: number, col: number, step: 1 | -1) {
    const next = grid.current?.querySelector<HTMLInputElement>(
      `[data-cell="${row + step}:${col}"]`
    )
    next?.focus()
    next?.select()
  }

  return (
    <div className="overflow-x-auto rounded-xl border bg-card">
      <table ref={grid} className="w-full border-collapse text-sm">
        <caption className="sr-only">{t("gradebook.caption")}</caption>
        <thead>
          <tr className="border-b">
            <th
              scope="col"
              className="sticky start-0 z-10 min-w-48 bg-card p-3 text-start font-medium"
            >
              {t("gradebook.student")}
            </th>
            <th scope="col" className="min-w-20 p-3 text-end font-medium">
              {t("gradebook.average")}
            </th>
            {items.map((item) => (
              <th
                key={item.id}
                scope="col"
                className="min-w-28 p-3 text-start align-bottom font-normal"
              >
                <span className="line-clamp-2 font-medium">{item.title}</span>
                <span className="block text-xs text-muted-foreground">
                  {shortDate(item.dueAt)} · {categoryName.get(item.categoryId)}{" "}
                  · {t("gradebook.outOf", { points: item.pointsPossible })}
                </span>
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {book.students.map((student, row) => (
            <tr key={student.id} className="border-b last:border-0">
              <th
                scope="row"
                className="sticky start-0 z-10 bg-card p-3 text-start font-medium"
              >
                {personName(student)}
              </th>
              <td className="p-3 text-end tabular-nums">
                {book.averages[student.id] === null ? (
                  <span className="text-muted-foreground">
                    {t("grades.noneYet")}
                  </span>
                ) : (
                  percent(book.averages[student.id] ?? null)
                )}
              </td>
              {items.map((item, col) => (
                <td key={item.id} className="p-1.5">
                  <GradeCell
                    item={item}
                    student={student}
                    result={byKey.get(`${item.id}:${student.id}`)}
                    cell={`${row}:${col}`}
                    onMove={(step) => move(row, col, step)}
                  />
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  )
}

function GradeCell({
  item,
  student,
  result,
  cell,
  onMove,
}: {
  item: LineItem
  student: Person
  result?: Result
  cell: string
  onMove: (step: 1 | -1) => void
}) {
  const { t } = useTranslation()
  const saved =
    result?.score === null || result?.score === undefined
      ? ""
      : String(result.score)
  const [value, setValue] = useState(saved)
  const save = useSetResult({
    onError: () => {
      setValue(saved)
      toast.add({ title: t("gradebook.notSaved"), type: "error" })
    },
  })

  function commit() {
    if (value === saved) return
    const score = value.trim() === "" ? null : Number(value)
    if (score !== null && (Number.isNaN(score) || score < 0)) {
      setValue(saved)
      return
    }
    save.mutate({ lineItemId: item.id, studentId: student.id, score })
  }

  const status = result?.status
  const waiting = status === "submitted" && value === ""
  const label = t("gradebook.cellLabel", {
    student: personName(student),
    item: item.title,
  })
  return (
    <div className="relative">
      <input
        data-cell={cell}
        inputMode="decimal"
        aria-label={label}
        aria-describedby={
          status === "missing" || waiting ? `${cell}-status` : undefined
        }
        value={value}
        placeholder={
          status === "missing"
            ? t("gradebook.missing")
            : status === "excused"
              ? t("gradebook.excused")
              : ""
        }
        onChange={(e) => setValue(e.target.value)}
        onBlur={commit}
        onKeyDown={(e) => {
          if (e.key === "Enter" || e.key === "ArrowDown") {
            e.preventDefault()
            commit()
            onMove(1)
          } else if (e.key === "ArrowUp") {
            e.preventDefault()
            commit()
            onMove(-1)
          } else if (e.key === "Escape") {
            setValue(saved)
          }
        }}
        className="h-9 w-full rounded-md border border-transparent bg-transparent px-2 text-end tabular-nums outline-none placeholder:text-destructive hover:border-input focus-visible:border-ring focus-visible:ring-2 focus-visible:ring-ring/50 data-[saving=true]:opacity-60 data-[waiting=true]:bg-info/10"
        data-waiting={waiting}
        data-saving={save.isPending}
      />
      {(status === "missing" || waiting) && (
        <span id={`${cell}-status`} className="sr-only">
          {waiting ? t("gradebook.waiting") : t("gradebook.missing")}
        </span>
      )}
      {waiting && (
        <span
          aria-hidden
          className="pointer-events-none absolute start-2 top-1/2 size-2 -translate-y-1/2 rounded-full bg-info"
        />
      )}
    </div>
  )
}
