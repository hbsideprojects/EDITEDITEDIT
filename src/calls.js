// =========================================================
// EDIT EDIT EDIT: call booking (step 5, after payment)
// The general-purpose pieces live in src/booking/ (slot engine, Google
// Calendar, .ics, settings) so they can be reused for another business.
// This file is the EDIT-specific part: which package talks to whom,
// Notion, and the emails.
// =========================================================
import blackoutDefaults from '../config/blackouts.json';
import { freeSlots, pausedPlans as pausedFrom } from './booking/slots.js';
import { googleSource } from './booking/google.js';
import { buildIcs, googleAddLink } from './booking/ics.js';
import { loadSettings } from './booking/settings.js';
import { wallClock, addDays, validTimeZone as validTz } from './booking/time.js';
import { notion, resend, esc, json } from './index.js';

// Starting values. Hugo changes them in the admin dashboard (/admin);
// what he saves there wins over these.
export const DEFAULTS = {
  callMinutes: 30,
  noticeHours: 48,
  daysAhead: 60,       // how far ahead people can book
  gapMinutes: 15,      // breathing room around other events in the calendar
  stepMinutes: 30,     // a call can start every 30 minutes
  deliverDays: 10,     // the work is due this many days after the call
  pauseKeyword: 'EDIT pause',
  pauseDaysBefore: blackoutDefaults.pause_orders_days_before, // stop new orders this many days before time off
  hosts: {
    cameron: {
      name: 'Cameron', calendarId: '', timeZone: 'America/New_York', videoLink: '', blackouts: false, blocks: [],
      hours: { mon: '10:00-17:00', tue: '10:00-17:00', wed: '10:00-17:00', thu: '10:00-17:00', fri: '10:00-17:00', sat: '', sun: '' },
    },
    hugo: {
      name: 'Hugo', calendarId: '', timeZone: 'Europe/London', videoLink: '', blackouts: true, blocks: [],
      hours: { mon: '09:00-17:00', tue: '09:00-17:00', wed: '09:00-17:00', thu: '09:00-17:00', fri: '09:00-17:00', sat: '', sun: '' },
    },
  },
  // Who is on each package's call. The Audit's call presents the report
  // afterwards, so it isn't booked from the website (no booking step).
  plans: { edit: ['cameron'], audit: ['hugo'], double: ['hugo', 'cameron'] },
  bookable: ['edit', 'double'],
  // Old format (before Dec 2026): art fair blackouts + per-person blocks.
  // Only read once, to build the "timeoff" list below; then ignored.
  blackouts: {
    applies_to: blackoutDefaults.applies_to,
    pause_orders_days_before: blackoutDefaults.pause_orders_days_before,
    periods: blackoutDefaults.periods,
  },
};

export const getSettings = async env => withTimeoff(await loadSettings(env.UPLOADS, DEFAULTS));

// ---------- Time off ----------
// One list for everything: art fairs, other projects, holidays, school runs.
// Each entry: { id, who: ['hugo','cameron'], start, end, allDay, from, to,
//   tz, repeat: 'none'|'weekly', until, note, pauseOrders }
// It hides call times for the people in `who`; with pauseOrders it also
// stops new orders for their packages from pauseDaysBefore days before.
// Older saved settings (blackouts + per-person blocks) are converted here.
function withTimeoff(s) {
  if (Array.isArray(s.timeoff)) return s;
  const out = structuredClone(s);
  const b = s.blackouts || {};
  if (Number.isInteger(b.pause_orders_days_before)) out.pauseDaysBefore = b.pause_orders_days_before;
  const fairWho = Object.keys(s.hosts).filter(id => s.hosts[id].blackouts);
  out.timeoff = [
    ...(b.periods || []).map((p, i) => ({
      id: 'fair' + i, who: fairWho.length ? fairWho : Object.keys(s.hosts), start: p.start, end: p.end,
      allDay: true, from: '', to: '', tz: '', repeat: 'none', until: '', note: p.name || '', pauseOrders: true,
    })),
    ...Object.entries(s.hosts).flatMap(([id, h]) => (h.blocks || []).map(x => ({
      ...x, id: id + '-' + x.id, who: [id], tz: x.allDay ? '' : h.timeZone, pauseOrders: false,
    }))),
  ].sort((x, y) => x.start.localeCompare(y.start));
  return out;
}

// A host as the slot engine wants it: with their own time-off entries.
export function hostView(s, id) {
  return { id, ...s.hosts[id], blackouts: false, blocks: (s.timeoff || []).filter(t => t.who.includes(id)) };
}

