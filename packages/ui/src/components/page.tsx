import * as React from "react"
import { cn } from "cn"

/**
 * Page framing shared by every module screen, so width, gutters and heading
 * levels match everywhere. Use inside AppShell:
 *   <Page><PageHeader title=… /><PageSection title=…>…</PageSection></Page>
 */

const widths = {
  default: "max-w-6xl",
  narrow: "max-w-3xl", // forms, reading
  wide: "max-w-none", // tables like the gradebook
} as const

export function Page({
  width = "default",
  className,
  ...props
}: React.ComponentProps<"div"> & { width?: keyof typeof widths }) {
  return (
    <div
      data-slot="page"
      className={cn(
        "mx-auto flex w-full flex-col gap-8 px-4 py-6 sm:px-6 lg:py-8",
        widths[width],
        className
      )}
      {...props}
    />
  )
}

/** The page's single h1, with an optional description and actions (primary action last). */
export function PageHeader({
  title,
  description,
  actions,
  className,
}: {
  title: React.ReactNode
  description?: React.ReactNode
  actions?: React.ReactNode
  className?: string
}) {
  return (
    <header
      data-slot="page-header"
      className={cn(
        "flex flex-wrap items-end justify-between gap-4",
        className
      )}
    >
      <div className="flex min-w-0 flex-col gap-1">
        <h1 className="font-heading text-2xl font-semibold tracking-tight text-balance">
          {title}
        </h1>
        {description && (
          <p className="max-w-prose text-muted-foreground">{description}</p>
        )}
      </div>
      {actions && <div className="flex flex-wrap gap-2">{actions}</div>}
    </header>
  )
}

/** A labelled region of a page with an h2. Gives screen readers a landmark per section. */
export function PageSection({
  title,
  description,
  actions,
  children,
  className,
}: {
  title: React.ReactNode
  description?: React.ReactNode
  actions?: React.ReactNode
  children: React.ReactNode
  className?: string
}) {
  const id = React.useId()
  return (
    <section
      data-slot="page-section"
      aria-labelledby={id}
      className={cn("flex flex-col gap-4", className)}
    >
      <div className="flex flex-wrap items-end justify-between gap-2">
        <div className="flex min-w-0 flex-col gap-1">
          <h2 id={id} className="font-heading text-lg font-semibold">
            {title}
          </h2>
          {description && (
            <p className="text-sm text-muted-foreground">{description}</p>
          )}
        </div>
        {actions && <div className="flex flex-wrap gap-2">{actions}</div>}
      </div>
      {children}
    </section>
  )
}
