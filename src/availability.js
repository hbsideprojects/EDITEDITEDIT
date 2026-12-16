// =========================================================
// Admin dashboard, Availability tab: block out days or times for Hugo or
// Cameron. A block is written into that person's Google Calendar as a busy
// event, so it shows on their phone too, and the booking page hides those
// times. Busy times already in their calendars are listed alongside.
// =========================================================
import { json } from './index.js';
import { getSettings } from './calls.js';
import { googleSource } from './booking/google.js';
import { zonedToUtc } from './booking/time.js';

const DAYS_SHOWN = 21;

export async function availabilityInfo(env) {
  const s = await getSettings(env);
  const g = googleSource(env.GOOGLE_SERVICE_ACCOUNT);
  if (!g) return json({ ready: false, reason: 'Google Calendar is not connected yet (GOOGLE_SERVICE_ACCOUNT secret).' });
  const from = new Date(), to = new Date(Date.now() + DAYS_SHOWN * 864e5);
  const out = { ready: true, days: DAYS_SHOWN, hosts: {} };
  for (const [id, h] of Object.entries(s.hosts)) {
    const row = { name: h.name, timeZone: h.timeZone, connected: false, blocks: [], busy: [] };
    out.hosts[id] = row;
    if (!h.calendarId) { row.reason = 'No calendar ID yet (Working hours, below).'; continue; }
    try {
      const { busy, errors } = await g.busy([h.calendarId], from, to);
      if (errors[h.calendarId]) { row.reason = `Can't read the calendar (${errors[h.calendarId]}). Is it shared with the service account?`; continue; }
      row.connected = true;
      row.blocks = await g.listBlocks(h.calendarId, new Date(from.getTime() - 864e5), new Date(from.getTime() + 365 * 864e5));
      row.busy = busy[h.calendarId] || [];
    } catch (err) { row.reason = err.message; }
  }
  return json(out);
}

const DATE = /^\d{4}-\d{2}-\d{2}$/, TIME = /^\d{2}:\d{2}$/;

export async function addBlock(env, body) {
  const s = await getSettings(env);
  const g = googleSource(env.GOOGLE_SERVICE_ACCOUNT);
  const h = s.hosts[body.host];
  if (!g || !h || !h.calendarId) return json({ error: 'That calendar is not connected yet.' }, 400);
  const startDate = String(body.startDate || ''), endDate = String(body.endDate || body.startDate || '');
  if (!DATE.test(startDate) || !DATE.test(endDate) || endDate < startDate) return json({ error: 'Check the dates.' }, 400);
  const note = String(body.note || '').trim().slice(0, 80);
  const summary = 'Blocked for EDIT calls' + (note ? `: ${note}` : '');
  try {
    if (body.allDay) {
      return json({ ok: true, ...(await g.createBlock(h.calendarId, { summary, start: startDate, end: endDate, allDay: true })) });
    }
    if (!TIME.test(body.from || '') || !TIME.test(body.to || '') || body.to <= body.from) return json({ error: 'Check the times (end after start).' }, 400);
    // One block per day in the range, between the same times (in that person's time zone).
    const ids = [];
    for (let d = startDate, n = 0; d <= endDate && n < 62; n++) {
      const start = zonedToUtc(d, body.from, h.timeZone).toISOString();
      const end = zonedToUtc(d, body.to, h.timeZone).toISOString();
      ids.push((await g.createBlock(h.calendarId, { summary, start, end })).id);
      const next = new Date(d + 'T12:00:00Z'); next.setUTCDate(next.getUTCDate() + 1); d = next.toISOString().slice(0, 10);
    }
    return json({ ok: true, ids });
  } catch (err) {
    console.error('Block failed', err);
    return json({ error: 'Google refused: ' + err.message + ' (the calendar must be shared with "Make changes to events").' }, 502);
  }
}

export async function removeBlock(env, body) {
  const s = await getSettings(env);
  const g = googleSource(env.GOOGLE_SERVICE_ACCOUNT);
  const h = s.hosts[body.host];
  if (!g || !h || !h.calendarId || !/^[\w-]+$/.test(body.id || '')) return json({ error: 'Bad request.' }, 400);
  // Only delete events the dashboard made.
  const mine = await g.listBlocks(h.calendarId, new Date(Date.now() - 2 * 864e5), new Date(Date.now() + 366 * 864e5));
  if (!mine.some(b => b.id === body.id)) return json({ error: 'That block was not made here, so delete it in Google Calendar.' }, 404);
  await g.deleteEvent(h.calendarId, body.id);
  return json({ ok: true });
}
