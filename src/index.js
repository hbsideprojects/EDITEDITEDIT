// =========================================================
// EDIT EDIT EDIT: the Worker (the small piece of server code)
// Cloudflare runs this only for addresses starting /api/.
// Every other address is a normal page from the public/ folder.
// =========================================================
import { createLink, handleFiles } from './files.js';
import { pausedPlansNow, createBookingToken, handleBookingInfo, handleBook, getSettings } from './calls.js';
import { handleAdmin } from './admin.js';
import { handleBlog, handleSitemap } from './blog.js';

export default {
  // Runs once a day (see "triggers" in wrangler.jsonc): tidies unpaid orders.
  async scheduled(event, env, ctx) {
    ctx.waitUntil(cleanUpUnpaid(env));
  },

  async fetch(request, env, ctx) {
    const url = new URL(request.url);

    // Blog: articles come from the Notion "Blog" database (see src/blog.js)
    if (url.pathname === '/blog' || url.pathname.startsWith('/blog/')) {
      return handleBlog(request, env, ctx);
    }
    if (url.pathname === '/sitemap.xml') return handleSitemap(env, ctx);

    if (url.pathname === '/api/availability' && request.method === 'GET') {
      return json({ paused: await pausedPlansNow(env).catch(err => { console.error(err); return {}; }), turnstileSiteKey: turnstileOn(env) ? env.TURNSTILE_SITE_KEY : null });
    }

    if (url.pathname === '/api/order' && request.method === 'POST') {
      return handleOrder(request, env);
    }

    if (url.pathname === '/api/stripe-webhook' && request.method === 'POST') {
      return handleWebhook(request, env);
    }

    if (url.pathname === '/api/order/status' && request.method === 'GET') {
      return handleStatus(url, env);
    }

    if (url.pathname.startsWith('/files/') && request.method === 'GET') {
      return handleFiles(url, env);
    }

    // Step 5: booking the call (page: /book?t=<secret code>)
    if (url.pathname === '/api/booking' && request.method === 'GET') {
      return handleBookingInfo(url, env);
    }
    if (url.pathname === '/api/booking' && request.method === 'POST') {
      return handleBook(request, env);
    }

    // Password-protected admin dashboard (call times, blackouts)
    if (url.pathname === '/admin' || url.pathname.startsWith('/admin/')) {
      return handleAdmin(request, url, env);
    }

    if (url.pathname === '/api/health' && request.method === 'GET') {
      return handleHealth(env);
    }

    return json({ error: 'Not found' }, 404);
  },
};

// ---------- Which packages are paused today ----------
// Lives in calls.js now (art fair blackouts + "EDIT pause" calendar events).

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

  // Spam check (Cloudflare Turnstile), once both keys are set up.
  if (turnstileOn(env)) {
    const check = await verifyTurnstile(env, text('cf-turnstile-response'), request.headers.get('cf-connecting-ip'));
    if (!check.success) {
      console.error('Turnstile failed', JSON.stringify(check));
      const codes = (check['error-codes'] || []).join(', ') || 'no token';
      return json({ error: `The "are you human" check failed (${codes}). Please reload the page and try again.` }, 400);
    }
  }

  const all = k => form.getAll(k).map(v => String(v).trim()).filter(Boolean);

  const plan = text('plan');
  const pkg = PACKAGES[plan];
  if (!pkg) return json({ error: 'Please choose a package.' }, 400);
  if ((await pausedPlansNow(env).catch(() => ({})))[plan]) return json({ error: 'That package is paused at the moment.' }, 409);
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

  // A private link for booking the call after payment (step 5).
  let bookToken = null;
  try { bookToken = await createBookingToken(env, orderKey); }
  catch (err) { console.error('Booking link failed', err); }
  const bookUrl = bookToken ? `${origin}/book?t=${bookToken}` : null;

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
    Files: { rich_text: rt(saved.length ? `Open with the "Order files" link. Stored in R2 bucket edit-uploads, folder orders/${orderKey}/\n` + saved.map(k => k.split('/').slice(2).join('/')).join('\n') : `No files. Order folder orders/${orderKey}/`) },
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
    anything: text('anything_else'), files: saved.length, filesUrl, bookToken, bookUrl,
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
  if (paid) await markPaid(env, s);
  // Packages with a call before the work get sent straight to the booking page.
  let bookUrl = null;
  if (paid && s.metadata && s.metadata.order && env.UPLOADS) {
    const settings = await getSettings(env);
    const meta = await env.UPLOADS.get(`meta/${s.metadata.order}.json`).then(o => o && o.json()).catch(() => null);
    if (meta && meta.bookToken && settings.bookable.includes(meta.plan)) bookUrl = `/book?t=${meta.bookToken}&paid=1`;
  }
  return json({ paid, status: s.status, plan: s.metadata && s.metadata.plan, email: s.customer_details && s.customer_details.email, bookUrl });
}

