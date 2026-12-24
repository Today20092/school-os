import { SourceHash } from "@school-os/ui/lib/source-target";
import { Link, Outlet, useNavigate, useRouterState } from "@tanstack/react-router";
import { onlineManager } from "@tanstack/react-query";
import { lazy, Suspense, useEffect, useRef, useState, useSyncExternalStore } from "react";
import { useTranslation } from "react-i18next";
import {
  commandsFor,
  hubSend,
  navFor,
  phonePlaces,
  schoolLanguage,
  usesStaffHub,
} from "@school-os/contract";
import { ReadingTopic, StaffStatus, useStaffLive } from "@school-os/module-staff-hub";
import { MarksLeft } from "@school-os/module-attendance";
import { useUnreadCount } from "@school-os/module-messages";
import { CloudOffIcon, EllipsisIcon, SquarePenIcon } from "lucide-react";
import { Alert, AlertAction, AlertDescription, AlertTitle } from "@school-os/ui/components/alert";
import { AppShell } from "@school-os/ui/components/app-shell";
import { MeadowLoader, MeadowLogo } from "@school-os/ui/components/meadow";
import { setDraftOwner } from "@school-os/ui/lib/drafts";
import { applyTheme } from "@school-os/ui/lib/theme";
import { ThemeToggle } from "@school-os/ui/components/theme-toggle";
import { AccountMenu } from "./components/account-menu.tsx";
import { CommandPalette } from "./components/command-palette.tsx";
import { FeedbackButton } from "./components/feedback-button.tsx";
import { HelpButton } from "./components/help-button.tsx";
import {
  type Listed,
  ShortcutSheet,
  useSingleKeyShortcuts,
} from "./components/keyboard-shortcuts.tsx";
import { LanguageSwitch } from "./components/language-switch.tsx";
import { NoAccess } from "./components/no-access.tsx";
import { SchoolBrand } from "./components/school-brand.tsx";
import { WhatsNew } from "./components/whats-new.tsx";
import { useMe } from "./core/hooks.ts";
import { Button } from "@school-os/ui/components/button";
import { senderIcon, statusIcon } from "@school-os/ui/lib/icons";
import { shortcuts } from "@school-os/ui/lib/shortcuts";
import { toast } from "@school-os/ui/components/toast";
import {
  dismissRefused,
  retryRefused,
  setQueueOwner,
  useRefusedChanges,
  useUnsentCount,
  useUnsentKept,
} from "./lib/device.ts";
import { isRegister, type RefusedChange } from "./lib/offline-queue.ts";
import i18next, { storedLanguage } from "./lib/i18n.ts";
import { manifests, recordLabels } from "./menu.ts";

const QuickMessage = lazy(() => import("@school-os/module-staff-hub/pages/quick-message.tsx"));

export function Shell() {
  return (
    <Suspense fallback={<StartFallback />}>
      <Frame />
    </Suspense>
  );
}

function Frame() {
  const { i18n } = useTranslation();
  const me = useMe();
  // Before any screen below reads a draft (useDraft reads on its first render).
  setDraftOwner(me.person.id);
  // In an effect: it updates the unsent banner, which can't change while this renders.
  useEffect(() => setQueueOwner(me.person.id), [me.person.id]);

  useEffect(() => {
    applyTheme(document.documentElement, { accentHue: me.school.accentHue });
    document.title = me.school.shortName;
  }, [me.school]);

  // The account's saved language wins over this device's (#25), but only one the school offers.
  const language = schoolLanguage(me.school, me.person.language, storedLanguage());
  useEffect(() => {
    if (language !== i18n.language) void i18n.changeLanguage(language);
  }, [language, i18n]);

  // No role yet (issue 284): one plain page, and no calls the server would refuse.
  return me.person.roles.length ? <Menu me={me} /> : <NoAccess person={me.person} />;
}

// Only the foreground tab interrupts the reader. Collapse a burst into one safe
// notification. The name, text and attachment never enter a global toast.
function useStaffAlerts(
  status: ReturnType<typeof useStaffLive>["status"],
  watch: string | undefined,
  message: string | undefined,
) {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const seen = useRef<{ alert: number; reminder: string } | null>(null);
  useEffect(() => {
    if (!status) {
      seen.current = null;
      return undefined;
    }
    const last = seen.current;
    // Reading, muting or losing a conversation must never announce the older alert underneath.
    const current = {
      alert: Math.max(last?.alert ?? 0, status.latest?.seq ?? 0),
      reminder:
        (status.reminder?.at ?? "") > (last?.reminder ?? "")
          ? (status.reminder?.at ?? "")
          : (last?.reminder ?? ""),
    };
    if (!last) {
      seen.current = current;
      return undefined;
    }
    const reminder = !!current.reminder && last.reminder !== current.reminder;
    const next = reminder ? status.reminder : current.alert !== last.alert ? status.latest : null;
    if (
      !next ||
      next.topicId === watch ||
      next.messageId === message ||
      document.visibilityState !== "visible"
    ) {
      seen.current = current;
      return undefined;
    }
    const timer = setTimeout(() => {
      seen.current = current;
      if (document.visibilityState === "visible")
        toast.add({
          title: (
            <span className="flex items-center gap-2">
              <senderIcon.staff aria-hidden className="size-4 shrink-0" />
              {reminder
                ? t("staffHub.newReminder")
                : t("staffHub.newAttention", { n: status.alerts })}
            </span>
          ),
          action: {
            label: t("staffHub.openMessage"),
            onAction: () =>
              void navigate({ to: "/staff-hub", search: { message: next.messageId } }),
          },
        });
    }, 1000);
    return () => clearTimeout(timer);
  }, [status, watch, message, navigate, t]);
}

