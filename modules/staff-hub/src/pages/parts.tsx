import {
  createContext,
  use,
  useEffect,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
  type RefObject,
} from "react";
import { useTranslation } from "react-i18next";
import { CheckIcon, XIcon } from "lucide-react";
import {
  errorKind,
  type HubChannel,
  type HubDirectory,
  type HubPerson,
  type PersonId,
} from "@school-os/contract";
import { Avatar, AvatarFallback } from "@school-os/ui/components/avatar";
import { Button } from "@school-os/ui/components/button";
import { Checkbox } from "@school-os/ui/components/checkbox";
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogDescription,
  DialogClose,
} from "@school-os/ui/components/dialog";
import { Field, FieldLabel } from "@school-os/ui/components/field";
import { Input } from "@school-os/ui/components/input";
import {
  Select,
  SelectTrigger,
  SelectValue,
  SelectContent,
  SelectGroup,
  SelectItem,
} from "@school-os/ui/components/select";
import { Skeleton } from "@school-os/ui/components/skeleton";
import { ErrorText } from "@school-os/ui/components/error-text";
import { QueryError } from "@school-os/ui/components/query-error";
import { cn } from "@school-os/ui/lib/utils";
import { useDirectory } from "../hooks.ts";

export function useText() {
  return useTranslation(undefined, { keyPrefix: "staffHub" }).t;
}

function useIndex(directory: HubDirectory) {
  const t = useText();
  const { i18n } = useTranslation();
  const lang = i18n.language;
  // The clock moves on every reload. Read it when needed, so a reload with the same
  // people and channels does not redraw every message on screen.
  const clock = useRef(directory.now);
  useLayoutEffect(() => {
    clock.current = directory.now;
  }, [directory.now]);
  const {
    viewerId,
    policy,
    preferences,
    people: staff,
    channels: groups,
    canCreate,
    canConfigure,
    canReview,
    canRedact,
    canExport,
    timeZone,
    today,
  } = directory;
  return useMemo(() => {
    const d: HubDirectory = {
      viewerId,
      policy,
      preferences,
      people: staff,
      channels: groups,
      canCreate,
      canConfigure,
      canReview,
      canRedact,
      canExport,
      timeZone,
      today,
      get now() {
        return clock.current;
      },
    };
    const people = new Map(d.people.map((p) => [p.id, p]));
    const searchText = new Map(
      d.people.map((p) => [
        p.id,
        normalize([p.givenName, p.familyName, p.arabicName, p.title].join(" ")),
      ]),
    );
    /** Normalise the query once, then test each person's prepared text. */
    const matchPerson = (q: string) => {
      const parts = normalize(q).split(/\s+/);
      return (p: HubPerson) => {
        const text = searchText.get(p.id);
        return text !== undefined && parts.every((part) => text.includes(part));
      };
    };
    const channels = new Map(d.channels.map((c) => [c.id, c]));
    const label = (p: HubPerson) =>
      lang.startsWith("ar") && p.arabicName ? p.arabicName : `${p.givenName} ${p.familyName}`;
    const name = (id: PersonId) => {
      const p = people.get(id);
      return p ? label(p) : t("former");
    };
    const channelName = (id: string) =>
      id === "staff" ? t("allStaff") : (channels.get(id)?.name ?? t("channel"));
    const title = (topic: { title: string; participants: PersonId[]; channelId?: string | null }) =>
      topic.title ||
      (topic.channelId ? t("deleted") : "") ||
      topic.participants
        .filter((id) => id !== d.viewerId)
        .map(name)
        .join(lang.startsWith("ar") ? "، " : ", ") ||
      t("privateChat");
    const dates = new Intl.DateTimeFormat(lang, {
      timeZone: d.timeZone,
      day: "numeric",
      month: "short",
      year: "numeric",
    });
    const times = new Intl.DateTimeFormat(lang, {
      timeZone: d.timeZone,
      hour: "numeric",
      minute: "2-digit",
    });
    const dateOf = (at: string) => dates.format(new Date(at));
    const time = (at: string) => times.format(new Date(at));
    const scheduledTime = (at: string) => `${dateOf(at)} ${time(at)} · ${d.timeZone}`;
    const when = (at: string) => (dateOf(at) === dateOf(d.now) ? time(at) : dateOf(at));
    const reach = (count: number) => t("reach", { count });
    return {
      d,
      t,
      people,
      channels,
      matchPerson,
      name,
      title,
      channelName,
      dateOf,
      time,
      scheduledTime,
      when,
      reach,
    };
  }, [
    viewerId,
    policy,
    preferences,
    staff,
    groups,
    canCreate,
    canConfigure,
    canReview,
    canRedact,
    canExport,
    timeZone,
    today,
    t,
    lang,
  ]);
}
const Directory = createContext<ReturnType<typeof useIndex> | null>(null);
export function useHub() {
  const data = use(Directory);
  if (!data) throw new Error("A Staff Hub screen needs a directory.");
  return data;
}
function Provide({ data, children }: { data: HubDirectory; children: ReactNode }) {
  const value = useIndex(data);
  return <Directory value={value}>{children}</Directory>;
}
export function StaffOnly({ children }: { children: ReactNode }) {
  const { staff, directory: q } = useDirectory();
  const t = useText();
  if (!staff || (q.error && errorKind(q.error) === "forbidden"))
    return (
      <div className="p-6">
        <h1 className="text-xl font-semibold">{t("hub")}</h1>
        <p className="mt-2">{t("denied")}</p>
      </div>
    );
  if (q.error && !q.data)
    return <QueryError className="p-6" kind={errorKind(q.error)} onRetry={q.refetch} />;
  if (!q.data) return <Loading />;
  return <Provide data={q.data}>{children}</Provide>;
}
export function Loading() {
  const t = useText();
  return (
    <output className="flex flex-col gap-3 p-5">
      <span className="sr-only">{t("loading")}</span>
      <Skeleton className="h-6 w-1/3" />
      <Skeleton className="h-4 w-3/4" />
      <Skeleton className="h-4 w-1/2" />
    </output>
  );
}

