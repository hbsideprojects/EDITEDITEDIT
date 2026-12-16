// =========================================================
// EDIT EDIT EDIT: the Worker (the small piece of server code)
// Cloudflare runs this only for addresses starting /api/.
// Every other address is a normal page from the public/ folder.
// =========================================================
import blackouts from '../config/blackouts.json';
import { createLink, handleFiles } from './files.js';

export default {
  async fetch(request, env) {
    const url = new URL(request.url);

    if (url.pathname === '/api/availability' && request.method === 'GET') {
      return json({ paused: pausedPlans(new Date()) });
    }

    if (url.pathname === '/api/order' && request.method === 'POST') {
      return handleOrder(request, env);
    }

    if (url.pathname === '/api/order/status' && request.method === 'GET') {
      return handleStatus(url, env);
    }

    if (url.pathname.startsWith('/files/') && request.method === 'GET') {
      return handleFiles(url, env);
    }

    if (url.pathname === '/api/health' && request.method === 'GET') {
      return handleHealth(env);
    }

    return json({ error: 'Not found' }, 404);
  },
};

// ---------- Which packages are paused today ----------
// Art fair blackouts: paused from N days before a fair starts until it ends,
// so no 10-day delivery lands during a fair. Returns { plan: 'YYYY-MM-DD' }
// where the date is the day bookings reopen.
export function pausedPlans(now) {
  const today = now.toISOString().slice(0, 10);
  const paused = {};
  for (const p of blackouts.periods) {
    const from = addDays(p.start, -blackouts.pause_orders_days_before);
    if (today >= from && today <= p.end) {
      const reopen = addDays(p.end, 1);
      for (const plan of blackouts.applies_to) {
        if (!paused[plan] || reopen > paused[plan]) paused[plan] = reopen;
      }
    }
  }
  // TODO (booking step): add holiday pauses from "EDIT pause" events in
  // Hugo's and Cameron's Google Calendars.
  return paused;
}

function addDays(iso, n) {
  const d = new Date(iso + 'T12:00:00Z');
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
}

// ---------- Settings ----------
// Prices in pence. Change here if the prices change.
const PACKAGES = {
  edit:   { label: 'Edit',   name: 'The Edit',   pence: 20000, blurb: 'Your artist statement, rewritten by a working art writer' },
  audit:  { label: 'Audit',  name: 'The Audit',  pence: 20000, blurb: 'A review of your website and online presence' },
  double: { label: 'Double', name: 'The Double', pence: 35000, blurb: 'The Edit and the Audit together, one call' },
};
// The Notion "Submissions" database (its data source id).
const NOTION_SUBMISSIONS = '42f35c1c-8500-81a8-b613-000b2cbfbe12';
// Pin the versions so Stripe or Notion updates can't break the site overnight.
const STRIPE_VERSION = '2026-11-18.endive';
const NOTION_VERSION = '2025-09-03';