function Menu({ me }: { me: ReturnType<typeof useMe> }) {
  const { t, i18n } = useTranslation();
  const hash = useRouterState({ select: (s) => s.location.hash });
  const pathname = useRouterState({ select: (s) => s.location.pathname });
  const unread = useUnreadCount().data?.count ?? 0;
  const staff = usesStaffHub(me.person);
  const search = useRouterState({ select: (state) => state.location.search });
  const [reading, setReading] = useState<string>();
  const watching = pathname === "/staff-hub" ? (reading ?? search.topic) : undefined;
  const { status: live, reconnecting } = useStaffLive(staff, watching);
  useStaffAlerts(live, watching, search.message);
  const [composing, setComposing] = useState(false);
  const entries = navFor(manifests, me.person);
  // A student's or parent's class page lives under /classes, but is reached from their grades.
  const familyClass = pathname.startsWith("/classes/") && !entries.some((e) => e.to === "/classes");
  const items = entries.map((item) => {
    const count =
      item.badge === "unread-messages"
        ? unread
        : item.badge === "unread-staff"
          ? (live?.unread ?? 0)
          : 0;
    return {
      label: t(item.labelKey),
      keywords: ["en", "ar"].map((lng) => t(item.labelKey, { lng })),
      href: item.to,
      icon: item.icon,
      isActive:
        item.to === "/"
          ? pathname === "/"
          : pathname.startsWith(item.to) || (familyClass && item.to === "/grades"),
      badge: count || undefined,
      badgeLabel: count ? t("nav.unread", { count }) : undefined,
      sequence: me.singleKeyShortcuts ? item.sequence : undefined,
    };
  });
  const places = phonePlaces(entries, me.person);
  const bar = places.bar.flatMap((place) =>
    items
      .filter((item) => item.href === place.to)
      .map((item) => ({ ...item, label: t(place.labelKey) })),
  );
  if (places.more.length)
    bar.push({
      label: t("nav.more"),
      keywords: [],
      href: "/more",
      icon: EllipsisIcon,
      isActive:
        pathname === "/more" ||
        items.some((i) => i.isActive && places.more.some((m) => m.to === i.href)),
      badge: undefined,
      badgeLabel: undefined,
      sequence: undefined,
    });
  const [sheet, setSheet] = useState<{ open: boolean; listed: Listed }>({
    open: false,
    listed: [],
  });
  const showShortcuts = (listed: Listed) => setSheet({ open: true, listed });
  useSingleKeyShortcuts(items, () => showShortcuts(shortcuts.list()));

  return (
    <AppShell
      dir={i18n.dir()}
      brand={<SchoolBrand school={me.school} />}
      nav={[{ items }]}
      bar={bar}
      barLabel={t("common.menu")}
      accountLabel={t("common.account")}
      renderLink={(item) => <Link to={item.href} />}
      headerActions={
        <>
          {staff && live?.enabled !== false && pathname !== "/staff-hub" && (
            <>
              <Button
                size="icon"
                variant="ghost"
                aria-label={t("staffHub.newStaff")}
                title={t("staffHub.newStaff")}
                onClick={() => setComposing(true)}
              >
                <SquarePenIcon aria-hidden />
              </Button>
              {composing && (
                <Suspense fallback={<FullPageSpinner />}>
                  <QuickMessage context={pathname} close={() => setComposing(false)} />
                </Suspense>
              )}
            </>
          )}
          <CommandPalette
            key={me.person.id}
            pathname={pathname}
            labels={recordLabels(manifests)}
            goTo={items}
            commands={commandsFor(manifests, me.person)}
            person={me.person}
          />
          <HelpButton onShortcuts={showShortcuts} />
          {/* The demo has nobody to read a note; its own bar links to the owner (apps/demo). */}
          {!import.meta.env.VITE_DEMO && <FeedbackButton />}
          <LanguageSwitch />
        </>
      }
      sidebarFooter={
        <div className="flex flex-col gap-3">
          <WhatsNew />
          <ThemeToggle
            labels={{
              group: t("theme.group"),
              system: t("theme.system"),
              light: t("theme.light"),
              dark: t("theme.dark"),
            }}
          />
          <AccountMenu person={me.person} />
          <MeadowLogo className="m-2 group-data-[collapsible=icon]:hidden" />
        </div>
      }
      skipLinkLabel={t("common.skipToContent")}
      menuLabel={t("common.menu")}
    >
      {/* Pages not yet on the Page component get its gutters here. */}
      <div
        className={
          pathname === "/staff-hub"
            ? "flex h-[calc(100dvh-var(--app-bar,3.5rem)-var(--phone-bar,0px)-var(--phone-dock,0px))] flex-col"
            : "mx-auto w-full max-w-6xl px-4 py-6 sm:px-6 lg:py-8"
        }
      >
        {/* Keep space for the conversation and composer, plus the inbox toolbar on wide screens. */}
        <div
          className={
            pathname === "/staff-hub"
              ? "max-h-[clamp(2.5rem,100dvh-20rem,20rem)] shrink-0 overflow-y-auto overscroll-contain empty:hidden lg:max-h-[clamp(2.5rem,100dvh-24rem,20rem)]"
              : "contents"
          }
        >
          <OfflineNotice />
          <RefusedBanner />
          <UnsentBanner />
          {reconnecting && pathname === "/staff-hub" && (
            <output className="bg-muted px-4 py-1 text-sm">{t("staffHub.offlineLive")}</output>
          )}
        </div>
        <ReadingTopic value={setReading}>
          <StaffStatus value={live}>
            <Suspense fallback={<FullPageSpinner />}>
              <SourceHash value={hash}>
                <Outlet />
              </SourceHash>
            </Suspense>
          </StaffStatus>
        </ReadingTopic>
      </div>
      <ShortcutSheet
        {...sheet}
        screens={items}
        onOpenChange={(open) => setSheet((s) => ({ ...s, open }))}
      />
    </AppShell>
  );
}

