# Deploying to Cloudflare Pages

Not deployed yet. This is the checklist for when it is.

- Static output: `site/` (set in `wrangler.toml` as `pages_build_output_dir`).
- Functions: `functions/api/e.js` serves `POST /api/e` (anonymous funnel counts).
- Analytics Engine: `wrangler.toml` binds `EVENTS` to the dataset `redactor_events`. If the binding
  is missing, `/api/e` returns 204 and stores nothing.
- What is stored per event: the event name (`open`, `analyzed`, `applied`, `downloaded`, `repair`,
  `fail`) and a page-count bucket (`1`, `2-5`, `6-20`, `21-100`, `100+`). Nothing else: no IP, user
  agent, referrer, cookies, file names or document content, and the function logs nothing.
- The client (`track()` in `site/app.js`) does nothing on localhost, 127.0.0.1 or file:.

Example query (Analytics Engine SQL API), funnel by step and bucket:

    SELECT blob1 AS event, blob2 AS pages, SUM(_sample_interval) AS n
    FROM redactor_events
    WHERE timestamp > NOW() - INTERVAL '7' DAY
    GROUP BY event, pages ORDER BY n DESC

<!--
Cloudflare Web Analytics (not enabled yet; it is switched on later from the Pages dashboard, and
Cloudflare injects the beacon script itself, so do not add the script to the HTML).

When it is enabled, the CSP meta tag in site/index.html and site/licenses.html must allow the beacon,
or the browser will block it. Change these two directives:

  script-src 'self' 'wasm-unsafe-eval' https://static.cloudflareinsights.com;
  connect-src 'self' https://cloudflareinsights.com;

Then update the privacy sentence in site/index.html if the wording no longer covers it, and check the
browser test (test/browser.cjs) still reports no requests after a file is picked except the beacon.
-->
