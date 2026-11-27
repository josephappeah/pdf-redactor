"""Independent check of a redacted file with PyMuPDF (a different reader). Prints counts only."""
import json, re, sys, pymupdf
out, key = sys.argv[1], sys.argv[2]
V = json.load(open(__file__.rsplit("/", 1)[0] + "/fixtures/fake_values.json"))
d = pymupdf.open(out)
text = re.sub(r"\s+", "", "".join(p.get_text() for p in d)).lower()
raw = []
for x in range(1, d.xref_length()):
    o = d.xref_object(x, compressed=False)
    if "/Image" in o or "/FontFile" in o: continue
    raw.append(o)
    if d.xref_is_stream(x): raw.append(d.xref_stream(x).decode("latin-1"))
raw = "\n".join(raw).lower()
ids = [re.sub(r"\s+", "", v).lower() for v in V[key]]
print("text_hits", sum(v in text for v in ids), "raw_hits", sum(v in raw for v in ids if len(v) >= 5),
      "metadata_keys", sum(1 for k, v in d.metadata.items() if v and k not in ("format", "encryption")),
      "xmp", int(bool(d.get_xml_metadata())), "embedded", d.embfile_count(), "form", int(bool(d.is_form_pdf)),
      "annots", sum(len(list(p.annots() or [])) for p in d), "pages", len(d))