// Everything that happens once an order is paid. Safe to run more than once:
// the thank-you page and Stripe's webhook can both call it.
async function markPaid(env, s) {
  const pageId = s.metadata && s.metadata.notion_page;
  const order = s.metadata && s.metadata.order;
  if (pageId && env.NOTION_TOKEN) {
    await notion(env, 'PATCH', `/v1/pages/${pageId}`, {
      properties: { Status: { select: { name: 'Paid' } } },
    }).catch(err => console.error('Notion paid update failed', err));
  }
  if (order && env.UPLOADS) {
    // Marks the order as paid for the booking page.
    if (!(await env.UPLOADS.head(`meta/${order}.paid`))) {
      await env.UPLOADS.put(`meta/${order}.paid`, new Date().toISOString());
      // The Audit is due 10 days from the order (decided 16 Dec): write it into Notion now.
      if (s.metadata.plan === 'audit' && pageId && env.NOTION_TOKEN) {
        const due = new Date(Date.now() + 10 * 864e5).toLocaleDateString('en-CA', { timeZone: 'Europe/London' });
        await notion(env, 'PATCH', `/v1/pages/${pageId}`, { properties: { 'Deliver by': { date: { start: due } } } })
          .catch(err => console.error('Notion deliver-by failed', err));
      }
    }
  }
  if (order) {
    await sendOrderAlert(env, order).catch(err => console.error('Order email failed', err));
    await sendArtistConfirmation(env, order).catch(err => console.error('Artist email failed', err));
  }
}

// ---------- Stripe webhook ----------
// Stripe calls /api/stripe-webhook when a payment completes, so the order is
// marked Paid and emails go out even if the buyer closes the tab early.
// The signature check proves the message really came from Stripe.
async function handleWebhook(request, env) {
  if (!env.STRIPE_WEBHOOK_SECRET) return json({ error: 'Webhook not set up' }, 503);
  const payload = await request.text();
  const sig = request.headers.get('stripe-signature') || '';
  if (!(await validStripeSignature(payload, sig, env.STRIPE_WEBHOOK_SECRET))) {
    return json({ error: 'Bad signature' }, 400);
  }
  const event = JSON.parse(payload);
  const s = event.data && event.data.object;
  if (s && s.object === 'checkout.session' &&
      ['checkout.session.completed', 'checkout.session.async_payment_succeeded'].includes(event.type) &&
      s.payment_status === 'paid') {
    await markPaid(env, s);
  }
  return json({ received: true });
}

async function validStripeSignature(payload, header, secret) {
  const parts = Object.fromEntries(header.split(',').map(p => p.split('=')).filter(p => p.length === 2 && p[0] === 't'));
  const t = parts.t;
  const v1s = header.split(',').filter(p => p.startsWith('v1=')).map(p => p.slice(3));
  if (!t || !v1s.length) return false;
  if (Math.abs(Date.now() / 1000 - Number(t)) > 300) return false; // older than 5 minutes
  const key = await crypto.subtle.importKey('raw', new TextEncoder().encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  const mac = new Uint8Array(await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(`${t}.${payload}`)));
  const hex = [...mac].map(b => b.toString(16).padStart(2, '0')).join('');
  return v1s.some(v => timingSafeEqual(v, hex));
}

function timingSafeEqual(a, b) {
  if (a.length !== b.length) return false;
  let r = 0;
  for (let i = 0; i < a.length; i++) r |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return r === 0;
}

// ---------- "Got it" email to the artist ----------
const WHAT_NEXT = {
  edit: 'Your writer will read everything you sent. Next, we\'ll book a 30-minute video call with you, then your new statement arrives within 10 days.',
  audit: 'We\'ll go through your website and online presence. Your audit report arrives within 10 days, and then we\'ll go through it with you on a 30-minute video call.',
  double: 'Your writer will read everything you sent, and we\'ll go through your website and online presence. Next, we\'ll book one 30-minute video call with you, then your new statement and audit report arrive within 10 days.',
};

