import { useEffect, useId, useRef, useState, type KeyboardEvent } from "react";
import { useTranslation } from "react-i18next";
import { flushSync } from "react-dom";
import {
  BracesIcon,
  ListOrderedIcon,
  ListIcon,
  QuoteIcon,
  StrikethroughIcon,
  UnderlineIcon,
  AtSignIcon,
  BellOffIcon,
  BoldIcon,
  ChartNoAxesColumnIcon,
  ClockIcon,
  CodeIcon,
  HashIcon,
  ItalicIcon,
  LinkIcon,
  PlusIcon,
  SendIcon,
  SmilePlusIcon,
  TypeIcon,
  XIcon,
} from "lucide-react";
import { hubTitle } from "@school-os/contract/staff-text";
import {
  hubScheduleError,
  type HubChannel,
  type HubSend,
  type HubTarget,
  type PersonId,
} from "@school-os/contract";
import { Button } from "@school-os/ui/components/button";
import { ErrorText } from "@school-os/ui/components/error-text";
import { Field, FieldLabel } from "@school-os/ui/components/field";
import { Input } from "@school-os/ui/components/input";
import { Textarea } from "@school-os/ui/components/textarea";
import { toast } from "@school-os/ui/components/toast";
import { useIsMobile } from "@school-os/ui/hooks/use-mobile";
import { isSendKey, useTouchKeyboard } from "@school-os/ui/lib/send-keys";
import { cn } from "@school-os/ui/lib/utils";
import { useComposerDraft, type Moved } from "../draft.ts";
import {
  useInbox,
  useRecords,
  useSettledPhrase,
  useSend,
  useTopicState,
  useTemporaryQuoteChanged,
  useMe,
} from "../hooks.ts";
import { FileTools, Media, Recorder, useTransfers } from "./media.tsx";
import { InsertLink } from "./insert-link.tsx";
import { schoolLink } from "./rich-text.tsx";
import { EmojiPicker } from "./emoji.tsx";
import { PollEditor } from "./poll.tsx";
import {
  Check,
  DateTime,
  Failure,
  HistoryNote,
  Loading,
  Modal,
  People,
  matches,
  useHub,
  useStart,
} from "./parts.tsx";

type Quote = NonNullable<HubSend["quote"]>;
export type Destination = {
  target: HubTarget;
  label: string;
  participants: PersonId[];
  channel: HubChannel | undefined;
};
type ComposerProps = Destination & {
  /** Answers false when the writer has moved on, so the box doesn't take the focus. */
  onSent: (topicId: string | null) => unknown;
  requestedTopic?: string | undefined;
  quote?: Quote | null;
  /** Clear the parent's selection once the draft holds it: a remount must not replay it. */
  onQuoted?: () => void;
  /** A new message: it can go to someone else, or to an existing conversation, with what was typed. */
  readdress?: (moved: Moved | undefined, topicId?: string) => void;
  moved?: Moved | undefined;
  onEditLast?: () => void;
  confirmSent?: boolean;
  sectionId?: string | undefined;
};
type Suggestion = { label: string } & (
  | { kind: "person"; id: PersonId }
  | { kind: "link"; text: string }
  | { kind: "class"; text: string }
  | { kind: "everyone" | "poll" | "schedule" | "silent" | "format" }
);
type Trigger = { symbol: string; query: string; start: number; end: number };

function SimilarTopics({
  channelId,
  proposed,
  onOpen,
}: {
  channelId: string;
  proposed: string;
  onOpen: (id: string) => void;
}) {
  const { t } = useHub();
  const phrase = useSettledPhrase(proposed.trim().slice(0, 32));
  const query = useInbox({ channelId, phrase }, phrase.length > 2);
  if (phrase.length <= 2) return null;
  if (query.isError) return <Failure error={query.error} retry={query.refetch} />;
  if (!query.isSuccess || !query.data.topics.length) return null;
  const { data } = query;
  return (
    <div className="flex flex-wrap items-center gap-1 text-sm">
      <span className="text-muted-foreground">{t("similar")}</span>
      {data.topics.slice(0, 3).map((topic) => (
        <Button key={topic.id} size="sm" variant="link" onClick={() => onOpen(topic.id)}>
          <bdi className="max-w-64 truncate">{topic.title}</bdi>
        </Button>
      ))}
    </div>
  );
}

