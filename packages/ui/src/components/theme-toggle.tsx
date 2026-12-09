import { MonitorIcon, MoonIcon, SunIcon } from "lucide-react"

import { ToggleGroup, ToggleGroupItem } from "./toggle-group"
import { useTheme, type ThemePreference } from "../hooks/use-theme"

type Labels = Record<ThemePreference, string> & { group: string }

const defaultLabels: Labels = {
  group: "Colour theme",
  system: "System",
  light: "Light",
  dark: "Dark",
}

const options = [
  { value: "system", Icon: MonitorIcon },
  { value: "light", Icon: SunIcon },
  { value: "dark", Icon: MoonIcon },
] as const

/** System/Light/Dark switch. Pass translated `labels`; the package has no i18n of its own. */
export function ThemeToggle({ labels = defaultLabels }: { labels?: Labels }) {
  const { theme, setTheme } = useTheme()
  return (
    <ToggleGroup
      aria-label={labels.group}
      value={[theme]}
      onValueChange={(next) => next[0] && setTheme(next[0] as ThemePreference)}
      variant="outline"
      size="sm"
    >
      {options.map(({ value, Icon }) => (
        <ToggleGroupItem
          key={value}
          value={value}
          aria-label={labels[value]}
          title={labels[value]}
        >
          <Icon />
        </ToggleGroupItem>
      ))}
    </ToggleGroup>
  )
}
