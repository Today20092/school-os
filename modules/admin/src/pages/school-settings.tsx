import { errorKind, holds, MemoSettings, PrintSettings, type School } from "@school-os/contract";
import { ReasonChoicesSection } from "@school-os/module-attendance";
import { useId } from "react";
import { useTranslation } from "react-i18next";
import { DailyHours } from "@school-os/ui/components/daily-hours";
import { Field, FieldDescription, FieldLabel } from "@school-os/ui/components/field";
import { Input } from "@school-os/ui/components/input";
import { ListSkeleton } from "@school-os/ui/components/list-skeleton";
import { Page, PageHeader, PageSection } from "@school-os/ui/components/page";
import { QueryError } from "@school-os/ui/components/query-error";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@school-os/ui/components/select";
import { toast } from "@school-os/ui/components/toast";
import { longDate, weekdayName } from "@school-os/ui/lib/format";
import {
  useMe,
  useMemoSettings,
  useSetHours,
  useSetMemoSettings,
  useSetPrintSettings,
  useSetStaffAlerts,
} from "../hooks.ts";
import { CategorySection } from "./category-settings.tsx";
import { CheckSetting } from "./check-setting.tsx";
import { ClosedGradesSection } from "./closed-grades-settings.tsx";

/** The school's own settings (issue 672): its printouts, emergency alerts, hours, weekly memo, absence reasons, grade categories and closed quarters. */
export function SchoolSettingsPage() {
  const { t } = useTranslation();
  const me = useMe();
  if (!holds(me.person, "changeSchoolSettings"))
    return (
      <Page width="narrow">
        <PageHeader title={t("schoolSettings.title")} />
        <p className="text-muted-foreground">{t("schoolSettings.notAllowed")}</p>
      </Page>
    );
  return (
    <Page width="narrow">
      <PageHeader title={t("schoolSettings.title")} description={t("schoolSettings.description")} />
      <PrintSection settings={me.school.print} />
      <AlertSection staffAlerts={me.school.staffAlerts} />
      <HoursSection school={me.school} />
      <MemoSection />
      <ReasonChoicesSection />
      <CategorySection />
      <ClosedGradesSection />
    </Page>
  );
}

