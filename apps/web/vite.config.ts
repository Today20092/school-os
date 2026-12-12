import { readFileSync } from "node:fs";
import tailwindcss from "@tailwindcss/vite";
import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";

// The app calls the server's paths on its own origin, and the dev server passes them on to the
// school-os server. changeOrigin sends Host: localhost, the host the seed registers.
const server = process.env["SERVER_URL"] ?? "http://localhost:3000";
const target = { target: server, changeOrigin: true };

const { version } = JSON.parse(
  readFileSync(new URL("../../package.json", import.meta.url), "utf8"),
);

export default defineConfig({
  define: { "import.meta.env.VITE_APP_VERSION": JSON.stringify(version) },
  plugins: [react(), tailwindcss()],
  server: {
    host: true,
    proxy: {
      "/rpc": target,
      "/auth": target,
      "/files": target,
      "/sign-in-methods": target,
      "/api": target,
      "/health": target,
      // Only the .ics feeds: /calendar itself is the app's calendar screen.
      "^/calendar/.+\\.ics": target,
    },
  },
});
