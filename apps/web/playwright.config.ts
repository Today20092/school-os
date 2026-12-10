import { defineConfig } from "@playwright/test";

// The built app in fake-data mode. Speed bar (docs/usability.md) at desktop and phone width;
// the layout check sets its own widths.
const port = 4291;

export default defineConfig({
  testDir: "e2e",
  forbidOnly: !!process.env["CI"],
  reporter: "list",
  use: { baseURL: `http://localhost:${port}`, locale: "en-US" },
  projects: [
    {
      name: "desktop",
      testMatch: "speed.e2e.ts",
      use: { viewport: { width: 1280, height: 800 } },
    },
    {
      name: "phone",
      testMatch: "speed.e2e.ts",
      use: { viewport: { width: 320, height: 640 }, isMobile: true, hasTouch: true },
    },
    { name: "layout", testMatch: "layout.e2e.ts" },
  ],
  webServer: {
    command: `vite build && vite preview --port ${port} --strictPort`,
    url: `http://localhost:${port}`,
    // Always build: a server left running would test an old build.
    reuseExistingServer: false,
    timeout: 180_000,
  },
});
