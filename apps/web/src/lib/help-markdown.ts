// Reads the small Markdown subset the help pages use (apps/help/README.md):
// a frontmatter title, headings, paragraphs, numbered and bulleted lists one level deep, **bold** and links.
// shortcut: enough for in-app help; the help site (#29) renders full Markdown.

export type Inline = { text: string; bold: boolean }[];
type ListItem = { text: Inline; children: Inline[] };
export type Block =
  | { type: "heading"; level: number; text: Inline }
  | { type: "paragraph"; text: Inline }
  | { type: "list"; ordered: boolean; items: ListItem[] };

const inline = (s: string): Inline =>
  s
    // shortcut: a link shows as its text, so a cross-link reads as the page's name; make it clickable if people ask.
    .replace(/\[([^\]]+)\]\([^)]+\)/g, "$1")
    .split(/(\*\*[^*]+\*\*)/)
    .filter(Boolean)
    .map((part) =>
      part.startsWith("**") && part.endsWith("**")
        ? { text: part.slice(2, -2), bold: true }
        : { text: part, bold: false },
    );

export function parseHelp(markdown: string): Block[] {
  const blocks: Block[] = [];
  let para: string[] = [];
  // Starlight keeps the page title in frontmatter; show it as the page heading.
  const front = /^---\r?\n([\s\S]*?)\r?\n---\r?\n/.exec(markdown);
  if (front) {
    const title = /^title:\s*"?(.*?)"?\s*$/m.exec(front[1] ?? "")?.[1];
    if (title) blocks.push({ type: "heading", level: 1, text: inline(title) });
    markdown = markdown.slice(front[0].length);
  }
  const flush = () => {
    if (para.length) blocks.push({ type: "paragraph", text: inline(para.join(" ")) });
    para = [];
  };
  for (const line of markdown.replace(/\r/g, "").split("\n")) {
    const heading = /^(#{1,3}) (.*)/.exec(line);
    const item = /^(\d+\.|-) (.*)/.exec(line);
    const child = /^\s+- (.*)/.exec(line);
    const last = blocks.at(-1);
    if (!line.trim()) flush();
    else if (heading) {
      flush();
      blocks.push({
        type: "heading",
        level: (heading[1] ?? "#").length,
        text: inline(heading[2] ?? ""),
      });
    } else if (child && last?.type === "list" && !para.length) {
      last.items.at(-1)?.children.push(inline(child[1] ?? ""));
    } else if (item) {
      flush();
      const ordered = item[1] !== "-";
      const entry = { text: inline(item[2] ?? ""), children: [] };
      if (last?.type === "list" && last.ordered === ordered) last.items.push(entry);
      else blocks.push({ type: "list", ordered, items: [entry] });
    } else para.push(line.trim());
  }
  flush();
  return blocks;
}
