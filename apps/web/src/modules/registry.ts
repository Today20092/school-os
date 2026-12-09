import type { Person } from "@workspace/contract"
import {
  CalendarIcon,
  FileUpIcon,
  FileDownIcon,
  KanbanIcon,
  ShieldCheckIcon,
  WebhookIcon,
  GraduationCapIcon,
  HouseIcon,
  MessageSquareIcon,
  UsersIcon,
  type LucideIcon,
} from "lucide-react"

/**
 * Each module's menu entries and who sees them (ADR 0005). A module a person
 * can't use never shows in their menu, and its route code is split so it never loads.
 */
export type ModuleNavItem = {
  module: "core" | "gradebook" | "messaging" | "calendar" | "projects"
  labelKey: string
  to: string
  icon: LucideIcon
  visible: (person: Person) => boolean
  /** The help page for this screen: apps/help/src/content/docs/<helpSlug>.md (#29). */
  helpSlug: string
}

const staffOrFamily = (p: Person) =>
  p.role !== "admin" || p.permissions.some((x) => x !== "billing")

export const navItems: ModuleNavItem[] = [
  {
    module: "core",
    labelKey: "nav.home",
    helpSlug: "getting-started",
    to: "/",
    icon: HouseIcon,
    visible: () => true,
  },
  {
    module: "gradebook",
    labelKey: "nav.classes",
    helpSlug: "take-attendance",
    to: "/classes",
    icon: UsersIcon,
    visible: (p) => p.role === "teacher",
  },
  {
    module: "gradebook",
    labelKey: "nav.grades",
    helpSlug: "see-grades",
    to: "/grades",
    icon: GraduationCapIcon,
    visible: (p) => p.role === "parent" || p.role === "student",
  },
  {
    module: "messaging",
    labelKey: "nav.messages",
    helpSlug: "messages",
    to: "/messages",
    icon: MessageSquareIcon,
    visible: (p) => p.role !== "student" && staffOrFamily(p),
  },
  {
    module: "calendar",
    labelKey: "nav.calendar",
    helpSlug: "add-to-your-calendar",
    to: "/calendar",
    icon: CalendarIcon,
    visible: () => true,
  },
  {
    module: "core",
    labelKey: "nav.import",
    helpSlug: "import-students",
    to: "/import",
    icon: FileUpIcon,
    visible: (p) =>
      p.role === "admin" &&
      p.permissions.some((x) => x === "principal" || x === "office"),
  },
  {
    module: "core",
    labelKey: "nav.exports",
    helpSlug: "export-rosters",
    to: "/exports",
    icon: FileDownIcon,
    visible: (p) => p.role === "admin" && p.permissions.includes("principal"),
  },
  {
    module: "core",
    labelKey: "nav.permissions",
    helpSlug: "staff-permissions",
    to: "/permissions",
    icon: ShieldCheckIcon,
    visible: (p) => p.role === "admin" && p.permissions.includes("principal"),
  },
  {
    module: "core",
    labelKey: "nav.webhooks",
    helpSlug: "webhooks",
    to: "/webhooks",
    icon: WebhookIcon,
    visible: (p) => p.role === "admin" && p.permissions.includes("principal"),
  },
  {
    module: "projects",
    labelKey: "nav.projects",
    helpSlug: "projects",
    to: "/projects",
    icon: KanbanIcon,
    visible: (p) => p.role === "teacher" || p.role === "admin",
  },
]

// Screens reached from inside a module, not from the menu.
const helpForScreens: [RegExp, string][] = [
  [/^\/alerts/, "send-emergency-alert"],
  [/^\/classes\/[^/]+\/attendance/, "take-attendance"],
  [/^\/classes\/[^/]+/, "enter-grades"],
]

/** The help page for the screen at this path (#29). */
export function helpSlugFor(pathname: string) {
  const screen = helpForScreens.find(([path]) => path.test(pathname))
  if (screen) return screen[1]
  const item = navItems
    .filter((i) =>
      i.to === "/" ? pathname === "/" : pathname.startsWith(i.to)
    )
    .sort((a, b) => b.to.length - a.to.length)[0]
  return item?.helpSlug ?? "getting-started"
}
