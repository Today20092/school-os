import { useSyncExternalStore } from "react"

export type ThemePreference = "system" | "light" | "dark"

type ThemeApi = {
  read: () => ThemePreference
  set: (pref: ThemePreference) => void
  apply: (pref?: ThemePreference) => void
}

// Installed by the inline boot script in the app's index.html, which runs before first paint.
declare global {
  interface Window {
    __theme?: ThemeApi
  }
}

function subscribe(onChange: () => void) {
  window.addEventListener("themechange", onChange)
  return () => window.removeEventListener("themechange", onChange)
}

const getPreference = () =>
  (document.documentElement.dataset.themePreference as ThemePreference) ??
  "system"

/** The user's System/Light/Dark choice and a setter. Dark mode itself comes from tokens. */
export function useTheme() {
  const theme = useSyncExternalStore(subscribe, getPreference, () => "system")
  const setTheme = (pref: ThemePreference) => window.__theme?.set(pref)
  return { theme, setTheme }
}
