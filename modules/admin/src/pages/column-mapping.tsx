import type {
  IMPORT_COLUMNS,
  IMPORT_OPTIONAL_COLUMNS,
  RECORD_TEMPLATES,
  RecordKind,
} from "@school-os/contract";
import { useId, useState } from "react";
import { useTranslation } from "react-i18next";
import { Button } from "@school-os/ui/components/button";
import { Field, FieldGroup, FieldLabel } from "@school-os/ui/components/field";
import { PageSection } from "@school-os/ui/components/page";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@school-os/ui/components/select";

type Template = (typeof RECORD_TEMPLATES)[RecordKind];
export type TemplateField = {
  name:
    | (typeof IMPORT_COLUMNS)[number]
    | (typeof IMPORT_OPTIONAL_COLUMNS)[number]
    | Template["required"][number]
    | Template["optional"][number];
  required: boolean;
};
export type Mapping = Record<string, string>;

const NONE = "__none";
const storageKey = (kind: string) => `school-os:import-mapping:${kind}`;

/** The mapping used last time for this kind of file, if the browser kept it. */
function remembered(kind: string): Mapping {
  try {
    const raw: unknown = JSON.parse(localStorage.getItem(storageKey(kind)) ?? "{}");
    if (typeof raw !== "object" || raw === null) return {};
    return Object.fromEntries(
      Object.entries(raw).filter((e): e is [string, string] => typeof e[1] === "string"),
    );
  } catch {
    return {};
  }
}

/**
 * Each template field's column in this file: the one chosen last time if the file has it, else the
 * column with the field's own name. Complete when every required field found a column this way.
 */
export function guessMapping(kind: string, fields: TemplateField[], headers: string[]) {
  const last = remembered(kind);
  // A blank name never matches: a header row ending in a comma has a blank column every field would take.
  const find = (name: string) =>
    name ? headers.find((h) => h.trim().toLowerCase() === name.toLowerCase()) : undefined;
  const mapping: Mapping = {};
  for (const f of fields) {
    const column = find(last[f.name] ?? "") ?? find(f.name);
    if (column !== undefined) mapping[f.name] = column;
  }
  return { mapping, complete: fields.every((f) => !f.required || f.name in mapping) };
}

/** Step 3 of #22: say which column holds each field. The choice is remembered for next time. */
export function ColumnMapping({
  kind,
  fields,
  headers,
  initial,
  onDone,
  onBack,
}: {
  kind: string;
  fields: TemplateField[];
  headers: string[];
  initial: Mapping;
  onDone: (mapping: Mapping) => void;
  onBack: () => void;
}) {
  const { t } = useTranslation();
  const [mapping, setMapping] = useState(initial);
  const missing = fields.filter((f) => f.required && !mapping[f.name]);
  const done = () => {
    try {
      localStorage.setItem(storageKey(kind), JSON.stringify(mapping));
    } catch {
      // Not kept in this browser (private window, storage off): the user maps again next time.
    }
    onDone(mapping);
  };
  return (
    <PageSection title={t("import.mapTitle")} description={t("import.mapHelp")}>
      <FieldGroup>
        {fields.map((f) => (
          <MappingField
            key={f.name}
            label={`${t(`import.field.${f.name}`)}${f.required ? "" : ` ${t("import.optional")}`}`}
            headers={headers}
            value={mapping[f.name]}
            noneLabel={t("import.notInFile")}
            onChange={(column) =>
              setMapping((all) => {
                const next = { ...all };
                if (column) next[f.name] = column;
                else delete next[f.name];
                return next;
              })
            }
          />
        ))}
      </FieldGroup>
      <div className="flex flex-wrap items-center gap-3">
        <Button onClick={done} disabled={missing.length > 0}>
          {t("import.mapContinue")}
        </Button>
        <Button variant="ghost" onClick={onBack}>
          {t("import.chooseAnother")}
        </Button>
        {missing.length > 0 && (
          <output className="text-sm">
            {t("import.mapMissing", {
              fields: missing.map((f) => t(`import.field.${f.name}`)).join(", "),
            })}
          </output>
        )}
      </div>
    </PageSection>
  );
}

function MappingField(props: {
  label: string;
  headers: string[];
  value: string | undefined;
  noneLabel: string;
  onChange: (column: string | undefined) => void;
}) {
  const id = useId();
  const options = [
    { value: NONE, label: props.noneLabel },
    ...props.headers.map((h) => ({ value: h, label: h })),
  ];
  return (
    <Field>
      <FieldLabel htmlFor={id}>{props.label}</FieldLabel>
      <Select
        items={options}
        value={props.value ?? NONE}
        onValueChange={(v) => props.onChange(typeof v === "string" && v !== NONE ? v : undefined)}
      >
        <SelectTrigger id={id} className="w-full">
          <SelectValue />
        </SelectTrigger>
        <SelectContent>
          {options.map((o) => (
            <SelectItem key={o.value} value={o.value}>
              {o.label}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
    </Field>
  );
}
