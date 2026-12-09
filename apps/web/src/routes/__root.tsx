import { Suspense, useEffect } from "react"
import type { QueryClient } from "@tanstack/react-query"
import {
  Link,
  Outlet,
  createRootRouteWithContext,
  useRouterState,
} from "@tanstack/react-router"
import { DirectionProvider } from "@base-ui/react/direction-provider"
import { useTranslation } from "react-i18next"
import { AppShell } from "@workspace/ui/components/app-shell"
import { Spinner } from "@workspace/ui/components/spinner"
import { ThemeToggle } from "@workspace/ui/components/theme-toggle"

import { AccountMenu } from "@/components/account-menu"
import { FeedbackButton } from "@/components/feedback-button"
import { HelpButton } from "@/components/help-button"
import { LanguageSwitch } from "@/components/language-switch"
import { SchoolBrand } from "@/components/school-brand"
import { isUnread } from "@/lib/threads"
import { useMe, useThreads } from "@/modules/hooks"
import { navItems } from "@/modules/registry"

export const Route = createRootRouteWithContext<{ queryClient: QueryClient }>()(
  {
    component: Root,
  }
)

function Root() {
  return (
    <Suspense fallback={<FullPageSpinner />}>
      <Frame />
    </Suspense>
  )
}

function Frame() {
  const { t, i18n } = useTranslation()
  const me = useMe()
  const pathname = useRouterState({ select: (s) => s.location.pathname })
  const threads = useThreads().data ?? []
  const unread = threads.filter((th) => isUnread(th, me.person.id)).length

  // The school's one accent colour (ADR 0006): the tokens read --brand-hue.
  useEffect(() => {
    document.documentElement.style.setProperty(
      "--brand-hue",
      String(me.school.accentHue)
    )
    document.title = me.school.shortName
  }, [me.school])

  // The account's saved language wins over this device's stored choice (#25).
  const saved = me.person.language
  useEffect(() => {
    if (saved && saved !== i18n.language) void i18n.changeLanguage(saved)
    // Only when the account or its saved language changes, not on every switch.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [me.person.id, saved])

  const items = navItems
    .filter((item) => item.visible(me.person))
    .map((item) => ({
      label: t(item.labelKey),
      href: item.to,
      icon: item.icon,
      isActive:
        item.to === "/" ? pathname === "/" : pathname.startsWith(item.to),
      badge: item.module === "messaging" && unread > 0 ? unread : undefined,
    }))

  return (
    // Menus, sheets and popovers flip for right-to-left languages.
    <DirectionProvider direction={i18n.dir()}>
      <AppShell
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
      >
        <Suspense fallback={<FullPageSpinner />}>
          <Outlet />
        </Suspense>
      </AppShell>
    </DirectionProvider>
  )
}

function FullPageSpinner() {
  return (
    <div className="flex min-h-[50svh] items-center justify-center">
      <Spinner />
    </div>
  )
}