const PKG = { edit: 'The Edit', audit: 'The Audit', double: 'The Double' };
const WHO = {
  edit: 'your writer',
  double: 'your writer and your website auditor',
};

// ---------- Which packages are paused today ----------
// Time off ticked "pause new orders" (from settings) plus "EDIT pause" events in the
// hosts' Google Calendars. Cached for 10 minutes so the order page stays fast.
let pauseMemo = null;
export async function pausedPlansNow(env, now = new Date()) {
  const s = await getSettings(env);
  const today = now.toISOString().slice(0, 10);
  let pauses = {};
  const g = googleSource(env.GOOGLE_SERVICE_ACCOUNT);
  if (g) {
    if (pauseMemo && Date.now() - pauseMemo.at < 600e3) pauses = pauseMemo.value;
    else {
      pauses = await hostPauses(g, s, now, addDays(today, s.pauseDaysBefore + 1)).catch(err => {
        console.error('Pause check failed', err); return {};
      });
      pauseMemo = { at: Date.now(), value: pauses };
    }
  }
  const hostPlans = {};
  for (const [plan, ids] of Object.entries(s.plans)) for (const id of ids) (hostPlans[id] ||= []).push(plan);
  // Time-off entries ticked "pause new orders" (one-off ones only).
  const all = {};
  for (const [id, list] of Object.entries(pauses)) all[id] = [...list];
  for (const t of s.timeoff) {
    if (!t.pauseOrders || t.repeat === 'weekly') continue;
    for (const id of t.who) (all[id] ||= []).push({ start: t.start, end: t.end || t.start });
  }
  return pausedFrom({ today, blackouts: { pause_orders_days_before: s.pauseDaysBefore, periods: [] }, pauses: all, hostPlans });
}

async function hostPauses(g, s, from, untilDate) {
  const out = {};
  for (const [id, h] of Object.entries(s.hosts)) {
    if (!h.calendarId) continue;
    // Look a little back too, so a pause that started earlier still counts.
    out[id] = await g.pauses(h.calendarId, new Date(from.getTime() - 60 * 864e5), new Date(untilDate + 'T23:59:59Z'), s.pauseKeyword, h.timeZone);
  }
  return out;
}

// ---------- Free slots for a package ----------
export async function slotsFor(env, plan, now = new Date()) {
  const s = await getSettings(env);
  const g = googleSource(env.GOOGLE_SERVICE_ACCOUNT);
  const hosts = (s.plans[plan] || []).map(id => hostView(s, id));
  if (!g) return { ready: false, reason: 'Google Calendar is not connected yet (GOOGLE_SERVICE_ACCOUNT secret missing).' };
  const missing = hosts.filter(h => !h.calendarId).map(h => h.name);
  if (missing.length) return { ready: false, reason: `No calendar set for ${missing.join(' and ')} (admin dashboard).` };

  const to = new Date(now.getTime() + s.daysAhead * 864e5);
  const { busy: byCal, errors } = await g.busy(hosts.map(h => h.calendarId), now, to);
  if (Object.keys(errors).length) {
    return { ready: false, reason: 'Google could not read: ' + Object.entries(errors).map(([c, e]) => `${c} (${e})`).join('; ') + '. Is the calendar shared with the service account?' };
  }
  const busy = {}, pauses = {};
  for (const h of hosts) {
    busy[h.id] = byCal[h.calendarId] || [];
    pauses[h.id] = await g.pauses(h.calendarId, new Date(now.getTime() - 60 * 864e5), to, s.pauseKeyword, h.timeZone);
  }
  const slots = freeSlots({ settings: { ...s, blackouts: null }, hosts, busy, pauses, now });
  return { ready: true, slots, settings: s, hosts, google: g };
}

// ---------- Booking links ----------
// Each paid order gets a secret booking link: /book?t=<code>
export async function createBookingToken(env, orderKey) {
  const bytes = crypto.getRandomValues(new Uint8Array(24));
  const code = [...bytes].map(b => b.toString(16).padStart(2, '0')).join('');
  await env.UPLOADS.put(`book/${code}.json`, JSON.stringify({ order: orderKey }), { httpMetadata: { contentType: 'application/json' } });
  return code;
}

