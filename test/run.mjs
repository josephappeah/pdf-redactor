// Node acceptance test for site/redactor.js on synthetic fixtures. Prints counts and categories only.
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import * as mupdf from "mupdf";
import { analyze, applyRedactions, check, needlesFor, redactAndVerify, restrip } from "../site/redactor.js";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const FX = path.join(HERE, "fixtures");
const V = JSON.parse(fs.readFileSync(path.join(FX, "fake_values.json"), "utf8"));
const norm = (s) => s.replace(/\s+/g, "").toLowerCase();
const digits = (s) => s.replace(/\D/g, "");

export function docText(bytes) {
  const doc = mupdf.Document.openDocument(bytes, "application/pdf");
  let t = "";
  for (let i = 0; i < doc.countPages(); i++) t += doc.loadPage(i).toStructuredText("preserve-whitespace").asText() + "\n";
  return t;
}
function present(text, v) {
  const n = norm(text);
  if (n.includes(norm(v))) return true;
  const d = digits(v);
  if (d.length >= 5 && /^[\d\s\-.()+/]+$/.test(v)) {
    const lineDigits = text.split("\n").flatMap((ln) => ln.split(/[A-Za-z]+/).map(digits));
    return lineDigits.some((x) => x.includes(d));
  }
  return false;
}
function textOfPrepared(pdf) {
  let t = "";
  for (let i = 0; i < pdf.countPages(); i++) t += pdf.loadPage(i).toStructuredText("preserve-whitespace").asText() + "\n";
  return t;
}
function counts(hits) {
  const c = {};
  for (const h of hits) c[h.cat] = (c[h.cat] || 0) + 1;
  return Object.entries(c).sort().map(([k, v]) => `${k}=${v}`).join(" ");
}

let failures = 0;
const result = (name, ok, detail = "") => { console.log(`  ${ok ? "PASS" : "FAIL"}  ${name}${detail ? "  (" + detail + ")" : ""}`); if (!ok) failures++; };

export function runOne(bytes, { ids, income = [], names = [], dropOne = false }) {
  const a = analyze(mupdf, bytes, { names });
  const inputText = textOfPrepared(a.pdf);
  let hits = a.hits;
  let skipped = null;
  if (dropOne) {           // negative test: deliberately skip every box for one detected value
    const target = hits.find((h) => h.cat === "ssn_itin") || hits[0];
    skipped = target;
    const tv = norm(target.value);
    hits = hits.filter((h) => norm(h.value) !== tv && !norm(h.value).includes(tv));
  }
  const boxes = hits.map((h) => ({ page: h.page, rect: h.rect }));
  const out = applyRedactions(mupdf, bytes, boxes);
  const needles = needlesFor(dropOne ? a.hits : hits);
  const chk = check(mupdf, out.bytes, { needles });
  let opens = true, outText = "";
  try { outText = docText(out.bytes); } catch { opens = false; }
  const inIds = ids.filter((v) => present(inputText, v));
  const leaked = inIds.filter((v) => present(outText, v));
  const keptIncome = income.filter((v) => present(inputText, v) && present(outText, v)).length;
  return { a, out, chk, opens, inIds, leaked, keptIncome, incomeIn: income.filter((v) => present(inputText, v)).length, skipped };
}