async function sendArtistConfirmation(env, orderKey) {
  if (!env.RESEND_API_KEY || !env.UPLOADS) return;
  if (await env.UPLOADS.head(`meta/${orderKey}.artist-sent`)) return;
  const metaObj = await env.UPLOADS.get(`meta/${orderKey}.json`);
  if (!metaObj) return;
  const o = await metaObj.json();
  const first = String(o.name || '').split(' ')[0] || 'there';
  const next = WHAT_NEXT[o.plan] || WHAT_NEXT.edit;
  // The button opens the booking page (older orders without a link: an email to words@).
  const bookUrl = o.bookUrl || 'mailto:words@editeditedit.com?subject=' + encodeURIComponent(`Book my 30-minute call (${o.pkg}, ${o.name})`);
  const html = `<div style="font-family:Arial,sans-serif;font-size:15px;line-height:1.6;color:#111;max-width:560px">
<p>Hi ${esc(first)},</p>
<p><b>Got it. Over to us now.</b></p>
<p>Thank you for ordering ${esc(o.pkg)} (£${o.amount}). Your payment went through and we have your answers and files.</p>
<p>${esc(next)}</p>
${o.plan === 'audit' ? '' : `<p style="margin:28px 0"><a href="${bookUrl}" style="background:#111;color:#fff;text-decoration:none;padding:12px 22px;border-radius:999px;font-weight:bold;display:inline-block">Schedule your 30-minute call</a></p>`}
<p>Any questions, just reply to this email.</p>
<p>Best wishes,<br>the team at EDIT EDIT EDIT<br><a href="https://editeditedit.com" style="color:#111">editeditedit.com</a></p></div>`;
  const textBody = `Hi ${first},\n\nGot it. Over to us now.\n\nThank you for ordering ${o.pkg} (£${o.amount}). Your payment went through and we have your answers and files.\n\n${next}${o.plan === 'audit' ? '' : '\n\nSchedule your 30-minute call: ' + (o.bookUrl || 'email words@editeditedit.com')}\n\nAny questions, just reply to this email.\n\nBest wishes,\nthe team at EDIT EDIT EDIT\nediteditedit.com\n`;
  await resend(env, 'POST', '/emails', {
    from: 'EDIT EDIT EDIT <words@editeditedit.com>', to: [o.email], reply_to: 'words@editeditedit.com',
    subject: 'Got it. Over to us now.', html, text: textBody,
  }, `artist-${orderKey}`);
  await env.UPLOADS.put(`meta/${orderKey}.artist-sent`, new Date().toISOString());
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

  // Decided 16 Dec (Hugo): the Edit and the Double count 10 days from the
  // (first) call, which isn't booked yet. The Audit has no call before the work
  // (its call presents the report), so its 10 days count from the order.
  const fromOrder = o.plan === 'audit';
  const dueText = fromOrder
    ? new Date(Date.now() + 10 * 864e5).toLocaleDateString('en-GB', { weekday: 'long', day: 'numeric', month: 'long', timeZone: 'Europe/London' })
    : null;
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
<p style="background:#fbe98a;padding:8px 12px;display:inline-block;border-radius:6px">${dueText ? `<b>Deliver report by ${esc(dueText)}</b> (10 days from the order)` : '<b>Deliver within 10 days of the call</b> (call not booked yet)'}</p>
<table cellpadding="4" style="border-collapse:collapse">${rows.map(([k, v]) => `<tr><td style="color:#666;vertical-align:top">${esc(k)}</td><td>${esc(v).replace(/\n/g, '<br>')}</td></tr>`).join('')}</table>
<p>${o.filesUrl ? `<a href="${o.filesUrl}">Open the order files</a> (${o.files} file${o.files === 1 ? '' : 's'}, link works for 60 days, safe to forward to a writer)` : 'No files uploaded.'}</p>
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

export async function resend(env, method, path, body, idempotencyKey) {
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

export function esc(s) {
  return String(s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

// ---------- Daily clean-up of unpaid orders ----------
// Decided 5 Dec: unpaid forms are kept as "Not paid" for a follow-up nudge,
// then deleted after 7 days. Here:
//  - "Awaiting payment" for over 24 hours -> "Not paid"
//  - "Not paid" for over 7 days -> files deleted from R2, Notion row moved to
//    Notion's trash (restorable there for 30 days)
// Paid orders are never touched.
const NOT_PAID_AFTER_HOURS = 24;
const DELETE_AFTER_DAYS = 7;

export async function cleanUpUnpaid(env, now = new Date()) {
  if (!env.NOTION_TOKEN || !env.UPLOADS) return { skipped: true };
  const done = { markedNotPaid: 0, deleted: 0 };
  const before = h => new Date(now.getTime() - h * 3600e3).toISOString();

  for (const row of await queryRows(env, 'Awaiting payment', before(NOT_PAID_AFTER_HOURS))) {
    await notion(env, 'PATCH', `/v1/pages/${row.id}`, { properties: { Status: { select: { name: 'Not paid' } } } })
      .then(() => done.markedNotPaid++, err => console.error('Mark not paid failed', err));
  }

  for (const row of await queryRows(env, 'Not paid', before(DELETE_AFTER_DAYS * 24))) {
    try {
      const filesText = (row.properties.Files?.rich_text || []).map(t => t.plain_text).join('');
      const m = filesText.match(/orders\/([0-9]{4}-[0-9]{2}-[0-9]{2}-[0-9a-f]{8})\//);
      if (m) {
        const key = m[1];
        const listed = await env.UPLOADS.list({ prefix: `orders/${key}/` });
        const toDelete = listed.objects.map(o => o.key);
        const meta = await env.UPLOADS.get(`meta/${key}.json`).then(x => x && x.json()).catch(() => null);
        if (meta && meta.bookToken) toDelete.push(`book/${meta.bookToken}.json`);
        toDelete.push(`meta/${key}.json`, `meta/${key}.sent`, `meta/${key}.artist-sent`, `meta/${key}.paid`, `meta/${key}.booking.json`, `meta/${key}.booking-report.json`, `meta/${key}.callinvite`, `meta/${key}.delivered`);
        const link = row.properties['Order files']?.url || '';
        const code = link.split('/files/')[1];
        if (code && /^[0-9a-f]{48}$/.test(code)) toDelete.push(`links/${code}.json`);
        await env.UPLOADS.delete(toDelete);
      }
      await notion(env, 'PATCH', `/v1/pages/${row.id}`, { in_trash: true });
      done.deleted++;
    } catch (err) {
      console.error('Delete unpaid order failed', row.id, err);
    }
  }
  console.log('Unpaid clean-up', JSON.stringify(done));
  return done;
}

async function queryRows(env, status, createdBefore) {
  const res = await notion(env, 'POST', `/v1/data_sources/${NOTION_SUBMISSIONS}/query`, {
    filter: { and: [
      { property: 'Status', select: { equals: status } },
      { timestamp: 'created_time', created_time: { before: createdBefore } },
    ] },
    page_size: 100,
  }).catch(err => { console.error('Notion query failed', err); return { results: [] }; });
  return res.results || [];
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
    stripe_webhook_secret: !!env.STRIPE_WEBHOOK_SECRET,
    turnstile: turnstileOn(env) ? 'on' : (env.TURNSTILE_SECRET ? 'secret set, site key missing' : env.TURNSTILE_SITE_KEY ? 'site key set, secret missing' : false),
    google_calendar: env.GOOGLE_SERVICE_ACCOUNT ? 'key set (check calendars in /admin)' : false,
    admin_password: !!env.ADMIN_PASSWORD,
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
  if (turnstileOn(env)) {
    // A dummy token: Cloudflare answers "invalid-input-response" if the secret is right,
    // "invalid-input-secret" if the secret is wrong.
    const t = await verifyTurnstile(env, 'health-check');
    const codes = t['error-codes'] || [];
    out.turnstile_secret = codes.includes('invalid-input-secret') ? 'WRONG secret' : codes.includes('invalid-input-response') ? 'secret ok' : codes.join(', ') || 'unknown';
  }
  if (env.UPLOADS) {
    out.uploads_works = await env.UPLOADS.list({ limit: 1 }).then(() => true, e => String(e.message).slice(0, 120));
  }
  return json(out);
}

// ---------- Helpers ----------
// Turnstile is only switched on when both its keys exist, so adding one
// without the other never blocks real orders.
async function verifyTurnstile(env, token, ip) {
  const body = new URLSearchParams({ secret: String(env.TURNSTILE_SECRET).trim(), response: token || '' });
  if (ip) body.set('remoteip', ip);
  return fetch('https://challenges.cloudflare.com/turnstile/v0/siteverify', { method: 'POST', body })
    .then(r => r.json())
    .catch(err => ({ success: false, 'error-codes': ['network: ' + err.message] }));
}

function turnstileOn(env) {
  return !!(env.TURNSTILE_SECRET && env.TURNSTILE_SITE_KEY);
}

export async function stripe(env, method, path, params) {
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

export async function notion(env, method, path, body) {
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
export function rt(value) {
  const s = String(value || '');
  const out = [];
  for (let i = 0; i < s.length && out.length < 100; i += 2000) out.push({ type: 'text', text: { content: s.slice(i, i + 2000) } });
  return out;
}

function safeName(n) {
  const clean = String(n || 'file').normalize('NFKD').replace(/[^\w.\-]+/g, '-').replace(/-+/g, '-').slice(-100);
  return clean || 'file';
}

export function json(data, status = 200) {
  return new Response(JSON.stringify(data), {
    status,
    headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' },
  });
}
