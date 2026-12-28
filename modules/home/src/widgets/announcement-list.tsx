import { Link } from "@tanstack/react-router";
import {
  type AnnouncementCard,
  canChangeAnnouncement,
  isStaffNotice,
  holds,
} from "@school-os/contract";
import { useState, useId } from "react";
import { useTranslation } from "react-i18next";
import { Button } from "@school-os/ui/components/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@school-os/ui/components/dialog";
import { ErrorText } from "@school-os/ui/components/error-text";
import { toast } from "@school-os/ui/components/toast";
import { gradeName, personName, relativeDay } from "@school-os/ui/lib/format";
import { messageIcon } from "@school-os/ui/lib/icons";
import { cn } from "@school-os/ui/lib/utils";

import {
  useAnnouncementReaders,
  useDeleteAnnouncement,
  useMarkAnnouncementRead,
  useMe,
  useRemindAnnouncement,
  useStaffGroups,
  useSavingAnnouncement,
} from "../hooks.ts";
import { AnnouncementDialog } from "./announcement-form.tsx";

/** The staff notices marked read in this tab, so opening one again doesn't ask the server. */
const marked = new Set<string>();

/**
 * Newest first, cut to two lines. Each opens in full in a dialog, where its author can edit or
 * delete it. Each card says who sent it and to whom, so a family knows whether it's theirs and who
 * to ask. Emergency notices carry an icon and colour, never colour alone.
 */
export function AnnouncementList({
  items,
  today,
  limit = 3,
  full = false,
  showAudience = true,
  quiet = false,
  none,
  about,
}: {
  items: AnnouncementCard[];
  today: string;
  limit?: number;
  full?: boolean;
  /** Off inside a class, where every card is for that class. */
  showAudience?: boolean;
  /** No card around each, for where other things come first. */
  quiet?: boolean;
  /** What to say when there are none, if not the usual words. */
  none?: string;
  /** Names whom one is about, before who sent it: a parent's children. */
  about?: (a: AnnouncementCard) => string;
}) {
  const { t } = useTranslation();
  const me = useMe();
  const remove = useDeleteAnnouncement();
  const markRead = useMarkAnnouncementRead();
  const [openId, setOpenId] = useState<string | null>(null);
  const [editing, setEditing] = useState<AnnouncementCard | null>(null);
  const [confirming, setConfirming] = useState(false);
  const open = items.find((a) => a.id === openId) ?? null;
  const saving = useSavingAnnouncement(open?.id);
  const savingId = useId();
  const groups = useStaffGroups(
    open?.audience.scope === "staffGroup" &&
      holds(me.person, "postStaffChannel") &&
      !holds(me.person, "postAllStaff"),
  );
  const mayChange =
    open &&
    canChangeAnnouncement(
      me.person,
      open,
      groups.isSuccess ? groups.data.filter((g) => g.member).map((g) => g.id) : [],
    );
  const meta = (a: AnnouncementCard) => {
    const from = a.postedAs ? t(`announcements.${a.postedAs}`) : personName(a.author);
    const to =
      a.audience.scope === "school"
        ? t("announcements.wholeSchool")
        : a.audience.scope === "grade"
          ? gradeName(a.audience.gradeLevel)
          : a.audience.scope === "staff"
            ? t("announcements.allStaff")
            : a.audience.scope === "staffGroup"
              ? (a.groupName ?? t("announcements.staff"))
              : a.audience.scope === "group"
                ? a.groupName
                  ? t(
                      a.audience.to === "staff"
                        ? "announcements.groupStaff"
                        : "announcements.groupFamilies",
                      { group: a.groupName },
                    )
                  : t(
                      a.audience.to === "staff"
                        ? "announcements.removedGroupStaff"
                        : "announcements.removedGroupFamilies",
                    )
                : a.courseName;
    return [
      about?.(a),
      from,
      showAudience && to,
      relativeDay(a.publishedAt, today),
      a.editedAt && t("announcements.edited"),
    ]
      .filter(Boolean)
      .join(" · ");
  };
  const show = (id: string | null) => {
    const shown = items.find((a) => a.id === id);
    // Opening a staff notice tells its sender this person has seen it (issue 470).
    // shortcut: reading it in the inbox or email marks nothing; mark from the inbox once it links here.
    if (shown && isStaffNotice(shown.audience) && shown.authorId !== me.person.id) {
      // Once per person and version: an edit clears read marks, so it is marked again (issue 613).
      const mark = `${me.person.id} ${shown.id} ${shown.editedAt ?? ""}`;
      if (!marked.has(mark)) {
        marked.add(mark);
        // mutateAsync, not mutate's onError, which is dropped once another notice is opened.
        markRead.mutateAsync({ id: shown.id }).catch(() => marked.delete(mark));
      }
    }
    setOpenId(id);
    setConfirming(false);
    remove.reset();
  };

  // Never an early return: an open editor stays, with its text, when the last notice is deleted.
  return (
    <>
      {items.length === 0 && (
        <p className="text-sm text-muted-foreground">{none ?? t("announcements.none")}</p>
      )}
      <ul
        className={cn(
          "flex flex-col",
          quiet ? "divide-y border-y" : "gap-3",
          items.length === 0 && "hidden",
        )}
      >
        {items.slice(0, limit).map((a) => {
          const Icon = a.urgent ? messageIcon.urgent : messageIcon.announcement;
          return (
            <li key={a.id}>
              <button
                type="button"
                onClick={() => show(a.id)}
                className={cn(
                  "flex w-full gap-3 py-3 text-start outline-none hover:bg-muted/60 focus-visible:ring-2 focus-visible:ring-ring",
                  quiet ? "px-1" : "rounded-xl border bg-card px-3",
                )}
              >
                <Icon
                  className={
                    a.urgent
                      ? "mt-0.5 size-4 shrink-0 text-destructive"
                      : "mt-0.5 size-4 shrink-0 text-muted-foreground"
                  }
                  aria-hidden
                />
                <span className="flex min-w-0 flex-col gap-1">
                  <span className="font-medium">
                    {a.urgent && <span className="sr-only">{t("announcements.urgent")}: </span>}
                    <bdi>{a.title}</bdi>
                  </span>
                  <span
                    dir="auto"
                    className={
                      full
                        ? "whitespace-pre-line text-sm"
                        : "line-clamp-2 text-sm text-muted-foreground"
                    }
                  >
                    {a.body}
                  </span>
                  <bdi className="text-xs text-muted-foreground">{meta(a)}</bdi>
                </span>
              </button>
            </li>
          );
        })}
      </ul>
      <Dialog open={open !== null} onOpenChange={(o) => !o && show(null)}>
        <DialogContent>
          {open && (
            <>
              <DialogHeader>
                <DialogTitle dir="auto">{open.title}</DialogTitle>
                <DialogDescription>
                  {open.urgent && `${t("announcements.urgent")} · `}
                  <bdi>{meta(open)}</bdi>
                </DialogDescription>
              </DialogHeader>
              <p dir="auto" className="whitespace-pre-line">
                {open.body}
              </p>
              {open.audience.scope === "group" && open.groupName && (
                <Link
                  to="/groups/$groupId"
                  params={{ groupId: open.audience.groupId }}
                  className="self-start font-medium underline underline-offset-4"
                >
                  {t("announcements.openGroup", { group: open.groupName })}
                </Link>
              )}
              {isStaffNotice(open.audience) && mayChange && <ReadMarks id={open.id} />}
              {mayChange &&
                (confirming ? (
                  <DialogFooter className="flex-wrap items-center">
                    <p className="me-auto text-sm">{t("announcements.deleteWarning")}</p>
                    {remove.isError && <ErrorText>{t("announcements.notDeleted")}</ErrorText>}
                    <Button variant="ghost" onClick={() => setConfirming(false)}>
                      {t("announcements.cancel")}
                    </Button>
                    <Button
                      variant="destructive"
                      disabled={remove.isPending}
                      onClick={() =>
                        remove.mutate(
                          { id: open.id },
                          {
                            onSuccess: () => {
                              toast.add({ title: t("announcements.deleted") });
                              show(null);
                            },
                          },
                        )
                      }
                    >
                      {t("announcements.confirmDelete")}
                    </Button>
                  </DialogFooter>
                ) : (
                  <DialogFooter>
                    <Button variant="ghost" onClick={() => setConfirming(true)}>
                      {t("announcements.delete")}
                    </Button>
                    {saving && (
                      <p id={savingId} className="self-center text-sm text-muted-foreground">
                        {t("announcements.saving")}
                      </p>
                    )}
                    {/* Focusable while off, so it can be found and says why. */}
                    <Button
                      variant="outline"
                      aria-describedby={saving ? savingId : undefined}
                      disabled={saving}
                      focusableWhenDisabled
                      className="aria-disabled:opacity-50"
                      onClick={() => {
                        setEditing(open);
                        show(null);
                      }}
                    >
                      {t("announcements.edit")}
                    </Button>
                  </DialogFooter>
                ))}
            </>
          )}
        </DialogContent>
      </Dialog>
      {editing && (
        <AnnouncementDialog
          key={editing.id}
          open
          onOpenChange={(o) => !o && setEditing(null)}
          editing={editing}
        />
      )}
    </>
  );
}

