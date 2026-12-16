// =========================================================
// .ics calendar invite: one small text file that Apple Calendar,
// Google Calendar and Outlook all understand.
// =========================================================

const stamp = d => new Date(d).toISOString().replace(/[-:]/g, '').replace(/\.\d{3}/, '');
const escText = s => String(s || '').replace(/\\/g, '\\\\').replace(/;/g, '\;').replace(/,/g, '\\,').replace(/\r?\n/g, '\\n');

// Lines longer than 75 bytes must be folded (rule of the .ics format).
function fold(line) {
  const bytes = new TextEncoder().encode(line);
  if (bytes.length <= 75) return line;
  const out = [];
  let cur = '', len = 0;
  for (const ch of line) {
    const n = new TextEncoder().encode(ch).length;
    if (len + n > (out.length ? 74 : 75)) { out.push(cur); cur = ''; len = 0; }
    cur += ch; len += n;
  }
  out.push(cur);
  return out.join('\r\n ');
}

/**
 * ev: { uid, sequence, start, end, summary, description, location, url,
 *       organizer: { name, email }, attendees: [{ name, email }], method: 'REQUEST'|'CANCEL' }
 */
export function buildIcs(ev) {
  const method = ev.method || 'REQUEST';
  const lines = [
    'BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//EDIT EDIT EDIT//Booking//EN', 'CALSCALE:GREGORIAN', `METHOD:${method}`,
    'BEGIN:VEVENT',
    `UID:${ev.uid}`,
    `SEQUENCE:${ev.sequence || 0}`,
    `DTSTAMP:${stamp(Date.now())}`,
    `DTSTART:${stamp(ev.start)}`,
    `DTEND:${stamp(ev.end)}`,
    `SUMMARY:${escText(ev.summary)}`,
    ev.description ? `DESCRIPTION:${escText(ev.description)}` : null,
    ev.location ? `LOCATION:${escText(ev.location)}` : null,
    ev.url ? `URL:${ev.url}` : null,
    ev.organizer ? `ORGANIZER;CN=${escText(ev.organizer.name)}:mailto:${ev.organizer.email}` : null,
    ...(ev.attendees || []).map(a => `ATTENDEE;CN=${escText(a.name)};ROLE=REQ-PARTICIPANT;PARTSTAT=NEEDS-ACTION;RSVP=FALSE:mailto:${a.email}`),
    `STATUS:${method === 'CANCEL' ? 'CANCELLED' : 'CONFIRMED'}`,
    'BEGIN:VALARM', 'TRIGGER:-PT15M', 'ACTION:DISPLAY', 'DESCRIPTION:Call in 15 minutes', 'END:VALARM',
    'END:VEVENT', 'END:VCALENDAR',
  ].filter(Boolean);
  return lines.map(fold).join('\r\n') + '\r\n';
}

// A link that adds the event to Google Calendar in one click (handy in emails).
export function googleAddLink(ev) {
  const q = new URLSearchParams({
    action: 'TEMPLATE', text: ev.summary,
    dates: `${stamp(ev.start)}/${stamp(ev.end)}`,
    details: [ev.description, ev.location].filter(Boolean).join('\n\n'),
    location: ev.location || '',
  });
  return 'https://calendar.google.com/calendar/render?' + q;
}
