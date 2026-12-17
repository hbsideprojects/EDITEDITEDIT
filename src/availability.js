// =========================================================
// Admin dashboard, Availability tab: one "Time off" list for Hugo and/or
// Cameron (art fairs, other projects, holidays, weekly school runs).
// Kept in the site's settings, not in Google Calendar: it hides those
// call times on the booking page and, if ticked, pauses new orders.
// =========================================================
import { json } from './index.js';
import { getSettings, DEFAULTS } from './calls.js';
import { saveSettings } from './booking/settings.js';

const BOTH_TZ = 'Europe/London'; // times for "both" are written in UK time

export async function availabilityInfo(env) {
  const s = await getSettings(env);
  const out = { timeoff: s.timeoff, pauseDaysBefore: s.pauseDaysBefore, plans: s.plans, hosts: {} };
  for (const [id, h] of Object.entries(s.hosts)) out.hosts[id] = { name: h.name, timeZone: h.timeZone };
  return json(out);
}

const DATE = /^\d{4}-\d{2}-\d{2}$/, TIME = /^\d{2}:\d{2}$/;

export async function addBlock(env, body) {
  const s = structuredClone(await getSettings(env));
  const who = body.who === 'both' ? Object.keys(s.hosts) : [body.who];
  if (!who.length || who.some(id => !s.hosts[id])) return json({ error: 'Pick who is off.' }, 400);
  const start = String(body.startDate || ''), end = String(body.endDate || body.startDate || '');
  if (!DATE.test(start) || !DATE.test(end) || end < start) return json({ error: 'Check the dates (end on or after start).' }, 400);
  if (!body.allDay && (!TIME.test(body.from || '') || !TIME.test(body.to || '') || body.to <= body.from)) return json({ error: 'Check the times (end after start).' }, 400);
  const weekly = body.repeat === 'weekly';
  if (weekly && end > addDaysIso(start, 6)) return json({ error: 'A weekly time off can be at most 7 days long.' }, 400);
  if (body.until && (!DATE.test(body.until) || body.until < start)) return json({ error: 'Check the "until" date.' }, 400);
  s.timeoff = [...(s.timeoff || []), {
    id: crypto.randomUUID().slice(0, 8), who, start, end, allDay: !!body.allDay,
    from: body.allDay ? '' : body.from, to: body.allDay ? '' : body.to,
    tz: body.allDay ? '' : (who.length > 1 ? BOTH_TZ : s.hosts[who[0]].timeZone),
    repeat: weekly ? 'weekly' : 'none', until: weekly ? (body.until || '') : '',
    note: String(body.note || '').trim().slice(0, 80),
    pauseOrders: !weekly && !!body.pauseOrders,
  }];
  const r = await saveSettings(env.UPLOADS, DEFAULTS, s);
  if (r.errors) return json({ error: r.errors.join(' ') }, 400);
  return json({ ok: true });
}

export async function removeBlock(env, body) {
  const s = structuredClone(await getSettings(env));
  const before = s.timeoff.length;
  s.timeoff = s.timeoff.filter(b => b.id !== body.id);
  if (s.timeoff.length === before) return json({ error: 'Time off not found.' }, 404);
  const r = await saveSettings(env.UPLOADS, DEFAULTS, s);
  if (r.errors) return json({ error: r.errors.join(' ') }, 400);
  return json({ ok: true });
}

function addDaysIso(iso, n) {
  const d = new Date(iso + 'T12:00:00Z'); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10);
}
