// =========================================================
// Availability source: Google Calendar, through a "service account"
// (a robot Google user owned by the EDIT Google Cloud project).
// Each host shares their calendar with the robot's email address.
//
// Any other source (e.g. a bookings table for Bike Box Hire) only needs the
// same four functions: busy(), pauses(), createEvent(), deleteEvent().
// =========================================================
import { wallClock, addDays } from './time.js';

const API = 'https://www.googleapis.com/calendar/v3';
const SCOPE = 'https://www.googleapis.com/auth/calendar';

// Reads the GOOGLE_SERVICE_ACCOUNT secret (the whole JSON key file).
export function readServiceAccount(raw) {
  if (!raw) return null;
  try {
    const j = typeof raw === 'string' ? JSON.parse(raw) : raw;
    if (!j.client_email || !j.private_key) return null;
    return { email: j.client_email, key: j.private_key.replace(/\\n/g, '\n') };
  } catch { return null; }
}

export function googleSource(rawKey, fetchFn = fetch) {
  const sa = readServiceAccount(rawKey);
  if (!sa) return null;
  let cached = null; // { token, exp }

  async function token() {
    if (cached && cached.exp > Date.now() + 60e3) return cached.token;
    const now = Math.floor(Date.now() / 1000);
    const enc = o => b64url(new TextEncoder().encode(JSON.stringify(o)));
    const unsigned = enc({ alg: 'RS256', typ: 'JWT' }) + '.' +
      enc({ iss: sa.email, scope: SCOPE, aud: 'https://oauth2.googleapis.com/token', iat: now, exp: now + 3600 });
    const der = Uint8Array.from(atob(sa.key.replace(/-----[^-]+-----/g, '').replace(/\s+/g, '')), c => c.charCodeAt(0));
    const key = await crypto.subtle.importKey('pkcs8', der, { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' }, false, ['sign']);
    const sig = new Uint8Array(await crypto.subtle.sign('RSASSA-PKCS1-v1_5', key, new TextEncoder().encode(unsigned)));
    const res = await fetchFn('https://oauth2.googleapis.com/token', {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer', assertion: unsigned + '.' + b64url(sig) }),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error('Google sign-in failed: ' + (data.error_description || data.error || res.status));
    cached = { token: data.access_token, exp: Date.now() + (data.expires_in || 3600) * 1000 };
    return cached.token;
  }

  async function call(method, path, body) {
    const res = await fetchFn(API + path, {
      method,
      headers: { authorization: 'Bearer ' + await token(), ...(body ? { 'content-type': 'application/json' } : {}) },
      body: body ? JSON.stringify(body) : undefined,
    });
    if (res.status === 204) return {};
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(`Google ${res.status}: ${(data.error && data.error.message) || 'error'}`);
    return data;
  }

  return {
    robotEmail: sa.email,

    // Busy times per calendar: { calendarId: [{start, end}] }. Errors per
    // calendar (e.g. "not shared with the robot yet") come back in `errors`.
    async busy(calendarIds, from, to) {
      const data = await call('POST', '/freeBusy', {
        timeMin: from.toISOString(), timeMax: to.toISOString(),
        items: calendarIds.map(id => ({ id })),
      });
      const busy = {}, errors = {};
      for (const id of calendarIds) {
        const c = (data.calendars || {})[id] || {};
        if (c.errors && c.errors.length) errors[id] = c.errors.map(e => e.reason).join(', ');
        busy[id] = c.busy || [];
      }
      return { busy, errors };
    },

    // Holiday pauses: events whose title contains the keyword (e.g. "EDIT pause").
    // Returns [{ start: 'YYYY-MM-DD', end: 'YYYY-MM-DD' }] (inclusive), dates in `tz`.
    async pauses(calendarId, from, to, keyword, tz) {
      const q = new URLSearchParams({
        timeMin: from.toISOString(), timeMax: to.toISOString(),
        singleEvents: 'true', q: keyword, maxResults: '50',
      });
      const data = await call('GET', `/calendars/${encodeURIComponent(calendarId)}/events?${q}`);
      const want = keyword.toLowerCase();
      return (data.items || [])
        .filter(e => e.status !== 'cancelled' && String(e.summary || '').toLowerCase().includes(want))
        .map(e => e.start.date
          ? { start: e.start.date, end: addDays(e.end.date, -1) } // all-day: Google's end date is the day after
          : { start: wallClock(new Date(e.start.dateTime), tz).date, end: wallClock(new Date(e.end.dateTime), tz).date });
    },

    // Creates the event. Tries to add a Google Meet link; Google only allows
    // that for some accounts, so if it refuses, the event is made without one
    // and the caller uses the host's own video link instead.
    async createEvent(calendarId, ev, { tryMeet = true } = {}) {
      const body = {
        summary: ev.summary, description: ev.description, location: ev.location || undefined,
        start: { dateTime: ev.start, timeZone: 'UTC' }, end: { dateTime: ev.end, timeZone: 'UTC' },
        reminders: { useDefault: true },
        extendedProperties: { private: { bookingRef: ev.ref || '' } },
      };
      const path = `/calendars/${encodeURIComponent(calendarId)}/events`;
      if (tryMeet) {
        try {
          const made = await call('POST', path + '?conferenceDataVersion=1', {
            ...body, conferenceData: { createRequest: { requestId: crypto.randomUUID(), conferenceSolutionKey: { type: 'hangoutsMeet' } } },
          });
          return { id: made.id, meetLink: made.hangoutLink || null };
        } catch (err) {
          console.log('Meet link not allowed, creating the event without it:', err.message);
        }
      }
      const made = await call('POST', path, body);
      return { id: made.id, meetLink: null };
    },

    // Blocked-out time added from the admin dashboard: a normal "busy" event
    // in the person's own Google Calendar, tagged so the dashboard can list it.
    // allDay: start/end are 'YYYY-MM-DD' (end inclusive); otherwise ISO times.
    async createBlock(calendarId, { summary, start, end, allDay, timeZone }) {
      const body = allDay
        ? { start: { date: start }, end: { date: addDays(end, 1) } }
        : { start: { dateTime: start, timeZone: timeZone || 'UTC' }, end: { dateTime: end, timeZone: timeZone || 'UTC' } };
      const made = await call('POST', `/calendars/${encodeURIComponent(calendarId)}/events`, {
        ...body, summary, transparency: 'opaque', reminders: { useDefault: false },
        extendedProperties: { private: { editBlock: '1' } },
      });
      return { id: made.id };
    },

    async listBlocks(calendarId, from, to) {
      const q = new URLSearchParams({ timeMin: from.toISOString(), timeMax: to.toISOString(), singleEvents: 'true', orderBy: 'startTime', privateExtendedProperty: 'editBlock=1', maxResults: '100' });
      const data = await call('GET', `/calendars/${encodeURIComponent(calendarId)}/events?${q}`);
      return (data.items || []).filter(e => e.status !== 'cancelled').map(e => ({
        id: e.id, summary: e.summary || '', allDay: !!e.start.date,
        start: e.start.date || e.start.dateTime, end: e.start.date ? addDays(e.end.date, -1) : e.end.dateTime,
      }));
    },

    async deleteEvent(calendarId, eventId) {
      await call('DELETE', `/calendars/${encodeURIComponent(calendarId)}/events/${encodeURIComponent(eventId)}`).catch(err => {
        if (!/Google (404|410)/.test(err.message)) throw err;
      });
    },
  };
}

function b64url(bytes) {
  let s = '';
  for (const b of bytes) s += String.fromCharCode(b);
  return btoa(s).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}
