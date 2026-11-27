// Detection, true redaction and self-check for PDFs, on top of MuPDF.js.
// Ported from redact.py (patterns, Form 1040 label regions, repeat hunting, verification).
// The same module runs in the browser worker and in the Node test. It never logs values.
// Licence: AGPL-3.0 (links MuPDF.js, AGPL).

const MIN_NEEDLE = 4;
const OCR_IMAGE_COVERAGE = 0.5;

// ------------------------------------------------------------------ rect helpers  [x0,y0,x1,y1]
const EMPTY = null;
const isEmpty = (r) => !r || r[2] <= r[0] || r[3] <= r[1];
const union = (a, b) => (isEmpty(a) ? (isEmpty(b) ? EMPTY : b.slice()) : isEmpty(b) ? a.slice()
  : [Math.min(a[0], b[0]), Math.min(a[1], b[1]), Math.max(a[2], b[2]), Math.max(a[3], b[3])]);
const intersects = (a, b) => !isEmpty(a) && !isEmpty(b) && a[0] < b[2] && b[0] < a[2] && a[1] < b[3] && b[1] < a[3];
const inter = (a, b) => [Math.max(a[0], b[0]), Math.max(a[1], b[1]), Math.min(a[2], b[2]), Math.min(a[3], b[3])];
const contains = (a, b) => !isEmpty(a) && !isEmpty(b) && a[0] <= b[0] && a[1] <= b[1] && a[2] >= b[2] && a[3] >= b[3];
const containsPt = (r, x, y) => x >= r[0] && x < r[2] && y >= r[1] && y < r[3];
const pad = (r, p) => [r[0] - p, r[1] - p, r[2] + p, r[3] + p];
// Box for a run of detected text: a little wider than the glyphs, but trimmed top and bottom.
// Glyph quads span the font's full ascent and descent, so on tightly set lines they overlap the
// line above and below; a full-height box then removes stray glyphs from those lines (seen on
// IRS Pub 15 and Pub 17), leaving fragments that read as new identifiers. The middle 70% still
// covers every glyph of the run itself.
const textBox = (r, p = 0.5) => { const k = 0.15 * (r[3] - r[1]); return [r[0] - p, r[1] + k, r[2] + p, r[3] - k]; };
const area = (r) => (isEmpty(r) ? 0 : (r[2] - r[0]) * (r[3] - r[1]));

// ------------------------------------------------------------------ patterns (from redact.py)
const spaced = (n) => "\\d" + "(?: ?\\d)".repeat(n - 1);
const RX = {
  ssn_dashed: /(?<![\d-])\d{3}[ -]\d{2}[ -]\d{4}(?![\d-])/g,
  nine: new RegExp("(?<![\\d-])" + spaced(9) + "(?![\\d-])", "g"),
  ein: /(?<![\d-])\d{2}-\d{7}(?![\d-])/g,
  ptin: /(?<![A-Za-z0-9])P ?\d{8}(?!\d)/g,
  phone: /(?<![\d-])(?:\+?1[ .-]?)?(?:\(\d{3}\) ?|\d{3}[ .-])\d{3}[ .-]\d{4}(?![\d-])/g,
  ten: new RegExp("(?<![\\d-])" + spaced(10) + "(?![\\d-])", "g"),
  email: /[A-Za-z0-9._%+-]+@[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)*\.[A-Za-z]{2,}/g,
  date: /(?<!\d)(?:0?[1-9]|1[0-2])[/.-](?:0?[1-9]|[12]\d|3[01])[/.-](?:19|20)?\d{2}(?!\d)/g,
  pin: new RegExp("(?<![\\d-])(?:" + spaced(6) + "|" + spaced(5) + ")(?![\\d-])", "g"),
  digits: /(?<![\dA-Za-z-])\d(?:[ -]?\d){4,16}(?![\d-])/g,
};
const LABELS = {
  ssn: /social\s+security|\bSSN\b|\bITIN\b|taxpayer\s+identification|identifying\s+number|\bTIN\b/gi,
  account: /\baccount\b|\bacct\b/gi,
  pin: /\bPIN\b/g,
  phone: /phone|\btel\b|telephone/gi,
  dob: /birth|\bDOB\b/gi,
};
const FIELD_NAME_HINT = /ssn|social|\btin\b|\bein\b|routing|account|acct|\bpin\b|phone|email|ptin|firstname|lastname|address|street|city|zip|dob|birth/i;
const STOPWORDS = new Set(`name names first last middle initial address home number security social spouse spouses apt city
town state zip code street dependent dependents relationship ssn see instructions and the of if your you check yes no
credit child tax other full time student foreign country province county postal office post box joint return
married filing jointly separately head household qualifying surviving son daughter`.split(/\s+/));
// Common English words never taken as name tokens on their own (body text caught in a region is not a name).
const COMMON = new Set(`name about after also amount any are back been before being both but can could did does each
even every from had has have her here him his how income into its just like make many may more most much must new not now
only out over paid pay payment payments page part per same she should since some such than that their them then there these
they this those through under use used very was way were what when where which while who will with would year years form
forms line lines enter amount total section schedule return returns business information instructions tax taxes credit
credits deduction deductions federal state employer employee number numbers name names account bank routing direct deposit
refund owe person people individual individuals other another first last date sign here preparer firm only phone email`.split(/\s+/));
const NAME_REGIONS = new Set(["name", "spouse_name", "dependents", "filing_status_name", "designee", "preparer", "return_header_name"]);

export const CATEGORY_LABEL = {
  ssn_itin: "SSN or ITIN", ein: "EIN", routing: "Routing number", account: "Account number", ptin: "PTIN",
  pin: "PIN", phone: "Phone", email: "Email", dob: "Date of birth", region: "Name, address or form block",
  repeat: "Repeat of an identifier", names_option: "Name you entered", manual: "Manual",
};

