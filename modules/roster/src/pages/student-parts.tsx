import { Link } from "@tanstack/react-router";
import { ChevronRightIcon } from "lucide-react";
import { useTranslation } from "react-i18next";
import type { GroupLeavingResult, GroupUndoResult, StudentRow } from "@school-os/contract";
import { Avatar, AvatarFallback } from "@school-os/ui/components/avatar";
import { Badge } from "@school-os/ui/components/badge";
import { gradeName, initials, mediumDate, personName } from "@school-os/ui/lib/format";

/**
 * Where the person was in the list, so Back returns there with the search kept (issue 946). In
 * memory only: search text stays out of addresses and browser storage (docs/privacy.md).
 */
export const listMemory = {
  viewer: "",
  query: "",
  grade: undefined as number | undefined,
  /** The row last opened, focused again when the list comes back. */
  opened: "",
  /** The list it was opened from, which "Students" leads back to. */
  view: undefined as "left" | undefined,
  /** The last save for several students, said above the lists with its Undo (issue 949). */
  group: undefined as GroupDone | undefined,
};

export type GroupDone =
  /** `focus`: not yet shown since the save. */
  | { kind: "saved"; count: number; result: GroupLeavingResult; focus: boolean }
  | { kind: "undone"; result: GroupUndoResult; focus: boolean };

type Row = Omit<StudentRow, "parents"> & { parents?: StudentRow["parents"] };

/** Rows that open a student. `more` is the gray line's facts after the grade. */
export function StudentList({
  students,
  more,
  onOpen,
}: {
  students: Row[];
  more: (s: Row) => string[];
  /** The two list screens remember the row opened; a brother or sister's row must not. */
  onOpen?: (id: Row["id"]) => void;
}) {
  const { t } = useTranslation();
  return (
    <ul className="flex flex-col divide-y overflow-hidden rounded-xl border bg-card">
      {students.map((s) => (
        // Off-screen rows aren't laid out, so a list of 1,000 stays quick.
        <li key={s.id} className="[contain-intrinsic-size:auto_4rem] [content-visibility:auto]">
          <Link
            to="/students/$studentId"
            params={{ studentId: s.id }}
            data-student={s.id}
            onClick={() => onOpen?.(s.id)}
            className="flex min-h-16 items-center gap-3 p-3 outline-none hover:bg-muted/50 focus-visible:ring-3 focus-visible:ring-ring focus-visible:ring-inset sm:px-4"
          >
            <Avatar aria-hidden="true">
              <AvatarFallback>{initials(s)}</AvatarFallback>
            </Avatar>
            <span className="flex min-w-0 flex-1 flex-col wrap-anywhere">
              <span className="font-medium">
                <bdi>{personName(s)}</bdi>
              </span>
              <span className="text-sm text-muted-foreground">
                {[...(s.gradeLevel === undefined ? [] : [gradeName(s.gradeLevel)]), ...more(s)].map(
                  (fact, i) => (
                    <span key={i}>
                      {i > 0 && " · "}
                      <bdi>{fact}</bdi>
                    </span>
                  ),
                )}
              </span>
            </span>
            {s.left ? (
              <Badge variant="secondary">{t("students.left")}</Badge>
            ) : (
              s.lastDay && (
                <span className="text-sm text-muted-foreground">
                  {t("students.leaves", { date: mediumDate(s.lastDay) })}
                </span>
              )
            )}
            <ChevronRightIcon
              aria-hidden="true"
              className="size-4 shrink-0 text-muted-foreground rtl:rotate-180"
            />
          </Link>
        </li>
      ))}
    </ul>
  );
}
