import { useTranslation } from "react-i18next";
import type { CalendarEvent } from "@school-os/contract";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@school-os/ui/components/dialog";
import { EventList, type ListProps } from "./calendar-views.tsx";

/** The events represented by one compact other-teachers entry. */
export function OtherTeachersDialog({
  events,
  onClose,
  ...list
}: Omit<ListProps, "onOpenOtherTeachers"> & {
  events: CalendarEvent[] | null;
  onClose: () => void;
}) {
  const { t } = useTranslation();
  return (
    <Dialog open={events !== null} onOpenChange={(open) => !open && onClose()}>
      <DialogContent className="max-h-[calc(100dvh-2rem)] overflow-y-auto">
        <DialogHeader>
          <DialogTitle>{t("calendar.calendars.otherTeachers")}</DialogTitle>
          <DialogDescription>
            {t("calendar.otherTeachersSummary", { count: events?.length ?? 0 })}
          </DialogDescription>
        </DialogHeader>
        {events && <EventList events={events} {...list} />}
      </DialogContent>
    </Dialog>
  );
}
