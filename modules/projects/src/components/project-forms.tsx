import { ShieldAlertIcon } from "lucide-react";
import { useId, useState } from "react";
import { useTranslation } from "react-i18next";
import {
  hasFullAccess,
  type Person,
  type Project,
  type ProjectLabel,
  type ProjectVisibility,
} from "@school-os/contract";
import { ErrorText } from "@school-os/ui/components/error-text";
import { Button } from "@school-os/ui/components/button";
import {
  Field,
  FieldDescription,
  FieldLabel,
  FieldLegend,
  FieldSet,
} from "@school-os/ui/components/field";
import { Input } from "@school-os/ui/components/input";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@school-os/ui/components/select";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@school-os/ui/components/dialog";
import { Textarea } from "@school-os/ui/components/textarea";
import { useCreateProject, useMe, useUpdateProject } from "../hooks.ts";
import { personName } from "../labels.ts";
import { LabelPicker } from "./labels.tsx";

function PrivacyNote() {
  const { t } = useTranslation();
  return (
    <p className="flex gap-2 rounded-lg border bg-muted p-3 text-sm text-foreground">
      <ShieldAlertIcon aria-hidden="true" className="mt-0.5 size-4 shrink-0" />
      <span>{t("projects.privacy")}</span>
    </p>
  );
}

/** Who can see the project, and that the Principal always can, so nobody thinks it is secret from them. */
function VisibilityPicker({
  value,
  onChange,
}: {
  value: ProjectVisibility;
  onChange: (value: ProjectVisibility) => void;
}) {
  const { t } = useTranslation();
  const id = useId();
  return (
    <FieldSet className="gap-2">
      <FieldLegend variant="label">{t("projects.visibility.ask")}</FieldLegend>
      {/* Above the choices, so a phone never hides it below the part of the form on screen. */}
      <FieldDescription id={`${id}-help`}>{t("projects.visibility.peopleHelp")}</FieldDescription>
      {(["staff", "people"] as const).map((option) => (
        <label key={option} className="flex min-h-6 items-center gap-2 text-sm">
          <input
            type="radio"
            name={id}
            className="size-4 accent-primary"
            checked={value === option}
            onChange={() => onChange(option)}
            aria-describedby={option === "people" ? `${id}-help` : undefined}
          />
          {t(`projects.visibility.${option}`)}
        </label>
      ))}
    </FieldSet>
  );
}

