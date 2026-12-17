// =========================================================
// Admin dashboard: /admin
// One password (the ADMIN_PASSWORD secret in Cloudflare). After logging in,
// a signed cookie keeps you in for 7 days. Changing the password logs
// everyone out.
// =========================================================
import { DEFAULTS, getSettings, slotsFor } from './calls.js';
import { saveSettings } from './booking/settings.js';
import { googleSource } from './booking/google.js';
import { json, esc } from './index.js';
import { availabilityInfo, addBlock, removeBlock } from './availability.js';
import { listClients, moveClient, previewDelivery, deliverClient, inviteClient, STAGES, LABELS } from './clients.js';

const COOKIE = 'edit_admin';
const DAYS = 7;

export async function handleAdmin(request, url, env) {
  if (!env.ADMIN_PASSWORD) {
    return page('Admin not switched on', `<p>Add a secret called <code>ADMIN_PASSWORD</code> to the Worker in Cloudflare (Settings → Variables and secrets), then reload.</p>`, 503);
  }
  const path = url.pathname.replace(/\/+$/, '') || '/admin';

  if (path === '/admin/login' && request.method === 'POST') return login(request, env);
  if (path === '/admin/logout') {
    return new Response(null, { status: 303, headers: { location: '/admin', 'set-cookie': `${COOKIE}=; Path=/admin; Max-Age=0; HttpOnly; Secure; SameSite=Strict` } });
  }

  const ok = await signedIn(request, env);
  if (path === '/admin' && request.method === 'GET') return ok ? dashboard() : loginPage();
  if (!ok) return json({ error: 'Please log in again.' }, 401);

  // Changes must come from our own page (stops other websites sending them).
  if (request.method !== 'GET') {
    const origin = request.headers.get('origin');
    if (origin && origin !== url.origin) return json({ error: 'Wrong origin.' }, 403);
  }

  if (path === '/admin/api/settings' && request.method === 'GET') {
    const g = googleSource(env.GOOGLE_SERVICE_ACCOUNT);
    return json({ settings: await getSettings(env), robotEmail: g ? g.robotEmail : null });
  }
  if (path === '/admin/api/settings' && request.method === 'PUT') {
    let body;
    try { body = await request.json(); } catch { return json({ error: 'Bad request.' }, 400); }
    // Time off is changed only from the Availability tab, so keep the saved list.
    const current = await getSettings(env);
    body.timeoff = current.timeoff;
    const r = await saveSettings(env.UPLOADS, DEFAULTS, body);
    if (r.errors) return json({ errors: r.errors }, 400);
    return json({ ok: true, settings: r.value });
  }
  if (path === '/admin/api/check' && request.method === 'GET') return check(env);

  // Clients board
  if (path === '/admin/api/clients' && request.method === 'GET') {
    if (!env.NOTION_TOKEN) return json({ error: 'Notion is not connected.' }, 503);
    try { return json({ clients: await listClients(env), stages: STAGES, labels: LABELS }); }
    catch (err) { console.error(err); return json({ error: 'Could not read Notion: ' + err.message }, 502); }
  }
  if (path === '/admin/api/clients/move' && request.method === 'POST') {
    let body; try { body = await request.json(); } catch { return json({ error: 'Bad request.' }, 400); }
    return moveClient(env, body).catch(err => json({ error: err.message }, 502));
  }
  if (path === '/admin/api/clients/preview' && request.method === 'POST') {
    let body; try { body = await request.json(); } catch { return json({ error: 'Bad request.' }, 400); }
    return previewDelivery(env, body, url.origin).catch(err => json({ error: err.message }, 502));
  }
  // Availability: time off (kept by the site, not in Google Calendar)
  if (path === '/admin/api/availability' && request.method === 'GET') {
    return availabilityInfo(env).catch(err => json({ error: err.message }, 502));
  }
  if (path === '/admin/api/availability/block' && (request.method === 'POST' || request.method === 'DELETE')) {
    let body; try { body = await request.json(); } catch { return json({ error: 'Bad request.' }, 400); }
    return (request.method === 'POST' ? addBlock(env, body) : removeBlock(env, body)).catch(err => json({ error: err.message }, 502));
  }
  if (path === '/admin/api/clients/invite' && request.method === 'POST') {
    let body; try { body = await request.json(); } catch { return json({ error: 'Bad request.' }, 400); }
    return inviteClient(env, body, url.origin).catch(err => json({ error: 'The email could not be sent: ' + err.message }, 502));
  }
  if (path === '/admin/api/clients/deliver' && request.method === 'POST') {
    return deliverClient(env, request, url).catch(err => json({ error: err.message }, 502));
  }
  return json({ error: 'Not found' }, 404);
}

// ---------- Logging in ----------
async function key(env) {
  const raw = await crypto.subtle.digest('SHA-256', new TextEncoder().encode('edit-admin:' + env.ADMIN_PASSWORD));
  return crypto.subtle.importKey('raw', raw, { name: 'HMAC', hash: 'SHA-256' }, false, ['sign', 'verify']);
}
const hex = buf => [...new Uint8Array(buf)].map(b => b.toString(16).padStart(2, '0')).join('');

