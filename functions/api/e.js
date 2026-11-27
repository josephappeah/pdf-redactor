// Cloudflare Pages Function: POST /api/e. Counts anonymous funnel steps in Workers Analytics Engine.
// Stores only the event name and a page-count bucket. Never reads or stores IP, user agent,
// referrer, cookies or any document data, and logs nothing.
const EVENTS = new Set(["open", "analyzed", "applied", "downloaded", "repair", "fail"]);
const BUCKETS = new Set(["0", "1", "2-5", "6-20", "21-100", "100+"]);
const MAX_BYTES = 200;

const reply = (status) => new Response(null, { status, headers: { "Cache-Control": "no-store" } });

function crossOrigin(request) {
  const origin = request.headers.get("Origin");
  if (origin === null) return false;
  try { return new URL(origin).host !== new URL(request.url).host; } catch { return true; }
}

// Read at most MAX_BYTES + 1 bytes, so an oversize body is refused without buffering it.
async function readCapped(request) {
  const len = request.headers.get("Content-Length");
  if (len !== null && !(Number(len) <= MAX_BYTES)) return null;
  if (!request.body) return "";
  const reader = request.body.getReader();
  const chunks = []; let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > MAX_BYTES) { try { await reader.cancel(); } catch {} return null; }
    chunks.push(value);
  }
  const buf = new Uint8Array(size); let off = 0;
  for (const c of chunks) { buf.set(c, off); off += c.byteLength; }
  return new TextDecoder().decode(buf);
}

export async function onRequestPost({ request, env }) {
  if (request.method !== "POST") return reply(405);
  if (crossOrigin(request)) return reply(403);
  const text = await readCapped(request);
  if (text === null) return reply(413);
  let body;
  try { body = JSON.parse(text); } catch { return reply(400); }
  if (!body || typeof body !== "object" || Array.isArray(body)) return reply(400);
  const keys = Object.keys(body);
  if (keys.length !== 2 || !keys.includes("e") || !keys.includes("p")) return reply(400);
  const { e, p } = body;
  if (typeof e !== "string" || !EVENTS.has(e) || typeof p !== "string" || !BUCKETS.has(p)) return reply(400);
  if (!env || !env.EVENTS || typeof env.EVENTS.writeDataPoint !== "function") return reply(204);
  try { env.EVENTS.writeDataPoint({ blobs: [e, p], indexes: [e] }); } catch {}
  return reply(204);
}

// Any other method on /api/e (Pages routes POST to onRequestPost, everything else lands here).
export async function onRequest() {
  return reply(405);
}
