import type { en } from "./locales/en.ts";

// Types every `t()` key, in the app and all modules, so `tsc` rejects one that doesn't exist.
declare module "i18next" {
  interface CustomTypeOptions {
    resources: { translation: typeof en };
  }
}
