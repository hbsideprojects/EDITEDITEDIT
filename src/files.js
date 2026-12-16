// =========================================================
// Private "order files" page
// Each order gets a secret link: /files/<code>. Anyone with the link can
// see that order's files (photo previews, single downloads, "download all"),
// with no Cloudflare login, so Hugo can forward it to Cameron and writers.
// The link stops working after LINK_DAYS days.
// The code is stored in R2 as links/<code>.json -> { order, expires }.
// =========================================================

export const LINK_DAYS = 60;

// Make a new secret link for an order folder; returns the code.
export async function createLink(env, orderKey) {
  const bytes = crypto.getRandomValues(new Uint8Array(24));
  const code = [...bytes].map(b => b.toString(16).padStart(2, '0')).join('');
  const expires = new Date(Date.now() + LINK_DAYS * 864e5).toISOString();
  await env.UPLOADS.put(`links/${code}.json`, JSON.stringify({ order: orderKey, expires }), {
    httpMetadata: { contentType: 'application/json' },
  });
  return code;
}

// Handles every address starting /files/
export async function handleFiles(url, env) {
  const parts = url.pathname.split('/').filter(Boolean); // ['files', code, ...]
  const code = parts[1] || '';
  if (!/^[0-9a-f]{48}$/.test(code) || !env.UPLOADS) return page('Link not found', '<p>This link is wrong or has been removed.</p>', 404);

  const linkObj = await env.UPLOADS.get(`links/${code}.json`);
  if (!linkObj) return page('Link not found', '<p>This link is wrong or has been removed.</p>', 404);
  const link = await linkObj.json();
  if (new Date(link.expires) < new Date()) {
    return page('Link expired', '<p>This link has expired. Ask Hugo for a new one.</p>', 410);
  }
  const prefix = `orders/${link.order}/`;

  // /files/<code>/all.zip  -> every file in one zip
  if (parts[2] === 'all.zip') return zipResponse(env, prefix, link.order);

  // /files/<code>/f/<folder>/<name>  -> one file
  if (parts[2] === 'f' && parts.length >= 5) {
    const key = prefix + parts.slice(3).map(decodeURIComponent).join('/');
    if (key.includes('..')) return page('Not found', '', 404);
    const obj = await env.UPLOADS.get(key);
    if (!obj) return page('File not found', '<p>That file is not in this order.</p>', 404);
    const download = url.searchParams.has('download');
    const name = key.split('/').pop();
    return new Response(obj.body, {
      headers: {
        ...privateHeaders,
        'content-type': obj.httpMetadata?.contentType || 'application/octet-stream',
        'content-disposition': `${download ? 'attachment' : 'inline'}; filename="${name}"`,
      },
    });
  }

  // /files/<code>  -> the page listing everything
  const keys = await listAll(env, prefix);
  const groups = { cv: 'CV and exhibition texts', descriptions: 'Artwork descriptions', images: 'Images' };
  let html = `<p class="meta">Order ${esc(link.order)} · link works until ${new Date(link.expires).toLocaleDateString('en-GB', { day: 'numeric', month: 'long', year: 'numeric' })}</p>`;
  if (!keys.length) html += '<p>No files were uploaded with this order.</p>';
  else html += `<p><a class="pill" href="/files/${code}/all.zip">Download all (${keys.length} files, zip)</a></p>`;
  for (const [folder, title] of Object.entries(groups)) {
    const mine = keys.filter(k => k.startsWith(prefix + folder + '/'));
    if (!mine.length) continue;
    html += `<h2>${title}</h2><ul class="${folder === 'images' ? 'grid' : 'list'}">`;
    for (const k of mine) {
      const rel = k.slice(prefix.length).split('/').map(encodeURIComponent).join('/');
      const href = `/files/${code}/f/${rel}`;
      const name = esc(k.split('/').pop());
      html += folder === 'images' && /\.(jpe?g|png|webp|gif)$/i.test(k)
        ? `<li><a href="${href}" target="_blank"><img src="${href}" alt="${name}" loading="lazy"></a><a href="${href}?download">${name}</a></li>`
        : `<li><a href="${href}" target="_blank">${name}</a> · <a href="${href}?download">download</a></li>`;
    }
    html += '</ul>';
  }
  return page('Order files', html);
}

async function listAll(env, prefix) {
  const keys = [];
  let cursor;
  do {
    const res = await env.UPLOADS.list({ prefix, cursor });
    keys.push(...res.objects.map(o => o.key));
    cursor = res.truncated ? res.cursor : undefined;
  } while (cursor);
  return keys.sort();
}

const privateHeaders = {
  'cache-control': 'private, no-store',
  'x-robots-tag': 'noindex, nofollow',
  'referrer-policy': 'no-referrer',
};

