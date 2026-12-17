// =========================================================
// The slot engine: works out which call times are free.
// It knows nothing about Google: it is given each host's busy times and
// pauses, so the same engine can be reused with another source of
// availability (for example a bookings table for Bike Box Hire).
// =========================================================
import { wallClock, addDays } from './time.js';

export const WEEKDAYS = ['mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun'];

// Turn "09:00-12:00, 14:00-17:30" into [[540,720],[840,1050]] (minutes).
export function parseHours(text) {
  const out = [];
  for (const part of String(text || '').split(',')) {
    const m = part.trim().match(/^(\d{1,2}):(\d{2})\s*-\s*(\d{1,2}):(\d{2})$/);
    if (!m) continue;
    const a = +m[1] * 60 + +m[2], b = +m[3] * 60 + +m[4];
    if (b > a && b <= 24 * 60) out.push([a, b]);
  }
  return out;
}

// Is [start, end) inside this host's working hours, in the host's own time zone?
function inWorkingHours(host, start, end) {
  const s = wallClock(start, host.timeZone);
  const e = wallClock(new Date(end.getTime() - 1), host.timeZone);
  if (s.date !== e.date) return false; // crosses midnight
  const windows = parseHours(host.hours && host.hours[s.weekday]);
  const endMin = e.minutes + 1;
  return windows.some(([a, b]) => s.minutes >= a && endMin <= b);
}

function overlaps(start, end, list, padMs = 0) {
  const s = start.getTime() - padMs, e = end.getTime() + padMs;
  return list.some(b => s < new Date(b.end).getTime() && e > new Date(b.start).getTime());
}

// Is this host's calendar date (in their zone) inside a blackout period?
function inBlackout(host, start, end, blackouts) {
  if (!host.blackouts || !blackouts) return false;
  const a = wallClock(start, host.timeZone).date;
  const b = wallClock(end, host.timeZone).date;
  return (blackouts.periods || []).some(p => b >= p.start && a <= p.end);
}

// Blocked-out time set in the admin dashboard (not in any calendar).
// A block covers dates start..end (inclusive); "weekly" repeats that span
// every 7 days until `until` (or forever). Timed blocks cover from-to on
// each of those days, in the host's own time zone.
export function blockCoversDay(b, day) {
  const end = b.end || b.start;
  if (day < b.start) return false;
  if (b.repeat !== 'weekly') return day <= end;
  if (b.until && day > b.until) return false;
  const diff = Math.round((Date.parse(day + 'T12:00:00Z') - Date.parse(b.start + 'T12:00:00Z')) / 864e5);
  const span = Math.round((Date.parse(end + 'T12:00:00Z') - Date.parse(b.start + 'T12:00:00Z')) / 864e5) + 1;
  return diff % 7 < Math.min(span, 7);
}

// A block may carry its own time zone (b.tz), e.g. "UK time" for a block
// that covers two people in different countries.
function inBlocks(host, start, end) {
  if (!host.blocks || !host.blocks.length) return false;
  return host.blocks.some(b => {
    const tz = b.tz || host.timeZone;
    const s = wallClock(start, tz);
    const endMin = wallClock(new Date(end.getTime() - 1), tz).minutes + 1;
    if (!blockCoversDay(b, s.date)) return false;
    if (b.allDay) return true;
    const [a, z] = parseHours(`${b.from}-${b.to}`)[0] || [0, 0];
    return s.minutes < z && endMin > a;
  });
}

/**
 * Every free call start time.
 *  settings: { callMinutes, noticeHours, daysAhead, gapMinutes, stepMinutes, blackouts }
 *  hosts:    [{ id, timeZone, hours: { mon: "09:00-17:00", … }, blackouts: bool, blocks: [...] }]
 *  busy:     { hostId: [{ start, end }] }   (from the calendar)
 *  pauses:   { hostId: [{ start: 'YYYY-MM-DD', end: 'YYYY-MM-DD' }] }  (inclusive dates)
 * Returns an array of ISO strings (UTC), sorted.
 */
export function freeSlots({ settings, hosts, busy = {}, pauses = {}, now = new Date() }) {
  const len = settings.callMinutes * 60e3;
  const step = (settings.stepMinutes || settings.callMinutes) * 60e3;
  const gap = (settings.gapMinutes || 0) * 60e3;
  const earliest = now.getTime() + settings.noticeHours * 3600e3;
  const latest = now.getTime() + settings.daysAhead * 864e5;
  const out = [];
  // Start on a clean step boundary (e.g. :00 or :30 UTC).
  for (let t = Math.ceil(earliest / step) * step; t + len <= latest; t += step) {
    const start = new Date(t), end = new Date(t + len);
    const ok = hosts.every(h =>
      inWorkingHours(h, start, end) &&
      !inBlocks(h, start, end) &&
      !overlaps(start, end, busy[h.id] || [], gap) &&
      !inBlackout(h, start, end, settings.blackouts) &&
      !(pauses[h.id] || []).some(p => {
        const d = wallClock(start, h.timeZone).date;
        return d >= p.start && d <= p.end;
      }));
    if (ok) out.push(start.toISOString());
  }
  return out;
}

// Packages paused today because of art fair blackouts or "EDIT pause" events.
// Paused from `daysBefore` days before a period starts until it ends, so no
// 10-day delivery lands inside it. Returns { plan: 'YYYY-MM-DD reopen date' }.
export function pausedPlans({ today, blackouts, pauses = {}, hostPlans = {} }) {
  const paused = {};
  const mark = (plan, end) => {
    const reopen = addDays(end, 1);
    if (!paused[plan] || reopen > paused[plan]) paused[plan] = reopen;
  };
  const daysBefore = blackouts ? blackouts.pause_orders_days_before || 0 : 0;
  for (const p of (blackouts && blackouts.periods) || []) {
    if (today >= addDays(p.start, -daysBefore) && today <= p.end) {
      for (const plan of blackouts.applies_to || []) mark(plan, p.end);
    }
  }
  for (const [hostId, list] of Object.entries(pauses)) {
    for (const p of list) {
      if (today >= addDays(p.start, -daysBefore) && today <= p.end) {
        for (const plan of hostPlans[hostId] || []) mark(plan, p.end);
      }
    }
  }
  return paused;
}