export function Failure({ error, retry }: { error: unknown; retry?: () => unknown }) {
  const { t } = useTranslation();
  if (!error) return null;
  const kind = errorKind(error);
  if (retry) return <QueryError kind={kind} onRetry={retry} />;
  return (
    <ErrorText>
      {kind === "notFound"
        ? t("staffHub.missing")
        : kind === "conflict"
          ? t("staffHub.changed")
          : t(`errors.${kind}`)}
    </ErrorText>
  );
}

/**
 * On a phone everything pressable inside is at least 44px. Something that must look smaller, such as a name
 * or a reaction, is marked `data-small` and takes `smallTouch`, which widens where a finger can press.
 */
export const touchSizes =
  "max-md:[&_:is(button,summary,select,[role=combobox],[role=menuitem],[role=option],[data-slot=input-group],input:not([type=checkbox],[type=radio],[type=range],[type=file])):not([role=checkbox],[role=switch],[data-small])]:min-h-11 max-md:[&_button:not([role=checkbox],[role=switch],[data-small])]:min-w-11 max-md:[&_summary]:content-center";
export const smallTouch =
  "relative z-1 max-md:after:absolute max-md:after:inset-x-0 max-md:after:-top-4 max-md:after:-bottom-3.5";

/**
 * For the field marked `data-start`: takes the focus when it comes into a dialog that is already open.
 * While the dialog opens, the focus is still on the button outside. The dialog moves it then, or it
 * could not give it back on closing.
 */
export function useStart(field: RefObject<HTMLElement | null>, starts = true) {
  useEffect(() => {
    if (!starts) return;
    const active = document.activeElement;
    if (active === document.body || field.current?.closest("[role=dialog]")?.contains(active))
      field.current?.focus();
  }, [field, starts]);
}

