// Ref Board sync. The board key (random, 24+ chars) is the only credential: whoever has it can read/write that board.
const URL_ = Deno.env.get('SUPABASE_URL')!;
const KEY = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!;
const CORS = {
  'access-control-allow-origin': '*',
  'access-control-allow-headers': 'content-type, authorization, apikey, x-client-info',
  'access-control-allow-methods': 'GET, POST, OPTIONS',
};
const json = (b: unknown, status = 200) =>
  new Response(JSON.stringify(b), { status, headers: { ...CORS, 'content-type': 'application/json' } });
const H = { apikey: KEY, authorization: 'Bearer ' + KEY };
const BOARD_RE = /^[A-Za-z0-9_-]{24,64}$/;
const ID_RE = /^[A-Za-z0-9_-]{1,64}$/;
const EXT: Record<string, string> = { 'image/jpeg': 'jpg', 'image/png': 'png', 'image/webp': 'webp', 'image/gif': 'gif', 'image/avif': 'avif' };

async function rest(path: string, init: RequestInit = {}) {
  return fetch(URL_ + '/rest/v1/' + path, { ...init, headers: { ...H, 'content-type': 'application/json', ...(init.headers || {}) } });
}

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response(null, { status: 204, headers: CORS });
  try {
    const u = new URL(req.url);
    const op = u.searchParams.get('op') || '';

    if (op === 'health') {
      const r = await rest('refboard_items?select=id&limit=1');
      const b = await fetch(URL_ + '/storage/v1/bucket/refboard', { headers: H });
      return json({ ok: r.ok && b.ok, db: r.ok, bucket: b.ok });
    }

    if (op === 'upload' && req.method === 'POST') {
      const board = u.searchParams.get('board') || '', id = u.searchParams.get('id') || '';
      if (!BOARD_RE.test(board) || !ID_RE.test(id)) return json({ error: 'bad key' }, 400);
      const type = (req.headers.get('content-type') || '').split(';')[0];
      const ext = EXT[type];
      if (!ext) return json({ error: 'bad type' }, 415);
      const buf = new Uint8Array(await req.arrayBuffer());
      if (!buf.length || buf.length > 30 * 1024 * 1024) return json({ error: 'bad size' }, 413);
      const path = `${board}/${id}.${ext}`;
      const r = await fetch(`${URL_}/storage/v1/object/refboard/${path}`, {
        method: 'POST', headers: { ...H, 'content-type': type, 'x-upsert': 'true', 'cache-control': '31536000' }, body: buf,
      });
      if (!r.ok) return json({ error: 'upload failed', detail: await r.text() }, 502);
      return json({ ok: true, img: path });
    }

    if (req.method === 'POST') {
      const body = await req.json();
      const board = String(body.board || '');
      if (!BOARD_RE.test(board)) return json({ error: 'bad key' }, 400);

      if (body.op === 'pull') {
        const since = Math.max(0, Number(body.since) || 0);
        const r = await rest(`refboard_items?board=eq.${board}&srv=gt.${since}&select=id,data,img,updated_at,deleted,srv&order=srv.asc&limit=1000`);
        if (!r.ok) return json({ error: 'pull failed' }, 502);
        return json({ ok: true, rows: await r.json(), now: Date.now() });
      }

      if (body.op === 'push') {
        const list = Array.isArray(body.items) ? body.items.slice(0, 200) : [];
        const clean = list.filter((x: any) => x && ID_RE.test(String(x.id))).map((x: any) => ({
          id: String(x.id), data: x.deleted ? {} : (x.data && typeof x.data === 'object' ? x.data : {}),
          img: typeof x.img === 'string' && x.img.startsWith(board + '/') ? x.img : null,
          u: Number(x.u) || 0, deleted: !!x.deleted,
        }));
        if (clean.length) {
          const r = await rest('rpc/refboard_push', { method: 'POST', body: JSON.stringify({ p_board: board, p_items: clean }) });
          if (!r.ok) return json({ error: 'push failed', detail: await r.text() }, 502);
        }
        return json({ ok: true, n: clean.length });
      }
    }
    return json({ error: 'not found' }, 404);
  } catch (e) {
    return json({ error: String(e) }, 500);
  }
});
