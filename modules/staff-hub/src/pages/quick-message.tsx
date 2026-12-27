import { useRef, useState } from "react";
import { HashIcon, XIcon } from "lucide-react";
import { useTranslation } from "react-i18next";
import type { PersonId } from "@school-os/contract";
import { Button } from "@school-os/ui/components/button";
import {
  Command,
  CommandEmpty,
  CommandGroup,
  CommandInput,
  CommandItem,
  CommandList,
} from "@school-os/ui/components/command";
import { draftKey, type Moved } from "../draft.ts";
import { useInbox } from "../hooks.ts";
import { Composer, type Destination } from "./composer.tsx";
import {
  Check,
  Failure,
  Loading,
  Modal,
  PersonLine,
  StaffOnly,
  matches,
  useHub,
  useStart,
  useText,
} from "./parts.tsx";

/** A channel or people, never both. */
type To =
  | { kind: "topic"; id: string }
  | { kind: "channel"; id: string }
  | { kind: "direct"; people: PersonId[] };

/** The most people in one group chat, as the contract has it. */
const MOST = 30;

function Who({ initial, choose }: { initial: PersonId[]; choose: (to: To) => void }) {
  const { t: root } = useTranslation();
  const { d, t, channelName, name, matchPerson } = useHub();
  const [several, writeToSeveral] = useState(initial.length > 1);
  const [picked, pick] = useState(several ? initial : []);
  const [query, search] = useState("");
  const input = useRef<HTMLInputElement>(null);
  useStart(input);
  const [limit, show] = useState(12);
  const only = /^\s*[#@]/u.exec(query)?.[0].trim();
  const words = query.replace(/^\s*[#@]/u, "");
  const channels =
    several || only === "@"
      ? []
      : d.channels.filter(
          (c) => c.joined && c.canStart && matches(channelName(c.id) + " " + c.purpose, words),
        );
  const matching = matchPerson(words);
  const people =
    only === "#" || !d.preferences.acceptDirect
      ? []
      : d.people.filter((p) => p.acceptDirect && p.id !== d.viewerId && matching(p));
  const toggle = (id: PersonId) =>
    pick(picked.includes(id) ? picked.filter((v) => v !== id) : [...picked, id]);
  return (
    <div className="flex min-w-0 flex-col gap-3">
      <Command
        className="h-auto overflow-visible p-0"
        filter={false}
        query={query}
        onQueryChange={(text) => {
          search(text);
          show(12);
        }}
        onLoadMore={() => {
          if (people.length > limit) show(limit + 24);
        }}
        announcement={(change) =>
          change.type !== "results"
            ? null
            : change.count
              ? root("palette.results", { count: change.count })
              : t("noMatches")
        }
      >
        <p aria-hidden className="px-1 font-medium">
          {t("who")}
        </p>
        <CommandInput
          ref={input}
          data-start
          dir="auto"
          autoComplete="off"
          aria-label={t("who")}
          placeholder={t("whoExample")}
        />
        <p className="px-1 py-1 text-xs text-muted-foreground">
          {several ? t("severalHelp") : t("whoHelp")}
        </p>
        {picked.length > 0 && (
          <div className="flex flex-wrap gap-1 p-1">
            {picked.map((id) => (
              <Button key={id} variant="secondary" size="sm" onClick={() => toggle(id)}>
                <bdi>{name(id)}</bdi>
                <XIcon aria-label={t("remove")} />
              </Button>
            ))}
          </div>
        )}
        <CommandEmpty>{t("noMatches")}</CommandEmpty>
        <CommandList className="max-h-[45dvh] overscroll-contain">
          {channels.length > 0 && (
            <CommandGroup heading={t("channelsSee")}>
              {channels.map((c) => (
                <CommandItem
                  key={c.id}
                  value={"channel:" + c.id}
                  label={channelName(c.id)}
                  onSelect={() => choose({ kind: "channel", id: c.id })}
                >
                  <span className="grid size-9 shrink-0 place-items-center rounded-lg bg-muted">
                    <HashIcon aria-hidden />
                  </span>
                  <span className="min-w-0 flex-1 text-start">
                    <bdi className="block truncate font-medium">{channelName(c.id)}</bdi>
                    <span className="block text-xs text-muted-foreground">
                      {t("channelPeople", { count: c.members.length })}
                    </span>
                  </span>
                </CommandItem>
              ))}
            </CommandGroup>
          )}
          {people.length > 0 && (
            <CommandGroup heading={t("peopleSee")}>
              {people.slice(0, limit).map((p) => {
                const chosen = picked.includes(p.id);
                return (
                  <CommandItem
                    key={p.id}
                    value={"person:" + p.id}
                    label={name(p.id)}
                    data-checked={chosen}
                    disabled={!chosen && picked.length >= MOST}
                    onSelect={() => {
                      if (!several) {
                        choose({ kind: "direct", people: [p.id] });
                        return;
                      }
                      toggle(p.id);
                      search("");
                    }}
                  >
                    <PersonLine person={p} />
                    {chosen && <span className="sr-only">{t("selected")}</span>}
                  </CommandItem>
                );
              })}
            </CommandGroup>
          )}
        </CommandList>
      </Command>
      {picked.length >= MOST && <output>{t("peopleLimit", { total: MOST })}</output>}
      {d.preferences.acceptDirect ? (
        <Check
          label={t("several")}
          checked={several}
          set={(on) => {
            writeToSeveral(on);
            pick([]);
          }}
        />
      ) : (
        <p>{t("directOff")}</p>
      )}
      {several && (
        <Button
          disabled={!picked.length}
          onClick={() => choose({ kind: "direct", people: picked })}
        >
          {t("continue")}
        </Button>
      )}
    </div>
  );
}

export function NewMessage({
  initialChannel,
  initialPeople = [],
  close,
  onSent,
  sectionId,
}: {
  sectionId?: string | undefined;
  initialChannel?: string | undefined;
  initialPeople?: PersonId[];
  close: () => void;
  onSent?: (topicId: string, channelId: string | null) => void;
}) {
  const { d, t, channelName, channels, name } = useHub();
  const [to, choose] = useState<To | undefined>(
    initialChannel
      ? { kind: "channel", id: initialChannel }
      : initialPeople.length
        ? { kind: "direct", people: initialPeople }
        : undefined,
  );
  const [last, remember] = useState<PersonId[]>([]);
  const [moved, move] = useState<Moved>();
  const topicId = to?.kind === "topic" ? to.id : undefined;
  const topics = useInbox({ topicId, filter: "recent" }, !!topicId);
  const change = () => {
    remember(to?.kind === "direct" ? to.people : []);
    choose(undefined);
  };
  const find = (): Destination | undefined => {
    switch (to?.kind) {
      case undefined:
        return undefined;
      case "topic": {
        const topic = topics.data?.topics.find((row) => row.id === to.id);
        const channel = topic?.channelId ? channels.get(topic.channelId) : undefined;
        if (!topic?.canReply || !channel) return undefined;
        return {
          channel,
          target: { kind: "topic", topicId: topic.id, audience: topic.audience },
          label: channelName(channel.id) + " · " + topic.title,
          participants: topic.participants.length ? topic.participants : channel.members,
        };
      }
      case "channel": {
        const channel = channels.get(to.id);
        if (!channel?.canStart) return undefined;
        return {
          channel,
          target: { kind: "channel", channelId: channel.id, audience: channel.audience, title: "" },
          label: channelName(channel.id),
          participants: channel.members,
        };
      }
      case "direct": {
        const open = (id: PersonId) => d.people.some((p) => p.id === id && p.acceptDirect);
        if (!d.preferences.acceptDirect || !to.people.every(open)) return undefined;
        return {
          channel: undefined,
          target: { kind: "direct", recipients: to.people },
          label: to.people.map(name).join(" · "),
          participants: [d.viewerId, ...to.people],
        };
      }
      default:
        return to satisfies never;
    }
  };
  if (!d.policy.enabled) return <p>{t("unavailable")}</p>;
  if (!to) return <Who initial={last} choose={choose} />;
  if (topicId && topics.isPending) return <Loading />;
  const destination = find();
  if (!destination)
    return (
      <>
        {topicId && topics.error ? (
          <Failure error={topics.error} retry={topics.refetch} />
        ) : (
          <p role="alert">{t("missing")}</p>
        )}
        <Button onClick={change}>{t("editAudience")}</Button>
      </>
    );
  return (
    <Composer
      {...destination}
      sectionId={sectionId}
      confirmSent={!onSent}
      key={draftKey(destination.target)}
      moved={moved}
      onSent={(id) => {
        close();
        if (id) onSent?.(id, destination.channel?.id ?? null);
      }}
      readdress={(typed, topic) => {
        move(typed);
        if (topic) choose({ kind: "topic", id: topic });
        else change();
      }}
    />
  );
}

/** Opening from grade entry leaves the route and all the teacher's work in place. */
export default function QuickMessage({ context, close }: { context: string; close: () => void }) {
  const t = useText();
  return (
    <Modal title={t("newStaff")} close={close} ownFocus>
      <StaffOnly>
        <NewMessage sectionId={context.match(/^\/classes\/([\w-]+)(?:\/|$)/u)?.[1]} close={close} />
      </StaffOnly>
    </Modal>
  );
}
