import type { School } from "@workspace/contract"

/** School logo and name at the top of the sidebar. Fake schools have no logo file, so we show an initial. */
export function SchoolBrand({ school }: { school: School }) {
  return (
    <div className="flex items-center gap-2 px-2 py-1.5">
      <span
        aria-hidden
        className="flex size-8 shrink-0 items-center justify-center rounded-lg bg-primary font-semibold text-primary-foreground"
      >
        {school.shortName[0]}
      </span>
      <span className="truncate font-heading font-semibold">{school.name}</span>
    </div>
  )
}
