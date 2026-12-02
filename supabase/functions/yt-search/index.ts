// Ref Board: YouTube search without an API key (uses YouTube's public web search endpoint).
const CORS = { 'access-control-allow-origin': '*', 'access-control-allow-headers': '*', 'access-control-allow-methods': 'GET, OPTIONS' };
const json = (b: unknown, status = 200) => new Response(JSON.stringify(b), { status, headers: { ...CORS, 'content-type': 'application/json', 'cache-control': 'public, max-age=600' } });
const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36';

type Hit = { id: string; title: string; channel: string; length: string; kind: 'video' | 'playlist' };
const txt = (o: any) => o?.simpleText ?? (o?.runs || []).map((r: any) => r.text).join('') ?? '';

function collect(node: any, out: Hit[], seen: Set<string>) {
  if (!node || typeof node !== 'object' || out.length >= 30) return;
  if (Array.isArray(node)) { for (const n of node) collect(n, out, seen); return; }
  const v = node.videoRenderer;
  if (v?.videoId && !seen.has(v.videoId)) {
    seen.add(v.videoId);
    out.push({ id: v.videoId, title: txt(v.title), channel: txt(v.ownerText || v.longBylineText), length: txt(v.lengthText), kind: 'video' });
  }
  const p = node.playlistRenderer;
  if (p?.playlistId && !seen.has(p.playlistId)) {
    seen.add(p.playlistId);
    out.push({ id: p.playlistId, title: txt(p.title), channel: txt(p.shortBylineText || p.longBylineText), length: (p.videoCount ? p.videoCount + ' videos' : ''), kind: 'playlist' });
  }
  for (const k in node) if (k !== 'videoRenderer' && k !== 'playlistRenderer') collect(node[k], out, seen);
}

async function viaApi(q: string) {
  const r = await fetch('https://www.youtube.com/youtubei/v1/search?prettyPrint=false', {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'user-agent': UA, 'origin': 'https://www.youtube.com', 'cookie': 'SOCS=CAI; CONSENT=YES+1' },
    body: JSON.stringify({ query: q, context: { client: { clientName: 'WEB', clientVersion: '2.20241126.01.00', hl: 'en', gl: 'ID' } } }),
  });
  if (!r.ok) throw new Error('api ' + r.status);
  return r.json();
}
async function viaHtml(q: string) {
  const r = await fetch('https://www.youtube.com/results?hl=en&search_query=' + encodeURIComponent(q), { headers: { 'user-agent': UA, 'accept-language': 'en', 'cookie': 'SOCS=CAI; CONSENT=YES+1' } });
  const h = await r.text();
  const m = h.match(/var ytInitialData = (\{.*?\});<\/script>/s) || h.match(/ytInitialData"\]\s*=\s*(\{.*?\});/s);
  if (!m) throw new Error('html parse');
  return JSON.parse(m[1]);
}

// ?ids=a,b,c -> { titles: { id: { t: title, c: channel } } } (YouTube oEmbed, no key). Used for the play queue.
async function titles(ids: string[]) {
  const out: Record<string, { t: string; c: string }> = {};
  let i = 0;
  const work = async () => {
    while (i < ids.length) {
      const id = ids[i++];
      try {
        const r = await fetch('https://www.youtube.com/oembed?format=json&url=' + encodeURIComponent('https://www.youtube.com/watch?v=' + id), { headers: { 'user-agent': UA } });
        if (r.ok) { const j = await r.json(); out[id] = { t: String(j.title || ''), c: String(j.author_name || '') }; }
      } catch (_) { /* skip */ }
    }
  };
  await Promise.all(Array.from({ length: 10 }, work));
  return out;
}

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response(null, { status: 204, headers: CORS });
  const idsParam = new URL(req.url).searchParams.get('ids');
  if (idsParam) {
    const ids = idsParam.split(',').filter((x) => /^[\w-]{6,20}$/.test(x)).slice(0, 50);
    return new Response(JSON.stringify({ ok: true, titles: await titles(ids) }), { headers: { ...CORS, 'content-type': 'application/json', 'cache-control': 'public, max-age=86400' } });
  }
  const q = (new URL(req.url).searchParams.get('q') || '').trim().slice(0, 200);
  if (!q) return json({ error: 'missing q' }, 400);
  for (const get of [viaApi, viaHtml]) {
    try {
      const out: Hit[] = []; collect(await get(q), out, new Set());
      if (out.length) return json({ ok: true, items: out });
    } catch (_) { /* try next */ }
  }
  return json({ ok: false, items: [] }, 200);
});
