import { defineConfig } from "@playwright/test";

// The Pilot speed bar (docs/usability.md): the built app in fake-data mode, at desktop and phone width.
const port = 4291;

export default defineConfig({
  testDir: "e2e",
  testMatch: "*.e2e.ts",
  forbidOnly: !!process.env["CI"],
  reporter: "list",
  use: { baseURL: `http://localhost:${port}`, locale: "en-US" },
  projects: [
    { name: "desktop", use: { viewport: { width: 1280, height: 800 } } },
    {
      name: "phone",
      use: { viewport: { width: 320, height: 640 }, isMobile: true, hasTouch: true },
    },
  ],
  webServer: {
    command: `vite build && vite preview --port ${port} --strictPort`,
    url: `http://localhost:${port}`,
    // Always build: a server left running would test an old build.
    reuseExistingServer: false,
    timeout: 180_000,
  },
});
