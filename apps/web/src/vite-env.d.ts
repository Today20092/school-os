/// <reference types="vite/client" />

interface ImportMetaEnv {
  /** Where the help site is published, for example https://help.example.org. Unset hides the link. */
  readonly VITE_HELP_URL?: string;
  /** The root package.json version, set by vite.config.ts; unset in tests. */
  readonly VITE_APP_VERSION?: string;
}
