import { describe, expect, it } from "vitest"

import { parseHelp } from "./help-markdown"

describe("parseHelp", () => {
  it("reads headings, paragraphs, nested lists and bold", () => {
    const blocks = parseHelp(
      "# Title\n\nOpen **Grades**.\n\n1. One\n2. Two:\n   - **A:** a\n   - B\n\n- Dot"
    )
    expect(blocks.map((b) => b.type)).toEqual([
      "heading",
      "paragraph",
      "list",
      "list",
    ])
    expect(blocks[1]).toEqual({
      type: "paragraph",
      text: [
        { text: "Open ", bold: false },
        { text: "Grades", bold: true },
        { text: ".", bold: false },
      ],
    })
    const ol = blocks[2] as Extract<(typeof blocks)[number], { type: "list" }>
    expect(ol.ordered).toBe(true)
    expect(ol.items).toHaveLength(2)
    expect(ol.items[1]!.children).toHaveLength(2)
  })

  it("turns the frontmatter title into the first heading", () => {
    const [first, second] = parseHelp('---\ntitle: "How do I?"\n---\n\nBody.')
    expect(first).toEqual({
      type: "heading",
      level: 1,
      text: [{ text: "How do I?", bold: false }],
    })
    expect(second?.type).toBe("paragraph")
  })

  it("reads every help page without leaving Markdown marks behind", () => {
    const pages = import.meta.glob<string>(
      "../../../help/src/content/docs/*.md",
      { query: "?raw", import: "default", eager: true }
    )
    expect(Object.keys(pages).length).toBeGreaterThan(5)
    for (const [file, md] of Object.entries(pages)) {
      const text = JSON.stringify(parseHelp(md))
      expect(text, file).not.toMatch(/\*\*|"#|---|title:/)
    }
  })
})