/** The sender of a staff notice sees who has read it, and reminds only those who haven't. */
function ReadMarks({ id }: { id: string }) {
  const { t } = useTranslation();
  const readers = useAnnouncementReaders(id);
  const remind = useRemindAnnouncement();
  if (readers.isError) return <ErrorText>{t("announcements.readersError")}</ErrorText>;
  if (!readers.data) return null;
  const { read, unread } = readers.data;
  return (
    <div className="flex flex-col gap-2 border-t pt-3 text-sm">
      <p>{t("announcements.readOf", { read: read.length, count: read.length + unread.length })}</p>
      {unread.length > 0 && (
        <>
          <details>
            <summary className="cursor-pointer py-1 font-medium">
              {t("announcements.notReadYet", { count: unread.length })}
            </summary>
            <ul className="flex flex-col gap-1 ps-4 text-muted-foreground">
              {unread.map((p) => (
                <li key={p.id}>
                  <bdi>{personName(p)}</bdi>
                </li>
              ))}
            </ul>
          </details>
          {remind.isError && <ErrorText>{t("announcements.notReminded")}</ErrorText>}
          <Button
            variant="outline"
            size="sm"
            className="self-start"
            disabled={remind.isPending}
            onClick={() =>
              remind.mutate(
                { id },
                { onSuccess: () => toast.add({ title: t("announcements.reminded") }) },
              )
            }
          >
            {remind.isPending ? t("announcements.reminding") : t("announcements.remind")}
          </Button>
        </>
      )}
    </div>
  );
}