// ---------- New order ----------
// 1. check the answers  2. save files to R2  3. add the Notion row
// 4. create the Stripe payment  5. send the payment form back to the page
async function handleOrder(request, env) {
  // Until the accounts are connected (Stripe, R2, Notion), say so politely.
  if (!env.STRIPE_SECRET_KEY || !env.UPLOADS || !env.NOTION_TOKEN || !env.STRIPE_PUBLISHABLE_KEY) {
    return json({ error: "Payments aren't switched on yet: this is the test version of the form, and your answers were not sent." }, 503);
  }

  let form;
  try { form = await request.formData(); } catch { return json({ error: 'Your answers could not be read.' }, 400); }
  const text = k => String(form.get(k) || '').trim();
  const all = k => form.getAll(k).map(v => String(v).trim()).filter(Boolean);

  const plan = text('plan');
  const pkg = PACKAGES[plan];
  if (!pkg) return json({ error: 'Please choose a package.' }, 400);
  if (pausedPlans(new Date())[plan]) return json({ error: 'That package is paused at the moment.' }, 409);
  const email = text('email');
  const name = text('name');
  if (!name || !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) return json({ error: 'Please check your name and email.' }, 400);
  if (!form.get('consent_terms') || !form.get('consent_materials')) return json({ error: 'Please tick the consent boxes.' }, 400);

  // 2. Files go into the private R2 bucket, in a folder per order.
  const orderKey = new Date().toISOString().slice(0, 10) + '-' + crypto.randomUUID().slice(0, 8);
  const saved = [];
  try {
    for (const field of ['cv', 'descriptions', 'images']) {
      for (const f of form.getAll(field)) {
        if (typeof f === 'string' || !f.size) continue;
        if (f.size > 10 * 1024 * 1024) return json({ error: `${f.name} is over 10 MB.` }, 400);
        const key = `orders/${orderKey}/${field}/${safeName(f.name)}`;
        await env.UPLOADS.put(key, f.stream(), { httpMetadata: { contentType: f.type || 'application/octet-stream' } });
        saved.push(key);
      }
    }
  } catch (err) {
    console.error('R2 upload failed', err);
    return json({ error: 'Your files could not be uploaded.' }, 502);
  }

  // A private link to this order's files, to forward to Cameron and writers.
  const origin = new URL(request.url).origin;
  let filesUrl = null;
  if (saved.length) {
    try { filesUrl = `${origin}/files/${await createLink(env, orderKey)}`; }
    catch (err) { console.error('Files link failed', err); }
  }

  // 3. The Notion row, marked "Awaiting payment".
  const website = text('website') || text('website_optional');
  const consents = [
    'Agreed to terms, asked to start straight away, accepts no cancellation once delivered',
    'Agreed the team can view CV and materials',
  ].join('\n') + `\n(${new Date().toISOString()})`;
  const props = {
    Name: { title: rt(name) },
    Email: { email },
    Package: { select: { name: pkg.label } },
    Amount: { number: pkg.pence / 100 },
    Status: { select: { name: 'Awaiting payment' } },
    'What they make': { rich_text: rt(text('what_you_make')) },
    'Social links': { rich_text: rt(text('social_links') || text('instagram')) },
    'Statement purpose': { rich_text: rt(text('statement_purpose')) },
    'Heard about us': { multi_select: all('heard').map(n => ({ name: n })) },
    Audience: { multi_select: all('audience').map(n => ({ name: n })) },
    Consents: { rich_text: rt(consents) },
    Files: { rich_text: rt(saved.length ? `Open with the "Order files" link. Stored in R2 bucket edit-uploads, folder orders/${orderKey}/\n` + saved.map(k => k.split('/').slice(2).join('/')).join('\n') : 'No files') },
  };
  if (website) props.Website = { url: website.slice(0, 2000) };
  if (filesUrl) props['Order files'] = { url: filesUrl };

  // Longer answers go in the page itself, one heading each.
  const body = [];
  const section = (heading, value) => {
    if (!value) return;
    body.push({ object: 'block', type: 'heading_3', heading_3: { rich_text: rt(heading) } });
    body.push({ object: 'block', type: 'paragraph', paragraph: { rich_text: rt(value) } });
  };
  section('Artist statement (as sent)', text('statement'));
  section('Exhibited', [1, 2, 3, 4, 5].map(i => text('exhibited_' + i)).filter(Boolean).join('\n'));
  section('Instagram', text('instagram'));
  section('Anything else', text('anything_else'));
  section('Order folder', `orders/${orderKey}/`);

  let pageId;
  try {
    const page = await notion(env, 'POST', '/v1/pages', {
      parent: { type: 'data_source_id', data_source_id: NOTION_SUBMISSIONS },
      properties: props,
      children: body,
    });
    pageId = page.id;
  } catch (err) {
    console.error('Notion save failed', err);
    return json({ error: 'Your order could not be saved.' }, 502);
  }

  // 4. The Stripe payment (embedded in our page).
  let session;
  try {
    session = await stripe(env, 'POST', '/v1/checkout/sessions', {
      mode: 'payment',
      ui_mode: 'embedded_page',
      return_url: `${origin}/thanks?session_id={CHECKOUT_SESSION_ID}`,
      customer_email: email,
      client_reference_id: orderKey,
      locale: 'en-GB',
      'line_items[0][quantity]': '1',
      'line_items[0][price_data][currency]': 'gbp',
      'line_items[0][price_data][unit_amount]': String(pkg.pence),
      'line_items[0][price_data][product_data][name]': pkg.name,
      'line_items[0][price_data][product_data][description]': pkg.blurb,
      'metadata[plan]': plan,
      'metadata[order]': orderKey,
      'metadata[notion_page]': pageId,
      'payment_intent_data[metadata][notion_page]': pageId,
      'payment_intent_data[description]': `${pkg.name} for ${name}`,
    });
  } catch (err) {
    console.error('Stripe session failed', err);
    return json({ error: 'The payment form could not be opened.' }, 502);
  }

  // Keep a short summary for the "new order" email sent once payment is confirmed.
  await env.UPLOADS.put(`meta/${orderKey}.json`, JSON.stringify({
    name, email, plan, pkg: pkg.name, amount: pkg.pence / 100,
    what: text('what_you_make'), website, social: text('social_links') || text('instagram'),
    purpose: text('statement_purpose'), audience: all('audience'), heard: all('heard'),
    anything: text('anything_else'), files: saved.length, filesUrl,
    notion: `https://www.notion.so/${pageId.replace(/-/g, '')}`,
  }), { httpMetadata: { contentType: 'application/json' } }).catch(err => console.error('Order summary save failed', err));

  // Note the Stripe session on the Notion row (not essential, so don't fail on it).
  await notion(env, 'PATCH', `/v1/pages/${pageId}`, {
    properties: { 'Stripe session': { rich_text: rt(session.id) } },
  }).catch(err => console.error('Notion session note failed', err));

  // 5. The page shows the card form with these.
  return json({ clientSecret: session.client_secret, publishableKey: env.STRIPE_PUBLISHABLE_KEY });
}