/** Shown while changes wait on this device for the connection to return (ADR 0003). */
function UnsentBanner() {
  const { t } = useTranslation();
  const count = useUnsentCount();
  const kept = useUnsentKept();
  if (!count) return null;
  return (
    <Alert className="mb-4">
      <CloudOffIcon aria-hidden />
      <AlertTitle>{t(kept ? "offline.title" : "offline.notKeptTitle")}</AlertTitle>
      <AlertDescription>
        {kept ? t("offline.description", { count }) : t("offline.notKept")}
      </AlertDescription>
    </Alert>
  );
}

/** Marks someone else changed, before this save arrived or after: the rest of that save is in. */
const marksLeft = (r: RefusedChange) => isRegister(r.change.path) && r.kind === "recordChanged";
const canRetry = (r: RefusedChange) =>
  !marksLeft(r) &&
  r.change.input !== null &&
  r.kind !== "attachmentUnavailable" &&
  r.kind !== "topicMerged";
const clearedStaffMessage = (r: RefusedChange) =>
  r.change.path === "staffHub.send" && r.change.input === null;

/** Unsent changes the server refused when the connection came back: the screen had shown them saved. */
function RefusedBanner() {
  const { t } = useTranslation();
  const refused = useRefusedChanges();
  if (!refused.length) return null;
  const cleared = refused.filter(clearedStaffMessage).map((r) => r.change.key);
  const separate = refused.filter((r) => !clearedStaffMessage(r));
  const dismissCleared = (
    <Button size="sm" variant="ghost" onClick={() => dismissRefused(cleared)}>
      {t("offline.dismiss")}
    </Button>
  );
  return (
    <Alert variant="destructive" className="mb-4">
      <statusIcon.destructive aria-hidden />
      <AlertTitle>
        {!separate.length
          ? t("offline.accessChanged")
          : t(separate.every(marksLeft) ? "attendance.left.title" : "offline.refusedTitle")}
        {!separate.length && cleared.length > 1 && ` (${cleared.length})`}
      </AlertTitle>
      {!separate.length && <AlertAction className="top-1">{dismissCleared}</AlertAction>}
      <AlertDescription>
        {refused.some(canRetry) && <p>{t("offline.refusedDescription")}</p>}
        <ul className="mt-2 flex flex-col gap-3">
          {cleared.length > 0 && (
            <li>
              <p>
                {cleared.length === 1
                  ? t("offline.retryStopped")
                  : t("offline.retryStoppedGroup", { n: cleared.length })}
              </p>
              {separate.length > 0 && dismissCleared}
            </li>
          )}
          {separate.map((r) => (
            <li key={r.change.key} className="flex flex-col gap-2">
              {marksLeft(r) ? (
                <MarksLeft input={r.change.input} />
              ) : (
                <span>
                  <span className="font-medium">{changeLabel(r.change.path)}</span>:{" "}
                  {r.change.input === null
                    ? t("offline.retryStopped")
                    : r.kind === "attachmentUnavailable"
                      ? t("offline.replaceAttachment")
                      : t(`errors.${r.kind}`)}
                </span>
              )}
              {!canRetry(r) && r.change.input !== null && <UnsentMessage input={r.change.input} />}
              <span className="flex flex-wrap gap-2">
                {canRetry(r) && (
                  <>
                    <Button size="sm" variant="outline" onClick={() => retryRefused(r.change.key)}>
                      {t("offline.retry")}
                    </Button>
                    <Button size="sm" variant="outline" onClick={() => void copyRefusal(r)}>
                      {t("offline.copy")}
                    </Button>
                  </>
                )}
                <Button size="sm" variant="ghost" onClick={() => dismissRefused([r.change.key])}>
                  {t("offline.dismiss")}
                </Button>
              </span>
            </li>
          ))}
        </ul>
      </AlertDescription>
    </Alert>
  );
}

