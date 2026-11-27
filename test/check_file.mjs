// A-style check on an already-redacted file (e.g. the browser download). Counts only.
// usage: node test/check_file.mjs <redacted.pdf> <original fixture> <values key> [manual-json]
import fs from "node:fs";
import * as mupdf from "mupdf";
import { check } from "../site/redactor.js";
import { docText } from "./run.mjs";

const [outPath, inPath, key, manualJson] = process.argv.slice(2);
const V = JSON.parse(fs.readFileSync(new URL("./fixtures/fake_values.json", import.meta.url), "utf8"));
const norm = (s) => s.replace(/\s+/g, "").toLowerCase();
const digits = (s) => s.replace(/\D/g, "");
const present = (t, v) => norm(t).includes(norm(v)) || (digits(v).length >= 5 && /^[\d\s\-.()+/]+$/.test(v) &&
  t.split("\n").some((ln) => ln.split(/[A-Za-z]+/).map(digits).some((x) => x.includes(digits(v)))));
// input text including widget values (bake a copy)
const inDoc = mupdf.Document.openDocument(fs.readFileSync(inPath), "application/pdf").asPDF();
inDoc.bake(false, true);
let inText = "";
for (let i = 0; i < inDoc.countPages(); i++) inText += inDoc.loadPage(i).toStructuredText("preserve-whitespace").asText() + "\n";
const out = new Uint8Array(fs.readFileSync(outPath));
let fails = 0;
const res = (n, ok, d = "") => { console.log(`  ${ok ? "PASS" : "FAIL"}  ${n}${d ? "  (" + d + ")" : ""}`); if (!ok) fails++; };
let outText = "", opens = true;
try { outText = docText(out); } catch { opens = false; }
const ids = V[key].filter((v) => present(inText, v));
const leaked = ids.filter((v) => present(outText, v));
res("output opens", opens);
res("every fake identifier present in input is gone", leaked.length === 0, `${ids.length} present in input, ${leaked.length} remain`);
const manual = manualJson ? JSON.parse(fs.readFileSync(manualJson, "utf8")) : [];
const chk = check(mupdf, out, { needles: ids, manual });
res("check function passes (values, manual boxes, metadata, raw objects)", chk.pass, Object.entries(chk.problems).map(([k, v]) => `${k}: ${v}`).join("; "));
process.exit(fails ? 1 : 0);