// ---------- After payment ----------
// The thank-you page asks this whether the payment went through.
// If it did, the Notion row is switched to "Paid".
async function handleStatus(url, env) {
  const id = url.searchParams.get('session_id') || '';
  if (!/^cs_(test|live)_[A-Za-z0-9]+$/.test(id)) return json({ error: 'Unknown payment.' }, 400);
  if (!env.STRIPE_SECRET_KEY) return json({ error: 'Payments are not switched on.' }, 503);
  let s;
  try { s = await stripe(env, 'GET', `/v1/checkout/sessions/${id}`); }
  catch (err) { console.error(err); return json({ error: 'Could not check the payment.' }, 502); }

  const paid = s.payment_status === 'paid';
  const pageId = s.metadata && s.metadata.notion_page;
  if (paid && pageId && env.NOTION_TOKEN) {
    await notion(env, 'PATCH', `/v1/pages/${pageId}`, {
      properties: { Status: { select: { name: 'Paid' } } },
    }).catch(err => console.error('Notion paid update failed', err));
  }
  if (paid && s.metadata && s.metadata.order) {
    await sendOrderAlert(env, s.metadata.order).catch(err => console.error('Order email failed', err));
  }
  return json({ paid, status: s.status, plan: s.metadata && s.metadata.plan, email: s.customer_details && s.customer_details.email });
}

// ---------- "New order" email to the team ----------
// Sent once per paid order, to the addresses in the ORDER_ALERT_TO secret
// (comma-separated, e.g. "hugo@…, cameron@…"). It's a secret, not in this file,
// so the addresses stay private and survive every deploy.
const FROM = 'EDIT EDIT EDIT <orders@editeditedit.com>';

async function sendOrderAlert(env, orderKey) {
  if (!env.RESEND_API_KEY || !env.ORDER_ALERT_TO || !env.UPLOADS) return;
  if (await env.UPLOADS.head(`meta/${orderKey}.sent`)) return; // already sent
  const metaObj = await env.UPLOADS.get(`meta/${orderKey}.json`);
  if (!metaObj) return;
  const o = await metaObj.json();
  const to = String(env.ORDER_ALERT_TO).split(',').map(x => x.trim()).filter(Boolean);

  const rows = [
    ['Package', `${o.pkg} · £${o.amount}`],
    ['Name', o.name],
    ['Email', o.email],
    ['What they make', o.what],
    ['Website', o.website],
    ['Social', o.social],
    ['Who to reach', (o.audience || []).join(', ')],
    ['Statement for / deadline', o.purpose],
    ['Heard about us', (o.heard || []).join(', ')],
    ['Anything else', o.anything],
  ].filter(([, v]) => v);
  const html = `<div style="font-family:Arial,sans-serif;font-size:15px;line-height:1.5;color:#111">
<p><b>New paid order: ${esc(o.pkg)} for ${esc(o.name)}</b></p>
<table cellpadding="4" style="border-collapse:collapse">${rows.map(([k, v]) => `<tr><td style="color:#666;vertical-align:top">${esc(k)}</td><td>${esc(v).replace(/\n/g, '<br>')}</td></tr>`).join('')}</table>
<p>${o.filesUrl ? `<a href="${o.filesUrl}">Open the order files</a> (${o.files} files, link works for 60 days, safe to forward to a writer)` : 'No files uploaded.'}</p>
<p><a href="${o.notion}">Open the order in Notion</a></p>
<p style="color:#666;font-size:13px">Reply to this email to write to the artist.</p></div>`;
  const textBody = `New paid order: ${o.pkg} for ${o.name}\n\n` + rows.map(([k, v]) => `${k}: ${v}`).join('\n') +
    `\n\nOrder files: ${o.filesUrl || 'none'}\nNotion: ${o.notion}\n`;

  await resend(env, 'POST', '/emails', {
    from: FROM, to, reply_to: o.email,
    subject: `[EDIT New order] ${o.pkg} · ${o.name}`,
    html, text: textBody,
  }, `order-${orderKey}`);
  await env.UPLOADS.put(`meta/${orderKey}.sent`, new Date().toISOString());
}