async function orderFromToken(env, t) {
  if (!/^[0-9a-f]{48}$/.test(t || '') || !env.UPLOADS) return null;
  const link = await env.UPLOADS.get(`book/${t}.json`);
  if (!link) return null;
  const { order } = await link.json();
  const meta = await env.UPLOADS.get(`meta/${order}.json`);
  if (!meta) return null;
  const o = await meta.json();
  const paid = !!(await env.UPLOADS.head(`meta/${order}.paid`) || await env.UPLOADS.head(`meta/${order}.sent`));
  // Audit and Double (Hugo, 16 Dec): once the work is ready, the team sends a
  // "book your report call" email from the admin dashboard; from then on this
  // link books that call (the report is shared on it, then sent).
  const invited = !!(await env.UPLOADS.head(`meta/${order}.callinvite`));
  const report = o.plan === 'audit' || invited;
  const bookingKey = report ? `meta/${order}.booking-report.json` : `meta/${order}.booking.json`;
  const b = await env.UPLOADS.get(bookingKey);
  return { order, o, paid, invited, report, bookingKey, booking: b ? await b.json() : null };
}

const firstName = n => String(n || '').trim().split(/\s+/)[0] || 'there';

// The Audit's only call presents the finished report, so it can be booked
// once the team sends the "report ready" email from the admin dashboard.
const canBook = (s, f) => f.report ? f.invited : s.bookable.includes(f.o.plan);

// GET /api/booking?t=…  → what the booking page needs
export async function handleBookingInfo(url, env) {
  const found = await orderFromToken(env, url.searchParams.get('t'));
  if (!found) return json({ error: 'This booking link is not valid. Please email words@editeditedit.com.' }, 404);
  const { o, paid, booking } = found;
  if (!paid) return json({ error: 'We have not received the payment for this order yet. If you have just paid, wait a minute and reload.' }, 409);
  const s = await getSettings(env);
  const base = {
    first: firstName(o.name), plan: o.plan, pkg: PKG[o.plan] || o.pkg,
    callMinutes: s.callMinutes, deliverDays: s.deliverDays, noticeHours: s.noticeHours,
    who: WHO[o.plan] || 'the EDIT team',
    results: found.report,
    booking: booking ? { start: booking.start, end: booking.end, link: booking.link } : null,
  };
  if (!canBook(s, found)) {
    return json({ ...base, notBookable: true, message: 'This call is booked once your report is ready. We will email you a link to book it.' });
  }
  base.canChange = !booking || new Date(booking.start).getTime() - Date.now() > s.noticeHours * 3600e3;
  let r;
  try { r = await slotsFor(env, o.plan); }
  catch (err) { console.error('Slots failed', err); return json({ ...base, slots: [], notReady: true }); }
  if (!r.ready) { console.error('Booking not ready:', r.reason); return json({ ...base, slots: [], notReady: true }); }
  return json({ ...base, slots: r.slots });
}

