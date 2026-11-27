// UI thread: review viewer and summary panel. The document stays in this tab.
import { CATEGORY_LABEL, failureLine } from "./redactor.js";

const $ = (id) => document.getElementById(id);
const VIEW = 1.25;                      // CSS pixels per PDF point
let worker = null, ready = false, pages = [], hits = [], nextManual = 1, checked = false;
let pageCount = 0;                      // page count of the open file, 0 until analysis reports it

// Anonymous funnel step: sends only the event name and a page-count bucket, never anything from the
// document. Bucket "0" means the page count is not known yet (a file was picked, or refused before
// analysis). Fire and forget; a no-op on localhost and file:.
function track(e, n) {
  try {
    const h = location.hostname;
    if (location.protocol === "file:" || h === "localhost" || h === "127.0.0.1" || h === "[::1]" || !(n >= 0)) return;
    const p = n < 1 ? "0" : n <= 1 ? "1" : n <= 5 ? "2-5" : n <= 20 ? "6-20" : n <= 100 ? "21-100" : "100+";
    const body = JSON.stringify({ e, p });
    if (navigator.sendBeacon && navigator.sendBeacon("/api/e", new Blob([body], { type: "text/plain" }))) return;
    fetch("/api/e", { method: "POST", body, keepalive: true, credentials: "omit", headers: { "Content-Type": "text/plain" } }).catch(() => {});
  } catch {}
}

function startWorker() {
  if (worker) worker.terminate();
  worker = new Worker("worker.js", { type: "module" });
  worker.onmessage = onWorker;
  worker.onerror = () => { if (!ready) setProgress("The redaction engine could not load. Reload the page to try again.", 0, "fail"); };
}

// state: "working" (shimmer), "done" (green) or "fail" (red); a finished step is done unless its text says it failed.
function setProgress(text, pct, state) {
  const el = $("progress");
  el.hidden = false;
  el.dataset.state = state || (pct >= 100 ? (/fail/i.test(text) ? "fail" : "done") : "working");
  $("ptext").textContent = text;
  $("ppct").textContent = el.dataset.state === "fail" ? "" : Math.round(pct) + "%";
  $("bar").style.width = (el.dataset.state === "fail" ? 100 : pct) + "%";
  el.querySelector(".bar").setAttribute("aria-valuenow", String(Math.round(pct)));
}

function onWorker(e) {
  const m = e.data;
  if (m.type === "ready") { ready = true; document.body.dataset.ready = "1"; }
  else if (m.type === "progress") setProgress(m.text, m.pct);
  else if (m.type === "analyzed") {
    pages = m.pages; hits = m.hits.map((h) => ({ ...h, on: true }));
    pageCount = pages.length;
    track("analyzed", pageCount);
    $("review").hidden = false;
    $("pages").innerHTML = "";
    pages.forEach((p, i) => $("pages").appendChild(makePage(p, i)));
    $("notes").textContent = m.notes.length ? "Notes: " + m.notes.join("; ") : "";
    drawBoxes(); renderSummary(); resetCheck();
  } else if (m.type === "page") drawPage(m);
  else if (m.type === "checked") {
    checked = m.pass;
    if (m.repaired > 0) track("repair", pageCount);
    if (m.pass) track("applied", pageCount); else track("fail", pageCount);
    $("download").disabled = !m.pass;
    const st = $("status");
    if (m.pass) { st.className = "status pass"; st.textContent = "Check passed: redactions applied, no detected value or manual-box text remains. Size " + Math.round(m.size / 1024) + " KB."; }
    else { st.className = "status fail"; st.textContent = failureLine(m.problems); }
    $("notes").textContent = m.notes.length ? "Not stripped: " + m.notes.join("; ") : "";
    $("apply").disabled = false;
  } else if (m.type === "file") {
    const url = URL.createObjectURL(new Blob([m.bytes], { type: "application/pdf" }));
    const a = document.createElement("a");
    a.href = url; a.download = "redacted.pdf"; document.body.appendChild(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 10000);
  } else if (m.type === "error") {
    $("apply").disabled = false;
    track("fail", pageCount);
    setProgress(m.code === "REFUSE:password" ? "This PDF is password protected. Remove the password first."
      : m.code === "REFUSE:xfa" ? "Dynamic XFA forms are not supported. Print it to PDF first."
      : m.code === "REFUSE:not-pdf" ? "That file is not a PDF." : "Could not process this file (" + m.code + ").", 100, "fail");
  }
}