/** A retry cannot restore an expired upload or an old topic. Show only the writer's own words. */
function UnsentMessage({ input }: { input: unknown }) {
  const { t } = useTranslation();
  const parsed = hubSend.safeParse(input);
  if (!parsed.success) return null;
  const { target, body, poll, files } = parsed.data;
  const lines = [
    target.kind === "channel" && target.title,
    body,
    poll?.question,
    ...(poll?.options ?? []),
    ...files.flatMap((file) => [file.name, file.caption]),
  ];
  return (
    <details>
      <summary className="cursor-pointer">{t("offline.unsentMessage")}</summary>
      <p
        dir="auto"
        className="max-h-36 overflow-auto wrap-anywhere whitespace-pre-wrap select-text"
      >
        {lines.filter(Boolean).join("\n")}
      </p>
      {target.kind === "topic" && (
        <Link
          className="inline-block py-1 font-medium underline underline-offset-4"
          to="/staff-hub"
          search={{ topic: target.topicId }}
        >
          {t("staffHub.threadLink")}
        </Link>
      )}
    </details>
  );
}

/** What a queued change was, in the reader's language. */
function changeLabel(path: string) {
  switch (path) {
    case "attendance.take":
    case "attendance.takeGroup":
      return i18next.t("offline.what.attendance");
    case "gradebook.setResult":
      return i18next.t("offline.what.result");
    case "assignments.grade":
      return i18next.t("offline.what.grade");
    case "messaging.send":
    case "staffHub.send":
      return i18next.t("offline.what.message");
    case "core.setLanguage":
      return i18next.t("offline.what.language");
    default:
      return i18next.t("offline.what.other");
  }
}

/** Copies what the change held, so a reply's text or a set of marks can be made again by hand. */
async function copyRefusal(r: RefusedChange) {
  const details = `${changeLabel(r.change.path)}: ${i18next.t(`errors.${r.kind}`)}\n${JSON.stringify(r.change.input, null, 2)}`;
  try {
    await navigator.clipboard.writeText(details);
    toast.add({ title: i18next.t("offline.copied") });
  } catch {
    // Clipboard blocked: the details stay on screen.
  }
}

const subscribeOnline = (onChange: () => void) => onlineManager.subscribe(onChange);
const isOnline = () => onlineManager.isOnline();

const useOnline = () => useSyncExternalStore(subscribeOnline, isOnline);

/** Opened from the cached shell with no connection (sw.js), the signed-in person waits for it. */
function StartFallback() {
  return useOnline() ? (
    <FullPageSpinner />
  ) : (
    <div className="flex min-h-[50svh] items-center justify-center px-4">
      <OfflineNotice />
    </div>
  );
}

/** Calls wait while offline: say so, at start and on every screen. */
function OfflineNotice() {
  const { t } = useTranslation();
  if (useOnline()) return null;
  return (
    <Alert className="mb-4">
      <CloudOffIcon aria-hidden />
      <AlertTitle>{t("offline.startTitle")}</AlertTitle>
      <AlertDescription className="flex flex-col items-start gap-3">
        <p>{t("offline.startDescription")}</p>
        {/* A browser can say offline when it isn't, and then never says it is back. */}
        <Button variant="outline" onClick={() => onlineManager.setOnline(true)}>
          {t("offline.retry")}
        </Button>
      </AlertDescription>
    </Alert>
  );
}

function FullPageSpinner() {
  const { t } = useTranslation();
  return (
    <div className="flex min-h-[50svh] items-center justify-center">
      <MeadowLoader label={t("common.loading")} />
    </div>
  );
}
