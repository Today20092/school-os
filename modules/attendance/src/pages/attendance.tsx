import { AttendanceStatus } from "@school-os/contract";
import { useTranslation } from "react-i18next";
import { z } from "zod";
import { Button } from "@school-os/ui/components/button";
import { ListSkeleton } from "@school-os/ui/components/list-skeleton";
import { PageSection } from "@school-os/ui/components/page";
import { toast } from "@school-os/ui/components/toast";
import { IconTile } from "@school-os/ui/components/icon-tile";
import { ToggleGroup, ToggleGroupItem } from "@school-os/ui/components/toggle-group";
import { useDraft } from "@school-os/ui/lib/drafts";
import { longDate, personName } from "@school-os/ui/lib/format";
import { attendanceIcon } from "@school-os/ui/lib/icons";

import { useSectionAttendance, useTakeAttendance } from "../hooks.ts";

/** Every option shows its shape; only the chosen mark shows its status colour, so the set marks stand out. */
const markTone = {
  present: "group-aria-pressed/toggle:bg-success group-aria-pressed/toggle:text-success-foreground",
  absent:
    "group-aria-pressed/toggle:bg-destructive group-aria-pressed/toggle:text-destructive-foreground",
  tardy: "group-aria-pressed/toggle:bg-warning group-aria-pressed/toggle:text-warning-foreground",
  excused: "group-aria-pressed/toggle:bg-info group-aria-pressed/toggle:text-info-foreground",
};

/**
 * Everyone starts as present, so the teacher only taps the exceptions and saves.
 * The save button says how many are marked absent or late, so the count can be checked first.
 */
export function AttendancePage({ sectionId }: { sectionId: string }) {
  const { t } = useTranslation();
  const today = useSectionAttendance(sectionId);
  // Unsaved marks stay on the device, so a refresh or a lost tab keeps them (ADR 0003).
  const [draft, setDraft] = useDraft(`attendance:${sectionId}`);
  const marks = readMarks(draft, today.data?.date);
  const setMarks = (next: MarksDraft["marks"]) =>
    setDraft(
      Object.keys(next).length && today.data
        ? JSON.stringify({ date: today.data.date, marks: next } satisfies MarksDraft)
        : "",
    );
  const save = useTakeAttendance({
    onSuccess: () => {
      setMarks({});
      toast.add({ title: t("classes.attendance.saved") });
    },
    onError: () => toast.add({ title: t("classes.attendance.notSaved"), type: "error" }),
  });

  const entries = today.data?.entries ?? [];
  const statuses = today.data?.codes ?? [];
  const statusOf = (id: string) =>
    marks[id] ?? entries.find((e) => e.student.id === id)?.status ?? "present";
  const exceptions = entries.filter((e) => statusOf(e.student.id) !== "present").length;

  return (
    <PageSection
      title={t("classes.attendance.title")}
      description={
        today.data &&
        (today.data.taken ? t("classes.attendance.alreadyTaken") : longDate(today.data.date))
      }
      className="max-w-3xl"
    >
      {!today.data ? (
        <ListSkeleton rows={6} />
      ) : (
        <form
          onSubmit={(e) => {
            e.preventDefault();
            save.mutate({
              sectionId,
              date: today.data.date,
              entries: entries.map((en) => ({
                studentId: en.student.id,
                status: statusOf(en.student.id),
              })),
            });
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
                  onValueChange={(v) => {
                    const next = statuses.find((s) => s === v[0]);
                    if (next) setMarks({ ...marks, [student.id]: next });
                  }}
                  variant="outline"
                  size="sm"
                  // Four labelled marks don't fit a phone row, so they sit two by two there.
                  className="grid w-full grid-cols-2 *:justify-start sm:flex sm:w-auto"
                >
                  {statuses.map((s) => (
                    <ToggleGroupItem key={s} value={s}>
                      <IconTile
                        icon={attendanceIcon[s]}
                        size="sm"
                        className={`size-5 rounded-full ${markTone[s]}`}
                      />
                      {t(`classes.attendance.status.${s}`)}
                    </ToggleGroupItem>
                  ))}
                </ToggleGroup>
              </li>
            ))}
          </ul>
          <div className="sticky bottom-4 flex justify-end">
            <Button type="submit" size="lg" disabled={save.isPending}>
              {exceptions === 0
                ? t("classes.attendance.saveAllPresent")
                : t("classes.attendance.save", { count: exceptions })}
            </Button>
          </div>
        </form>
      )}
    </PageSection>
  );
}

/** Unsaved marks and the day they were made for, as kept on the device. */
const MarksDraft = z.object({ date: z.string(), marks: z.record(z.string(), AttendanceStatus) });
type MarksDraft = z.infer<typeof MarksDraft>;

/** The draft's marks, if they were made on the day the register is for. */
function readMarks(draft: string, date: string | undefined): MarksDraft["marks"] {
  if (!draft || !date) return {};
  try {
    const parsed = MarksDraft.safeParse(JSON.parse(draft));
    return parsed.success && parsed.data.date === date ? parsed.data.marks : {};
  } catch {
    return {};
  }
}
