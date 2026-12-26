import type { LunchClosing } from "@school-os/contract";
import { useId } from "react";
import { useTranslation } from "react-i18next";
import { Field, FieldLabel, FieldLegend, FieldSet } from "@school-os/ui/components/field";
import { Input } from "@school-os/ui/components/input";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@school-os/ui/components/select";

type Option<V extends string> = { value: V; label: string; help?: string };

/** One choice out of a few, each with a line that says what it does. */
export function Choice<V extends string>({
  legend,
  value,
  options,
  onChange,
}: {
  legend: string;
  value: V;
  options: readonly Option<V>[];
  onChange: (value: V) => void;
}) {
  const id = useId();
  return (
    <FieldSet>
      <FieldLegend variant="label">{legend}</FieldLegend>
      {options.map((o) => (
        <div key={o.value} className="flex min-h-6 items-start gap-3 text-sm">
          <input
            id={`${id}-${o.value}`}
            type="radio"
            name={id}
            className="mt-0.5 size-4 shrink-0 accent-primary"
            checked={value === o.value}
            onChange={() => onChange(o.value)}
            aria-describedby={o.help && `${id}-${o.value}-help`}
          />
          <div>
            <label htmlFor={`${id}-${o.value}`} className="font-medium">
              {o.label}
            </label>
            {o.help && (
              <p id={`${id}-${o.value}-help`} className="text-muted-foreground">
                {o.help}
              </p>
            )}
          </div>
        </div>
      ))}
    </FieldSet>
  );
}

/** Once for the whole week, or each day by itself. */
export function ClosingKind({
  value,
  help = false,
  onChange,
}: {
  value: LunchClosing["kind"];
  /** Says what each means, where the school picks its rule. */
  help?: boolean;
  onChange: (value: LunchClosing["kind"]) => void;
}) {
  const { t } = useTranslation();
  return (
    <Choice
      legend={t("lunch.manage.closing.title")}
      value={value}
      options={(["week", "day"] as const).map((kind) => ({
        value: kind,
        label: t(`lunch.manage.closing.${kind}`),
        ...(help && { help: t(`lunch.manage.closing.${kind}Help`) }),
      }))}
      onChange={onChange}
    />
  );
}

/** A day out of a few, and a time on the school's clock. */
export function DayAndTime<V extends string>({
  day,
  days,
  time,
  onDay,
  onTime,
}: {
  day: V;
  days: Option<V>[];
  time: string;
  onDay: (day: V) => void;
  onTime: (time: string) => void;
}) {
  const { t } = useTranslation();
  const id = useId();
  return (
    <div className="grid gap-3 sm:max-w-md sm:grid-cols-2">
      <Field>
        <FieldLabel htmlFor={`${id}-day`}>{t("lunch.manage.closing.on")}</FieldLabel>
        <Select items={days} value={day} onValueChange={(v) => v && onDay(v)}>
          <SelectTrigger id={`${id}-day`} className="w-full">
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
      <Field>
        <FieldLabel htmlFor={`${id}-time`}>{t("lunch.manage.closing.at")}</FieldLabel>
        <Input
          id={`${id}-time`}
          type="time"
          required
          value={time}
          onChange={(e) => onTime(e.target.value.slice(0, 5))}
        />
      </Field>
    </div>
  );
}

type DayRule = Extract<LunchClosing, { kind: "day" }>;

/** That morning or the day before, at a time. */
export function DayClosing({
  value,
  onChange,
}: {
  value: DayRule;
  onChange: (value: DayRule) => void;
}) {
  const { t } = useTranslation();
  return (
    <DayAndTime
      day={value.day}
      days={(["same", "before"] as const).map((day) => ({
        value: day,
        label: t(`lunch.manage.closing.${day}`),
      }))}
      time={value.time}
      onDay={(day) => onChange({ ...value, day })}
      onTime={(time) => onChange({ ...value, time })}
    />
  );
}