export function Modal({
  title,
  description,
  close,
  children,
  ownFocus = false,
}: {
  title: string;
  description?: string;
  /** Start in the field marked `data-start`, also on a touch screen, or on the dialog until there is one. */
  ownFocus?: boolean;
  close: () => void;
  children: ReactNode;
}) {
  const t = useText();
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) close();
      }}
    >
      <DialogContent
        initialFocus={ownFocus ? "[data-start]" : "auto"}
        className={cn(
          "max-h-[90dvh] min-w-0 grid-cols-[minmax(0,1fr)] gap-4 overflow-y-auto overscroll-contain p-5 sm:max-w-xl",
          // These forms have no responsive fields. Chromium 146 can skip the
          // Save button and help text inside a size container in a modal.
          "[&_[data-slot=field-group]]:[container-type:normal]",
          touchSizes,
        )}
        showCloseButton={false}
      >
        <DialogHeader className="pe-10 text-start">
          <DialogTitle className="wrap-anywhere">{title}</DialogTitle>
          {description && <DialogDescription>{description}</DialogDescription>}
        </DialogHeader>
        <DialogClose
          render={
            <Button
              size="icon"
              variant="ghost"
              aria-label={t("close")}
              className="absolute top-2 end-2"
            />
          }
        >
          <XIcon aria-hidden />
        </DialogClose>
        {children}
      </DialogContent>
    </Dialog>
  );
}

export function Choice<T extends string>({
  label,
  options,
  value,
  set,
  compact = false,
}: {
  label: string;
  options: { value: T; label: string }[];
  value: T;
  set: (value: T) => void;
  compact?: boolean;
}) {
  const id = useId();
  return (
    <Field className={cn("relative min-w-0", compact && "w-auto gap-0")}>
      {!compact && <FieldLabel htmlFor={id}>{label}</FieldLabel>}
      <Select
        items={options}
        value={value}
        onValueChange={(next) => {
          if (next !== null) set(next);
        }}
      >
        <SelectTrigger id={id} aria-label={label} className={compact ? "max-w-full" : "w-full"}>
          <SelectValue />
        </SelectTrigger>
        <SelectContent className={touchSizes}>
          <SelectGroup>
            {options.map((o) => (
              <SelectItem key={o.value} value={o.value}>
                {o.label}
              </SelectItem>
            ))}
          </SelectGroup>
        </SelectContent>
      </Select>
    </Field>
  );
}

export function Check({
  label,
  checked,
  set,
  disabled = false,
}: {
  label: string;
  checked: boolean;
  set: (v: boolean) => void;
  disabled?: boolean;
}) {
  const id = useId();
  return (
    <Field orientation="horizontal" className="max-md:min-h-11">
      <Checkbox
        id={id}
        aria-label={label}
        checked={checked}
        disabled={disabled}
        onCheckedChange={set}
      />
      <FieldLabel htmlFor={id} className="max-md:min-h-11">
        {label}
      </FieldLabel>
    </Field>
  );
}

export function Face({ id, className }: { id: PersonId; className?: string }) {
  const { name } = useHub();
  const letters = name(id)
    .split(/\s+/u)
    .slice(0, 2)
    .map((word) => word.slice(0, 1))
    .join("");
  return (
    <Avatar className={cn("size-9 shrink-0", className)} aria-hidden>
      <AvatarFallback className={cn(className && "text-xs")}>{letters}</AvatarFallback>
    </Avatar>
  );
}
export function PersonLine({ person }: { person: HubPerson }) {
  const { t, name } = useHub();
  return (
    <>
      <Face id={person.id} />
      <span className="min-w-0 flex-1 text-start">
        <span className="flex font-medium">
          <bdi className="truncate">{name(person.id)}</bdi>
        </span>
        <span className="block truncate text-xs text-muted-foreground">
          {[
            person.title,
            person.available !== "hidden" ? t(person.available) : null,
            !person.acceptDirect ? t("declined") : null,
          ]
            .filter(Boolean)
            .join(" · ")}
        </span>
      </span>
    </>
  );
}

/** Match Arabic with or without vowels, English names, and Arabic or Latin grade numbers. */
export const normalize = (s: string) =>
  s
    .normalize("NFKD")
    .replace(/[\p{M}ـ]/gu, "")
    .replace(/ى/g, "ي")
    .replace(/[٠-٩]/g, (d) => String(d.charCodeAt(0) - 1632))
    .trim()
    .toLowerCase();
export const matches = (s: string, q: string) =>
  normalize(q)
    .split(/\s+/)
    .every((part) => normalize(s).includes(part));

