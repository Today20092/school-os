// Blocks physical left/right Tailwind classes so layouts mirror in Arabic (#25).
// Use logical ones instead: ms-/me-, ps-/pe-, start-/end-, border-s/e, rounded-s/e, text-start/end.
// Allowed: a class behind a `side=left|right` variant (the side is already physical),
// or a line with, or after, a `physical-ok: <reason>` comment.
import { readFileSync, readdirSync, statSync } from "node:fs"
import { join } from "node:path"

const PHYSICAL =
  /^-?(ml|mr|pl|pr|left|right|border-l|border-r|rounded-l|rounded-r|rounded-tl|rounded-tr|rounded-bl|rounded-br|scroll-ml|scroll-mr|scroll-pl|scroll-pr)-|^(text-left|text-right|float-left|float-right)$/

const files = (dir) =>
  readdirSync(dir).flatMap((name) => {
    const path = join(dir, name)
    if (name === "node_modules" || name.endsWith(".gen.ts")) return []
    return statSync(path).isDirectory()
      ? files(path)
      : /\.tsx?$/.test(name)
        ? [path]
        : []
  })

const problems = []
for (const file of process.argv.slice(2).flatMap(files)) {
  const lines = readFileSync(file, "utf8").split("\n")
  lines.forEach((line, i) => {
    const trimmed = line.trim()
    if (trimmed.startsWith("//") || trimmed.startsWith("*")) return
    if (/physical-ok/.test(line) || /physical-ok/.test(lines[i - 1] ?? ""))
      return
    for (const match of line.matchAll(/["'`]([^"'`]*)["'`]/g)) {
      for (const token of match[1].split(/\s+/)) {
        const parts = token.split(":")
        const utility = parts.pop()
        if (!utility || !PHYSICAL.test(utility)) continue
        if (parts.some((v) => /side=(left|right)/.test(v))) continue
        problems.push(`${file}:${i + 1}  ${token}`)
      }
    }
  })
}

if (problems.length) {
  console.error(
    "Physical left/right classes don't mirror for Arabic. Use ms-/me-, ps-/pe-, start-/end-, text-start/end, or add a `physical-ok: <reason>` comment:"
  )
  for (const p of problems) console.error("  " + p)
  process.exit(1)
}
console.log("No physical left/right classes.")
