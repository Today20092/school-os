import {
  type Assignment,
  type AssignmentDraft,
  type Category,
  type SectionId,
  SubmissionMode,
  WorkKind,
} from "@school-os/contract";
import { useId, useState, type FormEvent } from "react";
import { useTranslation } from "react-i18next";
import { Button } from "@school-os/ui/components/button";
import {
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@school-os/ui/components/dialog";
import { ErrorText } from "@school-os/ui/components/error-text";
import { Field, FieldGroup, FieldLabel } from "@school-os/ui/components/field";
import { Input } from "@school-os/ui/components/input";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@school-os/ui/components/select";
import { Textarea } from "@school-os/ui/components/textarea";
import { toast } from "@school-os/ui/components/toast";
import { AttachmentsField } from "@school-os/ui/components/work-attachments";
import { useDraft } from "@school-os/ui/lib/drafts";

import { useFiles, useSaveAssignment } from "../hooks.ts";

const kinds = ["homework", "classwork", "quiz", "test"] as const;
const modes = ["online", "paper", "none"] as const satisfies SubmissionMode[];

/** Create or edit an assignment. Saving also creates or updates its gradebook column. */
export function AssignmentForm({
  sectionId,
  categories,
  editing,
  open,
  onOpenChange,
}: {
  sectionId: SectionId;
  categories: Category[];
  editing?: Assignment | undefined;
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  const { t } = useTranslation();
  const save = useSaveAssignment();
  const files = useFiles();
  const li = editing?.lineItem;
  // The text is kept on the device until saved; the other choices are quick to pick again.
  const draftKey = `assignment:${li?.id ?? `new:${sectionId}`}`;
  const [title, setTitle, forgetTitle] = useDraft(`${draftKey}:title`, li?.title);
  const [description, setDescription, forgetDescription] = useDraft(
    `${draftKey}:description`,
    li?.description,
  );
  const [fields, setFields] = useState<AssignmentDraft>(() => ({
    ...(li && { id: li.id }),
    sectionId,
    categoryId: li?.categoryId ?? categories[0]?.id ?? "",
    title: li?.title ?? "",
    kind: li?.kind ?? "homework",
    description: li?.description ?? "",
    dueAt: li?.dueAt ?? "",
    pointsPossible: li?.pointsPossible ?? 10,
    submission: editing?.submission ?? "online",
    attachments: editing?.attachments ?? [],
  }));
  const [tried, setTried] = useState(false);
  const draft = { ...fields, title, description };
  const set = <K extends keyof AssignmentDraft>(key: K, value: AssignmentDraft[K]) =>
    setFields((d) => ({ ...d, [key]: value }));
  const ids = { title: useId(), due: useId(), points: useId(), text: useId() };
  const invalid = !draft.title.trim() || !draft.dueAt || !(draft.pointsPossible > 0);

  const submit = (e: FormEvent) => {
    e.preventDefault();
    setTried(true);
    if (invalid) return;
    save.mutate(draft, {
      onSuccess: () => {
        if (editing) {
          forgetTitle();
          forgetDescription();
        } else {
          setTitle("");
          setDescription("");
        }
        toast.add({ title: t("work.saved"), type: "success" });
        onOpenChange(false);
      },
    });
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-xl">
        <form onSubmit={submit} noValidate className="flex flex-col gap-4">
          <DialogHeader>
            <DialogTitle>{editing ? t("work.editTitle") : t("work.new")}</DialogTitle>
          </DialogHeader>
          <FieldGroup>
            <Field data-invalid={(tried && !draft.title.trim()) || undefined}>
              <FieldLabel htmlFor={ids.title}>{t("work.title")}</FieldLabel>
              <Input
                id={ids.title}
                dir="auto"
                value={draft.title}
                onChange={(e) => setTitle(e.target.value)}
                required
                aria-invalid={(tried && !draft.title.trim()) || undefined}
              />
            </Field>
            <div className="grid gap-4 sm:grid-cols-2">
              <Choice
                label={t("work.kindLabel")}
                value={draft.kind}
                options={kinds.map((k) => ({ value: k, label: t(`work.kind.${k}`) }))}
                onChange={(v) => set("kind", WorkKind.parse(v))}
              />
              <Choice
                label={t("work.category")}
                value={draft.categoryId}
                options={categories.map((c) => ({ value: c.id, label: c.name }))}
                onChange={(v) => set("categoryId", v)}
              />
              <Field data-invalid={(tried && !draft.dueAt) || undefined}>
                <FieldLabel htmlFor={ids.due}>{t("work.due")}</FieldLabel>
                <Input
                  id={ids.due}
                  type="datetime-local"
                  value={draft.dueAt.slice(0, 16)}
                  onChange={(e) => set("dueAt", e.target.value ? `${e.target.value}:00` : "")}
                  required
                  aria-invalid={(tried && !draft.dueAt) || undefined}
                />
              </Field>
              <Field data-invalid={(tried && !(draft.pointsPossible > 0)) || undefined}>
                <FieldLabel htmlFor={ids.points}>{t("work.points")}</FieldLabel>
                <Input
                  id={ids.points}
                  type="number"
                  inputMode="decimal"
                  min={1}
                  value={Number.isNaN(draft.pointsPossible) ? "" : String(draft.pointsPossible)}
                  onChange={(e) => set("pointsPossible", e.target.valueAsNumber)}
                  required
                />
              </Field>
            </div>
            <Field>
              <FieldLabel htmlFor={ids.text}>{t("work.instructions")}</FieldLabel>
              <Textarea
                id={ids.text}
                dir="auto"
                rows={4}
                value={draft.description}
                onChange={(e) => setDescription(e.target.value)}
              />
            </Field>
            <Field>
              <span className="text-sm font-medium">{t("work.attachments")}</span>
              <AttachmentsField
                value={draft.attachments}
                onChange={(v) => set("attachments", v)}
                upload={files.upload}
                hrefFor={files.url}
                labels={{
                  addFile: t("work.addFile"),
                  uploading: t("work.uploading"),
                  uploadFailed: t("work.uploadFailed"),
                  link: t("work.link"),
                  addLink: t("work.addLink"),
                  badLink: t("work.badLink"),
                  remove: (name) => t("work.remove", { name }),
                }}
              />
            </Field>
            <Choice
              label={t("work.handIn")}
              value={draft.submission}
              options={modes.map((m) => ({ value: m, label: t(`work.mode.${m}`) }))}
              onChange={(v) => set("submission", SubmissionMode.parse(v))}
            />
          </FieldGroup>
          {save.isError && <ErrorText>{t("work.notSaved")}</ErrorText>}
          <DialogFooter>
            <Button type="submit" disabled={save.isPending}>
              {t("work.save")}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

function Choice(props: {
  label: string;
  options: { value: string; label: string }[];
  value: string;
  onChange: (value: string) => void;
}) {
  const id = useId();
  return (
    <Field>
      <FieldLabel htmlFor={id}>{props.label}</FieldLabel>
      <Select
        items={props.options}
        value={props.value || null}
        onValueChange={(v) => typeof v === "string" && props.onChange(v)}
      >
        <SelectTrigger id={id} className="w-full">
          <SelectValue />
        </SelectTrigger>
        <SelectContent>
          {props.options.map((o) => (
            <SelectItem key={o.value} value={o.value}>
              {o.label}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
    </Field>
  );
}