const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]);

function makePage(p, i) {
  const div = document.createElement("div");
  div.className = "page"; div.dataset.page = i;
  div.style.width = p.width * VIEW + "px"; div.style.height = p.height * VIEW + "px";
  const c = document.createElement("canvas");
  c.style.width = "100%"; c.style.height = "100%";
  div.appendChild(c);
  let start = null, ghost = null;
  div.addEventListener("pointerdown", (ev) => {
    if (ev.target.classList.contains("box")) return;
    const r = div.getBoundingClientRect();
    start = [ev.clientX - r.left, ev.clientY - r.top];
    ghost = document.createElement("div"); ghost.className = "drag"; div.appendChild(ghost);
    div.setPointerCapture(ev.pointerId);
  });
  div.addEventListener("pointermove", (ev) => {
    if (!start) return;
    const r = div.getBoundingClientRect();
    const x = ev.clientX - r.left, y = ev.clientY - r.top;
    Object.assign(ghost.style, { left: Math.min(x, start[0]) + "px", top: Math.min(y, start[1]) + "px", width: Math.abs(x - start[0]) + "px", height: Math.abs(y - start[1]) + "px" });
  });
  div.addEventListener("pointerup", (ev) => {
    if (!start) return;
    const r = div.getBoundingClientRect();
    const x = ev.clientX - r.left, y = ev.clientY - r.top;
    const box = [Math.min(x, start[0]), Math.min(y, start[1]), Math.max(x, start[0]), Math.max(y, start[1])];
    ghost.remove(); start = null;
    if (box[2] - box[0] < 4 || box[3] - box[1] < 4) return;
    const rect = box.map((v, k) => v / VIEW + (k % 2 ? p.y0 : p.x0));
    hits.push({ id: "m" + nextManual, page: i, cat: "manual", rect, value: "", masked: "Manual box " + nextManual, on: true, needles: [] });
    nextManual++;
    drawBoxes(); renderSummary(); resetCheck();
  });
  return div;
}

async function drawPage(m) {
  const div = document.querySelector(`.page[data-page="${m.index}"]`);
  const c = div.querySelector("canvas");
  c.width = m.width; c.height = m.height;
  const bmp = await createImageBitmap(new Blob([m.png], { type: "image/png" }));
  c.getContext("2d").drawImage(bmp, 0, 0);
}

function drawBoxes() {
  document.querySelectorAll(".box").forEach((b) => b.remove());
  for (const h of hits) {
    const p = pages[h.page];
    const div = document.querySelector(`.page[data-page="${h.page}"]`);
    const b = document.createElement("div");
    b.className = "box" + (h.cat === "manual" ? " manual" : "") + (h.on ? "" : " off");
    b.dataset.id = h.id;
    b.title = (CATEGORY_LABEL[h.cat] || h.cat) + (h.on ? ": redacted (click to unredact)" : ": not redacted (click to redact again)");
    Object.assign(b.style, { left: (h.rect[0] - p.x0) * VIEW + "px", top: (h.rect[1] - p.y0) * VIEW + "px",
      width: (h.rect[2] - h.rect[0]) * VIEW + "px", height: (h.rect[3] - h.rect[1]) * VIEW + "px" });
    b.addEventListener("click", (ev) => { ev.stopPropagation(); toggle(h.id); });
    b.addEventListener("pointerdown", (ev) => ev.stopPropagation());
    div.appendChild(b);
  }
}

