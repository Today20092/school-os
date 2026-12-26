import { UtensilsIcon } from "lucide-react";
import { type ModuleManifest } from "@school-os/contract";

export const manifest = {
  id: "cafeteria",
  name: "Cafeteria",
  // Families order for their children and staff for themselves; the school chooses which (issue 487).
  // Students only where everyone just reads the menu (issue 831).
  roles: ["parent", "teacher", "admin", "student"],
  pages: [{ path: "/lunch" }, { path: "/lunch/manage", helpSlug: "order-lunch" }],
  nav: [
    {
      to: "/lunch",
      labelKey: "nav.lunch",
      hintKey: "navHint.lunch",
      icon: UtensilsIcon,
      helpSlug: "order-lunch",
      visible: (p) => p.roles.some((r) => r !== "student") || !!p.readsLunch,
    },
  ],
  commands: [],
  records: { meal: "palette.meals" },
  permissions: ["lunch.order.own", "lunch.manage"],
  events: { sends: [], receives: [] },
} as const satisfies ModuleManifest;