async function signedIn(request, env) {
  const c = (request.headers.get('cookie') || '').split(/;\s*/).find(x => x.startsWith(COOKIE + '='));
  if (!c) return false;
  const [exp, sig] = c.slice(COOKIE.length + 1).split('.');
  if (!exp || !sig || Number(exp) < Date.now()) return false;
  const expected = hex(await crypto.subtle.sign('HMAC', await key(env), new TextEncoder().encode(exp)));
  return same(expected, sig);
}

async function login(request, env) {
  const form = await request.formData().catch(() => null);
  const given = String((form && form.get('password')) || '');
  const a = hex(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(given)));
  const b = hex(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(String(env.ADMIN_PASSWORD))));
  if (!same(a, b)) {
    await new Promise(r => setTimeout(r, 1200)); // slows down password guessing
    return loginPage('That password is not right.', 401);
  }
  const exp = String(Date.now() + DAYS * 864e5);
  const sig = hex(await crypto.subtle.sign('HMAC', await key(env), new TextEncoder().encode(exp)));
  return new Response(null, {
    status: 303,
    headers: { location: '/admin', 'set-cookie': `${COOKIE}=${exp}.${sig}; Path=/admin; Max-Age=${DAYS * 86400}; HttpOnly; Secure; SameSite=Strict` },
  });
}

function same(a, b) {
  if (a.length !== b.length) return false;
  let r = 0;
  for (let i = 0; i < a.length; i++) r |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return r === 0;
}

// ---------- Connection check ----------
// Reads each calendar and lists the next free times per package, so Hugo
// can see the settings working before an artist does.
async function check(env) {
  const s = await getSettings(env);
  const g = googleSource(env.GOOGLE_SERVICE_ACCOUNT);
  const out = { google: !!g, robotEmail: g ? g.robotEmail : null, hosts: {}, plans: {} };
  if (g) {
    for (const [id, h] of Object.entries(s.hosts)) {
      if (!h.calendarId) { out.hosts[id] = 'No calendar ID yet'; continue; }
      try {
        const now = new Date();
        const { errors } = await g.busy([h.calendarId], now, new Date(now.getTime() + 864e5));
        if (errors[h.calendarId]) { out.hosts[id] = `Can't read it (${errors[h.calendarId]}). Share the calendar with the service account.`; continue; }
        const p = await g.pauses(h.calendarId, now, new Date(now.getTime() + 120 * 864e5), s.pauseKeyword, h.timeZone);
        out.hosts[id] = 'Connected' + (p.length ? ` · "${s.pauseKeyword}" found: ${p.map(x => `${x.start} to ${x.end}`).join(', ')}` : '');
      } catch (err) { out.hosts[id] = 'Error: ' + err.message; }
    }
  }
  for (const plan of s.bookable) {
    try {
      const r = await slotsFor(env, plan);
      out.plans[plan] = r.ready ? { count: r.slots.length, next: r.slots.slice(0, 6) } : { error: r.reason };
    } catch (err) { out.plans[plan] = { error: err.message }; }
  }
  return json(out);
}

// ---------- Pages ----------
const head = title => `<!DOCTYPE html><html lang="en-GB"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1"><meta name="robots" content="noindex">
<title>${esc(title)} · EDIT admin</title>
<link href="https://fonts.googleapis.com/css2?family=Work+Sans:wght@400;500;600&display=swap" rel="stylesheet">
<link rel="stylesheet" href="/styles.css"><link rel="stylesheet" href="/admin-assets/admin.css"></head>`;

function loginPage(error = '', status = 200) {
  return new Response(`${head('Log in')}<body class="admin"><main class="admin-login">
<p class="mono admin-brand">EDIT_EDIT_EDIT</p><h1>Admin</h1>
<form method="post" action="/admin/login">
<label>Password<input type="password" name="password" autocomplete="current-password" required autofocus></label>
${error ? `<p class="admin-error">${esc(error)}</p>` : ''}
<button class="pill" type="submit">Log in</button></form></main></body></html>`, { status, headers: htmlHeaders() });
}

function dashboard() {
  return new Response(`${head('Dashboard')}<body class="admin">
<header class="admin-top"><span class="mono admin-brand">EDIT_EDIT_EDIT</span><span>Admin</span><a href="/admin/logout">Log out</a></header>
<main id="app" class="admin-main"><p>Loading…</p></main>
<script src="/admin-assets/admin.js" defer></script><script src="/admin-assets/clients.js" defer></script><script src="/admin-assets/availability.js" defer></script></body></html>`, { headers: htmlHeaders() });
}

function page(title, body, status) {
  return new Response(`${head(title)}<body class="admin"><main class="admin-login"><h1>${esc(title)}</h1>${body}</main></body></html>`, { status, headers: htmlHeaders() });
}

function htmlHeaders() {
  return { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store', 'x-frame-options': 'DENY', 'referrer-policy': 'same-origin' };
}
