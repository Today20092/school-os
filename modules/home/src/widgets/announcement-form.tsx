import { type Audience, type AnnouncementCard, canMarkUrgent } from "@school-os/contract";
import { PlusIcon } from "lucide-react";
import { useState, type FormEvent } from "react";
import { useTranslation } from "react-i18next";
import { Button } from "@school-os/ui/components/button";
import { Checkbox } from "@school-os/ui/components/checkbox";
import {
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@school-os/ui/components/dialog";
import { ErrorText } from "@school-os/ui/components/error-text";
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
import { gradeName } from "@school-os/ui/lib/format";
import { useDraft } from "@school-os/ui/lib/drafts";
import { statusIcon } from "@school-os/ui/lib/icons";

import {
  useAnnouncementReach,
  useCreateAnnouncement,
  useMe,
  useSections,
  useUpdateAnnouncement,
} from "../hooks.ts";

type Errors = { title?: string | undefined; body?: string | undefined };

/**
 * Write or edit an announcement. A class notice comes with its audience; the office picks the
 * whole school or one grade. The text is kept on the device until it is posted.
 */
export function AnnouncementDialog({
  open,
  onOpenChange,
  audience: fixed,
  editing,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** A class notice's audience. Left out, the office chooses. */
  audience?: Audience;
  editing?: AnnouncementCard;
}) {
  const { t } = useTranslation();
  const me = useMe();
  const create = useCreateAnnouncement();
  const update = useUpdateAnnouncement();
  const save = editing ? update : create;
  const [choice, setChoice] = useState("school");
  const draft = `announcement:${editing?.id ?? (fixed?.scope === "section" ? fixed.sectionId : "new")}`;
  const [title, setTitle, forgetTitle] = useDraft(`${draft}:title`, editing?.title);
  const [body, setBody, forgetBody] = useDraft(`${draft}:body`, editing?.body);
  const [urgent, setUrgent] = useState(editing?.urgent ?? false);
  const [errors, setErrors] = useState<Errors>({});
  const grades = useGradeLevels(!fixed && !editing);
  const audience: Audience =
    editing?.audience ??
    fixed ??
    (choice === "school"
      ? { scope: "school" }
      : { scope: "grade", gradeLevel: Number(choice.slice("grade-".length)) });
  const reach = useAnnouncementReach(editing ? null : audience);
  const mayUrgent = canMarkUrgent(me.person) || editing?.urgent;

  const submit = (e: FormEvent) => {
    e.preventDefault();
    const found: Errors = {};
    if (!title.trim()) found.title = t("announcements.errors.title");
    if (!body.trim()) found.body = t("announcements.errors.message");
    setErrors(found);
    const first = Object.keys(found)[0];
    if (first) return document.getElementById(`announcement-${first}`)?.focus();
    const done = (message: string) => () => {
      toast.add({ title: message });
      if (editing) {
        forgetTitle();
        forgetBody();
      } else {
        setTitle("");
        setBody("");
        setUrgent(false);
      }
      onOpenChange(false);
    };
    if (editing)
      update.mutate(
        { id: editing.id, title, body, urgent },
        { onSuccess: done(t("announcements.saved")) },
      );
    else
      create.mutate(
        { audience, title, body, urgent },
        { onSuccess: done(t("announcements.posted")) },
      );
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent>
        <form onSubmit={submit} noValidate className="flex flex-col gap-4">
          <DialogHeader>
            <DialogTitle>{editing ? t("announcements.edit") : t("announcements.new")}</DialogTitle>
          </DialogHeader>

          {grades && (
            <div className="flex flex-col gap-1.5">
              <label htmlFor="announcement-audience" className="text-sm font-medium">
                {t("announcements.sendTo")}
              </label>
              <Select
                items={[
                  { value: "school", label: t("announcements.wholeSchool") },
                  ...grades.map((g) => ({ value: `grade-${g}`, label: gradeName(g) })),
                ]}
                value={choice}
                onValueChange={(v) => setChoice(v ?? "school")}
              >
                <SelectTrigger id="announcement-audience" className="w-full">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="school">{t("announcements.wholeSchool")}</SelectItem>
                  {grades.map((g) => (
                    <SelectItem key={g} value={`grade-${g}`}>
                      {gradeName(g)}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
          )}

          <div className="flex flex-col gap-1.5">
            <label htmlFor="announcement-title" className="text-sm font-medium">
              {t("announcements.title")}
            </label>
            <Input
              id="announcement-title"
              dir="auto"
              maxLength={120}
              value={title}
              onChange={(e) => {
                setTitle(e.target.value);
                setErrors((prev) => ({ ...prev, title: undefined }));
              }}
              aria-invalid={!!errors.title || undefined}
              aria-describedby={errors.title ? "announcement-title-error" : undefined}
            />
            <FieldError id="announcement-title-error">{errors.title}</FieldError>
          </div>

          <div className="flex flex-col gap-1.5">
            <label htmlFor="announcement-body" className="text-sm font-medium">
              {t("announcements.message")}
            </label>
            <Textarea
              id="announcement-body"
              dir="auto"
              rows={5}
              maxLength={5000}
              value={body}
              onChange={(e) => {
                setBody(e.target.value);
                setErrors((prev) => ({ ...prev, body: undefined }));
              }}
              aria-invalid={!!errors.body || undefined}
              aria-describedby={errors.body ? "announcement-body-error" : undefined}
            />
            <FieldError id="announcement-body-error">{errors.body}</FieldError>
          </div>

          {mayUrgent && (
            <label htmlFor="announcement-urgent" className="flex cursor-pointer gap-2">
              <Checkbox
                id="announcement-urgent"
                className="mt-0.5"
                checked={urgent}
                onCheckedChange={setUrgent}
                aria-describedby="announcement-urgent-hint"
              />
              <span className="flex flex-col gap-0.5">
                <span className="text-sm font-medium">{t("announcements.urgent")}</span>
                <span id="announcement-urgent-hint" className="text-sm text-muted-foreground">
                  {t("announcements.urgentHint")}
                </span>
              </span>
            </label>
          )}

          {/* The doubt at the moment of posting is "who will see this?", so answer it beside Post. */}
          <p className="text-sm font-medium" aria-live="polite">
            {editing
              ? t("announcements.editNote")
              : reach.data && t("announcements.reach", { count: reach.data.families })}
          </p>

          <DialogFooter className="flex-wrap items-center">
            {save.isError && (
              <ErrorText className="me-auto">{t("announcements.notPosted")}</ErrorText>
            )}
            <Button variant="ghost" type="button" onClick={() => onOpenChange(false)}>
              {t("announcements.cancel")}
            </Button>
            <Button type="submit" disabled={save.isPending}>
              {editing
                ? save.isPending
                  ? t("announcements.saving")
                  : t("announcements.save")
                : save.isPending
                  ? t("announcements.posting")
                  : t("announcements.post")}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

/** The "New announcement" button with its dialog. A draft stays while the page is open. */
export function NewAnnouncementButton({ audience }: { audience?: Audience }) {
  const { t } = useTranslation();
  const [open, setOpen] = useState(false);
  return (
    <>
      <Button size="sm" onClick={() => setOpen(true)}>
        <PlusIcon data-icon="inline-start" aria-hidden />
        {t("announcements.new")}
      </Button>
      <AnnouncementDialog open={open} onOpenChange={setOpen} {...(audience ? { audience } : {})} />
    </>
  );
}

/** Grade levels the school teaches, for the office's audience choice. Null when not choosing. */
function useGradeLevels(choosing: boolean) {
  const sections = useSections();
  if (!choosing) return null;
  return [...new Set(sections.data?.map((s) => s.gradeLevel))].sort((a, b) => a - b);
}

function FieldError({ id, children }: { id: string; children: string | undefined }) {
  if (!children) return null;
  return (
    <p id={id} className="flex items-center gap-1.5 text-sm text-destructive">
      <statusIcon.destructive aria-hidden="true" className="size-4 shrink-0" />
      {children}
    </p>
  );
}