async function resend(env, method, path, body, idempotencyKey) {
  const res = await fetch('https://api.resend.com' + path, {
    method,
    headers: {
      authorization: 'Bearer ' + env.RESEND_API_KEY,
      'content-type': 'application/json',
      ...(idempotencyKey ? { 'idempotency-key': idempotencyKey } : {}),
    },
    body: body ? JSON.stringify(body) : undefined,
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(`Resend ${res.status}: ${data.message || data.name || 'error'}`);
  return data;
}

function esc(s) {
  return String(s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

// ---------- Health check ----------
// Visit /api/health to see which accounts are connected. Never shows the keys.
async function handleHealth(env) {
  const out = {
    stripe_secret_key: !!env.STRIPE_SECRET_KEY,
    stripe_publishable_key: !!env.STRIPE_PUBLISHABLE_KEY,
    notion_token: !!env.NOTION_TOKEN,
    uploads_bucket: !!env.UPLOADS,
    resend_api_key: !!env.RESEND_API_KEY,
    order_alert_to: env.ORDER_ALERT_TO ? String(env.ORDER_ALERT_TO).split(',').filter(x => x.trim()).length + ' address(es)' : false,
  };
  if (env.RESEND_API_KEY) {
    // A full-access key can list domains; a "sending only" key can't, which is fine.
    out.resend_domain = await resend(env, 'GET', '/domains').then(
      d => {
        const dom = (d.data || []).find(x => x.name === 'editeditedit.com');
        return dom ? `editeditedit.com: ${dom.status}` : 'editeditedit.com not added in Resend yet';
      },
      e => /restricted/i.test(e.message) ? 'key works (sending-only key, domain status not visible)' : String(e.message).slice(0, 120));
  }
  if (env.STRIPE_SECRET_KEY) {
    out.stripe_mode = env.STRIPE_SECRET_KEY.startsWith('sk_test_') || env.STRIPE_SECRET_KEY.startsWith('rk_test_') ? 'test (sandbox)' : 'LIVE';
    out.stripe_works = await stripe(env, 'GET', '/v1/balance').then(() => true, e => String(e.message).slice(0, 120));
  }
  if (env.NOTION_TOKEN) {
    out.notion_can_see_submissions = await notion(env, 'GET', `/v1/data_sources/${NOTION_SUBMISSIONS}`).then(() => true, e => String(e.message).slice(0, 120));
  }
  if (env.UPLOADS) {
    out.uploads_works = await env.UPLOADS.list({ limit: 1 }).then(() => true, e => String(e.message).slice(0, 120));
  }
  return json(out);
}

// ---------- Helpers ----------
async function stripe(env, method, path, params) {
  const res = await fetch('https://api.stripe.com' + path, {
    method,
    headers: {
      authorization: 'Bearer ' + env.STRIPE_SECRET_KEY,
      'stripe-version': STRIPE_VERSION,
      ...(params ? { 'content-type': 'application/x-www-form-urlencoded' } : {}),
    },
    body: params ? new URLSearchParams(params) : undefined,
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(`Stripe ${res.status}: ${data.error ? data.error.message : 'error'}`);
  return data;
}

async function notion(env, method, path, body) {
  const res = await fetch('https://api.notion.com' + path, {
    method,
    headers: {
      authorization: 'Bearer ' + env.NOTION_TOKEN,
      'notion-version': NOTION_VERSION,
      'content-type': 'application/json',
    },
    body: body ? JSON.stringify(body) : undefined,
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(`Notion ${res.status}: ${data.message || 'error'}`);
  return data;
}

// Notion text boxes take at most 2,000 characters per piece, so long
// answers are split into pieces (up to 100 pieces).
function rt(value) {
  const s = String(value || '');
  const out = [];
  for (let i = 0; i < s.length && out.length < 100; i += 2000) out.push({ type: 'text', text: { content: s.slice(i, i + 2000) } });
  return out;
}

function safeName(n) {
  const clean = String(n || 'file').normalize('NFKD').replace(/[^\w.\-]+/g, '-').replace(/-+/g, '-').slice(-100);
  return clean || 'file';
}

function json(data, status = 200) {
  return new Response(JSON.stringify(data), {
    status,
    headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' },
  });
}