/** Main's card form: title, description, owner, due date and labels. Moves stay on the board. */
export function EditForm({
  project: p,
  staff,
  onDone,
}: {
  project: Project;
  staff: Person[];
  onDone: () => void;
}) {
  const { t, i18n } = useTranslation();
  const update = useUpdateProject();
  const me = useMe().data?.person;
  // Sent only once chosen, so an old form never opens up a project someone else closed meanwhile.
  const [chosen, setChosen] = useState<ProjectVisibility>();
  const visibility = chosen ?? p.visibility;
  const [form, setForm] = useState({
    title: p.title,
    description: p.description ?? "",
    ownerId: p.ownerId,
    dueOn: p.dueOn ?? "",
    labels: p.labels,
  });
  // Whoever leads it now stays on it while they have a step to do.
  const hasStep = p.steps.some((s) => !s.done && s.personId === p.ownerId);
  const losesIt =
    visibility === "people" &&
    !!me &&
    ![form.ownerId, ...p.helperIds, ...(hasStep ? [p.ownerId] : [])].includes(me.id) &&
    !hasFullAccess(me);
  const people = staff.map((s) => ({ value: s.id, label: personName(s, i18n.language) }));

  return (
    <form
      className="flex min-h-0 flex-1 flex-col"
      onSubmit={(e) => {
        e.preventDefault();
        if (update.isPending) return;
        update.mutate(
          {
            id: p.id,
            ...form,
            dueOn: form.dueOn || null,
            ...(chosen && { visibility: chosen }),
          },
          { onSuccess: onDone },
        );
      }}
    >
      <DialogHeader className="gap-0.5 p-4 pe-12">
        <DialogTitle>{t("projects.edit")}</DialogTitle>
        <DialogDescription dir="auto">{p.title}</DialogDescription>
      </DialogHeader>
      <div className="flex min-h-0 flex-1 flex-col gap-5 overflow-y-auto px-4 pb-4">
        <PrivacyNote />
        <Field>
          <FieldLabel htmlFor="ep-title">{t("projects.titleLabel")}</FieldLabel>
          <Input
            id="ep-title"
            required
            maxLength={120}
            value={form.title}
            onChange={(e) => setForm((f) => ({ ...f, title: e.target.value }))}
          />
        </Field>
        <Field>
          <FieldLabel htmlFor="ep-desc">
            {t("projects.descriptionLabel")}{" "}
            <span className="font-normal text-muted-foreground">{t("projects.optional")}</span>
          </FieldLabel>
          <Textarea
            id="ep-desc"
            rows={3}
            maxLength={1000}
            value={form.description}
            onChange={(e) => setForm((f) => ({ ...f, description: e.target.value }))}
          />
        </Field>
        <Field>
          <FieldLabel htmlFor="ep-owner">{t("projects.ownerLabel")}</FieldLabel>
          <Select
            items={people}
            value={form.ownerId}
            onValueChange={(v) => v && setForm((f) => ({ ...f, ownerId: v }))}
          >
            <SelectTrigger id="ep-owner">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {people.map((o) => (
                <SelectItem key={o.value} value={o.value}>
                  {o.label}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </Field>
        <VisibilityPicker value={visibility} onChange={setChosen} />
        <Field>
          <FieldLabel htmlFor="ep-due">
            {t("projects.dueLabel")}{" "}
            <span className="font-normal text-muted-foreground">{t("projects.optional")}</span>
          </FieldLabel>
          <Input
            id="ep-due"
            type="date"
            className="w-auto self-start"
            value={form.dueOn}
            onChange={(e) => setForm((f) => ({ ...f, dueOn: e.target.value }))}
          />
        </Field>
        <LabelPicker
          value={form.labels}
          onChange={(labels) => setForm((f) => ({ ...f, labels }))}
        />
        {update.isError && <ErrorText>{t("projects.notSaved")}</ErrorText>}
      </div>
      {/* Below the part that scrolls, so what saving does is on screen beside Save on a phone too. */}
      <output className="block px-4 text-sm font-medium not-empty:py-3">
        {losesIt
          ? t("projects.visibility.losesIt")
          : p.visibility === "people" && visibility === "staff"
            ? t("projects.visibility.opensUp")
            : null}
      </output>
      <DialogFooter className="mx-0 mb-0">
        <Button type="button" variant="outline" onClick={onDone}>
          {t("projects.cancel")}
        </Button>
        <Button type="submit" loading={update.isPending}>
          {t("projects.save")}
        </Button>
      </DialogFooter>
    </form>
  );
}

export function NewProjectSheet({
  open,
  ownerId,
  onClose,
  onCreated,
}: {
  open: boolean;
  ownerId: string;
  onClose: () => void;
  onCreated: (id: string) => void;
}) {
  const { t } = useTranslation();
  const create = useCreateProject();
  const empty = { title: "", description: "", firstStep: "", dueOn: "" };
  const [form, setForm] = useState(empty);
  const [labels, setLabels] = useState<ProjectLabel[]>([]);
  const [visibility, setVisibility] = useState<ProjectVisibility>("staff");
  const set =
    (key: keyof typeof empty) => (e: React.ChangeEvent<HTMLInputElement | HTMLTextAreaElement>) =>
      setForm((f) => ({ ...f, [key]: e.target.value }));

  return (
    <Dialog open={open} onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="flex max-h-[calc(100dvh-2rem)] flex-col gap-0 p-0 sm:max-w-xl">
        <form
          className="flex min-h-0 flex-1 flex-col"
          onSubmit={(e) => {
            e.preventDefault();
            if (create.isPending) return;
            // shortcut: the creator owns the project; another owner is chosen with Edit details.
            create.mutate(
              { ...form, ownerId, labels, visibility },
              {
                onSuccess: (p) => {
                  setForm(empty);
                  setLabels([]);
                  setVisibility("staff");
                  onClose();
                  onCreated(p.id);
                },
              },
            );
          }}
        >
          <DialogHeader className="gap-0.5 p-4 pe-12">
            <DialogTitle>{t("projects.new")}</DialogTitle>
            <DialogDescription>{t("projects.noStudents")}</DialogDescription>
          </DialogHeader>
          <div className="flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto px-4 pb-4">
            <PrivacyNote />
            <Field>
              <FieldLabel htmlFor="np-title">{t("projects.titleLabel")}</FieldLabel>
              <Input
                id="np-title"
                required
                maxLength={120}
                value={form.title}
                onChange={set("title")}
              />
            </Field>
            <Field>
              <FieldLabel htmlFor="np-desc">{t("projects.descriptionLabel")}</FieldLabel>
              <Textarea
                id="np-desc"
                rows={3}
                maxLength={1000}
                value={form.description}
                onChange={set("description")}
              />
            </Field>
            <Field>
              <FieldLabel htmlFor="np-first">
                {t("projects.askFirst")}{" "}
                <span className="font-normal text-muted-foreground">{t("projects.optional")}</span>
              </FieldLabel>
              <Input
                id="np-first"
                maxLength={200}
                value={form.firstStep}
                onChange={set("firstStep")}
              />
              <FieldDescription>{t("projects.firstStepHelp")}</FieldDescription>
            </Field>
            <Field>
              <FieldLabel htmlFor="np-due">{t("projects.dueLabel")}</FieldLabel>
              <Input
                id="np-due"
                type="date"
                className="w-auto self-start"
                value={form.dueOn}
                onChange={set("dueOn")}
              />
            </Field>
            <VisibilityPicker value={visibility} onChange={setVisibility} />
            <LabelPicker value={labels} onChange={setLabels} />
            {create.isError && <ErrorText>{t("projects.notSaved")}</ErrorText>}
          </div>
          <DialogFooter className="mx-0 mb-0">
            <Button type="submit" disabled={create.isPending}>
              {t("projects.add")}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
