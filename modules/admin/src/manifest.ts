import {
  FileDownIcon,
  FileUpIcon,
  MessagesSquareIcon,
  ShieldCheckIcon,
  UserRoundCheckIcon,
  WebhookIcon,
} from "lucide-react";
import { holds, type ModuleManifest } from "@school-os/contract";

// Admin staff only; each screen narrows further by permission (#26, docs/privacy.md).
export const manifest = {
  id: "admin",
  name: "Admin",
  roles: ["admin"],
  pages: [
    { path: "/import", title: "Import" },
    { path: "/exports", title: "Data exports" },
    { path: "/permissions", title: "Staff permissions" },
    { path: "/cover", title: "Cover", helpSlug: "arrange-cover" },
    { path: "/webhooks", title: "Webhooks" },
    { path: "/feedback", title: "Feedback received" },
    { path: "/alerts", title: "Emergency alert", helpSlug: "send-emergency-alert" },
  ],
  nav: [
    {
      to: "/import",
      labelKey: "nav.import",
      icon: FileUpIcon,
      helpSlug: "import-students",
      visible: (p) => holds(p, "managePeople"),
    },
    {
      to: "/exports",
      labelKey: "nav.exports",
      icon: FileDownIcon,
      helpSlug: "export-rosters",
      visible: (p) => holds(p, "exportRecords"),
    },
    {
      to: "/permissions",
      labelKey: "nav.permissions",
      icon: ShieldCheckIcon,
      helpSlug: "staff-permissions",
      visible: (p) => holds(p, "manageRoles"),
    },
    {
      to: "/cover",
      labelKey: "nav.cover",
      icon: UserRoundCheckIcon,
      helpSlug: "arrange-cover",
      visible: (p) => holds(p, "grantCover"),
    },
    {
      to: "/webhooks",
      labelKey: "nav.webhooks",
      icon: WebhookIcon,
      helpSlug: "webhooks",
      visible: (p) => holds(p, "manageWebhooks"),
    },
    {
      to: "/feedback",
      labelKey: "nav.feedback",
      icon: MessagesSquareIcon,
      helpSlug: "read-feedback",
      visible: (p) => holds(p, "readFeedback"),
    },
  ],
  permissions: ["people.write", "people.read", "admin.permissions", "alerts.send"],
  events: { sends: ["student.enrolled", "alert.sent"], receives: [] },
} as const satisfies ModuleManifest;