const digitsOnly = (s) => s.replace(/\D/g, "");
const reEscape = (s) => s.replace(/[.*+?^${}()|[\]\\\/-]/g, "\\$&");

export function abaOk(d) {
  if (d.length !== 9 || !/^\d+$/.test(d)) return false;
  const p = +d.slice(0, 2);
  if (!((p >= 0 && p <= 12) || (p >= 21 && p <= 32) || (p >= 61 && p <= 72) || p === 80)) return false;
  const w = [3, 7, 1, 3, 7, 1, 3, 7, 1];
  let s = 0;
  for (let i = 0; i < 9; i++) s += +d[i] * w[i];
  return s % 10 === 0;
}

// ------------------------------------------------------------------ text model
class Line {
  constructor(chars) {
    this.text = chars.map((c) => c[0]).join("");
    this.rects = chars.map((c) => c[1]);
    this.sizes = chars.map((c) => c[2]);
    this.bbox = EMPTY;
    for (const r of this.rects) this.bbox = union(this.bbox, r);
  }
  rect(a, b) {
    let out = EMPTY;
    for (const r of this.rects.slice(a, b)) out = union(out, r);
    return out;
  }
}

const quadRect = (q) => [Math.min(q[0], q[2], q[4], q[6]), Math.min(q[1], q[3], q[5], q[7]),
  Math.max(q[0], q[2], q[4], q[6]), Math.max(q[1], q[3], q[5], q[7])];

function pagePieces(page) {
  const st = page.toStructuredText("preserve-whitespace,preserve-ligatures,preserve-images");
  const pieces = [];
  const images = [];
  let chars = null, prev = null;
  st.walk({
    onImageBlock(bbox) { images.push(bbox.slice ? bbox.slice() : [bbox[0], bbox[1], bbox[2], bbox[3]]); },
    beginLine() { chars = []; prev = null; },
    onChar(c, origin, font, size, quad) {
      const r = quadRect(quad);
      if (prev && r[0] - prev[2] > 0.25 * size && c !== " ") chars.push([" ", EMPTY, size]);
      chars.push([c, r, size]);
      prev = r;
    },
    endLine() { if (chars) pieces.push(chars); chars = null; },
  });
  st.destroy?.();
  return { pieces, images };
}

function merge(pieces) {
  const items = [];
  for (const chars of pieces) {
    if (!chars.length || !chars.map((c) => c[0]).join("").trim()) continue;
    let bb = EMPTY;
    for (const c of chars) bb = union(bb, c[1]);
    if (!isEmpty(bb)) items.push([chars.slice(), bb, Math.max(...chars.map((c) => c[2]))]);
  }
  items.sort((a, b) => a[1][0] - b[1][0]);
  const rows = [];
  for (const [chars, bb, size] of items) {
    const cy = (bb[1] + bb[3]) / 2;
    let placed = false;
    for (const row of rows) {
      const rb = row[1];
      const h = Math.max(bb[3] - bb[1], rb[3] - rb[1]);
      const gap = bb[0] - rb[2];
      if (Math.abs((rb[1] + rb[3]) / 2 - cy) <= 0.35 * h && gap >= -1 && gap <= 1.5 * Math.max(size, row[2])) {
        row[0].push([" ", EMPTY, size], ...chars);
        row[1] = union(rb, bb);
        row[2] = Math.max(size, row[2]);
        placed = true;
        break;
      }
    }
    if (!placed) rows.push([chars, bb.slice(), size]);
  }
  return rows.map((r) => new Line(r[0]));
}

function pageModel(page) {
  const bounds = page.getBounds();
  const { pieces, images } = pagePieces(page);
  const lines = merge(pieces);
  const pageArea = area(bounds);
  let covered = EMPTY, total = 0;
  for (const im of images) {
    const r = inter(im, bounds);
    if (!isEmpty(r)) { total += area(r); covered = union(covered, r); }
  }
  const cov = pageArea ? Math.min(total, area(covered)) / pageArea : 0;
  const textLen = lines.reduce((n, l) => n + l.text.trim().length, 0);
  const scanned = cov >= OCR_IMAGE_COVERAGE || (textLen < 20 && cov > 0.05);
  return { bounds: [bounds[0], bounds[1], bounds[2], bounds[3]], lines, scanned };
}

function* iter(rx, text) {
  rx.lastIndex = 0;
  let m;
  while ((m = rx.exec(text))) {
    if (m[0].length === 0) { rx.lastIndex++; continue; }
    yield { start: m.index, end: m.index + m[0].length, text: m[0] };
  }
}

function findLabels(lines, rx, lx0) {
  const out = [];
  for (const ln of lines) {
    for (const m of iter(rx, ln.text)) {
      const r = ln.rect(m.start, m.end);
      if (isEmpty(r)) continue;
      if (lx0) { const lr = ln.rect(0, m.end); r.lx0 = lr ? lr[0] : r[0]; }
      out.push(r);
    }
  }
  return out;
}

function near(labels, r, left = 20, right = 480, up = 6, down = 40) {
  if (isEmpty(r)) return false;
  return labels.some((lab) => intersects([lab[0] - left, lab[1] - up, lab[2] + right, lab[3] + down], r));
}

const pageLabels = (lines) => Object.fromEntries(Object.entries(LABELS).map(([k, rx]) => [k, findLabels(lines, rx)]));

