import type { ModuleManifest } from "@school-os/contract";

// Core (ADR 0005): the shell's own pages. The home module owns Home.
export const manifest = {
  id: "core",
  name: "Core",
  roles: ["parent", "student", "teacher", "admin"],
  pages: [{ path: "/quiet-hours", helpSlug: "quiet-hours" }],
  nav: [],
  commands: [],
  records: { student: "palette.students" },
  permissions: [],
  events: { sends: [], receives: [] },
} as const satisfies ModuleManifest;