function page(title, body, status = 200) {
  return new Response(`<!DOCTYPE html><html lang="en-GB"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1"><meta name="robots" content="noindex, nofollow">
<title>${esc(title)} · EDIT EDIT EDIT</title>
<link href="https://fonts.googleapis.com/css2?family=Work+Sans:wght@400;600&display=swap" rel="stylesheet">
<style>
body{margin:0;background:#f6f5f1;color:#111;font:16px/1.5 'Work Sans',sans-serif}
main{max-width:960px;margin:0 auto;padding:2rem 1.25rem 4rem}
.home{font-family:'Computer Says No',monospace;text-decoration:none;color:#111}
h1{font-size:1.8rem;margin:.5rem 0}h2{font-size:1.1rem;margin:2rem 0 .75rem}
.meta{color:#666;font-size:.9rem}a{color:#111}
.pill{display:inline-block;border:1px solid #111;border-radius:999px;padding:.5rem 1.1rem;text-decoration:none;font-weight:600}
.grid{list-style:none;padding:0;display:grid;grid-template-columns:repeat(auto-fill,minmax(200px,1fr));gap:1rem}
.grid img{width:100%;aspect-ratio:1;object-fit:cover;display:block;border-radius:6px;margin-bottom:.3rem}
.grid li{font-size:.85rem;word-break:break-all}.list li{margin:.3rem 0;word-break:break-all}
</style></head><body><main><a class="home" href="/">EDIT_EDIT_EDIT</a><h1>${esc(title)}</h1>${body}</main></body></html>`,
    { status, headers: { ...privateHeaders, 'content-type': 'text/html; charset=utf-8' } });
}

function esc(s) {
  return String(s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

// ---------- "Download all": a simple zip (files stored, not squeezed) ----------
// Photos and PDFs are already compressed, so storing them as-is is fine and fast.
// Files are added one at a time so memory stays low.
async function zipResponse(env, prefix, order) {
  const keys = await listAll(env, prefix);
  const enc = new TextEncoder();
  const central = [];
  let offset = 0;
  let i = 0;
  const { dosTime, dosDate } = dosNow();

  const stream = new ReadableStream({
    async pull(controller) {
      if (i < keys.length) {
        const key = keys[i++];
        const obj = await env.UPLOADS.get(key);
        if (!obj) return;
        const data = new Uint8Array(await obj.arrayBuffer());
        const name = enc.encode(key.slice(prefix.length));
        const crc = crc32(data);
        const local = new DataView(new ArrayBuffer(30));
        local.setUint32(0, 0x04034b50, true); local.setUint16(4, 20, true); local.setUint16(6, 0x0800, true);
        local.setUint16(8, 0, true); local.setUint16(10, dosTime, true); local.setUint16(12, dosDate, true);
        local.setUint32(14, crc, true); local.setUint32(18, data.length, true); local.setUint32(22, data.length, true);
        local.setUint16(26, name.length, true); local.setUint16(28, 0, true);
        controller.enqueue(new Uint8Array(local.buffer)); controller.enqueue(name); controller.enqueue(data);
        central.push({ name, crc, size: data.length, offset });
        offset += 30 + name.length + data.length;
        return;
      }
      // Central directory: the zip's table of contents
      let cdSize = 0;
      for (const f of central) {
        const h = new DataView(new ArrayBuffer(46));
        h.setUint32(0, 0x02014b50, true); h.setUint16(4, 20, true); h.setUint16(6, 20, true); h.setUint16(8, 0x0800, true);
        h.setUint16(10, 0, true); h.setUint16(12, dosTime, true); h.setUint16(14, dosDate, true);
        h.setUint32(16, f.crc, true); h.setUint32(20, f.size, true); h.setUint32(24, f.size, true);
        h.setUint16(28, f.name.length, true); h.setUint32(42, f.offset, true);
        controller.enqueue(new Uint8Array(h.buffer)); controller.enqueue(f.name);
        cdSize += 46 + f.name.length;
      }
      const end = new DataView(new ArrayBuffer(22));
      end.setUint32(0, 0x06054b50, true); end.setUint16(8, central.length, true); end.setUint16(10, central.length, true);
      end.setUint32(12, cdSize, true); end.setUint32(16, offset, true);
      controller.enqueue(new Uint8Array(end.buffer));
      controller.close();
    },
  });
  return new Response(stream, {
    headers: { ...privateHeaders, 'content-type': 'application/zip', 'content-disposition': `attachment; filename="EDIT-order-${order}.zip"` },
  });
}

function dosNow() {
  const d = new Date();
  return {
    dosTime: (d.getUTCHours() << 11) | (d.getUTCMinutes() << 5) | (d.getUTCSeconds() >> 1),
    dosDate: ((d.getUTCFullYear() - 1980) << 9) | ((d.getUTCMonth() + 1) << 5) | d.getUTCDate(),
  };
}

let CRC_TABLE;
function crc32(data) {
  if (!CRC_TABLE) {
    CRC_TABLE = new Uint32Array(256);
    for (let n = 0; n < 256; n++) { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; CRC_TABLE[n] = c >>> 0; }
  }
  let c = 0xffffffff;
  for (let i = 0; i < data.length; i++) c = CRC_TABLE[(c ^ data[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}
