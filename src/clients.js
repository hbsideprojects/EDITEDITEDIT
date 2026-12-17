// =========================================================
// Clients board in the admin dashboard: every paid order with a progress
// bar, buttons to move it along, and the "Delivered" step that emails the
// finished statement / audit report to the artist.
// The Notion Submissions database stays the record: the dashboard reads
// and writes its Status column.
// =========================================================
import { notion, resend, esc, json } from './index.js';
import { createBookingToken, getSettings } from './calls.js';

const NOTION_SUBMISSIONS = '42f35c1c-8500-81a8-b613-000b2cbfbe12';

// The stages each package goes through (Notion Status names), in order.
export const STAGES = {
  edit:   ['Paid', 'Call booked', 'With writer', 'Second check', 'Delivered'],
  double: ['Paid', 'Call booked', 'With writer', 'Second check', 'Report call booked', 'Delivered'],
  // Audit (Hugo, 16 Dec): the report is presented on a call first, then sent.
  audit:  ['Paid', 'With writer', 'Second check', 'Report call booked', 'Delivered'],
};
// What the dashboard calls them (Notion keeps its own names).
export const LABELS = {
  edit:   { 'With writer': 'Writing' },
  double: { 'With writer': 'Writing + auditing', 'Report call booked': 'Report call' },
  audit:  { 'With writer': 'Auditing', 'Report call booked': 'Report call' },
};
const PLAN_OF = { Edit: 'edit', Audit: 'audit', Double: 'double' };
const MAX_FILES = 5, MAX_BYTES = 10 * 1024 * 1024;
const ALLOWED = /\.(pdf|docx?|txt|rtf|pages|odt)$/i;

