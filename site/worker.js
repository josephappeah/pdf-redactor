// Module worker: all PDF processing happens here, in this tab. Nothing is sent anywhere.
import * as mupdf from "./vendor/mupdf/mupdf.js";
import { analyze, redactAndVerify, renderPage, maskValue } from "./redactor.js";

let original = null;   // input bytes (kept in worker memory only)
let prepared = null;   // prepared document used for rendering
let output = null;

postMessage({ type: "ready" });
const progress = (text, pct) => postMessage({ type: "progress", text, pct });

onmessage = (e) => {
  const m = e.data;
  try {
    if (m.type === "open") {
      output = null;
      original = new Uint8Array(m.bytes);
      progress("Reading the PDF", 10);
      const a = analyze(mupdf, original, { names: m.names || [] });
      prepared = a.pdf;
      const hits = a.hits.map((h) => ({ ...h, masked: maskValue(h.cat, h.value) }));
      postMessage({ type: "analyzed", pages: a.pages, hits, notes: a.notes });
      const scale = m.scale || 1.5;
      for (let i = 0; i < a.pages.length; i++) {
        progress(`Rendering page ${i + 1} of ${a.pages.length}`, 30 + Math.round((70 * (i + 1)) / a.pages.length));
        const r = renderPage(mupdf, prepared, i, scale);
        postMessage({ type: "page", index: i, scale, ...r }, [r.png.buffer]);
      }
      progress("Ready for review", 100);
    } else if (m.type === "apply") {
      // Stages shown live: removing text, checking each page, checking hidden data. When the check finds
      // something it can fix, the engine fixes it and checks again; the bar just keeps going.
      const onProgress = (stage, i, n) => {
        if (stage === "apply") progress("Removing text…", 10);
        else if (stage === "page") progress(`Checking page ${i} of ${n}…`, 20 + Math.round((65 * i) / n));
        else if (stage === "hidden") progress("Checking hidden data…", 90);
        else if (stage === "repair") progress("Finishing up…", 92 + i * 2);
      };
      const r = redactAndVerify(mupdf, original, { boxes: m.boxes, needles: m.needles, manual: m.manual, kept: m.kept, onProgress });
      // counts only, never values
      for (const e of r.log) console.info(`[redactor] repair pass ${e.pass}: boxed ${e.boxed} leftover(s) (${e.insideEarlierBox} inside an earlier box, ${e.boxed - e.insideEarlierBox} outside any box), restripped ${e.restripped ? "yes" : "no"}, ${e.remaining} problem(s) left`);
      output = r.pass ? r.bytes : null;
      postMessage({ type: "checked", pass: r.pass, problems: r.problems, notes: r.notes, size: r.bytes.length, repaired: r.passes });
      progress(r.pass ? "Check passed" : "Check failed", 100);
    } else if (m.type === "download") {
      if (!output) throw new Error("no output");
      const copy = output.slice();
      postMessage({ type: "file", bytes: copy.buffer }, [copy.buffer]);
    }
  } catch (err) {
    const msg = String(err && err.message || err);
    // never echo document content: only fixed refusal codes or the error class
    const code = msg.startsWith("REFUSE:") ? msg : (err && err.name) || "Error";
    postMessage({ type: "error", code });
  }
};
