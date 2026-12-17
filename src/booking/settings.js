// =========================================================
// Booking settings: stored as one JSON file in R2 so the admin dashboard
// can change them without touching the code. Anything missing falls back
// to the defaults the project passes in.
// =========================================================
import { parseHours, WEEKDAYS } from './slots.js';
import { validTimeZone } from './time.js';

const KEY = 'settings/booking.json';
let memo = null; // { at, value }

export async function loadSettings(bucket, defaults) {
  if (memo && Date.now() - memo.at < 30e3) return memo.value;
  let saved = {};
  try {
    const obj = bucket && await bucket.get(KEY);
    if (obj) saved = await obj.json();
  } catch (err) { console.error('Settings read failed', err); }
  const value = merge(defaults, saved);
  memo = { at: Date.now(), value };
  return value;
}

export async function saveSettings(bucket, defaults, incoming) {
  const clean = validate(merge(defaults, incoming), defaults);
  if (clean.errors.length) return { errors: clean.errors };
  await bucket.put(KEY, JSON.stringify(clean.value, null, 2), { httpMetadata: { contentType: 'application/json' } });
  memo = null;
  return { value: clean.value };
}

function merge(base, over) {
  if (Array.isArray(base) || Array.isArray(over)) return over !== undefined ? over : base;
  if (base && typeof base === 'object') {
    const out = { ...base };
    for (const [k, v] of Object.entries(over || {})) out[k] = k in base ? merge(base[k], v) : v;
    return out;
  }
  return over !== undefined ? over : base;
}

const int = (v, min, max) => Number.isInteger(+v) && +v >= min && +v <= max;

function validate(s, defaults) {
  const errors = [];
  if (!int(s.callMinutes, 10, 180)) errors.push('Call length must be 10 to 180 minutes.');
  if (!int(s.noticeHours, 0, 720)) errors.push('Notice must be 0 to 720 hours.');
  if (!int(s.daysAhead, 1, 90)) errors.push('Booking window must be 1 to 90 days.');
  if (!int(s.gapMinutes, 0, 120)) errors.push('Gap between calls must be 0 to 120 minutes.');
  if (!int(s.stepMinutes, 5, 120)) errors.push('Start times must be every 5 to 120 minutes.');
  if (!int(s.deliverDays, 1, 60)) errors.push('Delivery days must be 1 to 60.');
  for (const [id, h] of Object.entries(s.hosts || {})) {
    if (!defaults.hosts[id]) { delete s.hosts[id]; continue; }
    if (!validTimeZone(h.timeZone)) errors.push(`${h.name}: unknown time zone "${h.timeZone}".`);
    if (h.calendarId && !/^[^\s@]+@[^\s@]+$/.test(h.calendarId)) errors.push(`${h.name}: the calendar ID looks wrong (it is usually an email address).`);
    if (h.videoLink && !/^https:\/\/\S+$/.test(h.videoLink)) errors.push(`${h.name}: the video link must start with https://`);
    const D = /^\d{4}-\d{2}-\d{2}$/;
    h.blocks = (Array.isArray(h.blocks) ? h.blocks : []).filter(x => x && D.test(x.start || '')).map(x => ({
      id: String(x.id || crypto.randomUUID().slice(0, 8)).replace(/[^\w-]/g, '').slice(0, 20),
      start: x.start, end: D.test(x.end || '') && x.end >= x.start ? x.end : x.start,
      allDay: !!x.allDay, from: x.allDay ? '' : String(x.from || ''), to: x.allDay ? '' : String(x.to || ''),
      repeat: x.repeat === 'weekly' ? 'weekly' : 'none', until: x.repeat === 'weekly' && D.test(x.until || '') ? x.until : '',
      note: String(x.note || '').slice(0, 80),
    }));
    for (const x of h.blocks) {
      if (!x.allDay && !parseHours(`${x.from}-${x.to}`).length) errors.push(`${h.name}: a blocked time needs a start and an end (end after start).`);
    }
    for (const d of WEEKDAYS) {
      const t = String((h.hours || {})[d] || '').trim();
      if (t && !parseHours(t).length) errors.push(`${h.name}, ${d}: write hours like 09:00-17:00 (or leave empty for a day off).`);
    }
  }
  if (s.pauseDaysBefore !== undefined && !int(s.pauseDaysBefore, 0, 60)) errors.push('Days before time off must be 0 to 60.');
  // Time off (one list for every person; see calls.js).
  if (Array.isArray(s.timeoff)) {
    const D = /^\d{4}-\d{2}-\d{2}$/;
    s.timeoff = s.timeoff.filter(x => x && D.test(x.start || '')).map(x => {
      const repeat = x.repeat === 'weekly' ? 'weekly' : 'none';
      return {
        id: String(x.id || crypto.randomUUID().slice(0, 8)).replace(/[^\w-]/g, '').slice(0, 30),
        who: [...new Set((Array.isArray(x.who) ? x.who : []).filter(id => defaults.hosts[id]))],
        start: x.start, end: D.test(x.end || '') && x.end >= x.start ? x.end : x.start,
        allDay: !!x.allDay, from: x.allDay ? '' : String(x.from || ''), to: x.allDay ? '' : String(x.to || ''),
        tz: !x.allDay && x.tz && validTimeZone(x.tz) ? x.tz : '',
        repeat, until: repeat === 'weekly' && D.test(x.until || '') ? x.until : '',
        note: String(x.note || '').slice(0, 80),
        pauseOrders: !!x.pauseOrders && repeat !== 'weekly',
      };
    });
    for (const x of s.timeoff) {
      if (!x.who.length) errors.push('Each time off needs at least one person.');
      if (!x.allDay && !parseHours(`${x.from}-${x.to}`).length) errors.push(`Time off "${x.note || x.start}": needs a start and an end time (end after start).`);
    }
    s.timeoff.sort((x, y) => x.start.localeCompare(y.start));
  }
  return { value: s, errors };
}
