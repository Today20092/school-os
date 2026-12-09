import * as React from "react"
import type { LucideIcon } from "lucide-react"

import {
  Sidebar,
  SidebarContent,
  SidebarFooter,
  SidebarGroup,
  SidebarGroupContent,
  SidebarGroupLabel,
  SidebarHeader,
  SidebarInset,
  SidebarMenu,
  SidebarMenuBadge,
  SidebarMenuButton,
  SidebarMenuItem,
  SidebarProvider,
  SidebarRail,
  SidebarTrigger,
} from "./sidebar"
import { TooltipProvider } from "./tooltip"

export type NavItem = {
  label: string
  href: string
  icon: LucideIcon
  isActive?: boolean
  /** Count shown at the end of the row, e.g. unread messages. */
  badge?: number
}

export type NavGroup = { label?: string; items: NavItem[] }

type AppShellProps = {
  /** School logo and name, top of the sidebar. */
  brand: React.ReactNode
  nav: NavGroup[]
  /**
   * Renders a nav link for the app's router, e.g.
   * `(item) => <Link to={item.href} />`. Defaults to a plain <a>.
   */
  renderLink?: (item: NavItem) => React.ReactElement
  /** Breadcrumbs or the current module's name, in the top bar. */
  header?: React.ReactNode
  /** Top-bar end: search, notifications, user menu. */
  headerActions?: React.ReactNode
  /** Sidebar bottom: account menu, theme toggle. */
  sidebarFooter?: React.ReactNode
  /** Page footer under the content. */
  footer?: React.ReactNode
  skipLinkLabel?: string
  children: React.ReactNode
}

const defaultLink = (item: NavItem) => <a href={item.href} />

/**
 * The one frame every signed-in screen uses: skip link, collapsible sidebar
 * (a sheet on phones), top bar, main landmark and footer. Modules add nav
 * items and page content; they never build their own header or sidebar.
 */
export function AppShell({
  brand,
  nav,
  renderLink = defaultLink,
  header,
  headerActions,
  sidebarFooter,
  footer,
  skipLinkLabel = "Skip to main content",
  children,
}: AppShellProps) {
  return (
    <TooltipProvider>
      <SidebarProvider>
        <a
          href="#main"
          className="sr-only z-50 rounded-md bg-background px-3 py-2 text-foreground ring-2 ring-ring focus:not-sr-only focus:fixed focus:start-2 focus:top-2"
        >
          {skipLinkLabel}
        </a>
        <Sidebar collapsible="icon">
          <SidebarHeader>{brand}</SidebarHeader>
          <SidebarContent>
            {nav.map((group, i) => (
              <SidebarGroup key={group.label ?? i}>
                {group.label && (
                  <SidebarGroupLabel>{group.label}</SidebarGroupLabel>
                )}
                <SidebarGroupContent>
                  <SidebarMenu>
                    {group.items.map((item) => (
                      <SidebarMenuItem key={item.href}>
                        <SidebarMenuButton
                          render={renderLink(item)}
                          isActive={item.isActive}
                          aria-current={item.isActive ? "page" : undefined}
                          tooltip={item.label}
                        >
                          <item.icon />
                          <span>{item.label}</span>
                        </SidebarMenuButton>
                        {item.badge ? (
                          <SidebarMenuBadge>{item.badge}</SidebarMenuBadge>
                        ) : null}
                      </SidebarMenuItem>
                    ))}
                  </SidebarMenu>
                </SidebarGroupContent>
              </SidebarGroup>
            ))}
          </SidebarContent>
          {sidebarFooter && <SidebarFooter>{sidebarFooter}</SidebarFooter>}
          <SidebarRail />
        </Sidebar>
        <SidebarInset>
          <header className="sticky top-0 z-10 flex h-14 shrink-0 items-center gap-2 border-b bg-background px-4">
            <SidebarTrigger className="-ms-1" />
            <div className="min-w-0 flex-1">{header}</div>
            {headerActions && (
              <div className="flex items-center gap-2">{headerActions}</div>
            )}
          </header>
          <main id="main" tabIndex={-1} className="flex-1 outline-none">
            {children}
          </main>
          {footer && (
            <footer className="border-t px-4 py-4 text-sm text-muted-foreground sm:px-6">
              {footer}
            </footer>
          )}
        </SidebarInset>
      </SidebarProvider>
    </TooltipProvider>
  )
}
