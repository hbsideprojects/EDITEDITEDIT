// =========================================================
// Time zone helpers (no libraries: Cloudflare Workers know every
// time zone through the browser-standard Intl API).
// =========================================================

const fmtCache = new Map();
function fmt(tz) {
  if (!fmtCache.has(tz)) {
    fmtCache.set(tz, new Intl.DateTimeFormat('en-GB', {
      timeZone: tz, hourCycle: 'h23', weekday: 'short',
      year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit',
    }));
  }
  return fmtCache.get(tz);
}

// What a clock on the wall in `tz` shows at instant `date`.
// Returns { date: 'YYYY-MM-DD', minutes: minutes since midnight, weekday: 'mon'…'sun' }
export function wallClock(date, tz) {
  const p = Object.fromEntries(fmt(tz).formatToParts(date).map(x => [x.type, x.value]));
  return {
    date: `${p.year}-${p.month}-${p.day}`,
    minutes: Number(p.hour) * 60 + Number(p.minute),
    weekday: p.weekday.slice(0, 3).toLowerCase(),
  };
}

// The instant when the wall clock in `tz` shows `dateStr` (YYYY-MM-DD) at `hhmm` (HH:MM).
export function zonedToUtc(dateStr, hhmm, tz) {
  const [y, m, d] = dateStr.split('-').map(Number);
  const [h, min] = hhmm.split(':').map(Number);
  const target = Date.UTC(y, m - 1, d, h, min);
  let guess = target;
  for (let i = 0; i < 3; i++) {
    const w = wallClock(new Date(guess), tz);
    const [wy, wm, wd] = w.date.split('-').map(Number);
    const shown = Date.UTC(wy, wm - 1, wd) + w.minutes * 60e3;
    const diff = target - shown;
    if (!diff) break;
    guess += diff;
  }
  return new Date(guess);
}

export function addDays(iso, n) {
  const d = new Date(iso.slice(0, 10) + 'T12:00:00Z');
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
}

export function validTimeZone(tz) {
  try { new Intl.DateTimeFormat('en-GB', { timeZone: tz }); return true; } catch { return false; }
}
