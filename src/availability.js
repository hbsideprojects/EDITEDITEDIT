// =========================================================
// Admin dashboard, Availability tab: block out days or times for Hugo or
// Cameron, once or every week. Blocks are kept in the site's settings (not
// in Google Calendar) and simply hide those times on the booking page.
// Busy times already in their Google Calendars are listed alongside.
// =========================================================
import { json } from './index.js';
import { getSettings, DEFAULTS } from './calls.js';
import { saveSettings } from './booking/settings.js';
import { googleSource } from './booking/google.js';

const DAYS_SHOWN = 21;

export async function availabilityInfo(env) {
  const s = await getSettings(env);
  const g = googleSource(env.GOOGLE_SERVICE_ACCOUNT);
  const from = new Date(), to = new Date(Date.now() + DAYS_SHOWN * 864e5);
  const out = { days: DAYS_SHOWN, google: !!g, hosts: {} };
  for (const [id, h] of Object.entries(s.hosts)) {
    const row = { name: h.name, timeZone: h.timeZone, blocks: h.blocks || [], busy: null };
    out.hosts[id] = row;
    if (!g) { row.busyNote = 'Google Calendar not connected yet.'; continue; }
    if (!h.calendarId) { row.busyNote = 'No calendar ID yet (Working hours, below).'; continue; }
    try {
      const { busy, errors } = await g.busy([h.calendarId], from, to);
      if (errors[h.calendarId]) row.busyNote = `Can't read the calendar (${errors[h.calendarId]}). Is it shared with the service account?`;
      else row.busy = busy[h.calendarId] || [];
    } catch (err) { row.busyNote = err.message; }
  }
  return json(out);
}

const DATE = /^\d{4}-\d{2}-\d{2}$/, TIME = /^\d{2}:\d{2}$/;

export async function addBlock(env, body) {
  const s = structuredClone(await getSettings(env));
  const h = s.hosts[body.host];
  if (!h) return json({ error: 'Unknown person.' }, 400);
  const start = String(body.startDate || ''), end = String(body.endDate || body.startDate || '');
  if (!DATE.test(start) || !DATE.test(end) || end < start) return json({ error: 'Check the dates (end on or after start).' }, 400);
  if (!body.allDay && (!TIME.test(body.from || '') || !TIME.test(body.to || '') || body.to <= body.from)) return json({ error: 'Check the times (end after start).' }, 400);
  if (body.repeat === 'weekly' && end > addDaysIso(start, 6)) return json({ error: 'A weekly block can be at most 7 days long.' }, 400);
  if (body.until && (!DATE.test(body.until) || body.until < start)) return json({ error: 'Check the "until" date.' }, 400);
  h.blocks = [...(h.blocks || []), {
    id: crypto.randomUUID().slice(0, 8), start, end, allDay: !!body.allDay,
    from: body.allDay ? '' : body.from, to: body.allDay ? '' : body.to,
    repeat: body.repeat === 'weekly' ? 'weekly' : 'none', until: body.repeat === 'weekly' ? (body.until || '') : '',
    note: String(body.note || '').trim().slice(0, 80),
  }];
  const r = await saveSettings(env.UPLOADS, DEFAULTS, s);
  if (r.errors) return json({ error: r.errors.join(' ') }, 400);
  return json({ ok: true });
}

export async function removeBlock(env, body) {
  const s = structuredClone(await getSettings(env));
  const h = s.hosts[body.host];
  if (!h) return json({ error: 'Unknown person.' }, 400);
  const before = (h.blocks || []).length;
  h.blocks = (h.blocks || []).filter(b => b.id !== body.id);
  if (h.blocks.length === before) return json({ error: 'Block not found.' }, 404);
  const r = await saveSettings(env.UPLOADS, DEFAULTS, s);
  if (r.errors) return json({ error: r.errors.join(' ') }, 400);
  return json({ ok: true });
}

function addDaysIso(iso, n) {
  const d = new Date(iso + 'T12:00:00Z'); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10);
}
