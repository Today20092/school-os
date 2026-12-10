import tailwindcss from "@tailwindcss/vite";
import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";

// With VITE_API=server the app calls /rpc and /auth on its own origin, and the dev server passes it on to
// the school-os server. changeOrigin sends Host: localhost, the host the seed registers.
const server = process.env["SERVER_URL"] ?? "http://localhost:3000";

export default defineConfig({
  plugins: [react(), tailwindcss()],
  server: {
    host: true,
    proxy: {
      "/rpc": { target: server, changeOrigin: true },
      "/auth": { target: server, changeOrigin: true },
      "/files": { target: server, changeOrigin: true },
    },
  },
});
