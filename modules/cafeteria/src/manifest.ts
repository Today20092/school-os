import { UtensilsIcon } from "lucide-react";
import { lazy } from "react";
import { type ModuleManifest } from "@school-os/contract";

export const manifest = {
  id: "cafeteria",
  name: "Cafeteria",
  // Families order for their children and staff for themselves; the school chooses which (issue 487).
  roles: ["parent", "teacher", "admin"],
  pages: [{ path: "/lunch" }, { path: "/lunch/manage", helpSlug: "order-lunch" }],
  nav: [
    {
      to: "/lunch",
      labelKey: "nav.lunch",
      hintKey: "navHint.lunch",
      icon: UtensilsIcon,
      helpSlug: "order-lunch",
    },
  ],
  widgets: [
    {
      id: "cafeteria.lunch",
      titleKey: "nav.lunch",
      roles: ["parent"],
      homes: ["parent"],
      width: "narrow",
      defaultOrder: 50,
      // One a parent can add.
      defaultShown: false,
      component: lazy(() => import("./widgets/lunch.tsx")),
    },
  ],
  commands: [],
  records: { meal: "palette.meals" },
  permissions: ["lunch.order.own", "lunch.manage"],
  events: { sends: [], receives: [] },
} as const satisfies ModuleManifest;