export function detectPatterns(text, rectOf, labels) {
  const taken = [];
  const out = [];
  const free = (a, b) => taken.every(([x, y]) => b <= x || a >= y);
  const hit = (cat, m) => { taken.push([m.start, m.end]); out.push([cat, m.start, m.end]); };
  for (const m of iter(RX.ssn_dashed, text)) hit("ssn_itin", m);
  for (const m of iter(RX.ein, text)) if (free(m.start, m.end)) hit("ein", m);
  for (const m of iter(RX.ptin, text)) if (free(m.start, m.end)) hit("ptin", m);
  for (const m of iter(RX.email, text)) if (free(m.start, m.end)) hit("email", m);
  for (const m of iter(RX.phone, text)) if (free(m.start, m.end)) hit("phone", m);
  for (const m of iter(RX.nine, text)) {
    if (!free(m.start, m.end)) continue;
    if (near(labels.ssn, rectOf(m.start, m.end))) hit("ssn_itin", m);
    else if (abaOk(digitsOnly(m.text))) hit("routing", m);
  }
  for (const m of iter(RX.ten, text))
    if (free(m.start, m.end) && near(labels.phone, rectOf(m.start, m.end), 20, 300, 6, 30)) hit("phone", m);
  for (const m of iter(RX.date, text))
    if (free(m.start, m.end) && near(labels.dob, rectOf(m.start, m.end), 20, 300, 6, 30)) hit("dob", m);
  for (const m of iter(RX.pin, text))
    if (free(m.start, m.end) && near(labels.pin, rectOf(m.start, m.end), 20, 150, 10, 30)) hit("pin", m);
  for (const m of iter(RX.digits, text))
    if (free(m.start, m.end) && near(labels.account, rectOf(m.start, m.end), 20, 400, 4, 10)) hit("account", m);
  return out;
}

// ------------------------------------------------------------------ Form 1040 regions (label anchored)
// Labels that only a filled-in form page carries. A label counts only when it is not part of a sentence:
// the word before it is not a lowercase word ("enter the routing number and account number" is prose;
// "b Routing number" and "If joint return, spouse's first name" are labels).
const FORM_LABELS = ["Your first name", "spouse.s first name", "Home address", "City, town", "Filing Status", "Routing number",
  "Account number", "Designee.s", "Protection PIN", "Preparer.s name", "Firm.s name", "Direct deposit", "^\\s*Dependents\\b",
  "\\(1\\)\\s*First name", "Firm.s EIN", "Your occupation"];
const HEADER_LABEL = "Name\\(s\\) shown on";
function labelLike(lines, pat) {
  const rx = new RegExp(pat, "gi");
  return lines.some((ln) => [...iter(rx, ln.text)].some((m) => !/^[a-z]{2,}$/.test(ln.text.slice(0, m.start).trim().split(/\s+/).pop() || "")));
}
// A page is treated as a form when at least 3 distinct form labels stand as labels, or it carries the
// schedule header "Name(s) shown on return". Publications and letters quote these words in sentences.
export function looksLikeForm(lines) {
  if (labelLike(lines, HEADER_LABEL)) return true;
  let n = 0;
  for (const pat of FORM_LABELS) if (labelLike(lines, pat) && ++n >= 3) return true;
  return false;
}

