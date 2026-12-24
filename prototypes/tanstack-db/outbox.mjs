import { createServer } from "node:http";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
const root = new URL("../../", import.meta.url).pathname;
const { chromium } = createRequire(`${root}apps/web/package.json`)("@playwright/test");
const js = readFileSync(process.argv[2]);
const saved = [];
let person = "A";
const server = createServer((req, res) => {
  if (req.url === "/save") {
    let body = "";
    req.on("data", (d) => (body += d)).on("end", () => {
      saved.push(`${JSON.parse(body).id} as ${person} (${String(req.headers["idempotency-key"]).slice(0, 8)})`);
      res.end("{}");
    });
  } else if (req.url === "/page.js") res.setHeader("content-type", "text/javascript").end(js);
  else res.setHeader("content-type", "text/html").end('<!doctype html><script type="module" src="/page.js"></script>');
}).listen(4393);
const browser = await chromium.launch();
const context = await browser.newContext();
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const open = async (page) => { await page.goto("http://localhost:4393/"); await page.waitForFunction(() => window.outbox); await page.evaluate(() => outbox.ready()); };
const ask = (page, name, arg) => page.evaluate(([n, a]) => outbox[n](a), [name, arg]);
const one = await context.newPage(); await open(one);
const two = await context.newPage(); await open(two);
await wait(300);
console.log("keeps offline scores: tab 1", await ask(one, "keeps"), "| tab 2", await ask(two, "keeps"));
await context.setOffline(true);
await ask(one, "type", { id: "tab1", score: 5 });
await ask(two, "type", { id: "tab2", score: 6 });
await wait(500);
console.log("offline: tab 1 shows", await ask(one, "shown"), "| tab 2 shows", await ask(two, "shown"), "| stored", (await ask(one, "stored")).length);
await context.setOffline(false);
await one.reload(); await open(one);
await wait(4000);
console.log("online again, tab 1 reloaded: server got", saved);
await one.close(); await wait(1500);
console.log("tab 1 closed: tab 2 keeps offline scores", await ask(two, "keeps"));
await two.close();
// A's session ends offline; B signs in on the same device.
saved.length = 0;
const a = await context.newPage(); await open(a); await context.setOffline(true);
await ask(a, "type", { id: "line-item-9:student-7", score: 3 }); await wait(500);
console.log("A's score on disk:", (await ask(a, "stored"))[0]?.includes("student-7"));
await a.close(); await context.setOffline(false); person = "B";
const b = await context.newPage(); await open(b); await wait(4000);
console.log("B signed in: server got", saved);
// Wiping.
await context.setOffline(true); await ask(b, "type", { id: "wipe:student-8", score: 1 }); await wait(300);
await ask(b, "clear"); await wait(300);
console.log("after clearOutbox: stored", (await ask(b, "stored")).length, "| still in memory", await ask(b, "shown"), "| databases", await ask(b, "databases"));
await browser.close(); server.close(); process.exit();
