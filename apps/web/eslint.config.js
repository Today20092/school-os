import js from "@eslint/js"
import globals from "globals"
import reactHooks from "eslint-plugin-react-hooks"
import reactRefresh from "eslint-plugin-react-refresh"
import tseslint from "typescript-eslint"
import { defineConfig, globalIgnores } from "eslint/config"

export default defineConfig([
  globalIgnores(["dist"]),
  {
    files: ["**/*.{ts,tsx}"],
    extends: [
      js.configs.recommended,
      tseslint.configs.recommended,
      reactHooks.configs.flat.recommended,
      reactRefresh.configs.vite,
    ],
    languageOptions: {
      globals: globals.browser,
    },
    rules: {
      "react-refresh/only-export-components": "off",
    },
  },
  // ADR 0002: screens reach the server only through the oRPC contract and the data hooks.
  {
    files: ["src/**/*.{ts,tsx}"],
    ignores: ["src/lib/api.ts", "src/modules/hooks.ts", "src/main.tsx"],
    rules: {
      "@typescript-eslint/no-restricted-imports": [
        "error",
        {
          paths: [
            {
              name: "@workspace/fake-data",
              message:
                "Only src/lib/api.ts may create the API client (ADR 0002). Use a hook from @/modules/hooks.",
            },
            {
              name: "@tanstack/react-query",
              allowTypeImports: true,
              message:
                "Queries live in src/modules/hooks.ts (ADR 0002). Add or use a hook there.",
            },
            {
              name: "@/lib/api",
              importNames: ["client", "orpc"],
              message:
                "Screens never call the API client directly (ADR 0002). Add or use a hook in @/modules/hooks.",
            },
          ],
          patterns: [
            {
              group: ["@orpc/*"],
              allowTypeImports: true,
              message:
                "Only src/lib/api.ts and src/modules/hooks.ts touch oRPC (ADR 0002). Use a hook from @/modules/hooks.",
            },
          ],
        },
      ],
    },
  },
])
