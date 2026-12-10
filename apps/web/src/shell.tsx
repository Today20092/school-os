import { Link, Outlet, useRouterState } from "@tanstack/react-router";
import { Suspense, useEffect } from "react";
import { useTranslation } from "react-i18next";
import { navFor } from "@school-os/contract";
import { useUnreadCount } from "@school-os/module-messages";
import { CloudOffIcon } from "lucide-react";
import { Alert, AlertDescription, AlertTitle } from "@school-os/ui/components/alert";
import { AppShell } from "@school-os/ui/components/app-shell";
import {
  Empty,
  EmptyContent,
  EmptyDescription,
  EmptyHeader,
  EmptyTitle,
} from "@school-os/ui/components/empty";
import { Spinner } from "@school-os/ui/components/spinner";
import { setDraftOwner } from "@school-os/ui/lib/drafts";
import { applyTheme } from "@school-os/ui/lib/theme";
import { ThemeToggle } from "@school-os/ui/components/theme-toggle";
import { AccountMenu } from "./components/account-menu.tsx";
import { FeedbackButton } from "./components/feedback-button.tsx";
import { HelpButton } from "./components/help-button.tsx";
import { LanguageSwitch } from "./components/language-switch.tsx";
import { SchoolBrand } from "./components/school-brand.tsx";
import { useMe } from "./core/hooks.ts";
import { Button } from "@school-os/ui/components/button";
import { statusIcon } from "@school-os/ui/lib/icons";
import { dismissRefused, setQueueOwner, useRefusedChanges, useUnsentCount } from "./lib/device.ts";
import { manifests, screenUnavailable } from "./menu.ts";

export function Shell() {
  return (
    <Suspense fallback={<FullPageSpinner />}>
      <Frame />
    </Suspense>
  );
}

function Frame() {
  const { t, i18n } = useTranslation();
  const me = useMe();
  // Before any screen below reads a draft (useDraft reads on its first render).
  setDraftOwner(me.person.id);
  // In an effect: it updates the unsent banner, which can't change while this renders.
  useEffect(() => setQueueOwner(me.person.id), [me.person.id]);
  const pathname = useRouterState({ select: (s) => s.location.pathname });
  const unread = useUnreadCount().data?.count ?? 0;

  useEffect(() => {
    applyTheme(document.documentElement, { accentHue: me.school.accentHue });
    document.title = me.school.shortName;
  }, [me.school]);

  // The account's saved language wins over this device's stored choice (#25).
  const saved = me.person.language;
  useEffect(() => {
    if (saved && saved !== i18n.language) void i18n.changeLanguage(saved);
  }, [saved, i18n]);

  const items = navFor(manifests, me.person).map((item) => {
    const count = item.badge === "unread-messages" ? unread : 0;
    return {
      label: t(item.labelKey),
      href: item.to,
      icon: item.icon,
      isActive: item.to === "/" ? pathname === "/" : pathname.startsWith(item.to),
      badge: count || undefined,
      badgeLabel: count ? t("nav.unread", { count }) : undefined,
    };
  });

  return (
    <AppShell
      dir={i18n.dir()}
      brand={<SchoolBrand school={me.school} />}
      nav={[{ items }]}
      renderLink={(item) => <Link to={item.href} />}
      headerActions={
        <>
          <HelpButton />
          <FeedbackButton />
          <LanguageSwitch />
        </>
      }
      sidebarFooter={
        <div className="flex flex-col gap-3">
          <ThemeToggle
            labels={{
              group: t("theme.group"),
              system: t("theme.system"),
              light: t("theme.light"),
              dark: t("theme.dark"),
            }}
          />
          <AccountMenu person={me.person} />
        </div>
      }
      skipLinkLabel={t("common.skipToContent")}
      menuLabel={t("common.menu")}
    >
      {/* Pages not yet on the Page component get its gutters here. */}
      <div className="mx-auto w-full max-w-6xl px-4 py-6 sm:px-6 lg:py-8">
        <RefusedBanner />
        <UnsentBanner />
        {screenUnavailable(pathname) ? (
          <Empty>
            <EmptyHeader>
              <EmptyTitle>
                <h1>{t("notYet.title")}</h1>
              </EmptyTitle>
              <EmptyDescription>{t("notYet.description")}</EmptyDescription>
            </EmptyHeader>
            <EmptyContent>
              <Link to="/">{t("notYet.home")}</Link>
            </EmptyContent>
          </Empty>
        ) : (
          <Suspense fallback={<FullPageSpinner />}>
            <Outlet />
          </Suspense>
        )}
      </div>
    </AppShell>
  );
}

/** Shown while changes wait on this device for the connection to return (ADR 0003). */
function UnsentBanner() {
  const { t } = useTranslation();
  const count = useUnsentCount();
  if (!count) return null;
  return (
    <Alert className="mb-4">
      <CloudOffIcon aria-hidden />
      <AlertTitle>{t("offline.title")}</AlertTitle>
      <AlertDescription>{t("offline.description", { count })}</AlertDescription>
    </Alert>
  );
}

/** Unsent changes the server refused when the connection came back: the screen had shown them saved. */
function RefusedBanner() {
  const { t } = useTranslation();
  const refused = useRefusedChanges();
  if (!refused.length) return null;
  return (
    <Alert variant="destructive" className="mb-4">
      <statusIcon.destructive aria-hidden />
      <AlertTitle>{t("offline.refusedTitle")}</AlertTitle>
      <AlertDescription>
        {t("offline.refusedDescription")}
        <ul className="list-disc ps-5">
          {refused.map((r) => (
            <li key={r.change.key}>{r.message}</li>
          ))}
        </ul>
        <div className="mt-3">
          <Button variant="outline" onClick={dismissRefused}>
            {t("offline.dismiss")}
          </Button>
        </div>
      </AlertDescription>
    </Alert>
  );
}

function FullPageSpinner() {
  return (
    <div className="flex min-h-[50svh] items-center justify-center">
      <Spinner />
    </div>
  );
}
