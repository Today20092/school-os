import { MessageSquareIcon } from "lucide-react";
import { hasRole, holds } from "@school-os/contract";
import type { ModuleManifest } from "@school-os/contract";

export const manifest = {
  id: "messages",
  name: "Messages",
  // Students have no messages yet, as in the WIP.
  roles: ["parent", "teacher", "admin"],
  pages: [{ path: "/inbox", title: "Messages" }],
  nav: [
    {
      to: "/inbox",
      labelKey: "nav.messages",
      icon: MessageSquareIcon,
      helpSlug: "messages",
      // Billing staff handle money only (#26).
      visible: (p) => !hasRole(p, "admin") || holds(p, "startConversations"),
      badge: "unread-messages",
    },
  ],
  permissions: ["messages.read.own", "messages.send.class"],
  events: { sends: ["message.sent"], receives: [] },
} as const satisfies ModuleManifest;