export function People({
  ids,
  chosen,
  set,
  limit = 1000,
  label,
}: {
  ids: PersonId[];
  chosen?: PersonId[];
  set?: (ids: PersonId[]) => void;
  limit?: number;
  label?: string;
}) {
  const { people, t, name, matchPerson } = useHub();
  const [search, find] = useState("");
  const [count, show] = useState(24);
  const results = useMemo(() => {
    const matching = matchPerson(search);
    return ids.flatMap((id) => {
      const person = people.get(id);
      return person && matching(person) ? [person] : [];
    });
  }, [ids, people, matchPerson, search]);
  return (
    <div className="flex min-w-0 flex-col gap-2">
      {label && <p className="font-medium">{label}</p>}
      {(ids.length > 6 || set) && (
        <Input
          type="search"
          aria-label={t("searchPeople")}
          placeholder={t("searchPeople")}
          value={search}
          onChange={(e) => find(e.target.value)}
        />
      )}
      {set && chosen && chosen.length > 0 && (
        <div className="flex flex-wrap gap-1">
          {chosen.map((id) => (
            <Button
              key={id}
              size="sm"
              variant="secondary"
              onClick={() => set(chosen.filter((p) => p !== id))}
            >
              <bdi>{name(id)}</bdi>
              <XIcon aria-label={t("remove")} />
            </Button>
          ))}
        </div>
      )}
      <ul className="max-h-56 divide-y overflow-auto overscroll-contain">
        {results.slice(0, count).map((p) => {
          const picked = chosen?.includes(p.id) ?? false;
          return (
            <li key={p.id}>
              {set && chosen ? (
                <Button
                  className="h-auto min-h-12 w-full justify-start gap-3 px-2 py-1.5"
                  variant="ghost"
                  aria-pressed={picked}
                  disabled={!picked && chosen.length >= limit}
                  onClick={() => set(picked ? chosen.filter((x) => x !== p.id) : [...chosen, p.id])}
                >
                  <PersonLine person={p} />
                  {picked && <CheckIcon aria-hidden />}
                </Button>
              ) : (
                <div className="flex items-center gap-3 py-2">
                  <PersonLine person={p} />
                </div>
              )}
            </li>
          );
        })}
      </ul>
      {results.length === 0 && <p className="text-muted-foreground">{t("noMatches")}</p>}
      {count < results.length && (
        <Button variant="outline" onClick={() => show(count + 24)}>
          {t("showMore")}
        </Button>
      )}
      {chosen && chosen.length >= limit && <output>{t("peopleLimit", { total: limit })}</output>}
    </div>
  );
}
export function HistoryNote({ channel: c }: { channel: HubChannel }) {
  const { t, dateOf } = useHub();
  return (
    <p className="text-sm text-muted-foreground">
      {c.kind === "open"
        ? t("openChannel")
        : c.kind === "managed"
          ? t("managedChannel")
          : t("roster")}{" "}
      {c.history === "joining"
        ? t("noHistory")
        : c.historyFrom
          ? t("historyFrom", { date: dateOf(c.historyFrom) })
          : t("allHistory")}
    </p>
  );
}

/** Browser date controls use the device zone. Persist the chosen instant, even when travelling. */
function localInput(iso: string | null) {
  if (!iso) return "";
  const date = new Date(iso);
  return new Date(date.getTime() - date.getTimezoneOffset() * 60000).toISOString().slice(0, 16);
}
export function DateTime({
  label,
  iso,
  set,
}: {
  label: string;
  iso: string | null;
  set: (at: string | null) => void;
}) {
  const id = useId();
  const { t } = useHub();
  return (
    <Field>
      <FieldLabel htmlFor={id}>{label}</FieldLabel>
      <Input
        id={id}
        type="datetime-local"
        value={localInput(iso)}
        onChange={(e) => {
          const date = new Date(e.target.value);
          set(Number.isFinite(date.getTime()) ? date.toISOString() : null);
        }}
      />
      <span className="text-xs text-muted-foreground">
        {t("timeZone", { zone: new Intl.DateTimeFormat().resolvedOptions().timeZone })}
      </span>
    </Field>
  );
}
