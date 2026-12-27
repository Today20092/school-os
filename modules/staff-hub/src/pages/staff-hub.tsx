import {
  lazy,
  Suspense,
  useContext,
  useEffect,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { useNavigate } from "@tanstack/react-router";
import {
  ArrowLeftIcon,
  BellIcon,
  HashIcon,
  ListFilterIcon,
  PanelLeftCloseIcon,
  PanelLeftOpenIcon,
  PlusIcon,
  SearchIcon,
  SettingsIcon,
  SquarePenIcon,
  XIcon,
} from "lucide-react";
import type { HubAddress, HubFilter, PersonId } from "@school-os/contract";
import { Button } from "@school-os/ui/components/button";
import { ToggleGroup, ToggleGroupItem } from "@school-os/ui/components/toggle-group";
import { InputGroup, InputGroupAddon, InputGroupInput } from "@school-os/ui/components/input-group";
import { cn } from "@school-os/ui/lib/utils";
import { draftKey, forgetDraft } from "../draft.ts";
import { StaffStatus, useDraftList, usePending } from "../hooks.ts";
import { Conversation } from "./conversation.tsx";
import { Activity, SearchFilters, Topics } from "./inbox.tsx";
import { MessageMenu } from "./message.tsx";
import { NewMessage } from "./quick-message.tsx";
import { Failure, Loading, Modal, StaffOnly, touchSizes, useHub, useText } from "./parts.tsx";
import { Front, Places } from "./places.tsx";
import type { Panel } from "./settings.tsx";

const Settings = lazy(() => import("./settings.tsx"));
type Route = {
  person?: string | undefined;
  topic?: string | undefined;
  message?: string | undefined;
  channel?: string | undefined;
  view?: "activity" | "all" | "mentions" | "alerts" | undefined;
};
type Popup =
  | Panel
  | { kind: "compose"; channelId?: string | undefined; people?: PersonId[] }
  | { kind: "filter" }
  | { kind: "drafts" };

const chips = ["open", "unread", "saved", "resolved"] as const;

export function StaffHubPage(props: Route) {
  return (
    <StaffOnly>
      <Hub {...props} />
    </StaffOnly>
  );
}

// Keep the two panes mounted through focus and width changes. Resizing should not rerender
// every message, clear an unsent draft, or lose the position in a long conversation list.
function Panes({
  list,
  children,
  focused,
}: {
  list: ReactNode;
  children: ReactNode;
  focused: boolean;
}) {
  const t = useText();
  const id = useId();
  const key = "school-os:hub-list-width";
  const [width, resize] = useState(() => {
    try {
      const value = Number(localStorage.getItem(key));
      if (Number.isInteger(value) && value >= 17 && value <= 32) return value;
    } catch {
      /* Site storage can be blocked. */
    }
    return 21;
  });
  const change = (value: number) => resize(Math.min(32, Math.max(17, Math.round(value))));
  useEffect(() => {
    const timer = setTimeout(() => {
      try {
        localStorage.setItem(key, String(width));
      } catch {
        /* Size lasts for this visit. */
      }
    }, 250);
    return () => clearTimeout(timer);
  }, [width]);
  return (
    <div
      className="flex min-h-0 min-w-0 flex-1 flex-col lg:grid lg:grid-rows-[minmax(0,1fr)]"
      style={{
        gridTemplateColumns: focused
          ? "minmax(0,1fr)"
          : `minmax(17rem,min(${width}rem,100% - 25rem)) minmax(0,1fr)`,
      }}
    >
      <div
        id={id}
        className={cn(
          "relative hidden min-h-0 min-w-0 flex-col bg-background lg:flex lg:border-e",
          focused && "lg:hidden",
        )}
      >
        {list}
        <div className="absolute top-1/2 -end-1.5 z-10 hidden h-20 w-3 -translate-y-1/2 rounded-full focus-within:ring-2 focus-within:ring-ring lg:block">
          <input
            type="range"
            min={17}
            max={32}
            value={width}
            aria-label={t("listWidth")}
            title={t("resizeHelp")}
            aria-controls={id}
            className="peer absolute inset-0 h-full w-full cursor-col-resize touch-none opacity-0"
            onChange={(e) => change(e.currentTarget.valueAsNumber)}
            onDoubleClick={() => resize(21)}
            onPointerDown={(e) => {
              if (e.isPrimary && e.button === 0) {
                e.preventDefault();
                e.currentTarget.focus({ preventScroll: true });
                e.currentTarget.setPointerCapture(e.pointerId);
              }
            }}
            onPointerMove={(e) => {
              const bar = e.currentTarget;
              const panel = document.getElementById(id);
              if (!bar.hasPointerCapture(e.pointerId) || !panel) return;
              const bounds = panel.getBoundingClientRect();
              const pixels = bar.matches(":dir(rtl)")
                ? bounds.right - e.clientX
                : e.clientX - bounds.left;
              change(pixels / parseFloat(getComputedStyle(document.documentElement).fontSize));
            }}
          />
          <span className="pointer-events-none mx-auto block h-full w-1 rounded-full bg-border peer-hover:bg-primary peer-focus-visible:bg-primary" />
        </div>
      </div>
      {children}
    </div>
  );
}

function Hub({ topic, message, channel, view, person }: Route) {
  const { t, d, channelName, channels } = useHub();
  const navigate = useNavigate();
  const [popup, set] = useState<Popup | null>(null);
  const [search, find] = useState("");
  const [phrase, commit] = useState("");
  const [filter, filterBy] = useState<HubFilter>({});
  const pending = usePending();
  const [showPending, revealPending] = useState(false);
  const waiting = pending.length > 0;
  useEffect(() => {
    // The queue also contains calls in flight. Leave the toolbar still on fast sends.
    const timer = setTimeout(() => revealPending(waiting), waiting ? 300 : 0);
    return () => clearTimeout(timer);
  }, [waiting]);
  const live = useContext(StaffStatus);
  const alerts = live?.alerts ? t("alertsTotal", { n: live.alerts }) : t("alerts");
  const previous = useRef<Route[]>([]);
  const [selection, highlight] = useState<{ id: string; passage: string } | null>(null);
  const c = channel ? channels.get(channel) : undefined;
  const [show, showing] = useState<(typeof chips)[number]>("open");
  const [seen, saw] = useState<string | undefined>(undefined);
  const expanded = !!(topic || message);
  const [focus, focusOnly] = useState(false);
  const focused = focus && expanded;
  const current = view === "alerts" || view === "mentions" ? view : (filter.filter ?? "all");
  const hasSearch = !!(phrase || filter.authorId || filter.file || filter.from || filter.until);
  const feed =
    hasSearch ||
    ["alerts", "mentions", "groups", "saved", "reminders", "replies"].includes(current) ||
    (view === "activity" && current !== "all");
  const all = view === "all";
  const front = !expanded && !channel && !all && !feed && current === "all";
  const base = { channel, view };
  const go = (route: Route) => void navigate({ to: "/staff-hub", search: route });
  const recipient =
    person && d.preferences.acceptDirect
      ? d.people.find((p) => p.id === person && p.id !== d.viewerId && p.acceptDirect)
      : undefined;
  const close = () => {
    set(null);
    if (person) go(base);
  };
  const jump = (id: string, from?: string, passage?: string) => {
    highlight(passage ? { id, passage } : null);
    if (message === id) return;
    if (expanded)
      previous.current.push({ ...base, message: from ?? message, topic: from ? undefined : topic });
    else previous.current = [];
    go({ ...base, message: id });
  };
  const chat = (id: PersonId) => set({ kind: "compose", people: [id] });
  const back = () => go((message && previous.current.pop()) || base);
  const reset = () => {
    filterBy({});
    find("");
    commit("");
  };
  const clear = () => {
    reset();
    go({ channel });
  };
  const destination = (id: string | undefined, topicId?: string) => {
    reset();
    go({ channel: id, topic: topicId });
  };
  const places = {
    open: (to: Route) => {
      previous.current = [];
      reset();
      go(to);
    },
    channel: (id: string) => destination(id),
    front: () => destination(undefined),
    all: () => {
      reset();
      go({ view: "all" });
    },
    browse: () => set({ kind: "browse" }),
    write: () => set({ kind: "compose" }),
  };
  const open = (id: string, nextChannel?: string | null) => {
    previous.current = [];
    if (nextChannel !== undefined && nextChannel !== channel) {
      destination(nextChannel ?? undefined, id);
    } else {
      go({ ...base, topic: id });
    }
  };
  const resume = (address: HubAddress): void => {
    switch (address.kind) {
      case "topic":
        close();
        open(address.topicId);
        break;
      case "channel":
        set({ kind: "compose", channelId: address.channelId });
        break;
      case "direct":
        set({ kind: "compose", people: address.recipients });
        break;
      default:
        address satisfies never;
    }
  };
  /** The channel on screen, also when a link opened only the conversation. */
  const inside = c ?? (expanded && seen ? channels.get(seen) : undefined);
  const compose = () =>
    set({ kind: "compose", channelId: inside?.canStart ? inside.id : undefined });
  // Stable handlers, so memoised rows and messages skip redraws when the page state changes.
  const handlers = useRef({ open, jump, chat });
  useLayoutEffect(() => {
    handlers.current = { open, jump, chat };
  });
  const props = useMemo(
    () => ({
      open: (id: string, nextChannel?: string | null) => handlers.current.open(id, nextChannel),
      jump: (id: string, from?: string, passage?: string) =>
        handlers.current.jump(id, from, passage),
      chat: (id: PersonId) => handlers.current.chat(id),
    }),
    [],
  );
  const query: HubFilter = {
    ...filter,
    channelId: c?.id,
    filter: current,
    phrase: phrase.trim() || undefined,
  };
  useEffect(() => {
    const timer = setTimeout(() => commit(search), 100);
    return () => clearTimeout(timer);
  }, [search]);
  // One input for every view, so typing never moves it. Its own line on narrow screens.
  const searchBar = (
    <div className="order-last flex w-full min-w-0 items-center gap-1.5 lg:order-none lg:w-72">
      <InputGroup className="min-w-0 flex-1">
        <InputGroupInput
          type="search"
          dir="auto"
          aria-label={t("search")}
          placeholder={c ? t("searchInside") : t("search")}
          maxLength={150}
          value={search}
          onChange={(e) => {
            find(e.target.value);
            if (expanded) go(base);
          }}
          onKeyDown={(e) => {
            if (e.key === "Enter") {
              commit(search);
              go(base);
            }
          }}
        />
        <InputGroupAddon>
          <SearchIcon aria-hidden />
        </InputGroupAddon>
      </InputGroup>
      {hasSearch && (
        <Button size="sm" variant="secondary" onClick={clear}>
          <XIcon aria-hidden />
          {t("clear")}
        </Button>
      )}
      <Button
        size="icon"
        variant={hasSearch ? "secondary" : "outline"}
        title={t("filters")}
        aria-label={t("filters")}
        onClick={() => set({ kind: "filter" })}
      >
        <ListFilterIcon aria-hidden />
      </Button>
    </div>
  );
  const due = !!live?.reminders && current !== "reminders" && (
    <Button
      size="sm"
      variant="outline"
      className="self-start"
      onClick={() => {
        reset();
        filterBy({ filter: "reminders" });
        go({});
      }}
    >
      {t("dueReminders", { n: live.reminders })}
    </Button>
  );
  const heading = phrase
    ? t("resultsFor", { query: phrase })
    : current !== "all"
      ? t(current)
      : all
        ? t("allConversations")
        : c
          ? channelName(c.id)
          : t("conversations");
  // A place: a channel, all conversations or results. Back returns to the front page.
  const place = (
    <section className="flex h-full min-h-0 min-w-0 flex-col">
      <div className="flex min-h-14 flex-wrap items-center gap-2 border-b px-2 py-2 sm:px-4">
        <Button
          size="icon"
          variant="ghost"
          className="size-11 sm:size-8"
          aria-label={t("back")}
          title={t("back")}
          onClick={places.front}
        >
          <ArrowLeftIcon aria-hidden className="rtl:rotate-180" />
        </Button>
        <h2 className="min-w-44 flex-1 truncate text-base font-semibold">
          <bdi>{heading}</bdi>
        </h2>
        {c && !feed && (
          <>
            <Button
              variant="link"
              className="min-h-11 px-1"
              onClick={() => set({ kind: "channel", id: c.id })}
            >
              <HashIcon aria-hidden />
              {t("channelMembers", { n: c.members.length })}
            </Button>
            {c.canStart && (
              <Button variant="outline" size="sm" className="min-h-11 sm:min-h-8" onClick={compose}>
                <PlusIcon aria-hidden />
                {t("newTopic")}
              </Button>
            )}
          </>
        )}
      </div>
      {feed ? (
        <section
          aria-label={heading}
          // oxlint-disable-next-line jsx-a11y/no-noninteractive-tabindex -- a scroll area must be reachable by keyboard when its buttons are inert behind a dialog
          tabIndex={0}
          className="min-h-0 min-w-0 flex-1 overflow-y-auto overscroll-contain px-4 focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring sm:px-5"
        >
          {current === "unread" && (
            <p className="py-2 text-xs text-muted-foreground">
              {t("quietBriefing", { n: live?.unread ?? 0 })}
            </p>
          )}
          <Activity {...props} key={JSON.stringify(query)} filter={query} active={!expanded} />
        </section>
      ) : (
        <section
          aria-label={heading}
          // oxlint-disable-next-line jsx-a11y/no-noninteractive-tabindex -- a scroll area must be reachable by keyboard when its buttons are inert behind a dialog
          tabIndex={0}
          className="mx-auto min-h-0 w-full max-w-3xl min-w-0 flex-1 overflow-y-auto overscroll-contain focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring"
        >
          {all && current === "all" && (
            <div className="px-4 py-3">
              <ToggleGroup
                aria-label={t("showWhich")}
                variant="outline"
                className="flex-wrap"
                value={[show]}
                onValueChange={(v: string[]) => {
                  const next = chips.find((item) => item === v[0]);
                  if (next) showing(next);
                }}
              >
                {chips.map((item) => (
                  <ToggleGroupItem key={item} value={item} className="min-h-11 sm:min-h-8">
                    {t(item === "open" ? "openOnes" : item)}
                  </ToggleGroupItem>
                ))}
              </ToggleGroup>
            </div>
          )}
          {all && current === "all" && show === "saved" ? (
            <div className="px-4">
              <Activity {...props} filter={{ filter: "saved" }} active />
            </div>
          ) : (
            <Topics
              key={JSON.stringify([channel, current, all && show])}
              filter={{
                channelId: c?.id,
                filter:
                  current !== "all" ? current : all && show !== "open" ? show : ("all" as const),
              }}
              current={topic}
              open={props.open}
            />
          )}
          {c && current === "all" && (
            <Topics
              key={"resolved:" + c.id}
              heading={t("resolved")}
              filter={{ channelId: c.id, filter: "resolved" }}
              current={topic}
              open={props.open}
            />
          )}
        </section>
      )}
    </section>
  );
  if (!d.policy.enabled)
    return (
      <div className="flex flex-col items-start gap-3 p-6">
        <h1 className="text-xl font-semibold">{t("hub")}</h1>
        <p>{t("unavailable")}</p>
        {d.canConfigure && (
          <>
            <Button onClick={() => set({ kind: "policy" })}>{t("policy")}</Button>
            {popup?.kind === "policy" && (
              <Suspense fallback={<Loading />}>
                <Settings panel={popup} close={close} choose={set} destination={destination} />
              </Suspense>
            )}
          </>
        )}
      </div>
    );
  return (
    <div
      data-staff-hub={expanded ? "conversation" : ""}
      // At large text the header can fill a phone; the front page then scrolls as a whole (issue 937).
      className={cn(
        "flex min-w-0 flex-1 flex-col",
        front ? "min-h-0 overflow-y-auto overscroll-contain" : "min-h-48",
        touchSizes,
      )}
    >
      <header
        className={cn(
          "flex min-w-0 flex-wrap items-center gap-1 border-b px-3 py-3 sm:gap-2 sm:px-5",
          expanded && "hidden lg:[@media(min-height:26rem)]:flex",
        )}
      >
        <h1 className="me-auto min-w-0 truncate text-lg font-semibold tracking-tight sm:text-xl">
          {t("hub")}
        </h1>
        {searchBar}
        {expanded && (
          <Button
            size="icon"
            variant="ghost"
            className="hidden lg:inline-flex"
            onClick={() => focusOnly(!focused)}
            aria-label={t("focusMode")}
            title={t(focused ? "showList" : "focusMode")}
            aria-pressed={focused}
          >
            {focused ? (
              <PanelLeftOpenIcon aria-hidden className="rtl:-scale-x-100" />
            ) : (
              <PanelLeftCloseIcon aria-hidden className="rtl:-scale-x-100" />
            )}
          </Button>
        )}
        <Button
          size="icon"
          variant="ghost"
          className="relative"
          title={alerts}
          aria-label={alerts}
          onClick={() => {
            reset();
            go({ view: "alerts" });
          }}
        >
          <BellIcon aria-hidden />
          {!!live?.alerts && (
            <span
              aria-hidden
              className="absolute end-0 top-0 rounded-full bg-primary px-1 text-xs text-primary-foreground tabular-nums"
            >
              {live.alerts}
            </span>
          )}
        </Button>
        <Button
          size="icon"
          variant="ghost"
          title={t("settings")}
          aria-label={t("settings")}
          onClick={() => set({ kind: "preferences" })}
        >
          <SettingsIcon aria-hidden />
        </Button>
        <MessageMenu
          label={t("more")}
          actions={[
            {
              label: t("catchUp"),
              run: () => {
                find("");
                commit("");
                filterBy({ filter: "unread" });
                go({ view: "activity" });
              },
            },
            { label: t("browseChannels"), run: () => set({ kind: "browse" }) },
            d.canCreate && { label: t("newChannel"), run: () => set({ kind: "create" }) },
            { label: t("drafts"), run: () => set({ kind: "drafts" }) },
            { label: t("openOutbox"), run: () => set({ kind: "outbox" }) },
            d.canReview && { label: t("review"), run: () => set({ kind: "reports" }) },
            d.canConfigure && { label: t("policy"), run: () => set({ kind: "policy" }) },
          ]}
        />
        {/* On a phone's list it sits above the bottom menu; with a topic open this header is away. */}
        <div data-dock={expanded ? undefined : ""}>
          <Button className="min-h-9 max-md:h-12 max-md:w-full" onClick={compose}>
            <SquarePenIcon aria-hidden data-icon="inline-start" />
            {t("newMessage")}
          </Button>
        </div>
        {due}
      </header>
      {waiting && showPending && (
        <output className="flex items-center justify-between gap-2 border-b bg-muted px-3 py-1 text-sm">
          {t("waiting")}
          <Button size="sm" variant="outline" onClick={() => set({ kind: "outbox" })}>
            {t("outbox")} ({pending.length})
          </Button>
        </output>
      )}
      {channel && !c ? (
        <div className="flex flex-col items-start gap-3 p-5">
          <p role="alert">{t("missing")}</p>
          <Button onClick={() => destination(undefined)}>{t("returnInbox")}</Button>
        </div>
      ) : front ? (
        <section
          aria-label={t("hub")}
          // oxlint-disable-next-line jsx-a11y/no-noninteractive-tabindex -- a scroll area must be reachable by keyboard when its buttons are inert behind a dialog
          tabIndex={0}
          className="min-h-32 flex-1 overflow-y-auto focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring"
        >
          <Front go={places} />
        </section>
      ) : (
        <Panes
          focused={focused}
          list={
            <Places
              go={places}
              members={(id) => set({ kind: "channel", id })}
              compose={(id) => set({ kind: "compose", channelId: id })}
              reading={expanded}
              channel={channel ?? (expanded ? seen : undefined)}
              topic={topic}
              all={all}
            />
          }
        >
          <div className="min-h-0 min-w-0 flex-1">
            {expanded ? (
              <Conversation
                topicId={topic}
                messageId={message}
                passage={selection && selection.id === message ? selection.passage : undefined}
                {...props}
                back={back}
                channelShown={saw}
              />
            ) : (
              place
            )}
          </div>
        </Panes>
      )}
      {person ? (
        <Modal title={t("newMessage")} close={close} ownFocus={!!recipient}>
          {recipient ? (
            <NewMessage
              key={recipient.id}
              initialPeople={[recipient.id]}
              close={close}
              onSent={(id) => go({ topic: id })}
            />
          ) : (
            <p role="alert">{t("noMatches")}</p>
          )}
        </Modal>
      ) : popup?.kind === "compose" ? (
        <Modal title={t("newMessage")} close={close} ownFocus>
          <NewMessage
            initialChannel={popup.channelId}
            initialPeople={popup.people ?? []}
            close={close}
            onSent={(id, sentTo) => open(id, channel ? sentTo : undefined)}
          />
        </Modal>
      ) : popup?.kind === "drafts" ? (
        <Drafts close={close} resume={resume} />
      ) : popup?.kind === "filter" ? (
        <SearchFilters
          value={{ ...filter, filter: current }}
          close={close}
          apply={(value) => {
            filterBy(value);
            close();
            go({ channel });
          }}
        />
      ) : (
        popup && (
          <Suspense fallback={<Loading />}>
            <Settings panel={popup} close={close} choose={set} destination={destination} />
          </Suspense>
        )
      )}
    </div>
  );
}

function Drafts({ resume, close }: { resume: (address: HubAddress) => void; close: () => void }) {
  const { t, channelName, title } = useHub();
  const drafts = useDraftList();
  const [deleting, confirm] = useState("");
  return (
    <Modal title={t("drafts")} description={t("draftsOnDevice")} close={close}>
      {drafts.isPending ? (
        <Loading />
      ) : drafts.error ? (
        <Failure error={drafts.error} retry={drafts.refetch} />
      ) : !drafts.data.length ? (
        <p>{t("noDrafts")}</p>
      ) : (
        <ul className="divide-y">
          {drafts.data.map((row, index) => {
            const address = row.address;
            const name =
              address.kind === "channel"
                ? channelName(address.channelId)
                : address.kind === "topic" && row.channelId
                  ? channelName(row.channelId) + " · " + title(row)
                  : title(row);
            const label = row.mergedInto ? t("mergedDraft", { n: index + 1, name }) : name;
            const key = draftKey(address);
            return (
              <li key={key} className="flex items-center gap-2 py-2">
                <Button
                  variant="ghost"
                  className="h-auto min-w-0 flex-1 justify-start text-start whitespace-normal"
                  onClick={() => resume(address)}
                >
                  <bdi className="wrap-anywhere">{label}</bdi>
                </Button>
                {deleting === key ? (
                  <>
                    <Button variant="ghost" onClick={() => confirm("")}>
                      {t("cancel")}
                    </Button>
                    <Button
                      variant="destructive"
                      onClick={() => {
                        forgetDraft(address);
                        confirm("");
                        void drafts.refetch();
                      }}
                    >
                      {t("discard")}
                    </Button>
                  </>
                ) : (
                  <Button
                    variant="outline"
                    size="sm"
                    aria-label={t("discardNamed", { name: label })}
                    onClick={() => confirm(key)}
                  >
                    {t("discard")}
                  </Button>
                )}
              </li>
            );
          })}
        </ul>
      )}
    </Modal>
  );
}