function formRegions(lines, pageRect) {
  if (!looksLikeForm(lines)) return [];
  const right = pageRect[2] - 10;
  const regions = [];
  const anchors = (pat) => findLabels(lines, new RegExp(pat, "gi"), true).sort((a, b) => a[1] - b[1] || a[0] - b[0]);
  const left = (r) => (r.lx0 ?? r[0]);
  const first = (pat, { below, above, sameRow, rightOf } = {}) => {
    for (const r of anchors(pat)) {
      if (below != null && r[1] < below) continue;
      if (above != null && r[1] > above) continue;
      if (sameRow && Math.abs(r[1] - sameRow[1]) > 4) continue;
      if (rightOf && r[0] < rightOf[2]) continue;
      return r;
    }
    return null;
  };
  const add = (cat, x0, y0, x1, y1) => { if (x1 - x0 > 2 && y1 - y0 > 2) regions.push([cat, [x0, y0, x1, y1]]); };
  const pairs = (cat, labs, y0, y1) => {
    labs = labs.filter(Boolean);
    labs.forEach((lab, i) => add(cat, lab[2] + 1, y0, i + 1 < labs.length ? labs[i + 1][0] - 1 : right, y1));
  };

  const aFirst = first("Your first name"), aSpouse = first("spouse.s first name"), aHome = first("Home address");
  const aCity = first("City, town"), aForeign = first("Foreign country name"), aFiling = first("Filing Status");
  const aRcol = first("Check here if your main home|Presidential Election");
  const addrX1 = aRcol && aHome && aRcol[0] > aHome[2] ? aRcol[0] - 2 : right;
  const lefts = [aFirst, aSpouse, aHome, aCity, aForeign].filter(Boolean).map(left);
  const blockX0 = (lefts.length ? Math.min(...lefts) : 0) - 2;
  if (aFirst) { const stop = aSpouse || aHome; add("name", blockX0, aFirst[3] + 0.5, right, stop ? stop[1] - 0.5 : aFirst[3] + 16); }
  if (aSpouse) add("spouse_name", blockX0, aSpouse[3] + 0.5, right, aHome ? aHome[1] - 0.5 : aSpouse[3] + 16);
  if (aHome) add("address", blockX0, aHome[3] + 0.5, addrX1, aCity ? aCity[1] - 0.5 : aHome[3] + 16);
  if (aCity) add("city_state_zip", blockX0, aCity[3] + 0.5, addrX1, aForeign ? aForeign[1] - 0.5 : aCity[3] + 16);
  if (aForeign) add("foreign_address", blockX0, aForeign[3] + 0.5, addrX1, aFiling ? aFiling[1] - 0.5 : aForeign[3] + 16);

  let lab = first("full name here");
  if (lab) { const hoh = first("Head of household", { rightOf: lab }); add("filing_status_name", lab[2] + 1, lab[1] - 2, hoh ? hoh[0] - 2 : right, lab[3] + 3); }
  lab = first("child but not your dependent");
  if (lab) { const stop = first("If treating a nonresident", { below: lab[3] }); add("filing_status_name", lab[0] - 2, lab[3] + 0.5, right, stop ? stop[1] - 0.5 : lab[3] + 12); }
  lab = first("attach statement if required\\)?:?");
  if (lab) add("filing_status_name", lab[2] + 1, lab[1] - 2, right, lab[3] + 3);

  const dep = first("^\\s*Dependents\\b"), d1 = first("Dependent 1");
  const top = d1 || dep;
  let rows = [];
  if (top) rows = anchors("First\\s*name|Last\\s*name|\\bSSN\\b|Relationship").filter((r) =>
    top[1] - 2 <= r[1] && r[1] <= top[3] + 70 && r[0] < (pageRect[2] - pageRect[0]) * 0.35 && (d1 ? r[2] < d1[0] : r[0] > dep[0] + 20));
  if (rows.length) {
    const x0 = Math.max(...rows.map((r) => r[2])) + 1.5;
    const y0 = d1 ? d1[3] + 0.5 : Math.min(...rows.map((r) => r[1])) - 1.5;
    const maxY1 = Math.max(...rows.map((r) => r[3]));
    const stop = first("Check if lived|lived with you", { below: y0 });
    add("dependents", x0, y0, right, stop && stop[1] < maxY1 + 12 ? stop[1] - 0.5 : maxY1 + 2);
  } else {
    const hdr = first("\\(1\\)\\s*First name");
    if (hdr) {
      const ctc = first("Child tax credit", { below: hdr[1] - 4 }), inc = first("^\\s*Income\\b", { below: hdr[3] });
      add("dependents", hdr[0] - 2, hdr[3] + 6, ctc ? ctc[0] - 2 : right, inc ? inc[1] - 0.5 : hdr[3] + 60);
    }
  }

  const rt = first("Routing number");
  if (rt) { const typ = first("Type:?", { sameRow: rt, rightOf: rt }); add("direct_deposit", rt[2] + 1, rt[1] - 2, typ ? typ[0] - 2 : Math.min(right, rt[2] + 200), rt[3] + 2); }
  const ac = first("Account number");
  if (ac) add("direct_deposit", ac[2] + 1, ac[1] - 2, Math.min(right, ac[2] + 320), ac[3] + 2);
  if (!(rt && ac)) { const dd = first("Direct deposit"); if (dd) add("direct_deposit", dd[2] + 1, dd[1] - 2, Math.min(right, dd[2] + 360), dd[1] + 24); }

  const des = first("Designee.s");
  if (des) {
    const sign = first("^\\s*Sign\\b", { below: des[1] });
    pairs("designee", [des, first("\\bPhone\\b", { sameRow: des, rightOf: des }), first("Personal identification", { sameRow: des, rightOf: des })],
      des[1] - 1, sign ? sign[1] - 0.5 : des[3] + 14);
  }
  for (const pinlab of anchors("Protection PIN")) {
    const irs = anchors("If the IRS sent").filter((r) => pinlab[1] - 25 <= r[1] && r[1] <= pinlab[1] + 2);
    const col = irs.length ? irs[irs.length - 1][0] : pinlab[0];
    const see = first("\\(?see\\s*inst", { below: pinlab[1], above: pinlab[3] + 20 });
    const x0 = see && Math.abs(see[0] - col) < 20 ? see[2] + 1 : col + 35;
    add("pin", x0, pinlab[3] + 0.5, right, pinlab[3] + 13);
  }
  const paid = first("^\\s*Paid\\b");
  for (const ph of anchors("Phone no\\.")) {
    if (paid && ph[3] <= paid[1] + 1) {
      const em = first("Email address", { sameRow: ph, rightOf: ph });
      if (em) pairs("sign_contact", [ph, em], ph[1] - 1, paid[1] - 0.5);
    }
  }
  const pn = first("Preparer.s name");
  if (!pn) {
    const heads = [first("^\\s*Paid\\b"), first("^\\s*Preparer\\b"), first("^\\s*Use Only")].filter(Boolean);
    if (heads.length >= 2) {
      const foot = first("Go to\\s+www\\.irs\\.gov", { below: heads[0][3] });
      const hx1 = Math.max(...heads.map((h) => left(h) + 45));
      const hy0 = Math.min(...heads.map((h) => h[1]));
      add("preparer", hx1, hy0 - 3, right, foot ? foot[1] - 0.5 : hy0 + 48);
    }
  } else {
    const chk = first("Check if:?", { sameRow: pn, rightOf: pn });
    const fn = first("Firm.s name", { below: pn[3] }), fa = first("Firm.s address", { below: pn[3] });
    const foot = first("Go to\\s+www\\.irs\\.gov", { below: pn[3] });
    add("preparer", pn[0] - 2, pn[3] + 0.5, chk ? chk[0] - 2 : right, fn ? fn[1] - 0.5 : pn[3] + 16);
    if (fn) pairs("preparer", [fn, first("Phone no\\.", { sameRow: fn, rightOf: fn })], fn[1] - 1, fa ? fa[1] - 0.5 : fn[3] + 3);
    if (fa) pairs("preparer", [fa, first("Firm.s EIN", { sameRow: fa, rightOf: fa })], fa[1] - 1, foot ? foot[1] - 0.5 : fa[3] + 3);
  }
  for (const nm of anchors("Name\\(s\\) shown on")) {
    const ssn = first("social security number|identifying number", { sameRow: nm, rightOf: nm });
    add("return_header_name", nm[0] - 2, nm[3] + 0.5, ssn ? ssn[0] - 2 : right * 0.7, nm[3] + 14);
  }
  return regions;
}