function toggle(id) {
  const h = hits.find((x) => x.id === id);
  if (!h) return;
  h.on = !h.on;
  drawBoxes(); renderSummary(); resetCheck();
}

function renderSummary() {
  const reveal = $("reveal").checked;
  const groups = {};
  for (const h of hits) (groups[h.cat] ||= []).push(h);
  const order = Object.keys(groups).sort((a, b) => (a === "manual") - (b === "manual") || a.localeCompare(b));
  const active = hits.filter((h) => h.on).length;
  let html = `<p class="small total"><strong>${active}</strong> of ${hits.length} boxes will be redacted.</p>`;
  for (const cat of order) {
    const list = groups[cat];
    html += `<div class="cat"><h3><span>${esc(CATEGORY_LABEL[cat] || cat)}</span><span class="count">${list.filter((h) => h.on).length}</span></h3>`;
    for (const h of list) {
      const label = reveal && h.value ? h.value : h.masked;
      html += `<div class="item${h.on ? "" : " off"}" data-id="${h.id}"><span class="val">${esc(label)}</span><span class="pg">p.${h.page + 1}</span></div>`;
    }
    html += "</div>";
  }
  $("summary").innerHTML = html;
  $("summary").querySelectorAll(".item").forEach((el) => el.addEventListener("click", () => {
    const id = isNaN(+el.dataset.id) ? el.dataset.id : +el.dataset.id;
    const b = document.querySelector(`.box[data-id="${id}"]`);
    if (!b) return;
    b.scrollIntoView({ behavior: "smooth", block: "center" });
    b.classList.add("flash"); setTimeout(() => b.classList.remove("flash"), 1200);
  }));
}

function resetCheck() {
  checked = false;
  $("download").disabled = true;
  $("status").className = "status"; $("status").textContent = "Not checked yet.";
}

function openFile(file) {
  if (!file) return;
  if (!ready) { setProgress("The engine is still loading, try again in a moment.", 0, "fail"); return; }
  setProgress("Loading", 2);
  pageCount = 0;
  track("open", pageCount);             // bucket "0": picked, page count not known until analysis
  $("review").hidden = true;
  const names = $("names").value.split(",").map((s) => s.trim()).filter(Boolean);
  file.arrayBuffer().then((buf) => worker.postMessage({ type: "open", bytes: buf, names, scale: 2 }, [buf]));
}

startWorker();     // load the engine (worker, wasm) before any file is picked, so no request follows the pick
$("file").addEventListener("change", (e) => openFile(e.target.files[0]));
const drop = $("drop");
["dragenter", "dragover"].forEach((t) => drop.addEventListener(t, (e) => { e.preventDefault(); drop.classList.add("over"); }));
["dragleave", "drop"].forEach((t) => drop.addEventListener(t, (e) => { e.preventDefault(); drop.classList.remove("over"); }));
drop.addEventListener("drop", (e) => openFile(e.dataTransfer.files[0]));
window.addEventListener("dragover", (e) => e.preventDefault());
window.addEventListener("drop", (e) => e.preventDefault());
$("reveal").addEventListener("change", renderSummary);
$("apply").addEventListener("click", () => {
  const on = hits.filter((h) => h.on);
  $("apply").disabled = true;
  $("status").className = "status"; $("status").textContent = "Checking…";
  worker.postMessage({
    type: "apply",
    boxes: on.map((h) => ({ page: h.page, rect: h.rect })),
    needles: [...new Set(on.flatMap((h) => h.needles || []))],
    manual: on.filter((h) => h.cat === "manual").map((h) => ({ page: h.page, rect: h.rect })),
    kept: hits.filter((h) => !h.on && h.value).map((h) => h.value),
  });
});
$("download").addEventListener("click", () => { if (checked) { track("downloaded", pageCount); worker.postMessage({ type: "download" }); } });