function PrintSection({ settings }: { settings: PrintSettings }) {
  const { t } = useTranslation();
  const id = useId();
  const save = useSetPrintSettings();
  const change = (next: Partial<PrintSettings>) =>
    save.mutate(next, {
      onSuccess: () => toast.success(t("schoolSettings.saved")),
      onError: () => toast.error(t("schoolSettings.failed")),
    });
  const papers = PrintSettings.shape.paperSize.options.map((value) => ({
    value,
    label: t(`schoolSettings.paper.${value}`),
  }));
  return (
    <PageSection title={t("schoolSettings.print.title")}>
      <div className="flex flex-col gap-6">
        <Field>
          <FieldLabel htmlFor={`${id}-paper`}>{t("schoolSettings.print.paperSize")}</FieldLabel>
          <Select
            items={papers}
            value={settings.paperSize}
            disabled={save.isPending}
            onValueChange={(v) => {
              const paperSize = PrintSettings.shape.paperSize.safeParse(v);
              if (paperSize.success) change({ paperSize: paperSize.data });
            }}
          >
            <SelectTrigger id={`${id}-paper`} className="w-full sm:w-64">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {papers.map((p) => (
                <SelectItem key={p.value} value={p.value}>
                  {p.label}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </Field>
        <CheckSetting
          label={t("schoolSettings.print.confidentialLine")}
          help={t("schoolSettings.print.confidentialHelp")}
          checked={settings.confidentialLine}
          disabled={save.isPending}
          onChange={(on) => change({ confidentialLine: on })}
        />
      </div>
    </PageSection>
  );
}

function AlertSection({ staffAlerts }: { staffAlerts: boolean }) {
  const { t } = useTranslation();
  const save = useSetStaffAlerts();
  return (
    <PageSection title={t("schoolSettings.alerts.title")}>
      <CheckSetting
        label={t("schoolSettings.alerts.staff")}
        help={t("schoolSettings.alerts.staffHelp")}
        checked={staffAlerts}
        disabled={save.isPending}
        onChange={(on) =>
          save.mutate(
            { on },
            {
              onSuccess: () => toast.success(t("schoolSettings.saved")),
              onError: () => toast.error(t("schoolSettings.failed")),
            },
          )
        }
      />
    </PageSection>
  );
}

/** When families may expect an answer, and the quiet hours people begin with (issue 759). */
function HoursSection({ school }: { school: School }) {
  const { t } = useTranslation();
  const save = useSetHours();
  const change = (next: Partial<Pick<School, "quietHours" | "schoolHours">>) =>
    save.mutate(next, {
      onSuccess: () => toast.success(t("schoolSettings.saved")),
      onError: () => toast.error(t("schoolSettings.failed")),
    });
  const { quietHours, schoolHours } = school;
  return (
    <PageSection title={t("schoolSettings.hours.title")}>
      <div className="flex flex-col gap-6">
        <DailyHours
          label={t("schoolSettings.hours.open")}
          help={t("schoolSettings.hours.openHelp")}
          hours={schoolHours}
          start={{ from: "08:00", to: "15:00" }}
          onChange={(hours) => change({ schoolHours: hours })}
        />
        <DailyHours
          label={t("schoolSettings.hours.quiet")}
          help={t("schoolSettings.hours.quietHelp")}
          hours={quietHours.kind === "daily" ? quietHours : null}
          start={{ from: "21:00", to: "07:00" }}
          overnight
          onChange={(hours) =>
            change({ quietHours: hours ? { ...hours, kind: "daily" } : { kind: "off" } })
          }
        />
      </div>
    </PageSection>
  );
}

/** When the weekly memo goes out, and whether its parts are checked first (issue 858). */
function MemoSection() {
  const { t } = useTranslation();
  const settings = useMemoSettings();
  const save = useSetMemoSettings();
  const change = (next: Partial<MemoSettings>) =>
    save.mutate(next, {
      onSuccess: () => toast.success(t("schoolSettings.saved")),
      onError: () => toast.error(t("schoolSettings.failed")),
    });
  const check = (key: "auto" | "check" | "allStaff" | "skipNoSchool", on: boolean) => (
    <CheckSetting
      label={t(`schoolSettings.memo.${key}`)}
      help={t(`schoolSettings.memo.${key}Help`)}
      checked={on}
      disabled={save.isPending}
      onChange={(next) => change({ [key]: next })}
    />
  );
  const s = settings.data;
  return (
    <PageSection title={t("schoolSettings.memo.title")}>
      {!s ? (
        settings.isError ? (
          <QueryError kind={errorKind(settings.error)} onRetry={settings.refetch} />
        ) : (
          <ListSkeleton />
        )
      ) : (
        <div className="flex flex-col gap-6">
          {check("auto", s.auto)}
          {s.auto && (
            <>
              <DayAndTime
                label={t("schoolSettings.memo.goesOut")}
                help={t("schoolSettings.memo.goesOutHelp")}
                day={s.day}
                time={s.time}
                disabled={save.isPending}
                onDay={(day) => change({ day })}
                onTime={(time) => change({ time })}
              />
              {s.nextWeekOf && (
                <output className="text-sm">
                  {t("schoolSettings.memo.passed", { date: longDate(s.nextWeekOf) })}
                </output>
              )}
              <DayAndTime
                label={t("schoolSettings.memo.addBy")}
                help={t("schoolSettings.memo.addByHelp")}
                day={s.addByDay}
                time={s.addByTime}
                disabled={save.isPending}
                onDay={(addByDay) => change({ addByDay })}
                onTime={(addByTime) => change({ addByTime })}
              />
              {check("skipNoSchool", s.skipNoSchool)}
            </>
          )}
          {check("check", s.check)}
          {check("allStaff", s.allStaff)}
          <ChangeWait
            minutes={s.changeWait}
            disabled={save.isPending}
            onMinutes={(changeWait) => change({ changeWait })}
          />
        </div>
      )}
    </PageSection>
  );
}

/** How long a changed day waits for more changes before readers are told. */
function ChangeWait({
  minutes,
  disabled,
  onMinutes,
}: {
  minutes: number;
  disabled: boolean;
  onMinutes: (minutes: number) => void;
}) {
  const { t } = useTranslation();
  const id = useId();
  const choices = [...new Set([5, 10, 30, 60, minutes])]
    .sort((a, b) => a - b)
    .map((m) => ({ value: String(m), label: t("schoolSettings.memo.minutes", { count: m }) }));
  return (
    <Field className="max-w-sm">
      <FieldLabel htmlFor={id}>{t("schoolSettings.memo.changeWait")}</FieldLabel>
      <Select
        items={choices}
        value={String(minutes)}
        disabled={disabled}
        onValueChange={(v) => v && onMinutes(Number(v))}
      >
        <SelectTrigger id={id} className="w-full" aria-describedby={`${id}-help`}>
          <SelectValue />
        </SelectTrigger>
        <SelectContent>
          {choices.map((c) => (
            <SelectItem key={c.value} value={c.value}>
              {c.label}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
      <FieldDescription id={`${id}-help`}>
        {t("schoolSettings.memo.changeWaitHelp")}
      </FieldDescription>
    </Field>
  );
}

/** A weekday and a time on the school's clock. The time saves when you leave its field. */
function DayAndTime({
  label,
  help,
  day,
  time,
  disabled,
  onDay,
  onTime,
}: {
  label: string;
  help: string;
  day: number;
  time: string;
  disabled: boolean;
  onDay: (day: number) => void;
  onTime: (time: string) => void;
}) {
  const { t } = useTranslation();
  const id = useId();
  const days = [1, 2, 3, 4, 5, 6, 7].map((d) => ({ value: String(d), label: weekdayName(d) }));
  const commit = (field: HTMLInputElement) => {
    const next = MemoSettings.shape.time.safeParse(field.value);
    if (!next.success) field.value = time;
    else if (next.data !== time) onTime(next.data);
  };
  return (
    <fieldset className="flex flex-col gap-2">
      <legend className="mb-2 text-sm font-medium">{label}</legend>
      <div className="flex flex-wrap gap-3">
        <Field className="w-44">
          <FieldLabel htmlFor={`${id}-day`}>{t("schoolSettings.memo.day")}</FieldLabel>
          <Select
            items={days}
            value={String(day)}
            disabled={disabled}
            onValueChange={(v) => v && onDay(Number(v))}
          >
            <SelectTrigger id={`${id}-day`} className="w-full" aria-describedby={`${id}-help`}>
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {days.map((d) => (
                <SelectItem key={d.value} value={d.value}>
                  {d.label}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </Field>
        <Field className="w-36">
          <FieldLabel htmlFor={`${id}-time`}>{t("schoolSettings.memo.time")}</FieldLabel>
          <Input
            id={`${id}-time`}
            type="time"
            defaultValue={time}
            aria-describedby={`${id}-help`}
            onBlur={(e) => commit(e.currentTarget)}
            // Enter saves and leaves the focus where it is.
            onKeyDown={(e) => e.key === "Enter" && commit(e.currentTarget)}
          />
        </Field>
      </div>
      <FieldDescription id={`${id}-help`}>{help}</FieldDescription>
    </fieldset>
  );
}
