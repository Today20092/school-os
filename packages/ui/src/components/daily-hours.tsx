import { useId, useState } from "react";
import { useTranslation } from "react-i18next";
import { Checkbox } from "@school-os/ui/components/checkbox";
import {
  Field,
  FieldContent,
  FieldDescription,
  FieldError,
  FieldLabel,
} from "@school-os/ui/components/field";
import { Input } from "@school-os/ui/components/input";

type Hours = { from: string; to: string };

/**
 * One daily span that can be off, on the school's clock (issue 759). The checkbox saves at once and
 * a time when you leave its field, once both make sense together.
 */
export function DailyHours({
  label,
  help,
  hours,
  start,
  overnight = false,
  onChange,
}: {
  label: string;
  help: string;
  /** Null: off. */
  hours: Hours | null;
  /** What turning it on begins with. */
  start: Hours;
  /** May the end be the next morning? */
  overnight?: boolean;
  onChange: (hours: Hours | null) => void;
}) {
  const id = useId();
  return (
    <div className="flex flex-col gap-4">
      <Field orientation="horizontal">
        <Checkbox
          id={id}
          aria-describedby={`${id}-help`}
          checked={hours !== null}
          onCheckedChange={(on) => onChange(on ? start : null)}
        />
        <FieldContent>
          <FieldLabel htmlFor={id}>{label}</FieldLabel>
          <FieldDescription id={`${id}-help`}>{help}</FieldDescription>
        </FieldContent>
      </Field>
      {hours && <Times label={label} hours={hours} overnight={overnight} onChange={onChange} />}
    </div>
  );
}

function Times({
  label,
  hours,
  overnight,
  onChange,
}: {
  label: string;
  hours: Hours;
  overnight: boolean;
  onChange: (hours: Hours) => void;
}) {
  const { t } = useTranslation();
  const id = useId();
  const [draft, setDraft] = useState(hours);
  const [wrong, setWrong] = useState(false);
  // A saved or refused time replaces what the field shows; the other may be half typed.
  const [shown, setShown] = useState(hours);
  if (shown.from !== hours.from || shown.to !== hours.to) {
    setShown(hours);
    setDraft({
      from: shown.from === hours.from ? draft.from : hours.from,
      to: shown.to === hours.to ? draft.to : hours.to,
    });
  }
  const commit = () => {
    const { from, to } = draft;
    const fits = from !== "" && to !== "" && (overnight ? from !== to : from < to);
    setWrong(!fits);
    if (fits && (from !== hours.from || to !== hours.to)) onChange(draft);
  };
  return (
    <fieldset className="flex flex-col gap-2">
      <legend className="sr-only">{label}</legend>
      <div className="flex flex-wrap gap-3">
        {(["from", "to"] as const).map((end) => (
          <Field key={end} className="w-36" data-invalid={wrong || undefined}>
            <FieldLabel htmlFor={`${id}-${end}`}>{t(`quietHours.${end}`)}</FieldLabel>
            <Input
              id={`${id}-${end}`}
              type="time"
              value={draft[end]}
              aria-invalid={wrong || undefined}
              aria-describedby={wrong ? `${id}-wrong` : undefined}
              onChange={(e) => setDraft({ ...draft, [end]: e.target.value })}
              onBlur={commit}
              // Enter saves and leaves the focus where it is.
              onKeyDown={(e) => e.key === "Enter" && commit()}
            />
          </Field>
        ))}
      </div>
      {wrong && (
        <FieldError id={`${id}-wrong`}>
          {t(overnight ? "quietHours.same" : "quietHours.endFirst")}
        </FieldError>
      )}
    </fieldset>
  );
}