// POST /api/booking  { t, start }  → books (or moves) the call
export async function handleBook(request, env) {
  let body;
  try { body = await request.json(); } catch { return json({ error: 'Bad request.' }, 400); }
  const found = await orderFromToken(env, body.t);
  if (!found) return json({ error: 'This booking link is not valid.' }, 404);
  const { order, o, paid, booking: old } = found;
  if (!paid) return json({ error: 'Payment not received yet.' }, 409);

  const r = await slotsFor(env, o.plan).catch(err => ({ ready: false, reason: err.message }));
  if (!r.ready) { console.error('Booking not ready:', r.reason); return json({ error: 'Booking is not open yet. Please email words@editeditedit.com and we will find a time.' }, 503); }
  const { settings: s, hosts, google: g } = r;
  if (!canBook(s, found)) return json({ error: 'This call is booked once your report is ready.' }, 400);
  const results = found.report; // a call to present the finished work: no deadline after it
  if (old && new Date(old.start).getTime() - Date.now() <= s.noticeHours * 3600e3) {
    return json({ error: `Your call is less than ${s.noticeHours} hours away, so it can't be moved here. Please email words@editeditedit.com.` }, 409);
  }
  const start = new Date(body.start || '');
  if (isNaN(start) || !r.slots.includes(start.toISOString())) {
    return json({ error: 'Sorry, that time has just gone. Please pick another.' }, 409);
  }
  const end = new Date(start.getTime() + s.callMinutes * 60e3);

  // 1. The event in each host's Google Calendar.
  const description = [
    `${PKG[o.plan]} call with ${o.name} (${o.email}).`,
    o.what ? `What they make: ${o.what}` : '',
    o.website ? `Website: ${o.website}` : '',
    o.filesUrl ? `Order files: ${o.filesUrl}` : '',
    o.notion ? `Notion: ${o.notion}` : '',
  ].filter(Boolean).join('\n');
  const events = [];
  // A video link saved in /admin wins (Double: Hugo's first, then Cameron's).
  // Only when nobody has one do we try to make a Google Meet link.
  let link = hosts.map(h => h.videoLink).find(Boolean) || null;
  try {
    for (const h of hosts) {
      const made = await g.createEvent(h.calendarId, {
        summary: `EDIT ${results ? 'report call' : 'call'}: ${o.name} (${PKG[o.plan]})`,
        description: description + (link ? `\n\nVideo: ${link}` : ''),
        location: link || h.videoLink || '',
        start: start.toISOString(), end: end.toISOString(), ref: order,
      }, { tryMeet: !link });
      events.push({ calendarId: h.calendarId, id: made.id });
      if (!link) link = made.meetLink || null;
    }
  } catch (err) {
    console.error('Event create failed', err);
    for (const e of events) await g.deleteEvent(e.calendarId, e.id).catch(() => {});
    return json({ error: 'The call could not be added to our calendar. Please try again, or email words@editeditedit.com.' }, 502);
  }
  // 2. Moving an existing call: remove the old events.
  if (old) for (const e of old.events || []) await g.deleteEvent(e.calendarId, e.id).catch(err => console.error('Old event delete failed', err));

  // 3. Save the booking. Deliver-by = call date (UK) + 10 days (decided 16 Dec).
  const callDate = wallClock(start, 'Europe/London').date;
  const deliverBy = results ? null : addDays(callDate, s.deliverDays);
  const booking = {
    start: start.toISOString(), end: end.toISOString(), link, events, deliverBy, deliverDays: s.deliverDays, callMinutes: s.callMinutes, noticeHours: s.noticeHours,
    tz: validTz(body.tz) ? body.tz : null,
    sequence: old ? (old.sequence || 0) + 1 : 0,
    firstBookedAt: old ? old.firstBookedAt : new Date().toISOString(),
    bookedAt: new Date().toISOString(),
  };
  booking.report = results;
  await env.UPLOADS.put(found.bookingKey, JSON.stringify(booking), { httpMetadata: { contentType: 'application/json' } });

  // 4. Notion row: Call booked, call time, link, deliver-by.
  const pageId = o.notion ? o.notion.split('/').pop() : null;
  if (pageId && env.NOTION_TOKEN) {
    const props = {
      'Call time': { date: { start: booking.start, end: booking.end } },
    };
    if (deliverBy) props['Deliver by'] = { date: { start: deliverBy } };
    if (link) props['Call link'] = { url: link };
    if (!old) props.Status = { select: { name: results ? 'Report call booked' : 'Call booked' } };
    await notion(env, 'PATCH', `/v1/pages/${pageId}`, { properties: props }).catch(err => console.error('Notion booking update failed', err));
  }

  // 5. Emails with the calendar invite.
  await sendBookingEmails(env, order, o, booking, !!old).catch(err => console.error('Booking emails failed', err));

  return json({ ok: true, booking: { start: booking.start, end: booking.end, link, deliverBy } });
}

const NOTICE_TEXT = b => `${b.noticeHours || 48} hours`;