// ------------------------------------------------------------------ needles (values hunted everywhere)
export function needleRegex(value) {
  const v = value.split(/\s+/).filter(Boolean).join(" ");
  if (!v) return null;
  const d = digitsOnly(v);
  if (d && /^[\d\s\-.()+/]+$/.test(v)) {
    if (d.length < MIN_NEEDLE) return null;
    const asTyped = v.split(/[\s\-.()+/]+/).filter(Boolean).map(reEscape).join("[\\s\\-.,()]?");
    return new RegExp("(?<!\\d)(?:" + [asTyped, d, d.split("").join(" ")].join("|") + ")(?!\\d)", "g");
  }
  if (v.replace(/\s/g, "").length < MIN_NEEDLE) return null;
  let body = v.split(" ").map(reEscape).join("\\s*");
  if (v.length < 6) body = "(?<![A-Za-z0-9])" + body + "(?![A-Za-z0-9])";
  return new RegExp(body, "gi");
}

function harvest(value, tokens) {
  const v = value.split(/\s+/).filter(Boolean).join(" ").replace(/^[ ,.:;]+|[ ,.:;]+$/g, "");
  const out = [];
  if (v.replace(/\s/g, "").length >= MIN_NEEDLE) out.push(v);
  // name tokens: capitalised (as typed into a form), not a form word, not a common English word
  if (tokens) for (const t of v.match(/[A-Za-z][A-Za-z'\-]{2,}/g) || [])
    if (/^[A-Z]/.test(t) && !STOPWORDS.has(t.toLowerCase()) && !COMMON.has(t.toLowerCase()) && t.length >= MIN_NEEDLE) out.push(t);
  return out;
}

function namesRegexes(names) {
  const out = [];
  for (const n of names) for (const v of [n, ...n.split(/\s+/).filter((t) => t.length >= 3 && t !== n)]) {
    const rx = v.length >= MIN_NEEDLE ? needleRegex(v) : new RegExp("(?<![A-Za-z])" + reEscape(v) + "(?![A-Za-z])", "gi");
    if (rx) out.push(rx);
  }
  return out;
}

// ------------------------------------------------------------------ preparing the document
function openPdf(mupdf, bytes) {
  const doc = mupdf.Document.openDocument(bytes, "application/pdf");
  if (doc.needsPassword()) throw new Error("REFUSE:password");
  const pdf = doc.asPDF();
  if (!pdf) throw new Error("REFUSE:not-pdf");
  return pdf;
}

// Collect sensitive widget values, delete non-widget annotations, flatten widgets into page content, drop the form.
function prepare(mupdf, pdf, needles, notes) {
  const root = pdf.getTrailer().get("Root");
  if (!root.get("OCProperties").isNull()) { root.delete("OCProperties"); notes.add("hidden layers made visible"); }
  const xfa = !root.get("AcroForm").isNull() && !root.get("AcroForm").get("XFA").isNull();
  let widgets = 0;
  const n = pdf.countPages();
  for (let i = 0; i < n; i++) {
    const page = pdf.loadPage(i);
    const model = pageModel(page);
    const labels = pageLabels(model.lines);
    const regs = formRegions(model.lines, model.bounds);
    for (const w of page.getWidgets()) {
      widgets++;
      if (!(w.isText() || w.isChoice())) continue;
      const val = String(w.getValue() || "").trim();
      if (!val) continue;
      const wr = w.getBounds();
      const hits = detectPatterns(val, () => wr, labels);
      for (const [cat, a, b] of hits) needles.set(val.slice(a, b).trim(), cat);
      const inRegion = regs.some(([, r]) => area(inter(wr, r)) >= 0.3 * area(wr));
      const inName = regs.some(([c, r]) => NAME_REGIONS.has(c) && intersects(wr, r));
      if (hits.length || inRegion || FIELD_NAME_HINT.test(w.getName() || ""))
        for (const v of harvest(val, inName)) if (!needles.has(v)) needles.set(v, "region");
    }
    for (const a of page.getAnnotations()) page.deleteAnnotation(a);
  }
  if (xfa && !widgets) throw new Error("REFUSE:xfa");
  if (widgets) pdf.bake(false, true);
  if (!root.get("AcroForm").isNull()) root.delete("AcroForm");
}

// ------------------------------------------------------------------ analyse
// Returns {pages:[{width,height,scanned}], hits:[{id,page,cat,sub,rect,value,needles}], notes}
export function analyze(mupdf, bytes, { names = [] } = {}) {
  const pdf = openPdf(mupdf, bytes);
  const needles = new Map();
  const notes = new Set();
  prepare(mupdf, pdf, needles, notes);
  const namesRx = namesRegexes(names);
  const hits = [];
  let id = 0;
  const push = (page, cat, rect, value, sub, extra = []) =>
    hits.push({ id: ++id, page, cat, sub, rect: rect.map((v) => Math.round(v * 100) / 100), value, needles: [...new Set([value, ...extra])].filter((v) => needleRegex(v)) });
  const pages = [];
  const models = [];
  for (let i = 0; i < pdf.countPages(); i++) {
    const page = pdf.loadPage(i);
    const m = pageModel(page);
    models.push(m);
    pages.push({ width: m.bounds[2] - m.bounds[0], height: m.bounds[3] - m.bounds[1], x0: m.bounds[0], y0: m.bounds[1], scanned: m.scanned });
    if (m.scanned) notes.add("scanned page without OCR (not supported in v1)");
    const labels = pageLabels(m.lines);
    for (const ln of m.lines) for (const [cat, a, b] of detectPatterns(ln.text, (x, y) => ln.rect(x, y), labels)) {
      const r = ln.rect(a, b);
      if (isEmpty(r)) continue;
      const v = ln.text.slice(a, b).trim();
      push(i, cat, textBox(r), v);
      if (!needles.has(v)) needles.set(v, cat);
    }
    for (const [cat, reg] of formRegions(m.lines, m.bounds)) {
      const segs = [];
      for (const ln of m.lines) {
        if (!intersects(ln.bbox, reg)) continue;
        const idx = ln.rects.map((r, k) => (!isEmpty(r) && containsPt(reg, (r[0] + r[2]) / 2, (r[1] + r[3]) / 2) ? k : -1)).filter((k) => k >= 0);
        if (!idx.length) continue;
        const seg = ln.text.slice(idx[0], idx[idx.length - 1] + 1);
        if (/[A-Za-z0-9]/.test(seg)) segs.push(seg);
      }
      if (!segs.length) continue;
      const value = segs.join(" ").trim();
      const extra = segs.flatMap((s) => harvest(s, NAME_REGIONS.has(cat)));
      for (const v of extra) if (!needles.has(v)) needles.set(v, "region");
      push(i, "region", reg, value, cat, extra);
    }
    for (const rx of namesRx) for (const ln of m.lines) for (const mm of iter(rx, ln.text)) {
      const r = ln.rect(mm.start, mm.end);
      if (!isEmpty(r)) push(i, "names_option", textBox(r), mm.text);
    }
  }
  for (const n of names) if (!needles.has(n)) needles.set(n, "names_option");
  // repeats: every value check() will look for is hunted on every page, so the boxes cover exactly
  // what the check searches. That set is every hit's needles (region values joined across lines,
  // name tokens, matched variants) plus the collected values; repeats add their own matched text,
  // so hunt again until nothing new appears.
  const already = models.map((_, i) => hits.filter((h) => h.page === i).map((h) => h.rect));
  const hunted = new Set();
  for (let round = 0; round < 4; round++) {
    const todo = [...new Set([...needles.keys(), ...hits.flatMap((h) => h.needles)])].filter((v) => !hunted.has(v));
    if (!todo.length) break;
    for (const value of todo) {
      hunted.add(value);
      const rx = needleRegex(value);
      if (!rx) continue;
      models.forEach((m, i) => {
        for (const ln of m.lines) for (const mm of iter(rx, ln.text)) {
          const r = ln.rect(mm.start, mm.end);
          if (isEmpty(r)) continue;
          const pr = textBox(r).map((v) => Math.round(v * 100) / 100);
          if (already[i].some((x) => contains(x, pr))) continue;
          already[i].push(pr);
          push(i, "repeat", pr, mm.text.trim());
        }
      });
    }
  }
  return { pdf, pages, hits, notes: [...notes] };
}

// ------------------------------------------------------------------ apply (true redaction + strip)
// boxes: [{page, rect}] in PDF page coordinates. Returns {bytes, notes}.
export function applyRedactions(mupdf, bytes, boxes) {
  const pdf = openPdf(mupdf, bytes);
  const notes = new Set();
  prepare(mupdf, pdf, new Map(), notes);
  const n = pdf.countPages();
  for (let i = 0; i < n; i++) {
    const mine = boxes.filter((b) => b.page === i);
    if (!mine.length) continue;
    const page = pdf.loadPage(i);
    for (const b of mine) {
      const a = page.createAnnotation("Redact");
      a.setRect(b.rect);
    }
    page.applyRedactions(true, mupdf.PDFPage.REDACT_IMAGE_PIXELS, mupdf.PDFPage.REDACT_LINE_ART_NONE, mupdf.PDFPage.REDACT_TEXT_REMOVE);
  }
  stripDocument(pdf, notes);
  const buf = pdf.saveToBuffer("garbage=4,compress");
  const out = buf.asUint8Array().slice();
  return { bytes: out, notes: [...notes] };
}

function stripDocument(pdf, notes) {
  const trailer = pdf.getTrailer();
  if (!trailer.get("Info").isNull()) trailer.delete("Info");
  const root = trailer.get("Root");
  for (const key of ["AcroForm", "OpenAction", "AA", "Names", "StructTreeRoot", "MarkInfo", "OCProperties", "Outlines",
    "PieceInfo", "Perms", "Threads", "SpiderInfo", "Collection", "Metadata", "Legal", "Dests", "URI"])
    if (!root.get(key).isNull()) root.delete(key);
  for (let i = 0; i < pdf.countPages(); i++) {
    const page = pdf.loadPage(i);
    for (const a of page.getAnnotations()) page.deleteAnnotation(a);
    const obj = page.getObject();
    for (const key of ["Annots", "AA", "Thumb", "PieceInfo", "Metadata", "B"]) if (!obj.get(key).isNull()) obj.delete(key);
  }
  notes.add("not stripped in v1: image-only (scanned) content is not OCR-checked; XMP inside image or font streams; vector-drawn text");
}

// ------------------------------------------------------------------ self-check on the output
// needles: values that must be gone. manual: [{page, rect}] boxes that must contain no text.
// kept: values the user chose to keep (pattern matches equal to them are not reported).
// onProgress(stage, i, n): optional; stage "page" once per page (i of n), then "hidden" for the raw-object scan.
// Returns {pass, problems, leftovers}; leftovers are [{page, rect, kind}] positions of text that should be
// gone (kind "value", "pattern" or "manual"), so a repair pass can box them. Positions only, never values.
export function check(mupdf, outBytes, { needles = [], manual = [], kept = [], onProgress } = {}) {
  const problems = {};
  const leftovers = [];
  const bump = (k, n = 1) => { problems[k] = (problems[k] || 0) + n; };
  const left = (page, rect, kind) => { if (!isEmpty(rect)) leftovers.push({ page, rect: rect.map((v) => Math.round(v * 100) / 100), kind }); };
  let pdf;
  try { pdf = openPdf(mupdf, outBytes); } catch { bump("output does not open"); return { pass: false, problems, leftovers }; }
  const keptSet = new Set(kept.map((v) => v.replace(/\s+/g, "")));
  const rxs = [...new Set(needles)].map((v) => needleRegex(v)).filter(Boolean);
  const trailer = pdf.getTrailer();
  const info = trailer.get("Info");
  if (!info.isNull() && info.isDictionary() && info.length) bump("metadata");
  const root = trailer.get("Root");
  if (!root.get("Metadata").isNull()) bump("xmp metadata");
  if (!root.get("AcroForm").isNull()) bump("form fields");
  if (Object.keys(pdf.getEmbeddedFiles() || {}).length) bump("attachments");
  if (!root.get("OpenAction").isNull() || !root.get("Names").isNull()) bump("javascript or name tree");
  const nPages = pdf.countPages();
  for (let i = 0; i < nPages; i++) {
    if (onProgress) onProgress("page", i + 1, nPages);
    const page = pdf.loadPage(i);
    if (page.getAnnotations().length) bump("annotations");
    const m = pageModel(page);
    if (m.scanned) bump("scanned page not checked (no OCR in v1)");
    const labels = pageLabels(m.lines);
    for (const ln of m.lines) {
      for (const [cat, a, b] of detectPatterns(ln.text, (x, y) => ln.rect(x, y), labels))
        if (!keptSet.has(ln.text.slice(a, b).replace(/\s+/g, ""))) { bump(`${CATEGORY_LABEL[cat] || cat} pattern still present`); left(i, ln.rect(a, b), "pattern"); }
      for (const rx of rxs) for (const mm of iter(rx, ln.text)) { bump("redacted value still in text"); left(i, ln.rect(mm.start, mm.end), "value"); }
    }
    const boxes = manual.filter((b) => b.page === i).map((b) => b.rect);
    if (boxes.length) for (const ln of m.lines) ln.rects.forEach((r, k) => {
      if (isEmpty(r) || !ln.text[k].trim()) return;
      const cx = (r[0] + r[2]) / 2, cy = (r[1] + r[3]) / 2;
      if (boxes.some((b) => containsPt(b, cx, cy))) { bump("text inside a manual box"); left(i, r, "manual"); }
    });
  }
  if (onProgress) onProgress("hidden", nPages, nPages);
  // raw objects: values hiding outside page text
  const raw = [...new Set(needles)].filter((v) => v.length >= 5).map((v) => v.toLowerCase());
  const rawDigits = [...new Set(needles.map(digitsOnly))].filter((d) => d.length >= 7);
  const count = pdf.countObjects();
  for (let num = 1; num < count; num++) {
    let blob = "";
    try {
      const obj = pdf.newIndirect(num).resolve();
      if (obj.isNull()) continue;
      const s = obj.toString(true, true);
      if (/\/Image\b|\/FontFile|\/Length1/.test(s)) continue;
      blob = s;
      if (obj.isStream()) blob += "\n" + obj.readStream().asString();
    } catch { continue; }
    const low = blob.toLowerCase();
    if (/(?<![\d-])\d{3}-\d{2}-\d{4}(?![\d-])/.test(blob) || /(?<![\d-])\d{2}-\d{7}(?![\d-])/.test(blob)) bump("raw object: SSN or EIN shaped string");
    if (raw.some((v) => low.includes(v)) || rawDigits.some((d) => low.includes(d))) bump("raw object: redacted value");
    if (low.includes("/javascript") || low.includes("/js ")) bump("javascript");
  }
  return { pass: Object.keys(problems).length === 0, problems, leftovers };
}

// ------------------------------------------------------------------ apply, check and repair
// Problems the engine fixes itself: leftover text is boxed at the position the check found it (full glyph
// height, a little wider) and the original is redacted again; structural leftovers are stripped again.
// Scanned pages, and a value still inside a raw object after a repair pass, cannot be fixed.
const TEXT_PROBLEM = (k) => k === "redacted value still in text" || k === "text inside a manual box" || / pattern still present$/.test(k);
const STRIP_PROBLEMS = new Set(["metadata", "xmp metadata", "form fields", "annotations", "attachments", "javascript or name tree", "javascript"]);
const RAW_PROBLEM = (k) => k.startsWith("raw object:");
export const fixable = (k) => TEXT_PROBLEM(k) || STRIP_PROBLEMS.has(k) || RAW_PROBLEM(k);

export function restrip(mupdf, bytes) {
  const pdf = openPdf(mupdf, bytes);
  for (const name of Object.keys(pdf.getEmbeddedFiles() || {})) { try { pdf.deleteEmbeddedFile(name); } catch { /* removed with Names below */ } }
  stripDocument(pdf, new Set());
  return pdf.saveToBuffer("garbage=4,compress,clean,sanitize").asUint8Array().slice();
}

// boxes, needles, manual, kept as for applyRedactions/check. onProgress(stage, i, n) with stage
// "apply", "page", "hidden" or "repair". Returns {bytes, notes, pass, problems, passes, log};
// log holds counts only (for the console), never values.
export function redactAndVerify(mupdf, original, { boxes = [], needles = [], manual = [], kept = [], onProgress, maxPasses = 3 } = {}) {
  const say = (stage, i = 0, n = 0) => { if (onProgress) onProgress(stage, i, n); };
  let all = boxes.slice();
  say("apply");
  let out = applyRedactions(mupdf, original, all);
  let chk = check(mupdf, out.bytes, { needles, manual, kept, onProgress: say });
  const log = [];
  let passes = 0;
  while (!chk.pass && passes < maxPasses) {
    const keys = Object.keys(chk.problems);
    if (!keys.every(fixable)) break;              // e.g. scanned pages: repairing cannot make it pass
    passes++;
    say("repair", passes, maxPasses);
    const entry = { pass: passes, boxed: 0, insideEarlierBox: 0, restripped: false };
    const text = chk.leftovers || [];
    if (text.length) {
      for (const l of text) {
        // full glyph height plus a little: the check found it, so cover all of it this time
        const r = [l.rect[0] - 1, l.rect[1] - 0.5, l.rect[2] + 1, l.rect[3] + 0.5];
        if (all.some((b) => b.page === l.page && intersects(b.rect, l.rect))) entry.insideEarlierBox++;
        all.push({ page: l.page, rect: r });
        entry.boxed++;
      }
      out = applyRedactions(mupdf, original, all);
    }
    if (keys.some((k) => STRIP_PROBLEMS.has(k) || RAW_PROBLEM(k))) { out = { ...out, bytes: restrip(mupdf, out.bytes) }; entry.restripped = true; }
    chk = check(mupdf, out.bytes, { needles, manual, kept, onProgress: say });
    entry.remaining = Object.values(chk.problems).reduce((a, b) => a + b, 0);
    log.push(entry);
  }
  return { bytes: out.bytes, notes: out.notes, pass: chk.pass, problems: chk.problems, passes, log };
}

// ------------------------------------------------------------------ helpers for the UI
// One plain sentence per check problem: what it means and what the user can do. Keys come from check().
const PROBLEM_TEXT = {
  "scanned page not checked (no OCR in v1)": "This PDF has scanned pages; v1 cannot check them, so redact a text PDF (not a scan) or handle the scanned pages another way.",
  "redacted value still in text": "A value you chose to redact still appears somewhere else in the text, so find the other copies, box them and apply again.",
  "text inside a manual box": "Some text inside a box you drew was not removed, so draw the box a little larger and apply again.",
  "raw object: redacted value": "A redacted value is still hidden inside the file (not on the page), so v1 cannot make this file safe; do not share it.",
  "raw object: SSN or EIN shaped string": "A number shaped like an SSN or EIN is still hidden inside the file (not on the page), so v1 cannot make this file safe; do not share it.",
  "metadata": "The document properties (such as title or author) are still in the file, so do not share this output.",
  "xmp metadata": "Hidden document information (XMP) is still in the file, so do not share this output.",
  "form fields": "Fillable form fields are still in the file, so print the PDF to a new PDF and try again.",
  "attachments": "The PDF still carries an attached file, so remove the attachment in a PDF editor and try again.",
  "javascript or name tree": "The PDF still holds scripts or hidden actions that v1 could not remove, so print it to a new PDF and try again.",
  "javascript": "The PDF still holds scripts that v1 could not remove, so print it to a new PDF and try again.",
  "annotations": "Comments or other annotations are still in the file, so print the PDF to a new PDF and try again.",
  "output does not open": "The redacted file could not be reopened for checking, so try again, and if it fails again print the original to a new PDF first.",
};
// The one plain line the user sees when the engine could not fix the output itself.
export function failureLine(problems) {
  const keys = Object.keys(problems || {});
  if (keys.some((k) => /^scanned/.test(k))) return "This PDF has scanned pages we can't check, so download stays off. Use a text PDF instead of a scan.";
  if (keys.some((k) => k.startsWith("raw object:"))) return "A redacted value is hidden inside this file where we can't remove it, so download stays off.";
  if (keys.includes("output does not open")) return "We couldn't reopen the redacted file to check it, so download stays off. Try again.";
  return "We couldn't make this file safe to share, so download stays off.";
}
export function explainProblem(key) {
  if (PROBLEM_TEXT[key]) return PROBLEM_TEXT[key];
  const m = /^(.*) pattern still present$/.exec(key);
  if (m) return `A possible ${m[1]} is still readable on a page, so box it (or switch its box back on) and apply again.`;
  return `The output did not pass one of the checks (${key}), so download stays off.`;
}

export function maskValue(cat, value) {
  const d = digitsOnly(value);
  const label = CATEGORY_LABEL[cat] || cat;
  if (cat === "email") return `${label} at ${value.split("@")[1]?.replace(/^[^.]*/, "***") ?? "***"}`;
  if (d.length >= 4) return `${label} ending ${d.slice(-4)}`;
  if (!value) return label;
  return `${label}: ${value[0]}${"•".repeat(Math.min(8, Math.max(2, value.length - 1)))}`;
}

export function renderPage(mupdf, pdf, index, scale) {
  const page = pdf.loadPage(index);
  const pix = page.toPixmap(mupdf.Matrix.scale(scale, scale), mupdf.ColorSpace.DeviceRGB, false, true);
  const png = pix.asPNG().slice();
  const w = pix.getWidth(), h = pix.getHeight();
  pix.destroy?.();
  return { png, width: w, height: h };
}

// Final set of needles for a set of active hits.
export function needlesFor(hits) {
  return [...new Set(hits.flatMap((h) => h.needles || []))];
}
