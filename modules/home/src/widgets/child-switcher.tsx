import type { Person } from "@school-os/contract";
import { useTranslation } from "react-i18next";
import { Avatar, AvatarFallback } from "@school-os/ui/components/avatar";
import { ToggleGroup, ToggleGroupItem } from "@school-os/ui/components/toggle-group";

import { firstName, gradeName, initials } from "@school-os/ui/lib/format";

/** The sibling switcher: a parent changes child in one tap (docs/features.md). Hidden with one child. */
export function ChildSwitcher({
  students,
  value,
  onChange,
  all,
}: {
  students: (Person & { left?: true | undefined })[];
  value?: string | undefined;
  onChange: (id: string) => void;
  /** Also offers every child at once, with this label; its value is "all". */
  all?: string | undefined;
}) {
  const { t } = useTranslation();
  if (students.length < 2) return null;
  return (
    <ToggleGroup
      aria-label={t("home.parent.chooseChild")}
      value={value ? [value] : []}
      onValueChange={(v) => v[0] && onChange(v[0])}
      variant="outline"
      className="flex-wrap"
    >
      {all && (
        <ToggleGroupItem value="all" className="h-auto min-h-10 px-3 py-1.5 font-medium">
          {all}
        </ToggleGroupItem>
      )}
      {students.map((s) => (
        <ToggleGroupItem key={s.id} value={s.id} className="h-auto gap-2 py-1.5 ps-1.5 pe-3">
          <Avatar className="size-7">
            <AvatarFallback>{initials(s)}</AvatarFallback>
          </Avatar>
          <span className="flex flex-col items-start leading-tight">
            <span className="font-medium" dir="auto">
              {firstName(s)}
            </span>
            <span className="text-xs text-muted-foreground">
              {s.left ? t("home.left.badge") : gradeName(s.gradeLevel ?? 0)}
            </span>
          </span>
        </ToggleGroupItem>
      ))}
    </ToggleGroup>
  );
}