async function sendBookingEmails(env, order, o, b, moved) {
  if (!env.RESEND_API_KEY) return;
  const ev = {
    uid: `call-${order}${b.report ? '-report' : ''}@editeditedit.com`, sequence: b.sequence, start: b.start, end: b.end,
    summary: `EDIT EDIT EDIT ${b.report ? 'report call' : 'call'} (${PKG[o.plan]})`,
    description: `Your ${b.callMinutes || 30}-minute video call about ${PKG[o.plan]}${b.deliverBy ? '' : ', going through your report'}.` + (b.link ? `\nJoin: ${b.link}` : '\nWe will email the video link before the call.') + '\nQuestions: words@editeditedit.com',
    location: b.link || 'Video call (link to follow)',
    organizer: { name: 'EDIT EDIT EDIT', email: 'words@editeditedit.com' },
    attendees: [{ name: o.name, email: o.email }],
  };
  const ics = buildIcs(ev);
  const attachment = [{ filename: 'invite.ics', content: base64Utf8(ics), content_type: 'text/calendar; method=REQUEST; charset=utf-8' }];

  // Times shown in the artist's own time zone (if we know it) and UK time.
  const tz = b.tz || 'Europe/London';
  const when = new Date(b.start).toLocaleString('en-GB', { weekday: 'long', day: 'numeric', month: 'long', hour: 'numeric', minute: '2-digit', hour12: true, timeZone: tz, timeZoneName: 'short' });
  const due = b.deliverBy && new Date(b.deliverBy + 'T12:00:00Z').toLocaleDateString('en-GB', { weekday: 'long', day: 'numeric', month: 'long', timeZone: 'UTC' });
  const manage = o.bookUrl ? `<p style="font-size:13px;color:#666">Need a different time? <a href="${o.bookUrl}" style="color:#111">Change it here</a> up to ${NOTICE_TEXT(b)} before the call.</p>` : '';
  const html = `<div style="font-family:Arial,sans-serif;font-size:15px;line-height:1.6;color:#111;max-width:560px">
<p>Hi ${esc(firstName(o.name))},</p>
<p><b>${moved ? 'Your call has moved.' : 'Your call is booked.'}</b></p>
<p style="background:#fbe86b;padding:10px 14px;border-radius:8px;display:inline-block"><b>${esc(when)}</b><br>${b.callMinutes || 30}-minute video call</p>
<p>${b.link ? `Join here: <a href="${b.link}" style="color:#111">${esc(b.link)}</a>` : 'We will email you the video link before the call.'}</p>
<p>The invite is attached: open it to add the call to your calendar, or <a href="${googleAddLink(ev)}" style="color:#111">add it to Google Calendar</a>.</p>
${due ? `<p>${o.plan === 'double' ? 'Your new statement and audit report' : 'Your new statement'} will arrive by <b>${esc(due)}</b>, within ${b.deliverDays || 10} days of the call.</p>` : `<p>We will go through your ${o.plan === 'double' ? 'new statement and audit report' : 'audit report'} together on the call, and email ${o.plan === 'double' ? 'them' : 'it'} to you straight after.</p>`}
${manage}
<p>Best wishes,<br>the team at EDIT EDIT EDIT<br><a href="https://editeditedit.com" style="color:#111">editeditedit.com</a></p></div>`;
  await resend(env, 'POST', '/emails', {
    from: 'EDIT EDIT EDIT <words@editeditedit.com>', to: [o.email], reply_to: 'words@editeditedit.com',
    subject: moved ? `Your call has moved: ${when}` : `Your call is booked: ${when}`,
    html, attachments: attachment,
  }, `call-${order}-${b.sequence}`);

  if (env.ORDER_ALERT_TO) {
    const to = String(env.ORDER_ALERT_TO).split(',').map(x => x.trim()).filter(Boolean);
    const uk = new Date(b.start).toLocaleString('en-GB', { weekday: 'long', day: 'numeric', month: 'long', hour: 'numeric', minute: '2-digit', hour12: true, timeZone: 'Europe/London', timeZoneName: 'short' });
    const ny = new Date(b.start).toLocaleString('en-GB', { hour: 'numeric', minute: '2-digit', hour12: true, timeZone: 'America/New_York', timeZoneName: 'short' });
    const team = `<div style="font-family:Arial,sans-serif;font-size:15px;line-height:1.5;color:#111">
<p><b>${moved ? 'Call moved' : 'Call booked'}: ${esc(PKG[o.plan])} with ${esc(o.name)}</b></p>
<p>${esc(uk)} (${esc(ny)})<br>${b.link ? `<a href="${b.link}">${esc(b.link)}</a>` : 'No video link set: add one in the admin dashboard, or send it to the artist.'}</p>
${due ? `<p style="background:#fbe98a;padding:8px 12px;display:inline-block;border-radius:6px"><b>Deliver by ${esc(due)}</b> (${b.deliverDays || 10} days from the call)</p>` : '<p>Report call: share the work on the call, then send it from the admin dashboard (Deliver).</p>'}
<p>${o.filesUrl ? `<a href="${o.filesUrl}">Order files</a> · ` : ''}<a href="${o.notion}">Notion</a></p></div>`;
    await resend(env, 'POST', '/emails', {
      from: 'EDIT EDIT EDIT <orders@editeditedit.com>', to, reply_to: o.email,
      subject: `[EDIT ${moved ? 'Call moved' : 'Call booked'}] ${PKG[o.plan]} · ${o.name} · ${uk}`,
      html: team, attachments: attachment,
    }, `call-team-${order}-${b.sequence}`);
  }
}

function base64Utf8(text) {
  let bin = '';
  for (const b of new TextEncoder().encode(text)) bin += String.fromCharCode(b);
  return btoa(bin);
}
