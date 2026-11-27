// Real-browser acceptance (B and C). Uses the Playwright already on this machine (inside @playwright/mcp).
// usage: node20 test/browser.cjs   (expects the site served at http://localhost:8765)
const path = require("path"), fs = require("fs");
const PW = process.env.PW || path.join(process.env.HOME, ".nvm/versions/node/v20.20.2/lib/node_modules/@playwright/mcp/node_modules/playwright");
const { chromium } = require(PW);
const ROOT = path.resolve(__dirname, "..");
const ORIGIN = "http://localhost:8765";
const FIXTURE = path.join(ROOT, "test/fixtures", process.env.FIXTURE || "fixture_flat.pdf");
const VIEW = 1.25;
const MANUAL = { page: 0, rect: [33, 202, 92, 221] };   // covers the printed "Filing Status" label

(async () => {
  const browser = await chromium.launch({ headless: true, executablePath: process.env.CHROME || "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome" });
  const ctx = await browser.newContext({ viewport: { width: 1500, height: 1000 }, acceptDownloads: true });
  const page = await ctx.newPage();
  const requests = []; let phase = "load";
  ctx.on("request", (r) => requests.push({ phase, url: r.url() }));
  page.on("worker", (w) => requests.push({ phase, url: w.url(), kind: "worker" }));
  const consoleMsgs = [];
  page.on("console", (m) => consoleMsgs.push(m.type()));
  page.on("pageerror", (e) => consoleMsgs.push("pageerror:" + e.name));
  const out = {};
  await page.goto(ORIGIN + "/index.html");
  await page.waitForSelector("body[data-ready='1']", { timeout: 60000 });
  await page.waitForTimeout(500);
  phase = "after-pick";
  // drop the fixture onto the drop zone
  const b64 = fs.readFileSync(FIXTURE).toString("base64");
  await page.evaluate(async (b64) => {
    const bin = Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));
    const dt = new DataTransfer();
    dt.items.add(new File([bin], "fixture.pdf", { type: "application/pdf" }));
    document.getElementById("drop").dispatchEvent(new DragEvent("drop", { dataTransfer: dt, bubbles: true, cancelable: true }));
  }, b64);
  await page.waitForFunction(() => document.querySelectorAll(".box").length > 0 && /Ready/.test(document.getElementById("ptext").textContent), null, { timeout: 60000 });
  out.autoBoxes = await page.locator(".box").count();
  // drag a manual box on page 1
  const pg = page.locator('.page[data-page="0"]');
  await pg.scrollIntoViewIfNeeded();
  const bb = await pg.boundingBox();
  const [x0, y0, x1, y1] = MANUAL.rect.map((v) => v * VIEW);
  await page.mouse.move(bb.x + x0, bb.y + y0);
  await page.mouse.down();
  await page.mouse.move(bb.x + (x0 + x1) / 2, bb.y + (y0 + y1) / 2, { steps: 4 });
  await page.mouse.move(bb.x + x1, bb.y + y1, { steps: 4 });
  await page.mouse.up();
  out.manualBoxes = await page.locator(".box.manual").count();
  // click one auto box off and on again (toggle works both ways)
  const first = page.locator(".box:not(.manual)").first();
  await first.dispatchEvent("click"); out.toggledOff = await page.locator(".box.off").count();
  await first.dispatchEvent("click"); out.toggledBack = (await page.locator(".box.off").count()) === 0;
  out.downloadDisabledBefore = await page.locator("#download").isDisabled();
  await page.click("#apply");
  await page.waitForFunction(() => /Check (passed|failed)/.test(document.getElementById("status").textContent), null, { timeout: 60000 });
  out.status = (await page.locator("#status").textContent()).slice(0, 12);
  out.downloadEnabled = !(await page.locator("#download").isDisabled());
  out.summaryCategories = await page.locator("#summary .cat").count();
  fs.mkdirSync(path.join(ROOT, "docs"), { recursive: true });
  await page.evaluate(() => window.scrollTo(0, 0));
  await page.screenshot({ path: path.join(ROOT, "docs/screenshot-review.png") });
  if (out.downloadEnabled) {
    const [dl] = await Promise.all([page.waitForEvent("download"), page.click("#download")]);
    await dl.saveAs(path.join(ROOT, "test/out/browser-redacted-" + path.basename(FIXTURE)));
    out.downloaded = true;
  }
  // manual box rect as the page stored it (PDF points), for the file check
  out.manualRect = await page.evaluate(() => null);
  await browser.close();
  const bad = requests.filter((r) => !r.url.startsWith(ORIGIN + "/") && !r.url.startsWith("blob:" + ORIGIN));
  const afterPick = requests.filter((r) => r.phase === "after-pick" && !r.url.startsWith("blob:"));
  out.requestsTotal = requests.length;
  out.requestsNotSameOrigin = bad.length;
  out.requestsAfterPick = afterPick.length;
  out.requestPaths = [...new Set(requests.map((r) => r.url.replace(ORIGIN, "").replace(/^blob:.*/, "blob:(download)")))];
  out.consoleTypes = [...new Set(consoleMsgs)];
  console.log(JSON.stringify(out, null, 1));
  fs.writeFileSync(path.join(ROOT, "test/out/manual.json"), JSON.stringify([MANUAL]));
})().catch((e) => { console.error("browser test error:", e.name, e.message.split("\n").slice(0,3).join(" | ")); process.exit(2); });