const cases = [
  { name: "fillable 1040", file: "fixture_fillable.pdf", ids: V.identifiers, income: V.income },
  { name: "flat 1040", file: "fixture_flat.pdf", ids: V.identifiers, income: V.income },
  { name: "patterns page", file: "fixture_patterns.pdf", ids: V.patterns_identifiers, income: V.patterns_income, names: V.patterns_names.split(",") },
];

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  for (const c of cases) {
    const bytes = new Uint8Array(fs.readFileSync(path.join(FX, c.file)));
    const r = runOne(bytes, c);
    console.log(`${c.name}: pages=${r.a.pages.length} hits=${r.a.hits.length} [${counts(r.a.hits)}]`);
    result("every fake identifier present in input is gone from output text", r.leaked.length === 0, `${r.inIds.length} present in input, ${r.leaked.length} remain`);
    result("output opens", r.opens);
    result("check passes", r.chk.pass, Object.entries(r.chk.problems).map(([k, v]) => `${k}: ${v}`).join("; "));
    console.log(`  info  income figures kept ${r.keptIncome}/${r.incomeIn}; notes: ${r.a.notes.length + r.out.notes.length}`);
  }
  // negative test
  {
    const bytes = new Uint8Array(fs.readFileSync(path.join(FX, "fixture_patterns.pdf")));
    const r = runOne(bytes, { ids: V.patterns_identifiers, names: V.patterns_names.split(","), dropOne: true });
    console.log(`negative test (one ${r.skipped.cat} value deliberately skipped):`);
    result("check fails", !r.chk.pass, Object.entries(r.chk.problems).map(([k, v]) => `${k}: ${v}`).join("; "));
  }
  // scanned: v1 has no OCR, so the check must refuse rather than pass
  {
    const bytes = new Uint8Array(fs.readFileSync(path.join(FX, "fixture_scanned.pdf")));
    const a = analyze(mupdf, bytes);
    const out = applyRedactions(mupdf, bytes, a.hits.map((h) => ({ page: h.page, rect: h.rect })));
    const chk = check(mupdf, out.bytes, { needles: needlesFor(a.hits) });
    console.log(`scanned 1040 (no OCR in v1): scanned pages=${a.pages.filter((p) => p.scanned).length}`);
    result("check fails closed on scanned pages", !chk.pass, Object.keys(chk.problems).join("; "));
  }
  // a needle that appears twice, with only one copy detected (the label sits next to the first copy only)
  {
    const pdf = new mupdf.PDFDocument();
    const font = pdf.addSimpleFont(new mupdf.Font("Helvetica"));
    const T = (x, y, s) => `BT /F1 10 Tf ${x} ${y} Td (${s}) Tj ET\n`;
    const val = "987654320";
    for (const c of [T(72, 700, "Social security number") + T(72, 686, val), T(72, 600, "Reference " + val + " in the body text")])
      pdf.insertPage(-1, pdf.addPage([0, 0, 612, 792], 0, pdf.addObject({ Font: { F1: font } }), c));
    const bytes = pdf.saveToBuffer("").asUint8Array().slice();
    const a = analyze(mupdf, bytes);
    const detected = a.hits.filter((h) => h.cat !== "repeat");
    const needles = needlesFor(detected);
    console.log(`needle twice, one copy detected: detected=${detected.length} repeats=${a.hits.length - detected.length}`);
    const before = check(mupdf, applyRedactions(mupdf, bytes, detected.map((h) => ({ page: h.page, rect: h.rect }))).bytes, { needles });
    result("boxing only the detected copy leaves the other (check fails without repair)", !before.pass && before.problems["redacted value still in text"] >= 1,
      Object.keys(before.problems).join("; "));
    const r = redactAndVerify(mupdf, bytes, { boxes: detected.map((h) => ({ page: h.page, rect: h.rect })), needles });
    result("auto-repair boxes the other copy and the check passes", r.pass && r.passes >= 1 && !present(docText(r.bytes), val),
      `passes=${r.passes} ${Object.keys(r.problems).join("; ")}`);
    const full = redactAndVerify(mupdf, bytes, { boxes: a.hits.map((h) => ({ page: h.page, rect: h.rect })), needles: needlesFor(a.hits) });
    result("analyze boxes every copy, so it passes with no repair", full.pass && full.passes === 0, `passes=${full.passes}`);
  }
  // structural leftovers are stripped again: the raw sample with an attachment and a name tree is clean after restrip
  {
    const bytes = new Uint8Array(fs.readFileSync(path.join(HERE, "public-samples", "pdfjs-attachment.pdf")));
    const raw = check(mupdf, bytes, {});
    const fixed = check(mupdf, restrip(mupdf, bytes), {});
    result("restrip removes attachments, name tree and metadata", !raw.pass && fixed.pass, `before: ${Object.keys(raw.problems).join("; ")}; after: ${Object.keys(fixed.problems).join("; ")}`);
  }
  // scanned pages cannot be repaired: still fails closed through the repair path
  {
    const bytes = new Uint8Array(fs.readFileSync(path.join(FX, "fixture_scanned.pdf")));
    const r = redactAndVerify(mupdf, bytes, { boxes: [], needles: [] });
    result("scanned pages still fail closed with repair on (no repair attempted)", !r.pass && r.passes === 0, Object.keys(r.problems).join("; "));
  }
  // public real-world samples (IRS blank forms and publications, tagged, bookmarked, fillable with
  // scripts, with an attachment): auto-detect, apply every hit, and the check must pass.
  {
    const PS = path.join(HERE, "public-samples");
    const files = fs.existsSync(PS) ? fs.readdirSync(PS).filter((f) => f.endsWith(".pdf")).sort() : [];
    console.log(`public samples: ${files.length} files`);
    result("public samples folder has files", files.length >= 8, `${files.length}`);
    for (const f of files) {
      const bytes = new Uint8Array(fs.readFileSync(path.join(PS, f)));
      const t0 = Date.now();
      const a = analyze(mupdf, bytes);
      const out = applyRedactions(mupdf, bytes, a.hits.map((h) => ({ page: h.page, rect: h.rect })));
      const chk = check(mupdf, out.bytes, { needles: needlesFor(a.hits) });
      result(`${f}: check passes (pages=${a.pages.length} hits=${a.hits.length} ${Date.now() - t0}ms)`, chk.pass,
        Object.entries(chk.problems).map(([k, v]) => `${k}: ${v}`).join("; "));
      if (f === "irs-p17.pdf") result(`irs-p17.pdf: form-region detector stays off prose (hits=${a.hits.length}, was about 2,300)`, a.hits.length < 200);
    }
  }
  // analytics: the Pages Function at functions/api/e.js, called with mock requests and env
  {
    const fn = await import("../functions/api/e.js");
    const URL0 = "https://redact.example/api/e";
    const req = (body, { method = "POST", origin, headers = {} } = {}) => new Request(URL0, {
      method, body: method === "GET" ? undefined : body,
      headers: { "Content-Type": "text/plain", ...(origin ? { Origin: origin } : {}), ...headers } });
    const mockEnv = () => { const calls = []; return { calls, env: { EVENTS: { writeDataPoint: (d) => calls.push(d) } } }; };
    console.log("analytics function /api/e:");
    {
      const { calls, env } = mockEnv();
      const r = await fn.onRequestPost({ request: req(JSON.stringify({ e: "applied", p: "2-5" }), { origin: "https://redact.example" }), env });
      result("valid event: 204 and writeDataPoint with exact blobs and index", r.status === 204 && calls.length === 1
        && JSON.stringify(calls[0]) === JSON.stringify({ blobs: ["applied", "2-5"], indexes: ["applied"] }), `status=${r.status} calls=${JSON.stringify(calls)}`);
    }
    {
      const { calls, env } = mockEnv();
      const r = await fn.onRequestPost({ request: req(JSON.stringify({ e: "open", p: "1" })), env });
      result("valid event without Origin header is accepted", r.status === 204 && calls.length === 1, `status=${r.status}`);
    }
    for (const e of ["open", "fail"]) {
      const { calls, env } = mockEnv();
      const r = await fn.onRequestPost({ request: req(JSON.stringify({ e, p: "0" }), { origin: "https://redact.example" }), env });
      result(`bucket "0" accepted for ${e}`, r.status === 204 && calls.length === 1
        && JSON.stringify(calls[0]) === JSON.stringify({ blobs: [e, "0"], indexes: [e] }), `status=${r.status}`);
    }
    const rejects = [
      ["bad event", req(JSON.stringify({ e: "upload", p: "1" }))],
      ["bad bucket", req(JSON.stringify({ e: "open", p: "7" }))],
      ["empty bucket", req(JSON.stringify({ e: "open", p: "" }))],
      ["numeric bucket 0", req(JSON.stringify({ e: "open", p: 0 }))],
      ["extra field", req(JSON.stringify({ e: "open", p: "1", name: "x.pdf" }))],
      ["non-string event", req(JSON.stringify({ e: ["open"], p: "1" }))],
      ["not JSON", req("open,1")],
      ["oversize body (201 bytes)", req(JSON.stringify({ e: "open", p: "1", pad: "x".repeat(201) }))],
      ["oversize body, no Content-Length", new Request(URL0, { method: "POST", duplex: "half",
        body: new ReadableStream({ start(c) { c.enqueue(new TextEncoder().encode('{"e":"open","p":"1","x":"' + "y".repeat(300) + '"}')); c.close(); } }) })],
      ["cross-origin", req(JSON.stringify({ e: "open", p: "1" }), { origin: "https://evil.example" })],
      ["null origin", req(JSON.stringify({ e: "open", p: "1" }), { origin: "null" })],
      ["GET to onRequestPost", req(null, { method: "GET" })],
    ];
    for (const [name, request] of rejects) {
      const { calls, env } = mockEnv();
      const r = await fn.onRequestPost({ request, env });
      result(`rejects ${name}`, r.status >= 400 && calls.length === 0, `status=${r.status} writes=${calls.length}`);
    }
    {
      const r = await fn.onRequest({ request: req(null, { method: "GET" }), env: mockEnv().env });
      result("GET /api/e (onRequest) is rejected", r.status === 405, `status=${r.status}`);
    }
    {
      const r = await fn.onRequestPost({ request: req(JSON.stringify({ e: "fail", p: "100+" })), env: {} });
      result("missing EVENTS binding: 204, nothing thrown", r.status === 204, `status=${r.status}`);
    }
    {
      const src = fs.readFileSync(path.join(HERE, "..", "functions", "api", "e.js"), "utf8").replace(/\/\/.*$/gm, "");
      result("function reads no IP, user agent, referrer or cookie headers and logs nothing",
        !/CF-Connecting-IP|X-Forwarded|User-Agent|Referer|Cookie|request\.cf|console\./i.test(src));
    }
    // every track() call site in app.js passes a literal event name and the page count only
    {
      const app = fs.readFileSync(path.join(HERE, "..", "site", "app.js"), "utf8");
      const calls = [...app.matchAll(/\btrack\(([^)]*)\)/g)].filter((m) => !/function\s+track\s*\($/.test(app.slice(Math.max(0, m.index - 20), m.index + 6)));
      const ok = /^\s*"(open|analyzed|applied|downloaded|repair|fail)"\s*,\s*pageCount\s*$/;
      const bad = calls.filter((m) => !ok.test(m[1]));
      const seen = new Set(calls.map((m) => (m[1].match(/"(\w+)"/) || [])[1]));
      result(`track() call sites pass only a literal event and pageCount (${calls.length} sites)`, calls.length >= 6 && bad.length === 0,
        bad.map((m) => m[0]).join("; "));
      result("every allowed event has a call site", ["open", "analyzed", "applied", "downloaded", "repair", "fail"].every((e) => seen.has(e)), [...seen].join(","));
      const body = app.slice(app.indexOf("function track("), app.indexOf("\n}\n", app.indexOf("function track(")));
      result("track() sends only {e, p} and no-ops on localhost, 127.0.0.1 and file:",
        /JSON\.stringify\(\{ e, p \}\)/.test(body) && /localhost/.test(body) && /127\.0\.0\.1/.test(body) && /file:/.test(body) && /sendBeacon/.test(body) && /keepalive/.test(body) && /try\s*\{/.test(body));
      // run track() itself with a fake location and sendBeacon: the bucket for each page count, and the
      // client buckets must be exactly the server allowlist
      {
        const fnSrc = body + "\n}";
        const sent = [];
        const run = (host, n) => new Function("location", "navigator", "Blob", "fetch", fnSrc + "\nreturn track;")(
          { hostname: host, protocol: "https:" }, { sendBeacon: (u, b) => { sent.push(b.text); return true; } },
          class { constructor(parts) { this.text = parts.join(""); } }, () => Promise.resolve())("open", n);
        const cases = [[0, "0"], [1, "1"], [2, "2-5"], [5, "2-5"], [6, "6-20"], [20, "6-20"], [21, "21-100"], [100, "21-100"], [101, "100+"]];
        const got = cases.map(([n]) => { sent.length = 0; run("redact.example", n); return sent.length ? JSON.parse(sent[0]).p : null; });
        result("track() buckets page counts, 0 maps to \"0\"", cases.every(([, b], i) => got[i] === b), got.join(","));
        sent.length = 0; run("localhost", 3); run("redact.example", undefined); run("redact.example", NaN);
        result("track() sends nothing on localhost or with no page count", sent.length === 0, `sent=${sent.length}`);
        const server = fs.readFileSync(path.join(HERE, "..", "functions", "api", "e.js"), "utf8").match(/BUCKETS = new Set\((\[[^\]]*\])\)/)[1];
        result("client buckets equal the server allowlist", JSON.stringify([...new Set(got)]) === JSON.stringify(JSON.parse(server)), `${server}`);
      }
      // "open" fires when a file is picked, before the worker is asked to analyze it; "analyzed" stays in the analyzed handler
      {
        const of = app.slice(app.indexOf("function openFile("), app.indexOf("\n}\n", app.indexOf("function openFile(")));
        const an = app.slice(app.indexOf('m.type === "analyzed"'), app.indexOf('m.type === "page"'));
        const er = app.slice(app.indexOf('m.type === "error"'), app.indexOf("\n}\n", app.indexOf('m.type === "error"')));
        result("open fires in openFile with pageCount 0, before the worker gets the file",
          /pageCount = 0;[\s\S]*track\("open", pageCount\)[\s\S]*postMessage\(\{ type: "open"/.test(of) && !/track\("open"/.test(an) && /track\("analyzed", pageCount\)/.test(an));
        result("refused files (password, XFA, non-PDF) count as fail", /track\("fail", pageCount\)/.test(er) && /REFUSE:password/.test(er) && /REFUSE:xfa/.test(er) && /REFUSE:not-pdf/.test(er));
      }
    }
  }
  // security headers: site/_headers carries the meta CSP of every page plus frame-ancestors, and nothing that breaks .wasm
  {
    console.log("security headers site/_headers:");
    const SITE = path.join(HERE, "..", "site");
    const lines = fs.readFileSync(path.join(SITE, "_headers"), "utf8").split("\n");
    const H = {}; let rule = null;
    for (const ln of lines) {
      if (!ln.trim() || ln.trim().startsWith("#")) continue;
      if (!/^\s/.test(ln)) { rule = ln.trim(); H[rule] = {}; continue; }
      const i = ln.indexOf(":"); H[rule][ln.slice(0, i).trim().toLowerCase()] = ln.slice(i + 1).trim();
    }
    const all = H["/*"] || {};
    const metas = fs.readdirSync(SITE).filter((f) => f.endsWith(".html")).map((f) => [f,
      (fs.readFileSync(path.join(SITE, f), "utf8").match(/http-equiv="Content-Security-Policy" content="([^"]*)"/) || [])[1]]);
    const csp = all["content-security-policy"];
    result("_headers has a /* rule", Object.keys(all).length > 0, Object.keys(H).join(","));
    for (const [f, meta] of metas)
      result(`${f}: header CSP equals the meta CSP plus frame-ancestors 'none'`, !!meta && csp === meta + "; frame-ancestors 'none'", `meta=${meta}`);
    result("header CSP keeps wasm-unsafe-eval and worker-src blob:", /'wasm-unsafe-eval'/.test(csp) && /worker-src 'self' blob:/.test(csp));
    const want = { "strict-transport-security": "max-age=31536000", "x-content-type-options": "nosniff", "referrer-policy": "no-referrer",
      "cross-origin-opener-policy": "same-origin", "x-frame-options": "DENY" };
    const wrong = Object.entries(want).filter(([k, v]) => all[k] !== v).map(([k]) => k);
    result("HSTS, nosniff, no-referrer, COOP same-origin, X-Frame-Options DENY", wrong.length === 0, wrong.join(","));
    const pp = all["permissions-policy"] || "";
    result("Permissions-Policy denies camera, microphone and geolocation", ["camera", "microphone", "geolocation"].every((f) => pp.includes(f + "=()")), pp);
    result("no rule sets Content-Type or COEP (Pages serves .wasm as application/wasm)",
      !Object.values(H).some((h) => "content-type" in h || "cross-origin-embedder-policy" in h));
  }
  console.log(failures ? `FAILED: ${failures}` : "ALL PASS");
  process.exit(failures ? 1 : 0);
}
