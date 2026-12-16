// Reads docs/features.md (issue 463), so the Features page never drifts from it.

type Feature = { name: string; description: string; working: boolean };
export type FeatureGroup = { id: string; title: string; features: Feature[] };
export type FeatureList = { core: FeatureGroup[]; modules: FeatureGroup[] };

/** Module names that a plain "capitalise and drop hyphens" reads wrong. */
const titles: Record<string, string> = {
  "google-workspace": "Google Workspace",
  "sms-whatsapp": "SMS and WhatsApp",
  "state-reports": "State reports",
};

/** Markdown links become their text and code marks go, so the page shows plain sentences. */
const plain = (text: string) => text.replace(/\[([^\]]+)\]\([^)]+\)/g, "$1").replaceAll("`", "");

const cells = (row: string) =>
  row
    .slice(row.indexOf("|") + 1, row.lastIndexOf("|"))
    .split("|")
    .map((cell) => cell.trim());

export function parseFeatures(markdown: string): FeatureList {
  const list: FeatureList = { core: [], modules: [] };
  let part: FeatureGroup[] | undefined;
  let group: FeatureGroup | undefined;
  let columns: string[] | undefined;

  for (const line of markdown.split(/\r?\n/)) {
    if (line.startsWith("## ")) {
      const heading = line.slice(3).trim();
      part = heading === "Core" ? list.core : heading === "Modules" ? list.modules : undefined;
      group = undefined;
    } else if (line.startsWith("### ") && part) {
      const raw = plain(line.slice(4).trim());
      // Module headings are package names (islamic-calendar); core headings keep their hyphens (Sign-in).
      const name = part === list.modules ? raw.replaceAll("-", " ") : raw;
      const title = titles[raw] ?? name.charAt(0).toUpperCase() + name.slice(1);
      group = { id: raw.toLowerCase().replace(/[^a-z0-9]+/g, "-"), title, features: [] };
      part.push(group);
    } else if (!line.startsWith("|")) {
      columns = undefined;
    } else if (!columns) {
      columns = cells(line);
    } else if (group && !line.startsWith("|---") && columns.includes("Status")) {
      const row = cells(line);
      const status = row[columns.indexOf("Status")];
      if (status !== "Working" && status !== "Planned") {
        throw new Error(`docs/features.md: "${line}" needs a Status of Working or Planned.`);
      }
      const name = plain(row[0] ?? "");
      group.features.push({
        name: name.charAt(0).toUpperCase() + name.slice(1),
        description: plain(row[columns.indexOf("What it does")] ?? ""),
        working: status === "Working",
      });
    }
  }
  return list;
}
