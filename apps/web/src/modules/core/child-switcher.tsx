import type { Person } from "@workspace/contract"
import { useTranslation } from "react-i18next"
import { Avatar, AvatarFallback } from "@workspace/ui/components/avatar"
import {
  ToggleGroup,
  ToggleGroupItem,
} from "@workspace/ui/components/toggle-group"

import { firstName, gradeName, initials } from "@/lib/format"

/** The sibling switcher: a parent changes child in one tap (docs/features.md). Hidden with one child. */
export function ChildSwitcher({
  students,
  value,
  onChange,
}: {
  students: Person[]
  value?: string
  onChange: (id: string) => void
}) {
  const { t } = useTranslation()
  if (students.length < 2) return null
  return (
    <ToggleGroup
      aria-label={t("home.parent.chooseChild")}
      value={value ? [value] : []}
      onValueChange={(v) => v[0] && onChange(v[0])}
      variant="outline"
      className="flex-wrap"
    >
      {students.map((s) => (
        <ToggleGroupItem
          key={s.id}
          value={s.id}
          className="h-auto gap-2 py-1.5 ps-1.5 pe-3"
        >
          <Avatar className="size-7">
            <AvatarFallback>{initials(s)}</AvatarFallback>
          </Avatar>
          <span className="flex flex-col items-start leading-tight">
            <span className="font-medium">{firstName(s)}</span>
            <span className="text-xs text-muted-foreground">
              {gradeName(s.gradeLevel ?? 0)}
            </span>
          </span>
        </ToggleGroupItem>
      ))}
    </ToggleGroup>
  )
}
