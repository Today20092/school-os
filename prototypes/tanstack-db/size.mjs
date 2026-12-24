// gzip of the JavaScript in two dist folders: node size.mjs <main dist> <db dist>
import { readdirSync, readFileSync } from "node:fs";
import { gzipSync } from "node:zlib";
const files = (dist) => readdirSync(`${dist}/assets`).filter((f) => f.endsWith(".js")).map((f) => {
  const code = readFileSync(`${dist}/assets/${f}`);
  return { f, name: f.replace(/-[\w-]{8}\.js$/, ""), gz: gzipSync(code, { level: 9 }).length, code: code.toString() };
});
const closure = (list, entry) => {
  const seen = new Set(), next = [entry];
  while (next.length) {
    const f = next.pop();
    if (seen.has(f)) continue;
    seen.add(f);
    const code = list.find((x) => x.f === f)?.code ?? "";
    for (const [, dep] of code.matchAll(/(?:from|import)\s*"\.\/([\w.-]+\.js)"/g)) next.push(dep);
  }
  return seen;
};
for (const dist of process.argv.slice(2)) {
  const list = files(dist);
  const html = readFileSync(`${dist}/index.html`, "utf8");
  const entry = /src="\/assets\/([\w.-]+\.js)"/.exec(html)[1];
  const kb = (set) => (list.filter((x) => set.has(x.f)).reduce((n, x) => n + x.gz, 0) / 1024).toFixed(1);
  const start = closure(list, entry);
  const book = list.find((x) => x.code.includes("data-cell") && x.code.includes("inputMode"));
  const screen = closure(list, book.f);
  const extra = new Set([...screen].filter((f) => !start.has(f)));
  console.log(dist, "\n  all", kb(new Set(list.map((x) => x.f))), "KB; start", kb(start), "KB; gradebook chunk", book.f, (book.gz / 1024).toFixed(1), "KB; its files beyond start", kb(extra), "KB", [...extra].join(" "));
}