export function Composer({
  target,
  label,
  participants,
  channel,
  onSent,
  requestedTopic,
  readdress,
  moved,
  quote,
  onQuoted,
  onEditLast,
  confirmSent = false,
  sectionId,
}: ComposerProps) {
  const { d, t, name, people, scheduledTime, reach, channelName, matchPerson } = useHub();
  const { i18n } = useTranslation();
  const fieldId = useId();
  const { enterToSend } = useMe();
  const touch = useTouchKeyboard();
  const phone = useIsMobile();
  const enterSends = enterToSend && !touch;
  const area = useRef<HTMLTextAreaElement>(null);
  const draft = useComposerDraft(
    target,
    { ids: participants, canPublish: !!channel?.canPublish },
    requestedTopic,
    moved,
  );
  const { draft: v, change } = draft;
  const quoteChanged = useTemporaryQuoteChanged(
    target,
    draft.temporary || draft.volatile || draft.conflict ? v.quote : null,
  );
  useEffect(() => {
    if (quoteChanged && v.quote) change({ quote: null });
  }, [quoteChanged, v.quote, change]);
  const send = useSend(draft.key);
  const state = useTopicState();
  const [panel, show] = useState<
    "poll" | "delivery" | "confirm" | "audience" | "emoji" | "link" | null
  >(null);
  const [expanded, expand] = useState(false);
  const [formatting, format] = useState(false);
  const [hasSelection, selected] = useState(false);
  const [reference, setReference] = useState({ initial: "", label: "" });
  const link = (initial = "") => {
    complete(null);
    setReference({
      initial,
      label: v.body.slice(area.current?.selectionStart ?? 0, area.current?.selectionEnd ?? 0),
    });
    show("link");
  };
  const [trigger, complete] = useState<Trigger | null>(null);
  const [current, highlight] = useState(0);
  const [dragging, drag] = useState(false);
  const [recording, record] = useState(false);
  const uploads = useTransfers(v.files, (update) =>
    change((prev) => ({ files: update(prev.files) })),
  );
  const topicQuery = trigger?.symbol === "#" ? trigger.query.trim() : "";
  const phrase = useSettledPhrase(topicQuery);
  const topics = useInbox(
    { filter: "recent", phrase },
    trigger?.symbol === "#" && phrase === topicQuery,
  );
  const records = useRecords(trigger?.symbol === "$" || !!sectionId);
  const course = sectionId && records.data?.find((item) => item.id === sectionId);
  const classLink = course ? `/classes/${encodeURIComponent(course.id)}` : "";
  const lastQuote = useRef<Quote | null>(null);
  const typing = useRef(0);
  const endTyping = useRef<{ timer?: ReturnType<typeof setTimeout> }>({});
  const type = (active: boolean) => {
    if (target.kind !== "topic" || !d.preferences.typing || (!active && !typing.current)) return;
    if (!active || Date.now() - typing.current > 3000) {
      state.mutate({ topicId: target.topicId, action: { kind: "typing", active } });
      typing.current = active ? Date.now() : 0;
    }
    clearTimeout(endTyping.current.timer);
    if (active) endTyping.current.timer = setTimeout(() => type(false), 3500);
  };
  useEffect(() => {
    const scheduled = endTyping.current;
    return () => clearTimeout(scheduled.timer);
  }, [endTyping]);
  useEffect(() => {
    if (quote && lastQuote.current !== quote) {
      change({ quote });
      onQuoted?.();
      area.current?.focus();
    }
    lastQuote.current = quote ?? null;
  }, [quote, change, onQuoted, lastQuote, area]);
  const starts = !!readdress;
  useEffect(() => {
    // The cursor goes after what is already written.
    if (starts) area.current?.setSelectionRange(area.current.textLength, area.current.textLength);
  }, [area, starts]);
  useStart(area, starts);
  const suggested = hubTitle(v.body || v.poll?.question || v.files[0]?.name || "");
  const badMention = v.mentions.some((id) => !participants.includes(id));
  const empty = !v.body.trim() && !v.files.length && !v.poll;
  const timing = hubScheduleError(v.scheduledAt, v.poll, d.now);
  // The readers may have changed since the poll was made. The school would refuse it.
  const voters = v.poll?.eligible.length ? v.poll.eligible : participants;
  const min = d.policy.anonymousMinimum;
  const badPoll = !v.poll
    ? null
    : voters.some((id) => !participants.includes(id))
      ? t("pollVoters")
      : v.poll.anonymous && voters.length < min
        ? t("tooFewVoters", { min })
        : null;
  const disabled =
    empty ||
    !!badPoll ||
    !!timing ||
    uploads.busy ||
    recording ||
    draft.changed ||
    draft.conflict ||
    badMention ||
    send.isPending;
  // An upload or a send on its way belongs to this destination.
  const settled = !uploads.busy && !recording && !send.isPending;
  const submit = (confirmed = false) => {
    if (disabled) return;
    if (v.everyone && !v.silent && !confirmed) {
      show("confirm");
      return;
    }
    show(null);
    complete(null);
    type(false);
    const { title, audience: _, ...content } = v;
    const input: HubSend = {
      ...content,
      senderId: d.viewerId,
      target: target.kind === "channel" ? { ...target, title } : target,
    };
    send.mutate(input, {
      onSuccess: (receipt) => {
        expand(false);
        format(false);
        if (receipt?.scheduled || confirmSent)
          toast.add({
            title: !receipt ? t("waiting") : receipt.scheduled ? t("later") : t("sent"),
          });
        if (onSent(receipt?.topicId ?? null) !== false) area.current?.focus();
      },
    });
  };

  const ask = (symbol: string) => {
    const end = area.current?.selectionStart ?? v.body.length;
    complete({ symbol, query: "", start: end, end });
    highlight(0);
    area.current?.focus();
  };
  /** At once: a frame later, keys would miss the box or land where the cursor was. Focus again after
   * the frame, because a closing dialog (link, emoji) takes it back. */
  const select = (from: number, to: number) => {
    area.current?.focus();
    area.current?.setSelectionRange(from, to);
    requestAnimationFrame(() => area.current?.focus());
  };
  const insert = (text: string, extra: Partial<typeof v> = {}) => {
    const start = trigger?.start ?? area.current?.selectionStart ?? v.body.length;
    const end = trigger?.end ?? area.current?.selectionEnd ?? start;
    const body = v.body.slice(0, start) + text + v.body.slice(end);
    if (body.length > 8000) return;
    flushSync(() => {
      change({ body, ...extra });
      complete(null);
    });
    select(start + text.length, start + text.length);
  };
  const wrap = (marker: string) => {
    if (trigger) complete(null);
    const el = area.current;
    if (!el) return;
    const start = el.selectionStart;
    const text = v.body.slice(start, el.selectionEnd);
    const line = marker === "> " || marker === "- " || marker === "1. ";
    const block = marker === "```";
    const newline = (line || block) && start && v.body[start - 1] !== "\n" ? "\n" : "";
    const before = newline + marker + (block ? "\n" : "");
    const after = line ? "" : block ? "\n" + marker + "\n" : marker;
    const content = line ? text.replaceAll("\n", "\n" + marker) : text;
    const body = v.body.slice(0, start) + before + content + after + v.body.slice(el.selectionEnd);
    if (body.length > 8000) return;
    flushSync(() => change({ body }));
    select(start + before.length, start + before.length + content.length);
  };
  const suggest = (): Suggestion[] => {
    if (!trigger) return [];
    const q = trigger.query;
    switch (trigger.symbol) {
      case "@": {
        const results: Suggestion[] = [];
        if (channel?.canPublish && !v.everyone && matches(t("everyone"), q))
          results.push({
            kind: "everyone",
            label: t("everyoneAlert", { total: participants.length - 1 }),
          });
        const matching = matchPerson(q);
        for (const id of participants) {
          const person = people.get(id);
          if (!person || id === d.viewerId || !matching(person) || v.mentions.includes(id))
            continue;
          results.push({ kind: "person", id, label: name(id) });
          if (results.length >= 12) break;
        }
        return results;
      }
      case "#": {
        const options: Suggestion[] = [];
        if (topics.isSuccess && phrase === topicQuery)
          for (const row of topics.data.topics) {
            if (row.channelId)
              options.push({
                label: row.title + " · " + channelName(row.channelId),
                kind: "link",
                text: `/staff-hub?topic=${encodeURIComponent(row.id)} `,
              });
          }
        const channelLinks = d.channels
          .filter((ch) => ch.joined && matches(channelName(ch.id), q))
          .map((ch) => ({
            label: channelName(ch.id),
            kind: "link" as const,
            text: `/staff-hub?channel=${encodeURIComponent(ch.id)} `,
          }));
        return [...options.slice(0, 8), ...channelLinks, ...options.slice(8)];
      }
      case "$":
        return records.isSuccess
          ? records.data
              .filter((row) => matches(row.courseName, q))
              .map((row) => ({
                label: row.courseName,
                kind: "class" as const,
                text: `/classes/${encodeURIComponent(row.id)} `,
              }))
          : [];
      case "/":
        return (["poll", "schedule", "silent", "format"] as const)
          .map((kind) => ({ kind, label: t(kind) }))
          .filter((item) => matches(item.label, q));
      default:
        return [];
    }
  };
  const pick = (choice: Suggestion) => {
    switch (choice.kind) {
      case "person":
        insert("@" + choice.label + " ", { mentions: [...v.mentions, choice.id] });
        break;
      case "everyone":
        insert("@" + t("everyone") + " ", { everyone: true });
        break;
      case "link":
        insert(choice.text);
        break;
      case "class":
        insert(choice.text, { title: v.title || hubTitle(choice.label) });
        break;
      case "poll":
        insert("");
        show("poll");
        break;
      case "schedule":
        insert("");
        show("delivery");
        break;
      case "silent":
        insert("", { silent: true });
        break;
      case "format":
        insert("");
        format(true);
        break;
    }
  };
  const source = trigger?.symbol === "#" ? topics : trigger?.symbol === "$" ? records : null;
  const choices = suggest().slice(0, 12);
  const keyDown = (e: KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.nativeEvent.isComposing) return;
    if (trigger && e.key === "Escape") {
      e.preventDefault();
      e.stopPropagation();
      complete(null);
      return;
    }
    if (choices.length && (e.key === "ArrowDown" || e.key === "ArrowUp")) {
      e.preventDefault();
      highlight((current + (e.key === "ArrowDown" ? 1 : choices.length - 1)) % choices.length);
      return;
    }
    if (e.key === "ArrowUp" && empty && onEditLast) {
      e.preventDefault();
      onEditLast();
      return;
    }
    if (e.key === "Enter" && choices[current] && !e.shiftKey) {
      e.preventDefault();
      pick(choices[current]);
      return;
    }
    if (isSendKey(e, enterSends)) {
      e.preventDefault();
      if (!trigger) submit();
      else complete(null);
      return;
    }
    if ((e.metaKey || e.ctrlKey) && !e.altKey) {
      const key = e.key.toLowerCase();
      const marker =
        key === "b"
          ? "**"
          : key === "i"
            ? "_"
            : key === "u"
              ? "++"
              : key === "x" && e.shiftKey
                ? "~~"
                : null;
      if (marker) {
        e.preventDefault();
        wrap(marker);
      }
      if (key === "k") {
        e.preventDefault();
        link();
      }
    }
  };
  const options = trigger && (
    <div className="flex max-h-44 flex-col gap-1 overflow-auto rounded-lg border bg-popover p-1 text-sm">
      <div className="px-2 py-1 text-xs text-muted-foreground">
        {trigger.symbol === "@"
          ? t("mention")
          : trigger.symbol === "#" || trigger.symbol === "$"
            ? t("checkLink")
            : t("actions")}
      </div>
      <output className="sr-only">{choices[current]?.label}</output>
      {source?.isPending ? (
        <Loading />
      ) : source?.isError ? (
        <Failure
          error={source.error}
          retry={() => {
            area.current?.focus();
            void source.refetch();
          }}
        />
      ) : (
        !choices.length && <output className="px-2 py-1">{t("noActions")}</output>
      )}
      {choices.map((s, i) => (
        <Button
          key={s.label + i}
          variant={i === current ? "secondary" : "ghost"}
          className="w-full shrink-0 justify-start"
          onClick={() => pick(s)}
        >
          <bdi className="truncate">{s.label}</bdi>
        </Button>
      ))}
    </div>
  );
  const plus = (
    <Button
      variant="ghost"
      size="icon"
      aria-expanded={expanded}
      aria-label={t("quickSettings")}
      title={t("quickSettings")}
      onClick={() => expand(!expanded)}
    >
      <PlusIcon
        className={cn(
          "transition-transform motion-reduce:transition-none",
          expanded && "rotate-45",
        )}
        aria-hidden
      />
    </Button>
  );
  /** Above the box on a phone, between the box and its buttons on a computer. */
  const tools = (
    <>
      {(formatting || hasSelection) && (
        <div className="flex flex-wrap items-center gap-1 md:basis-full">
          {(
            [
              ["**", BoldIcon, "bold"],
              ["_", ItalicIcon, "italic"],
              ["++", UnderlineIcon, "underline"],
              ["~~", StrikethroughIcon, "strike"],
              ["`", CodeIcon, "code"],
              ["```", BracesIcon, "codeBlock"],
              ["> ", QuoteIcon, "blockQuote"],
              ["- ", ListIcon, "bullets"],
              ["1. ", ListOrderedIcon, "numbered"],
            ] as const
          ).map(([marker, Icon, description]) => (
            <Button
              key={marker}
              variant="ghost"
              size="icon"
              title={t(description)}
              aria-label={t(description)}
              onClick={() => wrap(marker)}
            >
              <Icon aria-hidden />
            </Button>
          ))}
          <Button
            size="icon"
            variant="ghost"
            aria-label={t("insertLink")}
            title={t("insertLink")}
            onClick={() => link()}
          >
            <LinkIcon aria-hidden />
          </Button>
        </div>
      )}
      {expanded && (
        <div className="flex flex-wrap items-center gap-1 md:basis-full max-md:grid max-md:grid-cols-2 max-md:[&>button]:h-auto max-md:[&>button]:justify-start max-md:[&>button]:text-start max-md:[&>button]:whitespace-normal">
          {phone && (
            <>
              <FileTools
                named
                attach={(files) => {
                  area.current?.focus();
                  uploads.attach(files);
                }}
              />
              <Button variant="ghost" size="sm" onClick={() => ask("@")}>
                <AtSignIcon aria-hidden data-icon="inline-start" />
                {t("mention")}
              </Button>
              <Button variant="ghost" size="sm" onClick={() => show("poll")}>
                <ChartNoAxesColumnIcon aria-hidden data-icon="inline-start" />
                {t("createPoll")}
              </Button>
            </>
          )}
          <Button variant="ghost" size="sm" onClick={() => show("emoji")}>
            <SmilePlusIcon aria-hidden data-icon="inline-start" />
            {t("insertEmoji")}
          </Button>
          <Button
            variant="ghost"
            size="sm"
            onClick={() => {
              format(!formatting);
            }}
          >
            <TypeIcon aria-hidden data-icon="inline-start" />
            {t("format")}
          </Button>
          <Button variant="ghost" size="sm" onClick={() => ask("#")}>
            <HashIcon aria-hidden data-icon="inline-start" />
            {t("addTopic")}
          </Button>
          <Button variant="ghost" size="sm" onClick={() => ask("$")}>
            <LinkIcon aria-hidden data-icon="inline-start" />
            {t("recordLink")}
          </Button>
          <Button variant="ghost" size="sm" onClick={() => show("delivery")}>
            <ClockIcon aria-hidden data-icon="inline-start" />
            {t("schedule")}
          </Button>
        </div>
      )}
    </>
  );
  const to = target.kind === "topic" ? t("replying", { name: label }) : t("message");
  return (
    <div
      className={cn("flex min-w-0 flex-col gap-2", dragging && "rounded-xl outline-2 outline-ring")}
      onDragOver={(e) => {
        if (e.dataTransfer.types.includes("Files")) {
          e.preventDefault();
          drag(true);
        }
      }}
      onDragLeave={() => drag(false)}
      onDrop={(e) => {
        e.preventDefault();
        drag(false);
        uploads.attach(e.dataTransfer.files);
      }}
    >
      {readdress && (
        <div className="flex min-w-0 flex-wrap items-center gap-2">
          <span className="text-muted-foreground">{t("to")}</span>
          <bdi className="min-w-0 flex-1 basis-40 text-base font-semibold wrap-anywhere">
            {label}
          </bdi>
          <Button
            variant="outline"
            size="sm"
            disabled={!settled}
            onClick={() => readdress(draft.carry())}
          >
            {t("editAudience")}
          </Button>
        </div>
      )}
      {target.kind === "channel" && (
        <>
          <Field>
            <FieldLabel htmlFor={fieldId + "-title"}>{t("nameTopic")}</FieldLabel>
            <Input
              dir="auto"
              value={v.title}
              id={fieldId + "-title"}
              placeholder={suggested || t("autoTitle")}
              maxLength={120}
              onChange={(e) => change({ title: e.target.value })}
            />
          </Field>
          {readdress && settled && (
            <SimilarTopics
              channelId={target.channelId}
              proposed={v.title || suggested}
              onOpen={(id) => readdress(draft.carry(), id)}
            />
          )}
        </>
      )}
      {course && !v.body.includes(classLink) && (
        <Button
          variant="outline"
          size="sm"
          className="max-w-full self-start"
          onClick={() => pick({ kind: "class", label: course.courseName, text: classLink + " " })}
        >
          <LinkIcon aria-hidden />
          <bdi className="truncate">{t("includeClass", { course: course.courseName })}</bdi>
        </Button>
      )}
      {v.body.includes("/classes/") && (
        <p className="text-xs text-muted-foreground">{t("relatedHelp")}</p>
      )}
      <fieldset
        disabled={send.isPending}
        className="flex min-w-0 flex-col gap-1 rounded-xl border bg-background p-2 max-md:p-1 focus-within:border-ring"
      >
        {v.quote && (
          <div className="flex items-center gap-2 rounded-md bg-muted px-2 py-1 text-sm">
            <span dir="auto" className="line-clamp-2 min-w-0 flex-1 wrap-anywhere">
              {v.quote.passage}
            </span>
            <Button
              variant="ghost"
              size="icon"
              aria-label={t("removeQuote")}
              onClick={() => change({ quote: null })}
            >
              <XIcon aria-hidden />
            </Button>
          </div>
        )}
        {v.poll && (
          <div className="flex min-w-0 items-center gap-1">
            <Button
              variant="secondary"
              className="min-w-0 flex-1 justify-start"
              onClick={() => show("poll")}
            >
              <ChartNoAxesColumnIcon aria-hidden />
              <bdi className="truncate">{v.poll.question}</bdi>
            </Button>
            <Button
              variant="ghost"
              size="icon"
              aria-label={t("removePoll")}
              onClick={() => change({ poll: null })}
            >
              <XIcon aria-hidden />
            </Button>
          </div>
        )}
        {(v.mentions.length > 0 || v.everyone) && (
          <div className="flex flex-wrap items-center gap-1 text-xs">
            <span>{t("alertPeople")}</span>
            {v.mentions.map((person) => (
              <Button
                key={person}
                size="xs"
                variant="secondary"
                aria-label={t("removeMention", { name: name(person) })}
                onClick={() => change({ mentions: v.mentions.filter((i) => i !== person) })}
              >
                {name(person)}
                <XIcon aria-hidden />
              </Button>
            ))}
            {v.everyone && (
              <Button variant="secondary" size="sm" onClick={() => change({ everyone: false })}>
                {t("everyoneAlert", { total: participants.length - 1 })}
                <XIcon aria-hidden />
              </Button>
            )}
          </div>
        )}
        {dragging && <output className="p-2">{t("drop")}</output>}
        <section
          className="relative max-h-[min(19dvh,12rem)] min-w-0 overflow-y-auto overscroll-contain p-1 empty:hidden [@media(max-height:500px)]:max-h-12"
          aria-label={t("previewFiles")}
        >
          <Media
            files={v.files}
            change={(files) => {
              if (send.error && files.length < v.files.length) send.reset();
              change({ files });
            }}
          />
          {uploads.status}
        </section>
        {options}
        {phone && tools}
        <div className={cn("flex flex-wrap items-center", phone ? "items-end" : "gap-0.5")}>
          {phone && !recording && plus}
          <Textarea
            id={fieldId}
            ref={area}
            data-start={readdress && ""}
            dir="auto"
            aria-label={to}
            aria-describedby={fieldId + "-help"}
            // A long title would wrap, and the empty box would not be one line.
            placeholder={target.kind === "topic" && !phone ? to : t("write")}
            onFocus={() => phone && expand(false)}
            className={cn(
              "resize-none rounded-none border-0 p-1 shadow-none focus-visible:ring-0 bg-transparent!",
              phone
                ? "max-h-[min(35dvh,11rem)] min-h-11 min-w-0 flex-1 py-2.5"
                : "max-h-[clamp(2.25rem,50dvh-8rem,11rem)] min-h-12 basis-full [@media(max-height:400px)]:min-h-9",
              phone && recording && "hidden",
            )}
            maxLength={8000}
            value={v.body}
            onSelect={(e) =>
              selected(e.currentTarget.selectionStart !== e.currentTarget.selectionEnd)
            }
            onPaste={(e) => {
              if (e.clipboardData.files.length) {
                e.preventDefault();
                uploads.attach(e.clipboardData.files);
                return;
              }
              const text = e.clipboardData.getData("text/plain").trim();
              const path = schoolLink(text);
              if (path) {
                e.preventDefault();
                link(new URL(path, location.origin).href);
              }
            }}
            onKeyDown={keyDown}
            onBlur={() => type(false)}
            onChange={(e) => {
              const { value: body, selectionStart: end } = e.currentTarget;
              const match = /(?:^|\s)([@#$/])([^\s@#$/]{0,50})$/u.exec(body.slice(0, end));
              const symbol = match?.[1],
                query = match?.[2] ?? "";
              complete(symbol ? { symbol, query, end, start: end - query.length - 1 } : null);
              highlight(0);
              change({
                body,
                mentions: v.mentions.filter((i) => body.includes("@" + name(i))),
                everyone: v.everyone && body.includes("@" + t("everyone")),
              });
              type(!!body);
            }}
          />
          {!phone && (
            <>
              {tools}
              {!recording && (
                <>
                  {plus}
                  <FileTools attach={uploads.attach} named={false} />
                </>
              )}
            </>
          )}
          {/* On a phone Send takes the microphone's place once there is something to send. */}
          {(!phone || empty || recording) && (
            <Recorder attach={uploads.attach} recording={recording} setRecording={record} />
          )}
          {!phone && !recording && (
            <>
              <Button
                size="icon"
                variant="ghost"
                title={t("mention")}
                aria-label={t("mention")}
                onClick={() => ask("@")}
              >
                <AtSignIcon aria-hidden />
              </Button>
              <Button
                size="icon"
                variant="ghost"
                title={t("createPoll")}
                aria-label={t("createPoll")}
                onClick={() => show("poll")}
              >
                <ChartNoAxesColumnIcon aria-hidden />
              </Button>
              <Button
                variant="ghost"
                size="icon"
                title={t("sendOptions")}
                aria-label={t("sendOptions")}
                onClick={() => show("delivery")}
              >
                {v.silent ? <BellOffIcon aria-hidden /> : <ClockIcon aria-hidden />}
              </Button>
            </>
          )}
          {!recording && (!phone || !empty) && (
            <Button
              className="ms-auto min-h-9 max-md:size-11"
              aria-label={send.isPending ? t("sending") : v.scheduledAt ? t("schedule") : t("send")}
              disabled={disabled}
              onClick={() => submit()}
            >
              <span className="max-md:hidden">
                {send.isPending ? t("sending") : v.scheduledAt ? t("schedule") : t("send")}
              </span>
              <SendIcon aria-hidden className="rtl:-scale-x-100" />
            </Button>
          )}
        </div>
        {(v.scheduledAt || v.silent) && (
          <Button
            variant="secondary"
            className="h-auto max-w-full justify-start text-start whitespace-normal"
            onClick={() => show("delivery")}
          >
            {v.silent && t("silent")}{" "}
            {v.scheduledAt && (
              <>
                {t("sendAt")} <bdi>{scheduledTime(v.scheduledAt)}</bdi>
              </>
            )}
          </Button>
        )}
      </fieldset>
      {readdress && (
        <details className="text-sm">
          <summary className="cursor-pointer py-1 wrap-anywhere text-muted-foreground hover:underline">
            {channel
              ? t("seenIn", { count: participants.length, name: channelName(channel.id) })
              : t("seenBy", {
                  people: new Intl.ListFormat(i18n.language).format(
                    participants.filter((id) => id !== d.viewerId).map(name),
                  ),
                })}
          </summary>
          {channel && <HistoryNote channel={channel} />}
          <People ids={participants} />
        </details>
      )}
      <p id={fieldId + "-help"} className={expanded ? "text-xs text-muted-foreground" : "sr-only"}>
        {t("mentionHelp")} {touch ? t("enterAddsLine") : enterSends ? t("newLine") : t("enterHelp")}
      </p>
      {draft.temporary ? (
        <p className="px-1 text-xs text-muted-foreground">{t("temporaryDraft")}</p>
      ) : (
        draft.volatile && <ErrorText>{t("noStorage")}</ErrorText>
      )}
      {badMention && <ErrorText>{t("changeBefore")}</ErrorText>}
      {timing && <ErrorText>{t(timing)}</ErrorText>}
      {badPoll && (
        <div className="flex flex-wrap items-center gap-2">
          <ErrorText>{badPoll}</ErrorText>
          <Button variant="outline" onClick={() => show("poll")}>
            {t("editPoll")}
          </Button>
        </div>
      )}
      {draft.conflict && (
        <div className="flex flex-wrap items-center gap-2">
          <ErrorText>{t(draft.waiting ? "draftWaiting" : "draftChanged")}</ErrorText>
          <Button onClick={() => draft.choose(true)}>{t("keepMine")}</Button>
          <Button variant="outline" onClick={() => draft.choose(false)}>
            {t("useOther")}
          </Button>
        </div>
      )}
      {draft.changed && (!draft.merged || !empty) && (
        <div className="flex flex-wrap items-center gap-2">
          <ErrorText>
            {draft.merged ? t("reviewMerged", { name: label }) : t("checkAudience")}
          </ErrorText>
          <Button variant="outline" onClick={() => show("audience")}>
            {t("audience")}
          </Button>
        </div>
      )}
      <Failure error={send.error} />
      {panel === "link" && <InsertLink {...reference} insert={insert} close={() => show(null)} />}
      {panel === "emoji" && (
        <EmojiPicker
          close={() => show(null)}
          pick={(emoji) => {
            show(null);
            insert(emoji);
          }}
        />
      )}
      {panel === "poll" && (
        <PollEditor
          participants={participants}
          poll={v.poll}
          save={(poll) => change({ poll })}
          close={() => show(null)}
        />
      )}
      {panel === "delivery" && (
        <Modal title={t("sendOptions")} close={() => show(null)}>
          <Check checked={v.silent} label={t("silent")} set={(silent) => change({ silent })} />
          <DateTime
            label={t("sendAt")}
            iso={v.scheduledAt}
            set={(scheduledAt) => change({ scheduledAt })}
          />
          {timing && <ErrorText>{t(timing)}</ErrorText>}
          <div className="flex justify-end gap-2">
            {v.scheduledAt && (
              <Button variant="ghost" onClick={() => change({ scheduledAt: null })}>
                {t("resetSchedule")}
              </Button>
            )}
            <Button onClick={() => show(null)}>{t("ok")}</Button>
          </div>
        </Modal>
      )}
      {panel === "confirm" && (
        <Modal
          title={t("broadConfirm", { count: participants.length - 1, name: label })}
          close={() => show(null)}
        >
          <People ids={participants.filter((id) => id !== d.viewerId)} />
          <Button onClick={() => submit(true)}>{t("send")}</Button>
        </Modal>
      )}
      {panel === "audience" && (
        <Modal title={label} description={reach(participants.length)} close={() => show(null)}>
          <People ids={participants} />
          <Button
            onClick={() => {
              draft.confirm();
              show(null);
            }}
          >
            {t("confirmed")}
          </Button>
        </Modal>
      )}
    </div>
  );
}
