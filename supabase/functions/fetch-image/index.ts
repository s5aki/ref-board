// fetch-image: turns a Pinterest pin link (or any page / image link) into the best-quality
// image bytes it can find, with CORS headers so the Ref Board web app can use it.
const UA = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0 Safari/537.36";
const MAX = 20 * 1024 * 1024;
const cors = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "GET, OPTIONS",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Expose-Headers": "X-Image-Url",
};
const err = (status: number, msg: string) =>
  new Response(JSON.stringify({ error: msg }), { status, headers: { ...cors, "Content-Type": "application/json" } });

function safeUrl(raw: string): URL | null {
  try {
    const u = new URL(raw);
    if (u.protocol !== "https:" && u.protocol !== "http:") return null;
    const h = u.hostname.toLowerCase();
    if (h === "localhost" || h.endsWith(".local") || h.endsWith(".internal")) return null;
    if (/^(\d+\.){3}\d+$/.test(h) || h.includes(":")) return null; // no raw IPs
    return u;
  } catch { return null; }
}

async function get(url: string, accept: string) {
  return await fetch(url, { redirect: "follow", headers: { "User-Agent": UA, "Accept": accept, "Accept-Language": "en-US,en;q=0.9" } });
}

// i.pinimg.com/<size>/<aa>/<bb>/<cc>/<hash>.<ext>  (size = 236x, 474x, 736x, 1200x, originals ...)
const PIN_RE = /i\.pinimg\.com\/(?:\d+x(?:\d+)?|originals)\/((?:[0-9a-f]{2}\/){3}[0-9a-f]+)\.(jpg|jpeg|png|webp|gif)/i;

// Best first. The original file can be jpg/png/webp/gif, while preview sizes are always jpg.
function pinCandidates(url: string): { originals: string[]; fallbacks: string[] } | null {
  const m = PIN_RE.exec(url);
  if (!m) return null;
  const hash = m[1], ext = m[2].toLowerCase();
  const exts = [...new Set([ext, "jpg", "png", "webp", "gif"])];
  return {
    originals: exts.map((e) => `https://i.pinimg.com/originals/${hash}.${e}`),
    fallbacks: [`https://i.pinimg.com/1200x/${hash}.jpg`, `https://i.pinimg.com/736x/${hash}.jpg`],
  };
}

function metaImages(html: string, base: string): string[] {
  const out: string[] = [];
  const meta = (p: string) => {
    const re1 = new RegExp(`<meta[^>]+(?:property|name)=["']${p}["'][^>]*content=["']([^"']+)["']`, "i");
    const re2 = new RegExp(`<meta[^>]+content=["']([^"']+)["'][^>]*(?:property|name)=["']${p}["']`, "i");
    return (html.match(re1) || html.match(re2) || [])[1];
  };
  for (const p of ["og:image", "og:image:secure_url", "twitter:image", "twitter:image:src"]) {
    const v = meta(p);
    if (v) { try { out.push(new URL(v.replace(/&amp;/g, "&"), base).href); } catch { /* skip */ } }
  }
  return [...new Set(out)];
}

async function tryImage(url: string): Promise<Response | null> {
  const ok = safeUrl(url);
  if (!ok) return null;
  try {
    const r = await get(ok.href, "image/jpeg,image/png,image/webp,image/gif,image/*;q=0.5,*/*;q=0.1");
    const type = (r.headers.get("content-type") || "").split(";")[0].trim();
    if (!r.ok || !type.startsWith("image/")) return null;
    if (Number(r.headers.get("content-length") || 0) > MAX) return null;
    const buf = await r.arrayBuffer();
    if (buf.byteLength > MAX) return null;
    return new Response(buf, { headers: { ...cors, "Content-Type": type, "Cache-Control": "public, max-age=86400", "X-Image-Url": ok.href } });
  } catch { return null; }
}

// Originals are tried in parallel (only one extension exists), then the fallbacks in order.
async function bestPinImage(url: string): Promise<Response | null> {
  const c = pinCandidates(url);
  if (!c) return null;
  const found = await Promise.all(c.originals.map(tryImage));
  const orig = found.find((r) => r);
  if (orig) return orig;
  for (const f of c.fallbacks) { const r = await tryImage(f); if (r) return r; }
  return null;
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: cors });
  if (req.method !== "GET") return err(405, "Use GET");
  const raw = new URL(req.url).searchParams.get("url") || "";
  const u = safeUrl(raw.trim());
  if (!u) return err(400, "Invalid link");
  try {
    // 1) A Pinterest image link (any preview size): upgrade it to the original.
    const upgraded = await bestPinImage(u.href);
    if (upgraded) return upgraded;

    const first = await get(u.href, "image/*,text/html;q=0.9,*/*;q=0.8");
    const type = (first.headers.get("content-type") || "").split(";")[0].trim();
    // 2) Any other direct image link.
    if (first.ok && type.startsWith("image/")) {
      const buf = await first.arrayBuffer();
      if (buf.byteLength > MAX) return err(413, "Image is too large");
      return new Response(buf, { headers: { ...cors, "Content-Type": type, "Cache-Control": "public, max-age=86400", "X-Image-Url": u.href } });
    }
    if (!first.ok) return err(502, "The link could not be opened");

    // 3) A page (Pinterest pin, etc.): read its main image, and for Pinterest upgrade it to the original.
    const html = (await first.text()).slice(0, 3_000_000);
    const finalUrl = first.url || u.href;
    for (const img of metaImages(html, finalUrl)) {
      const best = await bestPinImage(img);
      if (best) return best;
      const plain = await tryImage(img);
      if (plain) return plain;
    }
    return err(404, "No image found on that page");
  } catch (_e) {
    return err(502, "The link could not be opened");
  }
});
