# PDF redactor (in-browser), v1

Runs entirely in the browser tab: MuPDF.js (WebAssembly) in a module Web Worker. No upload, no
CDN; every asset is served from `site/`. The only request after load is an anonymous funnel count
(`POST /api/e`, event name and page-count bucket only; see `functions/api/e.js` and `DEPLOY.md`).

Free, as-is. Check your output before you share it.

## Run

    cd ~/Desktop/redact-web/site && python3 -m http.server 8765

Then open http://localhost:8765/ (module workers and wasm need http, not file://).

## Flow

Drop or pick a PDF, auto-detect, review (drag to add a box; click a box to remove or restore it;
summary panel by category with masked values, a reveal toggle and click-to-jump), then
"Apply and check". Download is enabled only when the check passes.

## Files

- `site/index.html`, `site/style.css`, `site/app.js`: page, review viewer, summary panel
- `site/worker.js`: module worker; holds the document, never posts values except to the UI
- `site/redactor.js`: detection (port of redact.py patterns, Form 1040 label regions, repeat
  hunting, optional names), true redaction, stripping, self-check. Shared by browser and Node.
- `site/vendor/mupdf/`: MuPDF.js 1.28.6 (AGPL), copied from `node_modules/mupdf/dist`
- `test/run.mjs`: Node acceptance (A). `node test/run.mjs`
- `test/browser.cjs`: real-browser acceptance (B, C) with the Playwright already on this machine
- `test/check_file.mjs`, `test/oracle.py`: re-check a downloaded file (MuPDF.js, and PyMuPDF as an
  independent reader)
- `test/fixtures/`: synthetic fixtures only (made by `make_fixtures.py` from the blank IRS 1040)

## Licence

AGPL-3.0-or-later (MuPDF.js is AGPL). Full text in `LICENSE`; source at https://github.com/josephappeah/pdf-redactor.

## What v1 does not do (next steps)

- Ads on an outer page with the processor in a cross-origin sandboxed iframe (the "ads and
  sandboxed-iframe split").
- OCR for scanned pages. v1 detects image-only pages and the check fails closed on them.
- Single-file build.
- Click a word or line to add a box (drag only in v1).
- Precompressed delivery (wasm is 9.9 MB raw, 4.7 MB gzip, 3.4 MB brotli); a loading indicator
  for slow connections.
- Strict mode (remove dollar amounts); names are optional and off unless typed in.
- Hidden text (render mode 3), text drawn as vector shapes, and per-object XMP on images or fonts
  are not specifically scrubbed; the check only sees what MuPDF extracts.
