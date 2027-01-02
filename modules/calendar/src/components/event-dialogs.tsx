import { PlusIcon } from "lucide-react";
import { useTranslation } from "react-i18next";
import type { CalendarEvent } from "@school-os/contract";
import { Button } from "@school-os/ui/components/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@school-os/ui/components/dialog";
import type { Cal } from "../calendar-model.ts";
import type { Formats } from "../formats.ts";
import { EventList } from "./calendar-views.tsx";

/** Every event on one day, opened from a month cell. */
export function DayDialog({
  day,
  events,
  calOf,
  fmt,
  onClose,
  onSelect,
  onOpenOtherTeachers,
  onAdd,
}: {
  onAdd: (day: Date) => void;
  day: Date | null;
  events: CalendarEvent[];
  calOf: (e: CalendarEvent) => Cal;
  fmt: Formats;
  onClose: () => void;
  onSelect: (e: CalendarEvent) => void;
  onOpenOtherTeachers: (events: CalendarEvent[]) => void;
}) {
  const { t } = useTranslation();
  return (
    <Dialog open={day !== null} onOpenChange={(open) => !open && onClose()}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>{day ? fmt.day.format(day) : ""}</DialogTitle>
        </DialogHeader>
        {events.length === 0 ? (
          <p className="text-sm text-muted-foreground">{t("calendar.nothingOnDay")}</p>
        ) : (
          <EventList
            events={events}
            calOf={calOf}
            fmt={fmt}
            onSelect={onSelect}
            onOpenOtherTeachers={onOpenOtherTeachers}
          />
        )}
        <DialogFooter className="max-sm:[&>button]:min-h-11">
          <Button onClick={() => day && onAdd(day)}>
            <PlusIcon data-icon="inline-start" aria-hidden="true" />
            {t("calendar.form.addOnDay")}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

/** The events represented by one compact other-teachers entry. */
export function OtherTeachersDialog({
  events,
  calOf,
  fmt,
  onClose,
  onSelect,
}: {
  events: CalendarEvent[] | null;
  calOf: (e: CalendarEvent) => Cal;
  fmt: Formats;
  onClose: () => void;
  onSelect: (e: CalendarEvent) => void;
}) {
  const { t } = useTranslation();
  return (
    <Dialog open={events !== null} onOpenChange={(open) => !open && onClose()}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>{t("calendar.calendars.otherTeachers")}</DialogTitle>
          <DialogDescription>
            {t("calendar.otherTeachersSummary", { count: events?.length ?? 0 })}
          </DialogDescription>
        </DialogHeader>
        {events && <EventList events={events} calOf={calOf} fmt={fmt} onSelect={onSelect} />}
      </DialogContent>
    </Dialog>
  );
}
