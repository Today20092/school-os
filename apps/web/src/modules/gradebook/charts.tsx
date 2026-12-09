import { useMemo } from "react"
import { barY, defineChart, lineY } from "@tanstack/charts"
import { Chart } from "@tanstack/charts/react"
import { scaleBand } from "@tanstack/charts/scales/band"
import { scaleLinear } from "@tanstack/charts/scales/linear"
import { scalePoint } from "@tanstack/charts/scales/point"

import { shortDate } from "@/lib/format"

// Colours come from the chart tokens, so charts follow the theme and the school accent.

/** A student's grade in one class over the quarter. */
export function GradeTrendChart({
  points,
  label,
}: {
  points: { date: string; percent: number }[]
  label: string
}) {
  const rows = useMemo(
    () => points.map((p) => ({ day: shortDate(p.date), percent: p.percent })),
    [points]
  )
  const definition = useMemo(
    () =>
      defineChart({
        marks: [
          lineY(rows, {
            x: "day",
            y: "percent",
            points: true,
            stroke: "var(--chart-1)",
          }),
        ],
        scales: {
          x: {
            scale: () => scalePoint<string>().padding(0.3),
            axis: { tickLabels: { rotate: 0 } },
          },
          y: {
            scale: scaleLinear().domain([
              Math.min(50, ...rows.map((r) => r.percent)),
              100,
            ]),
            grid: true,
            axis: { ticks: { format: (v: number) => `${v}%` } },
          },
        },
      }),
    [rows]
  )
  return (
    <Chart
      definition={definition}
      ariaLabel={label}
      initialWidth={560}
      height={200}
    />
  )
}

/** How many students have each letter grade. */
export function DistributionChart({
  rows,
  label,
}: {
  rows: { letter: string; count: number }[]
  label: string
}) {
  const definition = useMemo(
    () =>
      defineChart({
        marks: [
          barY(rows, {
            x: "letter",
            y: "count",
            fill: "var(--chart-1)",
            radius: 4,
            maxThickness: 48,
          }),
        ],
        scales: {
          x: { scale: () => scaleBand<string>().padding(0.25) },
          y: {
            scale: scaleLinear,
            nice: true,
            grid: true,
            // Whole students only: one tick per count.
            axis: {
              ticks: {
                values: Array.from(
                  { length: Math.max(1, ...rows.map((r) => r.count)) + 1 },
                  (_, i) => i
                ),
              },
            },
          },
        },
      }),
    [rows]
  )
  return (
    <Chart
      definition={definition}
      ariaLabel={label}
      initialWidth={480}
      height={220}
    />
  )
}
