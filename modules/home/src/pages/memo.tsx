import { useSourceTarget } from "@school-os/ui/lib/source-target";
import {
  canAnnounce,
  errorKind,
  hasRole,
  holds,
  isSchoolEvent,
  MemoPlace,
  MemoReaders,
  type MemoAudience,
  type MemoItem,
  type MemoSchedule,
  type MemoWhen,
} from "@school-os/contract";
import { Link } from "@tanstack/react-router";
import { ChevronLeftIcon, ChevronRightIcon, PlusIcon } from "lucide-react";
import { useEffect, useRef, useState, type FormEvent, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { Badge } from "@school-os/ui/components/badge";
import { Button, buttonVariants } from "@school-os/ui/components/button";
import { Checkbox } from "@school-os/ui/components/checkbox";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@school-os/ui/components/dialog";
import { ErrorText } from "@school-os/ui/components/error-text";
import { Input } from "@school-os/ui/components/input";
import { ListSkeleton } from "@school-os/ui/components/list-skeleton";
import { Page, PageHeader, PageSection } from "@school-os/ui/components/page";
import { PrintButton, PrintDocument, PrintPlaceholder } from "@school-os/ui/components/print";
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
import { Textarea } from "@school-os/ui/components/textarea";
import { toast } from "@school-os/ui/components/toast";
import {
  addDays,
  dayParts,
  gradeName,
  longDate,
  personName,
  shortDate,
  time,
} from "@school-os/ui/lib/format";
import { cn } from "@school-os/ui/lib/utils";

import {
  useAddMemoItem,
  useEditMemoItem,
  useEvents,
  useMe,
  usePrintSettings,
  useRefreshForPrint,
  useMemoPreview,
  useMemoSendPlan,
  useMemoWeek,
  usePublishMemo,
  unsureSave,
  useRemoveMemoItem,
  useReviewMemoItem,
  useUndoMemoItem,
  useStaffGroups,
} from "../hooks.ts";
import { chosenGroup, groupValue, useGroupChoices } from "../widgets/group-choices.ts";

type Week = {
  weekOf: string;
  thisWeek: string;
  mayReview: boolean;
  mayContribute: boolean;
  gradeLevels: number[];
  schedule?: MemoSchedule | undefined;
};

/** A sent part this reader had and no longer has: no text, and a heading only if one was chosen. */
type TakenOut = { id: string; heading?: string | undefined; on?: string | undefined };

/**
 * The weekly memo (issue 481). Readers get the published items meant for them, laid out the same
 * every week and printable. Contributors add items and follow them through review; a reviewer
 * approves, changes, sends back or moves each one; the memo then goes out at the school's time, or
 * when a reviewer sends it (issue 858).
 */
export function MemoPage({ initialWeek }: { initialWeek?: string | undefined }) {
  const { t } = useTranslation();
  const me = useMe();
  const print = usePrintSettings();
  const refreshForPrint = useRefreshForPrint();
  const [weekOf, setWeekOf] = useState(initialWeek);
  const week = useMemoWeek(weekOf);
  const [editing, setEditing] = useState<MemoItem | "new" | null>(null);
  // What was typed in a pop-up closed by a stray click or Escape, by what it was for.
  const [drafts] = useState(() => new Map<string, Editing>());

  if (week.isPending)
    return (
      <Page width="narrow">
        <ListSkeleton />
        <PrintPlaceholder />
      </Page>
    );
  // An open pop-up stays through a failed refresh: closing the page under it loses what was typed.
  if (!week.data || (week.isError && !editing))
    return (
      <Page width="narrow">
        <QueryError kind={errorKind(week.error)} onRetry={week.refetch} />
        <PrintPlaceholder />
      </Page>
    );
  const data = week.data;
  // An author also gets their parts that missed this week; those aren't part of this memo.
  const items = data.items.filter((i) => !i.removed);
  const published = items.filter((i) => i.status === "published" && i.weekOf === data.weekOf);
  const mine = items.filter((i) => i.authorId === me.person.id && i.status !== "published");
  // What waits for someone to act, whatever its week: it comes first. A checker on a past week's own
  // page finds its unsent items in the queue instead, where they can still be checked and sent.
  const stuck = (i: MemoItem) =>
    needsChange(i) || (passed(i, data.thisWeek) && !(data.mayReview && i.weekOf === data.weekOf));
  const needing = items.filter(stuck);
  // A checker's own for this week are in the queue already.
  const others = mine.filter((i) => !stuck(i) && !(data.mayReview && i.weekOf === data.weekOf));
  // Gone from this week by an action that can still be undone, and not listed above.
  const gone = data.items.filter((i) =>
    i.removed ? i.undo : i.undoFrom === data.weekOf && !needing.includes(i) && !others.includes(i),
  );
  // Your own that a checker took out: you can't put it back, but you hear of it.
  const taken = data.items.filter((i) => i.removed && !i.undo && i.authorId === me.person.id);
  const goneHint = [
    gone.some((i) => !isTakenOut(i)) && t("memo.goneHint"),
    gone.some(isTakenOut) && t("memo.goneHintSent"),
  ]
    .filter(Boolean)
    .join(" ");
  const edit = (item: MemoItem) => setEditing(item);
  const forWriters = data.mayReview || data.mayContribute;
  const title = t("memo.title", { date: longDate(data.weekOf) });

  return (
    <Page width="narrow">
      <PageHeader
        title={title}
        description={data.mayReview ? t("memo.forReviewer") : t("memo.forYou")}
        actions={
          <>
            <Button variant="outline" size="sm" onClick={() => setWeekOf(addDays(data.weekOf, -7))}>
              <ChevronLeftIcon data-icon="inline-start" className="rtl:rotate-180" aria-hidden />
              {t("memo.previousWeek")}
            </Button>
            <Button variant="outline" size="sm" onClick={() => setWeekOf(addDays(data.weekOf, 7))}>
              {t("memo.nextWeek")}
              <ChevronRightIcon data-icon="inline-end" className="rtl:rotate-180" aria-hidden />
            </Button>
            {/* Keyed by week: changing weeks cancels a print still waiting on its refresh. */}
            <PrintButton
              key={data.weekOf}
              disabled={print === "loading"}
              refresh={refreshForPrint}
            />
            {data.mayContribute && (
              <Button size="sm" onClick={() => setEditing("new")}>
                <PlusIcon data-icon="inline-start" aria-hidden />
                {t("memo.add")}
              </Button>
            )}
          </>
        }
      />

      {needing.length > 0 && (
        <PageSection title={t("memo.needsChange")}>
          <ItemList items={needing} week={data} onEdit={edit} />
        </PageSection>
      )}

      {data.schedule && <Schedule week={data} schedule={data.schedule} />}

      {data.mayReview && <ReviewQueue week={data} onEdit={edit} />}
      {(others.length > 0 || taken.length > 0) && (
        <PageSection title={t("memo.yourItems")}>
          {others.length > 0 && <ItemList items={others} week={data} onEdit={edit} />}
          {taken.length > 0 && <GoneList items={taken} />}
        </PageSection>
      )}
      {gone.length > 0 && (
        <PageSection title={t("memo.gone")} description={goneHint}>
          <GoneList items={gone} />
        </PageSection>
      )}

      <PublishedMemo
        items={published}
        onEdit={data.mayReview ? edit : undefined}
        titled={data.mayReview || mine.length > 0}
        forWriters={forWriters}
        today={data.today}
        takenOut={data.takenOut}
      />

      {/* On paper: what a reader gets, this week's published items, without the review tools. A
          writer's copy gets handed on, so it leaves out parts for private groups (docs/privacy.md). */}
      <PrintDocument schoolName={me.school.name} title={title} settings={print}>
        <PublishedMemo
          items={forWriters ? published.filter((i) => !i.privateGroup) : published}
          onEdit={undefined}
          titled={false}
          printed
          forWriters={forWriters}
        />
      </PrintDocument>

      {editing && (
        <ItemDialog
          week={data}
          editing={editing === "new" ? undefined : editing}
          draft={drafts.get(draftKey(editing))}
          onClose={(draft) => {
            if (draft) drafts.set(draftKey(editing), draft);
            else drafts.delete(draftKey(editing));
            setEditing(null);
          }}
        />
      )}
    </Page>
  );
}

/** Taken out after it went out. */
const isTakenOut = (item: MemoItem) => Boolean(item.removed) && item.status === "published";

/** Waiting for no one: the school checks no items, so it goes out as written, unless it is held. */
const goesUnchecked = (item: MemoItem, checked: boolean) =>
  !checked && item.status === "submitted" && !item.held && !item.mustCheck;

/** Sent back, or held for its date or event: it goes nowhere until someone changes it. */
const needsChange = (item: MemoItem) =>
  item.status !== "published" && (item.status === "returned" || Boolean(item.held));

/** Unsent in a week already past; only this week's page is given such an item. */
const passed = (item: MemoItem, weekOf: string) =>
  item.status !== "published" && item.weekOf < weekOf;

/**
 * Where focus goes when an item's buttons take it out of its list: the item after or before it, or
 * a heading from its section on, never back to the top. Call before the list changes.
 */
function keepFocus(button: Element) {
  const item = button.closest("li");
  const own = item?.closest("section")?.querySelector("h2");
  const headings = [...document.querySelectorAll("main h2")];
  const targets = [
    item?.nextElementSibling,
    item?.previousElementSibling,
    ...(own ? headings.slice(headings.indexOf(own)) : []),
    document.querySelector("main h1"),
  ];
  return () =>
    // After the list has re-rendered.
    requestAnimationFrame(() => {
      const next = targets.find((e) => e instanceof HTMLElement && e.isConnected);
      if (!(next instanceof HTMLElement)) return;
      next.tabIndex = -1;
      next.focus();
    });
}

/** What waits for the reviewer, in the order they work through it. */
function ReviewQueue({ week, onEdit }: { week: Week & { items: MemoItem[] }; onEdit: Edit }) {
  const { t } = useTranslation();
  const here = week.items.filter((i) => !i.removed && i.weekOf === week.weekOf && !needsChange(i));
  // Where the school checks nothing, what waits goes out with the rest.
  const checked = week.schedule?.checked !== false;
  const waiting = here.filter((i) => i.status === "submitted" && !goesUnchecked(i, checked));
  const approved = here.filter((i) => i.status === "approved" || goesUnchecked(i, checked));
  return (
    <>
      {(checked || waiting.length > 0) && (
        <PageSection title={t("memo.waiting")}>
          {waiting.length === 0 ? (
            <p className="text-sm text-muted-foreground">{t("memo.nothingWaiting")}</p>
          ) : (
            <ItemList items={waiting} week={week} onEdit={onEdit} />
          )}
        </PageSection>
      )}
      {approved.length > 0 && (
        <PageSection title={t("memo.ready")} description={t("memo.readyHint")}>
          <ItemList items={approved} week={week} onEdit={onEdit} />
        </PageSection>
      )}
    </>
  );
}

/**
 * Where this week's memo stands: when it goes out and the last time to add to it, or what happened.
 * A reviewer previews it and may send it now.
 */
function Schedule({
  week,
  schedule,
}: {
  week: Week & { items: MemoItem[] };
  schedule: MemoSchedule;
}) {
  const { t } = useTranslation();
  const [open, setOpen] = useState<"preview" | "send" | null>(null);
  const at = (iso: string) => t("memo.dayAt", { day: longDate(iso), time: time(iso) });
  const { state, sendsAt, addBy, noSchool } = schedule;
  const ready = week.items.some(
    (i) =>
      !i.removed &&
      i.weekOf === week.weekOf &&
      !needsChange(i) &&
      (i.status === "approved" || goesUnchecked(i, schedule.checked)),
  );
  const headline =
    state === "sent"
      ? t("memo.schedule.sent", { at: schedule.at ? at(schedule.at) : "" })
      : state !== "waiting"
        ? t(`memo.schedule.${state}`)
        : !sendsAt
          ? t("memo.schedule.byHand")
          : noSchool
            ? t("memo.schedule.noSchool")
            : t("memo.schedule.goesOut", { at: at(sendsAt) });
  return (
    <div className="flex flex-col gap-2 rounded-xl border bg-card p-4">
      <p className="font-medium">{headline}</p>
      {state === "waiting" && sendsAt && addBy && !noSchool && (
        <p className="text-sm text-muted-foreground">
          {t("memo.schedule.addBy", { at: at(addBy) })}
        </p>
      )}
      {week.mayReview && (
        <div className="flex flex-wrap gap-2">
          <Button size="sm" variant="outline" onClick={() => setOpen("preview")}>
            {t("memo.preview.open")}
          </Button>
          {ready && state !== "sent" && (
            <Button size="sm" variant="outline" onClick={() => setOpen("send")}>
              {t("memo.send.now")}
            </Button>
          )}
        </div>
      )}
      {open === "preview" && <PreviewDialog week={week} onClose={() => setOpen(null)} />}
      {open === "send" && (
        // A week without school is never sent by itself, so there is no day to wait for.
        <SendDialog
          week={week}
          sendsAt={noSchool ? undefined : sendsAt}
          onClose={() => setOpen(null)}
        />
      )}
    </div>
  );
}

/** "Send it now" asks first, and says who gets it. */
function SendDialog({
  week,
  sendsAt,
  onClose,
}: {
  week: Week;
  sendsAt: string | undefined;
  onClose: () => void;
}) {
  const { t, i18n } = useTranslation();
  const plan = useMemoSendPlan(week.weekOf);
  const send = usePublishMemo();
  // Only the groups with somebody in them.
  const groups = plan.isSuccess
    ? (["parents", "students", "staff"] as const)
        .filter((group) => plan.data[group] > 0)
        .map((group) => t(`memo.send.${group}`, { count: plan.data[group] }))
    : [];
  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>{t("memo.send.title")}</DialogTitle>
          <DialogDescription>{t("memo.send.own")}</DialogDescription>
        </DialogHeader>
        {plan.isPending ? (
          <ListSkeleton />
        ) : plan.isError ? (
          <QueryError kind={errorKind(plan.error)} onRetry={plan.refetch} />
        ) : (
          <div className="flex flex-col gap-2 text-sm">
            <p>
              {t(groups.length ? "memo.send.to" : "memo.send.toNobody", {
                parts: t("memo.send.parts", { count: plan.data.parts }),
                people: new Intl.ListFormat(i18n.language).format(groups),
              })}
            </p>
            {plan.data.unchecked > 0 && (
              <p>{t("memo.send.unchecked", { count: plan.data.unchecked })}</p>
            )}
          </div>
        )}
        <DialogFooter className="flex-wrap items-center">
          {send.isError && <ErrorText className="me-auto">{t("memo.send.failed")}</ErrorText>}
          <Button variant="ghost" type="button" onClick={onClose}>
            {sendsAt ? t("memo.send.wait", { day: longDate(sendsAt) }) : t("memo.cancel")}
          </Button>
          <Button
            disabled={!plan.isSuccess || send.isPending}
            onClick={() =>
              send.mutate(
                { weekOf: week.weekOf },
                {
                  // Somebody else may have just sent it, moved it or sent it back.
                  onSuccess: ({ published }) => {
                    toast.add(
                      published
                        ? { title: t("memo.send.done"), type: "success" }
                        : { title: t("memo.send.nothing") },
                    );
                    onClose();
                  },
                },
              )
            }
          >
            {t("memo.send.now")}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

/** What people will get: the checked parts as one kind of reader would get them. */
function PreviewDialog({ week, onClose }: { week: Week; onClose: () => void }) {
  const { t } = useTranslation();
  const readers = [
    ...(["parent", "student"] as const).flatMap((reader) =>
      week.gradeLevels.map((gradeLevel) => ({
        value: `${reader}-${gradeLevel}`,
        label: t(`memo.preview.${reader}`, { grade: gradeName(gradeLevel) }),
        input: { reader, gradeLevel },
      })),
    ),
    { value: "staff", label: t("memo.preview.staff"), input: { reader: "staff" as const } },
  ];
  const [choice, setChoice] = useState(readers[0]?.value ?? "staff");
  const input = readers.find((r) => r.value === choice)?.input ?? { reader: "staff" as const };
  const preview = useMemoPreview({ weekOf: week.weekOf, ...input });
  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>{t("memo.preview.open")}</DialogTitle>
          <DialogDescription>{t("memo.preview.hint")}</DialogDescription>
        </DialogHeader>
        <ChoiceField
          id="memo-preview-as"
          label={t("memo.preview.as")}
          options={readers}
          value={choice}
          onChange={setChoice}
        />
        {preview.isPending ? (
          <ListSkeleton />
        ) : preview.isError ? (
          <QueryError kind={errorKind(preview.error)} onRetry={preview.refetch} />
        ) : (
          <PublishedMemo
            // A preview's buttons show as words: pressing one would leave the preview.
            items={preview.data.items.map((i) =>
              i.button ? { ...i, button: { ...i.button, usable: false } } : i,
            )}
            takenOut={preview.data.takenOut}
            onEdit={undefined}
            titled={false}
          />
        )}
      </DialogContent>
    </Dialog>
  );
}

type Edit = (item: MemoItem) => void;

/** Items not yet out, with their state, the reviewer's note, and what may be done next. */
function ItemList({ items, week, onEdit }: { items: MemoItem[]; week: Week; onEdit: Edit }) {
  const { t } = useTranslation();
  const me = useMe();
  const review = useReviewMemoItem();
  const save = useEditMemoItem();
  const remove = useRemoveMemoItem();
  const undo = useUndo();
  const audience = useAudienceLabel();
  const when = useWhenLabel();
  const place = usePlaceLabel();
  const target = useSourceTarget();
  const [returning, setReturning] = useState<MemoItem | null>(null);
  const landed = useLandedLabel();
  // Awaited rather than passed to `mutate`: the list may be gone by the time it saves.
  const decide = (item: MemoItem, kind: "approve" | "nextWeek", button: Element) => {
    const focus = keepFocus(button);
    void review.mutateAsync({ id: item.id, decision: { kind } }).then(
      (saved) => {
        toast.add({
          title:
            kind === "nextWeek"
              ? saved.held
                ? landed(saved)
                : t("memo.nextWeekDone", { date: longDate(saved.weekOf) })
              : saved.weekOf !== item.weekOf
                ? landed(saved)
                : t("memo.approveDone"),
        });
        focus();
      },
      () => undefined, // `review.isError` says so.
    );
  };
  /** Lets a held item go by taking away what holds it, and says where it went. */
  const removeDate = (item: MemoItem, pressed: Element) => {
    const { id, heading, body, audience: to, button, version } = item;
    const focus = keepFocus(pressed);
    const input = {
      id,
      version,
      heading,
      body,
      audience: to,
      ...(button && { button: button.place }),
    };
    void save.mutateAsync(input).then(
      (saved) => {
        toast.add({
          title:
            saved.weekOf === week.weekOf
              ? t("memo.saved")
              : t("memo.changedLater", { date: longDate(saved.weekOf) }),
        });
        focus();
      },
      () => undefined, // `save.isError` says so.
    );
  };
  const takeOut = (item: MemoItem, button: Element) => {
    const focus = keepFocus(button);
    void remove.mutateAsync({ id: item.id }).then(
      () => {
        toast.add({ title: t("memo.removeDone") });
        focus();
      },
      () => undefined, // `remove.isError` says so.
    );
  };
  const badge = {
    submitted: "secondary",
    returned: "warning",
    approved: "done",
    published: "secondary",
  } as const;
  const unchecked = (item: MemoItem) => goesUnchecked(item, week.schedule?.checked !== false);
  return (
    <>
      {(review.isError || save.isError || remove.isError) && (
        <ErrorText>{t("memo.failed")}</ErrorText>
      )}
      {undo.isError && <ErrorText>{t("memo.undoFailed")}</ErrorText>}
      <ul className="flex flex-col gap-3">
        {items.map((item) => (
          <li
            key={item.id}
            {...target("memo-" + item.id)}
            className="flex flex-col gap-2 rounded-xl border bg-card p-3 wrap-anywhere"
          >
            <div className="flex flex-wrap items-center justify-between gap-2">
              <bdi className="font-medium">{item.heading}</bdi>
              {item.held && item.status !== "returned" ? (
                <Badge variant="warning">{t(`memo.status.${item.held}`)}</Badge>
              ) : passed(item, week.thisWeek) && !needsChange(item) ? (
                <Badge variant="secondary">{t("memo.status.notSent")}</Badge>
              ) : unchecked(item) ? (
                <Badge variant="done">{t("memo.status.unchecked")}</Badge>
              ) : (
                <Badge variant={badge[item.status]}>{t(`memo.status.${item.status}`)}</Badge>
              )}
            </div>
            <p dir="auto" className="line-clamp-3 text-sm whitespace-pre-line">
              {item.body}
            </p>
            <p className="text-xs text-muted-foreground">
              {[
                when(item.when),
                audience(item.audience, item.groupName),
                item.button &&
                  t("memo.buttonIs", {
                    label: place(item.button.place, parentsBook(item.audience)),
                  }),
                week.mayReview && t("memo.from", { name: personName(item.author) }),
              ]
                .filter(Boolean)
                .join(" · ")}
            </p>
            {item.held && (
              <p className="text-sm">
                {t(
                  `memo.held.${item.held !== "past" ? item.held : item.when?.kind === "event" ? "event" : "day"}`,
                )}
              </p>
            )}
            {item.weekOf > week.weekOf && !item.movedFrom && (
              <p className="text-sm">{t("memo.inWeek", { date: longDate(item.weekOf) })}</p>
            )}
            {passed(item, week.thisWeek) && !needsChange(item) && (
              <p className="text-sm">{t("memo.weekPassed", { date: longDate(item.weekOf) })}</p>
            )}
            {item.movedFrom && (
              <p className="text-sm">
                {t("memo.moved", {
                  from: longDate(item.movedFrom),
                  to: longDate(item.weekOf),
                })}
              </p>
            )}
            {!week.mayReview &&
              !week.mayContribute &&
              item.authorId === me.person.id &&
              (needsChange(item) ? (
                <p className="text-sm">{t("memo.cannotChange")}</p>
              ) : (
                item.status === "submitted" && <p className="text-sm">{t("memo.waitsForCheck")}</p>
              ))}
            {item.note && (
              <p className="text-sm">
                <span className="font-medium">{t("memo.noteLabel")}</span> <bdi>{item.note}</bdi>
              </p>
            )}
            <div className="flex flex-wrap gap-2">
              {week.mayReview && item.status !== "approved" && !item.held && !unchecked(item) && (
                <Button
                  size="sm"
                  disabled={review.isPending}
                  onClick={(e) => decide(item, "approve", e.currentTarget)}
                >
                  {t("memo.approve")}
                </Button>
              )}
              {(week.mayReview ||
                (week.mayContribute &&
                  (item.status !== "approved" ||
                    item.held ||
                    week.schedule?.checked === false))) && (
                <Button size="sm" variant="outline" onClick={() => onEdit(item)}>
                  {t("memo.edit")}
                </Button>
              )}
              {item.held && item.held !== "groupGone" && (week.mayReview || week.mayContribute) && (
                <Button
                  size="sm"
                  variant="outline"
                  disabled={save.isPending}
                  onClick={(e) => removeDate(item, e.currentTarget)}
                >
                  {t(item.when?.kind === "event" ? "memo.removeEvent" : "memo.removeDate")}
                </Button>
              )}
              {item.undo && (
                <Button
                  size="sm"
                  variant="outline"
                  disabled={undo.isPending}
                  onClick={(e) => undo.run(item, e.currentTarget)}
                >
                  {t("memo.undo")}
                </Button>
              )}
              {week.mayReview && item.status !== "returned" && (
                <Button size="sm" variant="outline" onClick={() => setReturning(item)}>
                  {t("memo.sendBack")}
                </Button>
              )}
              {week.mayReview && !needsChange(item) && (
                <Button
                  size="sm"
                  variant="ghost"
                  disabled={review.isPending}
                  onClick={(e) => decide(item, "nextWeek", e.currentTarget)}
                >
                  {t("memo.moveNext")}
                </Button>
              )}
              {(week.mayReview || item.authorId === me.person.id) && (
                <Button
                  size="sm"
                  variant="ghost"
                  disabled={remove.isPending}
                  onClick={(e) => takeOut(item, e.currentTarget)}
                >
                  {t("memo.remove")}
                </Button>
              )}
            </div>
          </li>
        ))}
      </ul>
      {returning && <SendBackDialog item={returning} onClose={() => setReturning(null)} />}
    </>
  );
}

/** Takes back the last checking action or removal, and says so. */
function useUndo() {
  const { t } = useTranslation();
  const undo = useUndoMemoItem();
  const run = (item: MemoItem, button: Element) => {
    const focus = keepFocus(button);
    void undo.mutateAsync({ id: item.id, token: item.undo ?? "" }).then(
      () => {
        toast.add({ title: t(isTakenOut(item) ? "memo.putBackDone" : "memo.undone") });
        focus();
      },
      () => undefined, // `undo.isError` says so.
    );
  };
  return { run, isPending: undo.isPending, isError: undo.isError };
}

/** Removed, or moved to a later week: a line each, to take it back. */
function GoneList({ items }: { items: MemoItem[] }) {
  const { t } = useTranslation();
  const undo = useUndo();
  return (
    <>
      {undo.isError && <ErrorText>{t("memo.undoFailed")}</ErrorText>}
      <ul className="flex flex-col divide-y rounded-xl border bg-card">
        {items.map((item) => (
          <li key={item.id} className="flex flex-wrap items-center gap-3 p-3 wrap-anywhere">
            <span className="flex min-w-0 flex-1 basis-32 flex-col">
              <bdi className="font-medium">{item.heading}</bdi>
              <span className="text-sm text-muted-foreground">
                {item.removed
                  ? t(isTakenOut(item) ? "memo.status.takenOut" : "memo.status.removed")
                  : t("memo.inWeek", { date: longDate(item.weekOf) })}
              </span>
            </span>
            {item.undo && (
              <Button
                size="sm"
                variant="outline"
                disabled={undo.isPending}
                onClick={(e) => undo.run(item, e.currentTarget)}
              >
                {t(isTakenOut(item) ? "memo.putBack" : "memo.undo")}
                <span className="sr-only">
                  : <bdi>{item.heading}</bdi>
                </span>
              </Button>
            )}
          </li>
        ))}
      </ul>
    </>
  );
}

/** The day a part is about: its own, or its linked event's. */
const startOf = (when: MemoItem["when"]) =>
  when?.kind === "day" ? when.day : when?.event?.startsAt;

/** "Wednesday, December 16 · 5:30 PM – 7:00 PM", read from the linked event when there is one. */
function useWhenLabel() {
  const { t } = useTranslation();
  return (when: MemoItem["when"]) => {
    if (when?.kind === "day") return longDate(when.day);
    if (!when) return undefined;
    // Only the writer and reviewers get a link whose event they can't see or that is gone.
    if (!when.event) return t("memo.eventGone");
    const { day, more } = eventLabel(when.event);
    return [day, more].filter(Boolean).join(" · ");
  };
}

/**
 * A linked event in two pieces: the one day it is on, which the date tile already shows, and what
 * the tile can't (its times, or the days a longer one covers).
 */
function eventLabel({
  startsAt,
  endsAt,
  allDay,
}: {
  startsAt: string;
  endsAt: string;
  allDay: boolean;
}) {
  const oneDay = startsAt.slice(0, 10) === endsAt.slice(0, 10);
  const times = allDay
    ? undefined
    : startsAt === endsAt
      ? time(startsAt)
      : `${time(startsAt)} – ${time(endsAt)}`;
  return oneDay
    ? { day: longDate(startsAt), more: times }
    : {
        day: undefined,
        more: [`${longDate(startsAt)} – ${longDate(endsAt)}`, times].filter(Boolean).join(" · "),
      };
}

/** Where a part that changed week is now, and that it won't go from there if it is held. */
function useLandedLabel() {
  const { t } = useTranslation();
  return (saved: MemoItem) =>
    t(saved.held ? "memo.heldLater" : "memo.addedLater", { date: longDate(saved.weekOf) });
}

/** A button's words. Parents pick conference times; everyone else opens the page. */
function usePlaceLabel() {
  const { t } = useTranslation();
  return (place: MemoPlace, books: boolean) =>
    place === "conferences" && !books
      ? t("memo.buttons.conferencesStaff")
      : t(`memo.buttons.${place}`);
}

/** Whether a part's readers are families, so its conference button books a time. */
const parentsBook = (audience: MemoAudience) =>
  audience.scope === "school" ||
  audience.scope === "grade" ||
  (audience.scope === "group" && audience.to === "families");

/** The calendar opens a linked event only when told its day too, the school's own day. */
function calendarSearch(when: MemoItem["when"]) {
  if (when?.kind === "day") return { date: when.day };
  return when
    ? { event: when.eventId, ...(when.event && { date: when.event.startsAt.slice(0, 10) }) }
    : {};
}

/**
 * The memo as readers get it, on screen and on paper: one letter, the dates soonest first and then
 * what else is good to know.
 */
function PublishedMemo({
  items,
  onEdit,
  titled,
  printed = false,
  forWriters = false,
  today,
  takenOut = [],
}: {
  items: MemoItem[];
  onEdit: Edit | undefined;
  titled: boolean;
  printed?: boolean;
  /** People who write or check parts see who every part is for, on screen and on paper. */
  forWriters?: boolean;
  /** The school's date, to say "today"; paper and previews name the day instead. */
  today?: string;
  takenOut?: TakenOut[];
}) {
  const { t } = useTranslation();
  const audience = useAudienceLabel();
  const place = usePlaceLabel();
  const me = useMe();
  const isParent = hasRole(me.person, "parent");
  const target = useSourceTarget();
  const Heading = titled ? "h3" : "h2";
  const ItemHeading = titled ? "h4" : "h3";
  const dated = items
    .filter((i) => startOf(i.when))
    .sort((a, b) => (startOf(a.when) ?? "").localeCompare(startOf(b.when) ?? ""));
  const parts = [
    { title: t("memo.dates"), items: dated },
    { title: t("memo.goodToKnow"), items: items.filter((i) => !startOf(i.when)) },
  ].filter((p) => p.items.length > 0);

  const body =
    items.length === 0 && takenOut.length === 0 ? (
      <p className="text-sm text-muted-foreground">
        {/* A writer's copy may have lost items, so it can't say there is nothing. */}
        {printed && forWriters
          ? t("memo.printLeavesOut")
          : titled
            ? t("memo.none")
            : t("memo.nothingForYou")}
      </p>
    ) : (
      <div className="flex flex-col gap-6">
        {/* Every writer's printout says it, whether or not they may know there was such an item. */}
        {forWriters && (printed || items.some((i) => i.privateGroup)) && (
          <p className="text-sm text-muted-foreground">{t("memo.printLeavesOut")}</p>
        )}
        {parts.map((part) => (
          <section key={part.title} className="flex flex-col gap-2">
            {/* Under "Published", a step quieter so the two levels read apart. */}
            <Heading
              className={
                titled
                  ? "text-sm font-semibold text-muted-foreground"
                  : "font-heading text-lg font-bold"
              }
            >
              {part.title}
            </Heading>
            <ul className="flex flex-col divide-y rounded-xl border bg-card print:border-0">
              {part.items.map((i) => {
                const start = startOf(i.when);
                const day = start ? dayParts(start) : undefined;
                const event =
                  i.when?.kind === "event" && i.when.event ? eventLabel(i.when.event) : undefined;
                const full = i.when?.kind === "day" ? longDate(i.when.day) : event?.day;
                // Paper never carries the writer's "linked event" line.
                const gone = !printed && i.when?.kind === "event" && !i.when.event;
                // Readers are told only what tells parts apart: one grade's, or one group's name.
                const who = forWriters
                  ? audience(i.audience, i.groupName)
                  : i.audience.scope === "grade"
                    ? gradeName(i.audience.gradeLevel)
                    : i.audience.scope === "staffGroup" || i.audience.scope === "group"
                      ? i.groupName
                      : undefined;
                return (
                  <li key={i.id} className="break-inside-avoid wrap-anywhere">
                    <article
                      {...target("memo-" + i.id)}
                      className="flex flex-wrap gap-3 p-4 print:px-0 print:py-2"
                    >
                      {day && (
                        <div aria-hidden className="w-11 shrink-0 text-center text-xs">
                          <span className="block text-muted-foreground">{day.month}</span>
                          <span className="block text-xl font-bold">{day.day}</span>
                          <span className="text-muted-foreground">{day.weekday}</span>
                        </div>
                      )}
                      {/* The basis puts the words under the date where large text leaves no room beside it. */}
                      <div className="flex min-w-0 flex-1 basis-40 flex-col items-start gap-1.5">
                        <div className="flex w-full flex-wrap items-start justify-between gap-2">
                          <ItemHeading dir="auto" className="min-w-0 flex-1 basis-24 font-medium">
                            {i.heading}
                          </ItemHeading>
                          {onEdit && (
                            <Button
                              size="sm"
                              variant="outline"
                              className="shrink-0"
                              onClick={() => onEdit(i)}
                            >
                              {t("memo.edit")}
                            </Button>
                          )}
                        </div>
                        {who && <p className="text-xs font-medium text-muted-foreground">{who}</p>}
                        {/* The tile is hidden from screen readers, which get the whole date here. */}
                        {(full || event?.more) && (
                          <p className={event?.more ? "text-sm text-muted-foreground" : "sr-only"}>
                            {full && <span className="sr-only">{full} </span>}
                            {event?.more}
                          </p>
                        )}
                        {gone && (
                          <p className="text-sm text-muted-foreground">{t("memo.eventGone")}</p>
                        )}
                        <p dir="auto" className="max-w-prose text-sm whitespace-pre-line">
                          {i.body}
                        </p>
                        {!printed && i.button?.usable && (
                          <Link
                            to={`/${i.button.place}`}
                            {...(i.button.place === "calendar" && {
                              search: calendarSearch(i.when),
                            })}
                            className={cn(buttonVariants({ variant: "outline", size: "sm" }))}
                          >
                            {place(i.button.place, isParent)}
                          </Link>
                        )}
                        {/* Only the writer and reviewers get a button they can't use. */}
                        {!printed && i.button && !i.button.usable && (
                          <p className="text-sm text-muted-foreground">
                            {t("memo.buttonIs", {
                              label: place(i.button.place, parentsBook(i.audience)),
                            })}
                          </p>
                        )}
                        {i.notOn && (
                          <p className="text-sm">{t("memo.notOn", { date: longDate(i.notOn) })}</p>
                        )}
                        {i.editedAt && (
                          <p className="text-xs text-muted-foreground">
                            {i.editedAt.slice(0, 10) === today
                              ? t("memo.changedToday")
                              : t("memo.changedOn", { date: longDate(i.editedAt) })}
                          </p>
                        )}
                      </div>
                    </article>
                  </li>
                );
              })}
            </ul>
          </section>
        ))}
        {takenOut.length > 0 && (
          <ul className="flex flex-col divide-y rounded-xl border bg-card text-sm wrap-anywhere">
            {takenOut.map(({ id, heading, on }) => {
              // Split around the heading so its own direction doesn't reorder the sentence.
              const [before, after] = t("memo.takenOutNamed", { heading: "\u0000" }).split(
                "\u0000",
              );
              return (
                <li key={id} className="p-4">
                  {heading ? (
                    <>
                      {before}
                      <bdi>{heading}</bdi>
                      {after}
                    </>
                  ) : (
                    t("memo.takenOutItem")
                  )}
                  {on && ` ${t("memo.wasOn", { date: longDate(on) })}`}
                </li>
              );
            })}
          </ul>
        )}
      </div>
    );
  return titled ? <PageSection title={t("memo.publishedTitle")}>{body}</PageSection> : body;
}

function useAudienceLabel() {
  const { t } = useTranslation();
  return (a: MemoAudience, groupName?: string) =>
    a.scope === "school"
      ? t(`memo.schoolReaders.${a.to}`)
      : a.scope === "grade"
        ? t(`memo.gradeReaders.${a.to}`, { grade: gradeName(a.gradeLevel) })
        : a.scope === "staff"
          ? t("memo.allStaff")
          : a.scope === "group"
            ? t(a.to === "staff" ? "announcements.groupStaff" : "announcements.groupFamilies", {
                group: groupName ?? t("memo.aGroup"),
              })
            : (groupName ?? t("memo.staff"));
}

const audienceOf = (choice: string, to: MemoReaders): MemoAudience =>
  chosenGroup(choice) ??
  (choice === "staff"
    ? { scope: "staff" }
    : choice.startsWith("group-")
      ? { scope: "staffGroup", groupId: choice.slice("group-".length) }
      : choice.startsWith("grade-")
        ? { scope: "grade", gradeLevel: Number(choice.slice("grade-".length)), to }
        : { scope: "school", to });

const choiceOf = (a: MemoAudience) =>
  a.scope === "grade"
    ? `grade-${a.gradeLevel}`
    : a.scope === "staffGroup"
      ? `group-${a.groupId}`
      : a.scope === "group"
        ? groupValue(a.to, a.groupId)
        : a.scope;

type Errors = {
  heading?: string | undefined;
  body?: string | undefined;
  day?: string | undefined;
  event?: string | undefined;
};

/** What the pop-up's fields hold. */
type Draft = {
  heading: string;
  body: string;
  choice: string;
  to: MemoReaders;
  dateKind: "none" | MemoWhen["kind"];
  day: string;
  eventId: string;
  place: MemoPlace | "none";
};

/** The fields that change together, as the server compares them. */
const PARTS = [
  ["heading"],
  ["body"],
  ["choice", "to"],
  ["dateKind", "day", "eventId"],
  ["place"],
] as const;
type Part = (typeof PARTS)[number];

/** What saving a group would send: what a hidden field still holds is not a change. */
const savedAs = (d: Draft, part: Part) => {
  if (part[0] === "choice") return JSON.stringify(audienceOf(d.choice, d.to));
  if (part[0] !== "dateKind") return d[part[0]];
  const chosen = d.dateKind === "day" ? d.day : d.dateKind === "event" ? d.eventId : "";
  return JSON.stringify([d.dateKind, chosen]);
};
const differ = (a: Draft, b: Draft, part: Part) => savedAs(a, part) !== savedAs(b, part);

/**
 * What a pop-up holds: what was typed (`form`) over the item as last seen (`base`). Kept as it is
 * when the pop-up closes without saving.
 */
type Editing = {
  base: Draft;
  form: Draft;
  version: string | undefined;
  /** The item's status when the person started. */
  startedAs: MemoItem["status"] | undefined;
  /** Someone else changed it since the person started. */
  changed: boolean;
  /** What both changed. */
  clashes: Part[];
};

const startEditing = (item: MemoItem | undefined): Editing => ({
  base: draftOf(item),
  form: draftOf(item),
  version: item?.version,
  startedAs: item?.status,
  changed: false,
  clashes: [],
});

/** The item as it is now, with only what this person changed on top of it. */
function rebase(was: Editing, item: MemoItem): Editing {
  const base = draftOf(item);
  const form = { ...base };
  for (const part of PARTS)
    if (differ(was.form, was.base, part))
      for (const key of part) Object.assign(form, { [key]: was.form[key] });
  return {
    ...was,
    base,
    form,
    version: item.version,
    changed: was.changed || PARTS.some((part) => differ(base, was.base, part)),
    clashes: PARTS.filter(
      (part) =>
        differ(form, base, part) &&
        (was.clashes.includes(part) ||
          (differ(was.form, was.base, part) && differ(base, was.base, part))),
    ),
  };
}

const draftKey = (editing: MemoItem | "new") => (editing === "new" ? editing : editing.id);

const draftOf = (item: MemoItem | undefined): Draft => ({
  heading: item?.heading ?? "",
  body: item?.body ?? "",
  choice: item ? choiceOf(item.audience) : "school",
  to:
    item?.audience.scope === "school" || item?.audience.scope === "grade"
      ? item.audience.to
      : "both",
  dateKind: item?.when?.kind ?? "none",
  day: item?.when?.kind === "day" ? item.when.day : "",
  eventId: item?.when?.kind === "event" ? item.when.eventId : "",
  place: item?.button?.place ?? "none",
});

/** Full screen on a phone (docs/design-system.md, "Dialog"). */
const PHONE_FULL =
  "max-sm:top-0 max-sm:start-0 max-sm:h-dvh max-sm:max-h-dvh max-sm:max-w-full max-sm:translate-x-0 max-sm:rtl:translate-x-0 max-sm:translate-y-0 max-sm:content-start max-sm:rounded-none";

/**
 * Write or change one item. The author's change goes back for review; a reviewer's doesn't.
 * Closing by Escape or a click outside hands back what was typed, if anything was; Cancel and saving
 * drop it. When the item changes under the pop-up or between two openings, it shows the new one with
 * what this person changed on top (`rebase`), and says so before anything is saved.
 */
function ItemDialog({
  week,
  editing,
  draft,
  onClose,
}: {
  week: Week & { items: MemoItem[] };
  editing: MemoItem | undefined;
  draft: Editing | undefined;
  onClose: (draft?: Editing) => void;
}) {
  const { t } = useTranslation();
  const landed = useLandedLabel();
  const add = useAddMemoItem();
  const change = useEditMemoItem();
  const save = editing ? change : add;
  // The item as it is now. One that left this page is looked for in its own week.
  const here = week.items.find((i) => i.id === editing?.id);
  const own = useMemoWeek(editing?.weekOf, Boolean(editing && !here));
  const live = here ?? own.data?.items.find((i) => i.id === editing?.id);
  const item = live ?? editing;
  // Whoever only adds because all staff may isn't given the staff groups.
  const me = useMe();
  const staffGroups = useStaffGroups(week.mayReview || holds(me.person, "contributeToMemo"));
  // shortcut: a failed load offers "All staff" alone, without an error; show one if people miss
  // their group.
  const listedGroups = staffGroups.isSuccess ? staffGroups.data : [];
  // One a part already goes to stays chosen.
  const kept =
    item?.audience.scope === "staffGroup" &&
    !listedGroups.some(
      (g) => item.audience.scope === "staffGroup" && g.id === item.audience.groupId,
    )
      ? [{ id: item.audience.groupId, name: item.groupName ?? t("memo.staff") }]
      : [];
  const groups = [...listedGroups, ...kept];
  const [state, setState] = useState(() => draft ?? startEditing(editing));
  if (live && live.version !== state.version) setState(rebase(state, live));
  const { form } = state;
  const keep = () =>
    onClose(PARTS.some((part) => differ(form, state.base, part)) ? state : undefined);
  const { heading, body, choice, to, dateKind, day, eventId, place } = form;
  const setter =
    <K extends keyof Draft>(key: K) =>
    (value: Draft[K]) =>
      setState((prev) => ({ ...prev, form: { ...prev.form, [key]: value } }));
  const setHeading = setter("heading");
  const setBody = setter("body");
  const setChoice = setter("choice");
  const setTo = setter("to");
  const setDateKind = setter("dateKind");
  const setDay = setter("day");
  const setEventId = setter("eventId");
  const setPlace = setter("place");
  // The shared events this person sees from the memo's week on (the calendar gives 100 days at most).
  const events = useEvents(week.weekOf, addDays(week.weekOf, 90));
  const placeLabel = usePlaceLabel();
  // A part already linked to an event before that list: its own day finds it too.
  const linkedDay =
    item?.when?.kind === "event" ? item.when.event?.startsAt.slice(0, 10) : undefined;
  const linked = useEvents(linkedDay ?? week.weekOf, linkedDay ?? addDays(week.weekOf, 90));
  const [errors, setErrors] = useState<Errors>({});
  const focused = useRef<number>(undefined);
  // "Take it out" asks first, in this same pop-up, so what was typed is still here on Cancel.
  const [asking, setAsking] = useState(false);
  const backFromAsking = useRef(false);
  const takenOut = useRef(false);
  const remove = useRemoveMemoItem();
  const stopAsking = () => {
    backFromAsking.current = true;
    setAsking(false);
  };

  const submit = (e: FormEvent) => {
    e.preventDefault();
    const found: Errors = {};
    if (!heading.trim()) found.heading = t("memo.errors.heading");
    if (!body.trim()) found.body = t("memo.errors.body");
    if (dateKind === "day" && !day) found.day = t("memo.errors.day");
    // An empty list is never the writer's mistake: say it is loading, failed or really empty.
    if (dateKind === "event" && !eventId)
      found.event = events.isError
        ? t("memo.eventsFailed")
        : events.isPending
          ? t("memo.eventsLoading")
          : eventOptions.length
            ? t("memo.errors.event")
            : t("memo.noEvents");
    setErrors(found);
    const first = Object.keys(found)[0];
    if (first) {
      document.getElementById(`memo-${first}`)?.focus();
      return;
    }
    const sent = {
      heading,
      body,
      audience: audienceOf(choice, to),
      ...(dateKind === "day" && { when: { kind: dateKind, day } }),
      ...(dateKind === "event" && { when: { kind: dateKind, eventId } }),
      ...(place !== "none" && { button: place }),
    };
    // A part for a memo that went out, or added too late, lands in a later week, and one with an
    // old date is held where it lands: say so.
    const done = (message: string) => (saved: MemoItem) => {
      const moved = saved.weekOf !== (editing?.weekOf ?? week.weekOf);
      const changed = moved && editing && !saved.held;
      toast.add({
        title: changed
          ? t("memo.changedLater", { date: longDate(saved.weekOf) })
          : moved || saved.held
            ? landed(saved)
            : message,
        type: "success",
      });
      onClose();
    };
    const onError = (error: unknown) => {
      if (errorKind(error) === "notFound" && sent.audience.scope === "group")
        void others.query.refetch();
    };
    if (editing)
      change.mutate(
        { id: editing.id, version: state.version, ...sent },
        { onSuccess: done(t("memo.saved")), onError },
      );
    else
      add.mutate(
        { weekOf: week.weekOf, ...sent },
        {
          onSuccess: done(
            week.mayReview || week.schedule?.checked === false
              ? t("memo.addedApproved")
              : t("memo.added"),
          ),
          onError,
        },
      );
  };
  const audienceLabel = useAudienceLabel();
  const others = useGroupChoices(
    canAnnounce(me.person, { scope: "group", groupId: "", to: "families" }),
    canAnnounce(me.person, { scope: "group", groupId: "", to: "staff" }),
  );
  // One a part already goes to stays chosen, when the writer can't pick it or it is gone.
  const keptGroup =
    item?.audience.scope === "group" &&
    !others.items.some((g) => g.value === choiceOf(item.audience))
      ? [{ value: choiceOf(item.audience), label: audienceLabel(item.audience, item.groupName) }]
      : [];
  const otherGroups = [...others.items, ...keptGroup];
  const whenLabel = useWhenLabel();
  const locked = lockedFor(week, live, Boolean(editing));
  const goneOut = state.startedAs !== "published" && live?.status === "published";
  const sentBack = state.startedAs !== "returned" && live?.status === "returned";
  const news = state.changed || goneOut || sentBack;
  const clashes = state.clashes.filter((part) => differ(form, state.base, part));
  /** The other person's value of each field, by the first field of its group. */
  const theirs = (): Record<Part[0], [string, string | undefined]> => ({
    heading: [t("memo.heading"), item?.heading],
    body: [t("memo.text"), item?.body],
    choice: [t("memo.for"), item && audienceLabel(item.audience, item.groupName)],
    dateKind: [t("memo.date"), whenLabel(item?.when) ?? t("memo.dateKinds.none")],
    place: [
      t("memo.button"),
      item?.button ? placeLabel(item.button.place, parentsBook(item.audience)) : t("memo.noButton"),
    ],
  });
  // Refused, and the item is in neither week: it moved, so saving from here can't work.
  // Refused for a group audience: the group was deleted while the pop-up was open.
  const groupGone =
    save.isError &&
    errorKind(save.error) === "notFound" &&
    save.variables?.audience.scope === "group";
  const moved =
    Boolean(editing) &&
    !live &&
    !own.isFetching &&
    save.isError &&
    !unsureSave(errorKind(save.error));
  // This week's page lists what waits in any week, so it can often say where the item is now.
  const now = useMemoWeek(undefined, moved);
  const movedTo = moved ? now.data?.items.find((i) => i.id === editing?.id)?.weekOf : undefined;
  const problem = () => {
    if (locked) return t(`memo.locked.${locked}`);
    if (moved)
      return movedTo ? t("memo.movedTo", { date: longDate(movedTo) }) : t("memo.movedAway");
    if (!save.isError) return undefined;
    const kind = errorKind(save.error);
    if (unsureSave(kind)) return t(editing ? "saveProblem.unsure" : "memo.unsureNew");
    // Once the pop-up shows the newer item, its notice at the top says it.
    if (kind === "recordChanged") return news ? undefined : t("memo.notReloaded");
    return t(groupGone ? "memo.chooseAgain" : "memo.failed");
  };
  const message = problem();
  // The Save button is off while a save runs, so without this keyboard focus falls to the page.
  // Once for each failed save: news that comes later is announced, and never takes focus.
  const focusAfterSave = (el: HTMLElement | null) => {
    if (!el || !save.isError || focused.current === save.submittedAt) return;
    focused.current = save.submittedAt;
    el.focus();
  };
  const audiences = [
    { value: "school", label: t("memo.wholeSchool") },
    ...week.gradeLevels.map((g) => ({ value: `grade-${g}`, label: gradeName(g) })),
    { value: "staff", label: t("memo.allStaff") },
    ...groups.map((g) => ({ value: `group-${g.id}`, label: g.name })),
    ...otherGroups,
  ];
  // The deleted group stays chosen, under a name that says so, until another is picked.
  if (groupGone && !audiences.some((a) => a.value === choice))
    audiences.push({ value: choice, label: t("memo.held.groupGone") });
  const readers = MemoReaders.options.map((r) => ({ value: r, label: t(`memo.readers.${r}`) }));
  const dateKinds = (["none", "day", "event"] as const).map((k) => ({
    value: k,
    label: t(`memo.dateKinds.${k}`),
  }));
  const listed = events.isSuccess ? events.data.filter(isSchoolEvent) : [];
  const older = (linked.isSuccess ? linked.data : [])
    .filter(isSchoolEvent)
    .filter(
      (e) =>
        item?.when?.kind === "event" &&
        e.id === item.when.eventId &&
        !listed.some((l) => l.id === e.id),
    );
  const shared = [...older, ...listed];
  const eventOptions = [
    ...shared.map((e) => ({ value: e.id, label: `${shortDate(e.startsAt)} · ${e.title}` })),
    // A kept link to an event outside the list stays chosen.
    ...(eventId && !shared.some((e) => e.id === eventId)
      ? [{ value: eventId, label: t("memo.linkedEvent") }]
      : []),
  ];
  const chosen = shared.find((e) => e.id === eventId)?.audience;
  // The linked event keeps its own audience, so some of this part's readers may not get its date.
  const fewer =
    chosen &&
    chosen.scope !== "school" &&
    !(chosen.scope === "grade" && choice === `grade-${chosen.gradeLevel}`);
  const books = parentsBook(audienceOf(choice, to));
  const places = [
    { value: "none", label: t("memo.noButton") },
    ...MemoPlace.options.map((p) => ({ value: p, label: placeLabel(p, books) })),
  ];

  return (
    <Dialog
      open
      // While it is being taken out the pop-up stays: closing wouldn't stop it.
      onOpenChange={(open) => !open && !remove.isPending && (asking ? stopAsking() : keep())}
    >
      <DialogContent
        className={PHONE_FULL}
        // The button that opened this went with the item: the page's heading takes the focus.
        finalFocus={() => (takenOut.current ? pageHeading() : null)}
      >
        {asking && item && (
          <TakeOut
            item={item}
            remove={remove}
            onCancel={stopAsking}
            onDone={() => {
              takenOut.current = true;
              onClose();
            }}
          />
        )}
        <form onSubmit={submit} noValidate className="flex flex-col gap-4" hidden={asking}>
          {/* One title at a time: the dialog is named by whichever is showing. */}
          {!asking && (
            <DialogHeader>
              <DialogTitle>{editing ? t("memo.editTitle") : t("memo.addTitle")}</DialogTitle>
              <DialogDescription>
                {item?.status === "published"
                  ? t("memo.editPublishedHint", { count: week.schedule?.changeWait ?? 10 })
                  : week.mayReview
                    ? t("memo.reviewerHint")
                    : week.schedule?.checked === false
                      ? t("memo.uncheckedHint")
                      : t("memo.contributorHint")}
              </DialogDescription>
            </DialogHeader>
          )}

          {/* Always there, so a screen reader announces news that arrives later. */}
          <output
            ref={!locked && news ? focusAfterSave : undefined}
            tabIndex={-1}
            className={
              !locked && news
                ? "flex min-w-0 flex-col gap-2 rounded-lg border p-3 text-sm wrap-anywhere outline-none"
                : "sr-only"
            }
          >
            {!locked && news && (
              <>
                {state.changed && <p>{t("memo.changedUnder")}</p>}
                {goneOut && <p>{t("memo.goneOut")}</p>}
                {sentBack && (
                  <p>
                    {t("memo.sentBackSince")} <bdi>{live.note}</bdi>
                  </p>
                )}
                {clashes.length > 0 && (
                  <>
                    <p className="font-medium">{t("memo.bothChanged")}</p>
                    <ul className="flex flex-col gap-1">
                      {clashes.map((part) => {
                        const [field, value] = theirs()[part[0]];
                        return (
                          <li key={part[0]} className="whitespace-pre-line">
                            {field}: <bdi>{value}</bdi>
                          </li>
                        );
                      })}
                    </ul>
                  </>
                )}
              </>
            )}
          </output>

          <Field id="memo-heading" label={t("memo.heading")} error={errors.heading}>
            <Input
              id="memo-heading"
              dir="auto"
              maxLength={120}
              value={heading}
              onChange={(e) => {
                setHeading(e.target.value);
                setErrors((prev) => ({ ...prev, heading: undefined }));
              }}
              aria-invalid={!!errors.heading || undefined}
              aria-describedby={errors.heading ? "memo-heading-error" : undefined}
            />
          </Field>
          <Field id="memo-body" label={t("memo.text")} error={errors.body}>
            <Textarea
              id="memo-body"
              dir="auto"
              rows={5}
              maxLength={2000}
              value={body}
              onChange={(e) => {
                setBody(e.target.value);
                setErrors((prev) => ({ ...prev, body: undefined }));
              }}
              aria-invalid={!!errors.body || undefined}
              aria-describedby={errors.body ? "memo-body-error" : undefined}
            />
          </Field>
          <Field id="memo-audience" label={t("memo.for")}>
            <Select
              items={audiences}
              value={choice}
              onValueChange={(v) => setChoice(v ?? "school")}
            >
              <SelectTrigger id="memo-audience" className="w-full">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectGroup>
                  <SelectLabel>{t("memo.families")}</SelectLabel>
                  {audiences
                    .filter((a) => a.value === "school" || a.value.startsWith("grade-"))
                    .map((a) => (
                      <SelectItem key={a.value} value={a.value}>
                        {a.label}
                      </SelectItem>
                    ))}
                </SelectGroup>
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
                <SelectGroup>
                  <SelectLabel>{t("memo.staff")}</SelectLabel>
                  {audiences
                    .filter((a) => a.value === "staff" || a.value.startsWith("group-"))
                    .map((a) => (
                      <SelectItem key={a.value} value={a.value}>
                        {a.label}
                      </SelectItem>
                    ))}
                </SelectGroup>
              </SelectContent>
            </Select>
          </Field>
          {others.query.isError && (
            <QueryError kind={errorKind(others.query.error)} onRetry={others.query.refetch} />
          )}
          {(choice === "school" || choice.startsWith("grade-")) && (
            <ChoiceField
              id="memo-readers"
              label={t("memo.readersLabel")}
              options={readers}
              value={to}
              onChange={(v) => setTo(MemoReaders.catch("both").parse(v))}
            />
          )}
          <ChoiceField
            id="memo-date-kind"
            label={t("memo.date")}
            options={dateKinds}
            value={dateKind}
            onChange={(v) => setDateKind(v === "day" || v === "event" ? v : "none")}
          />
          {dateKind === "day" && (
            <Field id="memo-day" label={t("memo.day")} error={errors.day}>
              <Input
                id="memo-day"
                type="date"
                value={day}
                onChange={(e) => {
                  setDay(e.target.value);
                  setErrors((prev) => ({ ...prev, day: undefined }));
                }}
                aria-invalid={!!errors.day || undefined}
                aria-describedby={errors.day ? "memo-day-error" : undefined}
              />
            </Field>
          )}
          {dateKind === "event" &&
            (events.isError ? (
              <div id="memo-event" tabIndex={-1} className="flex flex-col gap-1.5">
                <p className="text-sm font-medium">{t("memo.eventsFailed")}</p>
                <QueryError kind={errorKind(events.error)} onRetry={events.refetch} />
              </div>
            ) : (
              <>
                <ChoiceField
                  id="memo-event"
                  label={t("memo.event")}
                  options={eventOptions}
                  value={eventId}
                  onChange={(v) => {
                    setEventId(v);
                    setErrors((prev) => ({ ...prev, event: undefined }));
                  }}
                  error={errors.event}
                />
                {events.isSuccess && eventOptions.length === 0 && !errors.event && (
                  <p className="text-sm text-muted-foreground">{t("memo.noEvents")}</p>
                )}
                {fewer && <output className="block text-sm">{t("memo.eventNarrow")}</output>}
              </>
            ))}
          <ChoiceField
            id="memo-button"
            label={t("memo.button")}
            options={places}
            value={place}
            onChange={(v) => setPlace(MemoPlace.safeParse(v).data ?? "none")}
          />

          {message && (
            <div ref={focusAfterSave} tabIndex={-1} className="outline-none">
              <ErrorText>{message}</ErrorText>
            </div>
          )}
          <DialogFooter className="flex-wrap items-center">
            {week.mayReview && item?.status === "published" && !item.removed && (
              <Button
                type="button"
                variant="destructive"
                className="sm:me-auto"
                ref={(el) => {
                  if (!el || asking || !backFromAsking.current) return;
                  backFromAsking.current = false;
                  el.focus();
                }}
                onClick={() => setAsking(true)}
              >
                {t("memo.takeOut")}
              </Button>
            )}
            {/* The message says to close and reopen it: that keeps what was typed. */}
            <Button variant="ghost" type="button" onClick={() => (moved ? keep() : onClose())}>
              {moved ? t("memo.close") : t("memo.cancel")}
            </Button>
            <Button type="submit" disabled={save.isPending || Boolean(locked) || moved}>
              {save.isPending
                ? t("memo.saving")
                : editing || week.mayReview || week.schedule?.checked === false
                  ? t("memo.save")
                  : t("memo.submit")}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

/** Why the server will refuse this save however often it is tried (apps/server/src/memo.ts). */
function lockedFor(week: Week, item: MemoItem | undefined, editing: boolean) {
  if (item?.removed) return "removed";
  if (week.mayReview) return undefined;
  if (!editing) return week.mayContribute ? undefined : "noAdd";
  if (!item) return undefined;
  if (item.status === "published") return "sent";
  if (!week.mayContribute) return "noAdd";
  const open = item.status !== "approved" || item.held || week.schedule?.checked === false;
  return open ? undefined : "approved";
}

const pageHeading = () => {
  const heading = document.querySelector<HTMLElement>("main h1");
  if (heading) heading.tabIndex = -1;
  return heading;
};

/**
 * Takes out a part that went out: its readers are told, without its text, so this asks first and
 * whether to name it.
 */
function TakeOut({
  item,
  remove,
  onCancel,
  onDone,
}: {
  item: MemoItem;
  remove: ReturnType<typeof useRemoveMemoItem>;
  onCancel: () => void;
  onDone: () => void;
}) {
  const { t } = useTranslation();
  const [named, setNamed] = useState(true);
  // A refusal, not a lost connection: trying again can't work.
  const refused = remove.isError && !unsureSave(errorKind(remove.error));
  // Focus lands on the safe choice, once, and returns to it when trying again can't work.
  const cancel = useRef<HTMLButtonElement>(null);
  useEffect(() => cancel.current?.focus(), []);
  useEffect(() => {
    if (refused) cancel.current?.focus();
  }, [refused]);
  return (
    <>
      <DialogHeader>
        <DialogTitle>{t("memo.takeOutTitle")}</DialogTitle>
        <DialogDescription>{t("memo.takeOutHint")}</DialogDescription>
      </DialogHeader>
      <p dir="auto" className="font-medium wrap-anywhere">
        {item.heading}
      </p>
      <div className="flex items-start gap-2 text-sm">
        <Checkbox
          id="memo-name-it"
          aria-describedby="memo-name-it-help"
          checked={named}
          onCheckedChange={setNamed}
        />
        <div className="flex flex-col gap-1">
          <label htmlFor="memo-name-it" className="font-medium">
            {t("memo.nameIt")}
          </label>
          <p id="memo-name-it-help" className="text-muted-foreground">
            {t("memo.nameItHelp")}
          </p>
        </div>
      </div>
      <DialogFooter className="flex-wrap items-center">
        {remove.isError && (
          <ErrorText className="me-auto">
            {t(refused ? "memo.takeOutRefused" : "memo.failed")}
          </ErrorText>
        )}
        <Button
          ref={cancel}
          variant="ghost"
          type="button"
          disabled={remove.isPending}
          onClick={onCancel}
        >
          {t("memo.cancel")}
        </Button>
        <Button
          variant="destructive"
          type="button"
          // Stays focusable while it saves, so focus never leaves the pop-up.
          focusableWhenDisabled
          className="aria-disabled:opacity-50"
          disabled={remove.isPending || refused}
          onClick={() =>
            remove.mutate(
              { id: item.id, hideHeading: !named },
              {
                onSuccess: () => {
                  toast.add({ title: t("memo.takeOutDone") });
                  onDone();
                },
              },
            )
          }
        >
          {t("memo.takeOut")}
        </Button>
      </DialogFooter>
    </>
  );
}

/** The reviewer says what should change; the author sees it on the item. */
function SendBackDialog({ item, onClose }: { item: MemoItem; onClose: () => void }) {
  const { t } = useTranslation();
  const review = useReviewMemoItem();
  const [note, setNote] = useState("");
  const [error, setError] = useState<string>();
  const submit = (e: FormEvent) => {
    e.preventDefault();
    if (!note.trim()) {
      setError(t("memo.errors.note"));
      document.getElementById("memo-note")?.focus();
      return;
    }
    review.mutate(
      { id: item.id, decision: { kind: "sendBack", note } },
      {
        onSuccess: () => {
          toast.add({ title: t("memo.sendBackDone") });
          onClose();
        },
      },
    );
  };
  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent>
        <form onSubmit={submit} noValidate className="flex flex-col gap-4">
          <DialogHeader>
            <DialogTitle>{t("memo.sendBackTitle", { name: personName(item.author) })}</DialogTitle>
            <DialogDescription dir="auto" className="wrap-anywhere">
              {item.heading}
            </DialogDescription>
          </DialogHeader>
          <Field id="memo-note" label={t("memo.note")} error={error}>
            <Textarea
              id="memo-note"
              dir="auto"
              rows={3}
              maxLength={500}
              value={note}
              onChange={(e) => {
                setNote(e.target.value);
                setError(undefined);
              }}
              aria-invalid={!!error || undefined}
              aria-describedby={error ? "memo-note-error" : undefined}
            />
          </Field>
          <DialogFooter className="flex-wrap items-center">
            {review.isError && <ErrorText className="me-auto">{t("memo.failed")}</ErrorText>}
            <Button variant="ghost" type="button" onClick={onClose}>
              {t("memo.cancel")}
            </Button>
            <Button type="submit" disabled={review.isPending}>
              {t("memo.sendBack")}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

function ChoiceField({
  id,
  label,
  options,
  value,
  onChange,
  error,
}: {
  id: string;
  label: string;
  options: { value: string; label: string }[];
  value: string;
  onChange: (value: string) => void;
  error?: string | undefined;
}) {
  return (
    <Field id={id} label={label} error={error}>
      <Select items={options} value={value} onValueChange={(v) => onChange(v ?? "")}>
        <SelectTrigger
          id={id}
          className="w-full"
          aria-invalid={!!error || undefined}
          aria-describedby={error ? `${id}-error` : undefined}
        >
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

function Field({
  id,
  label,
  error,
  children,
}: {
  id: string;
  label: string;
  error?: string | undefined;
  children: ReactNode;
}) {
  return (
    <div className="flex flex-col gap-1.5">
      <label htmlFor={id} className="text-sm font-medium">
        {label}
      </label>
      {children}
      {error && <ErrorText id={`${id}-error`}>{error}</ErrorText>}
    </div>
  );
}