// ---------- Reading the clients ----------
function readRow(p) {
  const pr = p.properties || {};
  const txt = x => (x && (x.rich_text || x.title) || []).map(t => t.plain_text).join('');
  const plan = PLAN_OF[pr.Package?.select?.name] || 'edit';
  const files = txt(pr.Files);
  const m = files.match(/orders\/([0-9]{4}-[0-9]{2}-[0-9]{2}-[0-9a-f]{8})\//);
  return {
    id: p.id, plan, name: txt(pr.Name), email: pr.Email?.email || '',
    status: pr.Status?.select?.name || '', ordered: p.created_time,
    call: pr['Call time']?.date?.start || null, deliverBy: pr['Deliver by']?.date?.start || null,
    deliveredOn: pr['Delivered on']?.date?.start || null,
    filesUrl: pr['Order files']?.url || null, notion: p.url, order: m ? m[1] : null,
  };
}

export async function listClients(env) {
  const statuses = ['Paid', 'Call booked', 'With writer', 'Second check', 'Report call booked', 'Delivered'];
  const res = await notion(env, 'POST', `/v1/data_sources/${NOTION_SUBMISSIONS}/query`, {
    filter: { or: statuses.map(s => ({ property: 'Status', select: { equals: s } })) },
    sorts: [{ timestamp: 'created_time', direction: 'descending' }],
    page_size: 100,
  });
  const rows = (res.results || []).map(readRow);
  // Audits: has the "book your report call" email gone out yet?
  if (env.UPLOADS) {
    await Promise.all(rows.filter(c => c.plan !== 'edit' && c.order).map(async c => {
      const o = await env.UPLOADS.get(`meta/${c.order}.callinvite`);
      c.invited = o ? (await o.text()).slice(0, 10) : null;
    }));
  }
  return rows;
}

// Orders without uploaded files (e.g. some Audits, before 17 Dec) have no
// order folder in the Files column; the page body still names it.
async function findOrderKey(env, c) {
  if (c.order) return c.order;
  try {
    const res = await notion(env, 'GET', `/v1/blocks/${c.id}/children?page_size=100`);
    const m = JSON.stringify(res.results || []).match(/orders\/([0-9]{4}-[0-9]{2}-[0-9]{2}-[0-9a-f]{8})\//);
    c.order = m ? m[1] : null;
  } catch (err) { console.error('Order key lookup failed', err); }
  return c.order;
}

async function getClient(env, pageId) {
  if (!/^[0-9a-f-]{32,36}$/i.test(pageId || '')) return null;
  const c = readRow(await notion(env, 'GET', `/v1/pages/${pageId}`));
  await findOrderKey(env, c);
  return c;
}

// ---------- Moving a client between stages (no email) ----------
export async function moveClient(env, body) {
  const c = await getClient(env, body.pageId);
  if (!c) return json({ error: 'Client not found.' }, 404);
  const stages = STAGES[c.plan];
  if (!stages.includes(body.to)) return json({ error: 'Unknown stage.' }, 400);
  if (body.to === 'Delivered') return json({ error: 'Use "Deliver" to send the work and mark it delivered.' }, 400);
  await notion(env, 'PATCH', `/v1/pages/${c.id}`, { properties: { Status: { select: { name: body.to } } } });
  return json({ ok: true, status: body.to });
}

// ---------- The "it's ready" email ----------
const READY = {
  edit:   { subject: 'Your new artist statement is ready', what: 'Your new artist statement is attached.' },
  audit:  { subject: 'Your website audit report', what: 'As promised on our call, your website audit report is attached.' },
  double: { subject: 'Your new statement and audit report', what: 'As promised on our call, your new artist statement and your website audit report are attached.' },
};

// The email is kept as plain text that Hugo/Cameron can edit in /admin:
// blank line = new paragraph, a paragraph wrapped in *stars* = bold,
// the line [Book your call] = the booking button.
export const BUTTON_LINE = '[Book your call]';

export async function readyEmail(env, c, origin, kind = 'delivered', edit = {}) {
  const s = await getSettings(env);
  const first = String(c.name || '').trim().split(/\s+/)[0] || 'there';
  let r = READY[c.plan];
  const invite = kind === 'invite'; // Audit/Double: "your report is ready, book a call to go through it"
  const dbl = c.plan === 'double';
  let paras = [r.what], after = [];
  let bookUrl = null;
  if (invite) {
    r = { subject: dbl ? 'Your new statement and audit report are ready' : 'Your website audit report is ready' };
    paras = [
      dbl ? "Hope all is well. We've finished your new artist statement and your website audit, and they're ready to share."
          : "Hope all is well. We've finished auditing your website, and your report is ready to share.",
      `We'd like to take you through ${dbl ? 'them' : 'it'} on a ${s.callMinutes}-minute video call. When you have a moment, could you book a time that suits you using the link below?`,
      BUTTON_LINE,
    ];
    after = [`Pick a time for a ${s.callMinutes}-minute video call with the team. We'll share ${dbl ? 'them' : 'the report'} on the call and send ${dbl ? 'them' : 'it'} to you straight after.`];
    bookUrl = await bookingLinkFor(env, c, origin);
  }
  let closing = ['Any questions, just reply to this email.', 'Best wishes,\nthe team at EDIT EDIT EDIT'];
  if (!invite) { // Hugo's wording, 17 Dec (Audit style for all three)
    paras = [{
      edit: 'Hope all is well. As promised, your new artist statement is attached.',
      audit: 'Lovely to talk to you earlier. As promised on our call, your website audit report is attached.',
      double: 'Lovely to talk to you earlier. As promised on our call, your new artist statement and your website audit report are attached.',
    }[c.plan]];
    closing = [c.plan === 'edit' ? 'Best wishes,\nthe team at EDIT EDIT EDIT' : 'Best wishes,\nHugo and the team at EDIT EDIT EDIT'];
  }
  const defaultBody = [`Hi ${first},`, `*${r.subject}.*`, ...paras, ...after, ...closing].join('\n\n');
  const body = String(edit.body || '').replace(/\r\n?/g, '\n').trim().slice(0, 6000) || defaultBody;
  const subject = String(edit.subject || '').replace(/\s+/g, ' ').trim().slice(0, 200) || r.subject;
  const btnText = `Book your ${s.callMinutes}-minute call`;
  const isBtn = p => /^\[\s*book[^\]]*\]$/i.test(p);

  const blocks = body.split(/\n\s*\n/).map(p => p.trim()).filter(Boolean);
  const htmlBlocks = blocks.map(p => {
    if (isBtn(p)) return bookUrl ? `<p style="margin:24px 0"><a href="${bookUrl}" style="background:#111;color:#fff;text-decoration:none;padding:12px 22px;border-radius:999px;font-weight:bold;display:inline-block">${esc(btnText)}</a></p>` : '';
    const bold = /^\*[^*][\s\S]*\*$/.test(p);
    const inner = esc(bold ? p.slice(1, -1) : p).replace(/\n/g, '<br>');
    return `<p>${bold ? `<b>${inner}</b>` : inner}</p>`;
  });
  const html = `<div style="font-family:Arial,sans-serif;font-size:15px;line-height:1.6;color:#111;max-width:560px">
${htmlBlocks.filter(Boolean).join('\n')}
<p><a href="https://editeditedit.com" style="color:#111">editeditedit.com</a></p></div>`;
  const text = blocks.map(p => isBtn(p) ? (bookUrl ? `${btnText}: ${bookUrl}` : '') : p.replace(/^\*([\s\S]*)\*$/, '$1'))
    .filter(Boolean).concat('editeditedit.com').join('\n\n') + '\n';
  const hasButton = blocks.some(isBtn);
  return { to: c.email, subject, html, text, bookUrl, body, defaultBody, hasButton };
}

async function bookingLinkFor(env, c, origin) {
  if (!c.order || !env.UPLOADS) return null;
  const metaObj = await env.UPLOADS.get(`meta/${c.order}.json`);
  const meta = metaObj ? await metaObj.json() : null;
  if (meta && meta.bookUrl) return meta.bookUrl;
  // Older orders: make a link now.
  const token = await createBookingToken(env, c.order);
  const bookUrl = `${origin}/book?t=${token}`;
  const merged = { ...(meta || { name: c.name, email: c.email, plan: c.plan, pkg: 'The ' + c.plan[0].toUpperCase() + c.plan.slice(1), notion: c.notion, filesUrl: c.filesUrl }), bookToken: token, bookUrl };
  await env.UPLOADS.put(`meta/${c.order}.json`, JSON.stringify(merged), { httpMetadata: { contentType: 'application/json' } });
  if (!(await env.UPLOADS.head(`meta/${c.order}.paid`))) await env.UPLOADS.put(`meta/${c.order}.paid`, 'from admin');
  return bookUrl;
}

// POST /admin/api/clients/preview {pageId, kind, subject?, body?} → the email
// as the artist will see it. Without body/subject it returns the standard
// wording, which the admin page puts in the editable box.
export async function previewDelivery(env, b, origin) {
  const c = await getClient(env, b.pageId);
  if (!c) return json({ error: 'Client not found.' }, 404);
  const kind = b.kind === 'invite' ? 'invite' : 'delivered';
  const e = await readyEmail(env, c, origin, kind, { subject: b.subject, body: b.body });
  return json({ to: e.to, subject: e.subject, html: e.html, body: e.body, hasButton: e.hasButton });
}

// POST /admin/api/clients/deliver (form: pageId, subject, body, files) → sends + marks Delivered
export async function deliverClient(env, request, url) {
  if (!env.RESEND_API_KEY) return json({ error: 'Email is not set up (RESEND_API_KEY).' }, 503);
  const form = await request.formData().catch(() => null);
  if (!form) return json({ error: 'Bad request.' }, 400);
  const c = await getClient(env, String(form.get('pageId') || ''));
  if (!c) return json({ error: 'Client not found.' }, 404);
  if (!c.email) return json({ error: 'This client has no email address in Notion.' }, 400);

  const files = form.getAll('files').filter(f => typeof f !== 'string' && f.size);
  if (!files.length) return json({ error: 'Attach the finished statement or report.' }, 400);
  if (files.length > MAX_FILES) return json({ error: `At most ${MAX_FILES} files.` }, 400);
  for (const f of files) {
    if (!ALLOWED.test(f.name)) return json({ error: `${f.name}: send PDF, Word, Pages or text files.` }, 400);
    if (f.size > MAX_BYTES) return json({ error: `${f.name} is over 10 MB.` }, 400);
  }

  const attachments = [];
  for (const f of files) {
    const bytes = new Uint8Array(await f.arrayBuffer());
    if (c.order && env.UPLOADS) {
      await env.UPLOADS.put(`orders/${c.order}/delivered/${safe(f.name)}`, bytes, { httpMetadata: { contentType: f.type || 'application/octet-stream' } });
    }
    attachments.push({ filename: f.name, content: b64(bytes) });
  }

  const e = await readyEmail(env, c, url.origin, 'delivered', { subject: form.get('subject'), body: form.get('body') });
  try {
    await resend(env, 'POST', '/emails', {
      from: 'EDIT EDIT EDIT <words@editeditedit.com>', to: [e.to], reply_to: 'words@editeditedit.com',
      bcc: env.ORDER_ALERT_TO ? String(env.ORDER_ALERT_TO).split(',').map(x => x.trim()).filter(Boolean) : undefined,
      subject: e.subject, html: e.html, text: e.text, attachments,
    }, `delivered-${c.id}-${Date.now()}`);
  } catch (err) {
    console.error('Delivery email failed', err);
    return json({ error: 'The email could not be sent: ' + err.message }, 502);
  }

  const today = new Date().toLocaleDateString('en-CA', { timeZone: 'Europe/London' });
  await notion(env, 'PATCH', `/v1/pages/${c.id}`, {
    properties: { Status: { select: { name: 'Delivered' } }, 'Delivered on': { date: { start: today } } },
  });
  if (c.order && env.UPLOADS) await env.UPLOADS.put(`meta/${c.order}.delivered`, new Date().toISOString());
  return json({ ok: true, status: 'Delivered', deliveredOn: today, sentTo: e.to });
}

function safe(n) {
  return String(n || 'file').normalize('NFKD').replace(/[^\w.\-]+/g, '-').replace(/-+/g, '-').slice(-100) || 'file';
}
function b64(bytes) {
  let s = '';
  for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(s);
}

// POST /admin/api/clients/invite {pageId, subject, body} → Audit: emails the
// "report ready, book your call" link (no attachment; status changes to
// "Report call booked" when the artist books).
export async function inviteClient(env, body, origin) {
  if (!env.RESEND_API_KEY) return json({ error: 'Email is not set up (RESEND_API_KEY).' }, 503);
  const c = await getClient(env, body.pageId);
  if (!c) return json({ error: 'Client not found.' }, 404);
  if (c.plan === 'edit') return json({ error: 'The Edit has no report call.' }, 400);
  if (!c.order) return json({ error: 'This order has no booking record (made before the booking page existed).' }, 400);
  const e = await readyEmail(env, c, origin, 'invite', { subject: body.subject, body: body.body });
  if (!e.bookUrl) return json({ error: 'Could not make a booking link.' }, 500);
  if (!e.hasButton) return json({ error: `Keep the line ${BUTTON_LINE} in the email: it becomes the booking button.` }, 400);
  await resend(env, 'POST', '/emails', {
    from: 'EDIT EDIT EDIT <words@editeditedit.com>', to: [e.to], reply_to: 'words@editeditedit.com',
    bcc: env.ORDER_ALERT_TO ? String(env.ORDER_ALERT_TO).split(',').map(x => x.trim()).filter(Boolean) : undefined,
    subject: e.subject, html: e.html, text: e.text,
  }, `invite-${c.id}-${Date.now()}`);
  const today = new Date().toLocaleDateString('en-CA', { timeZone: 'Europe/London' });
  await env.UPLOADS.put(`meta/${c.order}.callinvite`, today);
  return json({ ok: true, invited: today, sentTo: e.to });
}
