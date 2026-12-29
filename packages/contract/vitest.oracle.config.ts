// TRIAL: only the oracles, away from the root config, which needs PostgreSQL and runs in CI.
import { defineConfig } from "vitest/config";

export default defineConfig({ test: { include: ["src/**/*.oracle.ts"] } });
