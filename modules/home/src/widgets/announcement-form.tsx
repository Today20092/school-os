import {
  type AnnouncementAudience,
  type AnnouncementCard,
  AnnouncementInput,
  type Audience,
  canAnnounce,
  canMarkUrgent,
  errorKind,
  mayPostToStaff,
} from "@school-os/contract";
import { PlusIcon } from "lucide-react";
import { useState } from "react";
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
import { Form, useSchoolForm } from "@school-os/ui/components/form";
import { QueryError } from "@school-os/ui/components/query-error";
import {
  Select,
  SelectContent,
  SelectGroup,
  SelectItem,
  SelectLabel,
  SelectTrigger,
  SelectValue,
} from "@school-os/ui/components/select";
import { toast } from "@school-os/ui/components/toast";
import { gradeName } from "@school-os/ui/lib/format";
import { useDraft } from "@school-os/ui/lib/drafts";

import {
  useAnnouncementReach,
  useCreateAnnouncement,
  useMe,
  useSections,
  useStaffGroups,
  useUpdateAnnouncement,
} from "../hooks.ts";
import { chosenGroup, useGroupChoices } from "./group-choices.ts";

/**
 * Write or edit an announcement. A class notice comes with its audience; otherwise the poster picks
 * from what the school lets them post to (issue 566): the whole school, one grade, a group's
 * families or staff, all staff, or a staff group. The text is kept on the device until it is posted.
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
  const draft = `announcement:${editing?.id ?? (fixed?.scope === "section" ? fixed.sectionId : "new")}`;
  const [title, setTitle, forgetTitle] = useDraft(`${draft}:title`, editing?.title);
  const [body, setBody, forgetBody] = useDraft(`${draft}:body`, editing?.body);
  // Everything chosen is in the form, so it can tell whether it still holds what was sent.
  const form = useSchoolForm({
    values: { title, body, urgent: editing?.urgent ?? false, picked: "" },
    schema: AnnouncementInput,
    toInput: (typed) => typed,
    check: (typed) => ({
      title: typed.title.trim() ? undefined : t("announcements.errors.title"),
      body: typed.body.trim() ? undefined : t("announcements.errors.message"),
    }),
    onSubmit: (text, _, unchanged): Promise<unknown> | undefined => {
      if (!audience) return undefined;
      const done = (message: string) => () => {
        toast.add({ title: message, type: "success" });
        // The dialog stays mounted when closed: a late answer leaves what was typed since.
        if (!unchanged()) return;
        if (editing) {
          forgetTitle();
          forgetBody();
        } else {
          setTitle("");
          setBody("");
          form.reset({ title: "", body: "", urgent: false, picked: "" });
        }
        onOpenChange(false);
      };
      return editing
        ? update.mutateAsync(
            { id: editing.id, ...text },
            { onSuccess: done(t("announcements.saved")) },
          )
        : create.mutateAsync({ audience, ...text }, { onSuccess: done(t("announcements.posted")) });
    },
  });
  const { urgent, picked } = form.values;
  const choosing = !fixed && !editing;
  const toFamilies = choosing && canAnnounce(me.person, { scope: "school" });
  const toStaff = choosing && canAnnounce(me.person, { scope: "staff" });
  const grades = useGradeLevels(toFamilies) ?? [];
  const groups = useStaffGroups(choosing && mayPostToStaff(me.person));
  // A failed load shows an error under the picker, so leaving the groups out is not silent.
  const loaded = groups.isSuccess ? groups.data : [];
  const mine = loaded.filter((g) => g.member).map((g) => g.id);
  const staffGroups = loaded.filter((g) =>
    canAnnounce(me.person, { scope: "staffGroup", groupId: g.id }, undefined, mine),
  );
  const others = useGroupChoices(toFamilies, toStaff);
  const otherGroups = others.items;
  const staffItems = [
    ...(toStaff ? [{ value: "staff", label: t("announcements.allStaff") }] : []),
    ...staffGroups.map((g) => ({ value: `group-${g.id}`, label: g.name })),
  ];
  const items = [
    ...(toFamilies
      ? [
          { value: "school", label: t("announcements.wholeSchool") },
          ...grades.map((g) => ({ value: `grade-${g}`, label: gradeName(g) })),
        ]
      : []),
    ...otherGroups,
    ...staffItems,
  ];
  // Groups load independently. Neither a late response nor a changed grant can choose recipients.
  const choice = items.find((item) => item.value === picked)?.value;
  const audience: AnnouncementAudience | undefined =
    editing?.audience ?? fixed ?? (choice === undefined ? undefined : chosenAudience(choice));
  const forStaff =
    audience?.scope === "staff" ||
    audience?.scope === "staffGroup" ||
    (audience?.scope === "group" && audience.to === "staff");
  const reach = useAnnouncementReach(editing || !audience ? null : audience);
  const mayUrgent = canMarkUrgent(me.person) || editing?.urgent;

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent>
        <Form of={form} className="flex flex-col gap-4">
          <DialogHeader>
            <DialogTitle>{editing ? t("announcements.edit") : t("announcements.new")}</DialogTitle>
          </DialogHeader>

          {choosing && (
            <div className="flex flex-col gap-1.5">
              <label htmlFor="announcement-audience" className="text-sm font-medium">
                {t("announcements.sendTo")}
              </label>
              <Select
                items={items}
                value={choice ?? null}
                onValueChange={(v) => v && form.set("picked", v)}
                disabled={items.length === 0}
              >
                <SelectTrigger id="announcement-audience" className="w-full">
                  <SelectValue placeholder={t("announcements.pickAudience")} />
                </SelectTrigger>
                <SelectContent>
                  {toFamilies && (
                    <SelectGroup>
                      {staffItems.length > 0 && (
                        <SelectLabel>{t("announcements.families")}</SelectLabel>
                      )}
                      <SelectItem value="school">{t("announcements.wholeSchool")}</SelectItem>
                      {grades.map((g) => (
                        <SelectItem key={g} value={`grade-${g}`}>
                          {gradeName(g)}
                        </SelectItem>
                      ))}
                    </SelectGroup>
                  )}
                  {otherGroups.length > 0 && (
                    <SelectGroup>
                      <SelectLabel>{t("announcements.groups")}</SelectLabel>
                      {otherGroups.map((g) => (
                        <SelectItem key={g.value} value={g.value}>
                          {g.label}
                        </SelectItem>
                      ))}
                    </SelectGroup>
                  )}
                  {staffItems.length > 0 && (
                    <SelectGroup>
                      <SelectLabel>{t("announcements.staff")}</SelectLabel>
                      {staffItems.map((g) => (
                        <SelectItem key={g.value} value={g.value}>
                          {g.label}
                        </SelectItem>
                      ))}
                    </SelectGroup>
                  )}
                </SelectContent>
              </Select>
              {groups.isSuccess && items.length === 0 && (
                <p className="text-sm text-muted-foreground">{t("announcements.noAudience")}</p>
              )}
              {groups.isError && (
                <QueryError kind={errorKind(groups.error)} onRetry={groups.refetch} />
              )}
              {others.query.isError && (
                <QueryError kind={errorKind(others.query.error)} onRetry={others.query.refetch} />
              )}
            </div>
          )}

          <form.Text
            name="title"
            label={t("announcements.title")}
            inputProps={{ dir: "auto" }}
            onChange={setTitle}
          />
          <form.LongText
            name="body"
            label={t("announcements.message")}
            dir="auto"
            rows={5}
            onChange={setBody}
          />

          {mayUrgent && (
            <label htmlFor="announcement-urgent" className="flex cursor-pointer gap-2">
              <Checkbox
                id="announcement-urgent"
                className="mt-0.5"
                checked={urgent}
                onCheckedChange={(on) => form.set("urgent", on)}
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
              : audience &&
                reach.data &&
                (forStaff
                  ? t("announcements.reachStaff", { count: reach.data.staff })
                  : t("announcements.reach", { count: reach.data.families }))}
          </p>

          <DialogFooter className="flex-wrap items-center">
            {save.isError && (
              <ErrorText className="me-auto">{t("announcements.notPosted")}</ErrorText>
            )}
            <Button variant="ghost" type="button" onClick={() => onOpenChange(false)}>
              {t("announcements.cancel")}
            </Button>
            <Button type="submit" disabled={save.isPending || !audience}>
              {editing
                ? save.isPending
                  ? t("announcements.saving")
                  : t("announcements.save")
                : save.isPending
                  ? t("announcements.posting")
                  : t("announcements.post")}
            </Button>
          </DialogFooter>
        </Form>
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
      {/* The form holds its first text: each class gets its own, with its own draft. */}
      <AnnouncementDialog
        key={audience?.scope === "section" ? audience.sectionId : "new"}
        open={open}
        onOpenChange={setOpen}
        {...(audience ? { audience } : {})}
      />
    </>
  );
}

/** The audience a choice in the "Send to" list stands for. */
function chosenAudience(choice: string): AnnouncementAudience {
  const group = chosenGroup(choice);
  if (group) return group;
  if (choice === "staff") return { scope: "staff" };
  if (choice.startsWith("group-"))
    return { scope: "staffGroup", groupId: choice.slice("group-".length) };
  if (choice.startsWith("grade-"))
    return { scope: "grade", gradeLevel: Number(choice.slice("grade-".length)) };
  return { scope: "school" };
}

/** Grade levels the school teaches, for the families audience choice. Null when not choosing. */
function useGradeLevels(choosing: boolean) {
  const sections = useSections();
  if (!choosing) return null;
  return [...new Set(sections.data?.map((s) => s.gradeLevel))].sort((a, b) => a - b);
}
