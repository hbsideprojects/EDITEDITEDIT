// =========================================================
// Booking page (step 5). Asks the server for free times, shows them in the
// visitor's own time zone, and books the one they confirm.
// =========================================================
(function () {
  const $ = id => document.getElementById(id);
  const params = new URLSearchParams(location.search);
  const token = params.get('t') || '';
  const DOW = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];

  let data = null, slots = [], tz = Intl.DateTimeFormat().resolvedOptions().timeZone || 'Europe/London';
  let byDay = new Map(), month = null, selectedDay = null, chosen = null;

  if (params.get('paid')) { $('progress').hidden = false; $('paid-note').hidden = false; }

  // ---- Dates in the chosen time zone ----
  const dayKey = iso => new Intl.DateTimeFormat('en-CA', { timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date(iso));
  const timeText = iso => new Date(iso).toLocaleTimeString('en-GB', { timeZone: tz, hour: 'numeric', minute: '2-digit', hour12: true }).replace(' ', '').toLowerCase();
  const longDate = key => new Date(key + 'T12:00:00Z').toLocaleDateString('en-GB', { weekday: 'long', day: 'numeric', month: 'long', timeZone: 'UTC' });
  const fullWhen = (start, end) => `${timeText(start)} – ${timeText(end)}, ${new Date(start).toLocaleDateString('en-GB', { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric', timeZone: tz })}`;
  const tzLabel = z => {
    const now = new Date().toLocaleTimeString('en-GB', { timeZone: z, hour: 'numeric', minute: '2-digit', hour12: true }).replace(' ', '').toLowerCase();
    return `${z.replace(/_/g, ' ').replace('/', ' / ')} (${now})`;
  };

  function group() {
    byDay = new Map();
    for (const s of slots) {
      const k = dayKey(s);
      if (!byDay.has(k)) byDay.set(k, []);
      byDay.get(k).push(s);
    }
  }

  // ---- Time zone picker ----
  function fillZones() {
    const sel = $('tz');
    let list = Intl.supportedValuesOf ? Intl.supportedValuesOf('timeZone') : [];
    if (!list.includes(tz)) list = [tz, ...list];
    sel.innerHTML = list.map(z => `<option value="${z}"${z === tz ? ' selected' : ''}>${tzLabel(z)}</option>`).join('');
    sel.onchange = () => {
      tz = sel.value; chosen = null; selectedDay = null;
      group(); renderMonth(); renderTimes(); renderChosen();
    };
  }

  // ---- Month grid ----
  function renderMonth() {
    const [y, m] = month;
    $('month').textContent = new Date(Date.UTC(y, m, 1)).toLocaleDateString('en-GB', { month: 'long', year: 'numeric', timeZone: 'UTC' });
    const first = new Date(Date.UTC(y, m, 1));
    const lead = (first.getUTCDay() + 6) % 7; // Monday first
    const days = new Date(Date.UTC(y, m + 1, 0)).getUTCDate();
    const today = dayKey(new Date().toISOString());
    let html = DOW.map(d => `<span class="dow">${d}</span>`).join('');
    for (let i = 0; i < lead; i++) html += '<span></span>';
    for (let d = 1; d <= days; d++) {
      const key = `${y}-${String(m + 1).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
      const open = byDay.has(key);
      html += `<button type="button" data-day="${key}" class="${open ? 'open' : ''}${key === today ? ' today' : ''}" ${open ? '' : 'disabled'} aria-pressed="${key === selectedDay}" aria-label="${longDate(key)}${open ? ', times free' : ''}">${d}</button>`;
    }
    $('grid').innerHTML = html;
    $('grid').querySelectorAll('button.open').forEach(b => b.onclick = () => { selectedDay = b.dataset.day; chosen = null; renderMonth(); renderTimes(); renderChosen(); });
    const keys = [...byDay.keys()].sort();
    const ym = k => k.slice(0, 7);
    const cur = `${y}-${String(m + 1).padStart(2, '0')}`;
    $('prev').disabled = !keys.length || ym(keys[0]) >= cur;
    $('next').disabled = !keys.length || ym(keys[keys.length - 1]) <= cur;
  }

  function shiftMonth(n) {
    let [y, m] = month;
    m += n; if (m < 0) { m = 11; y--; } if (m > 11) { m = 0; y++; }
    month = [y, m]; renderMonth();
  }

  // ---- Times for the chosen day ----
  function renderTimes() {
    const area = document.querySelector('.book-cal-area');
    if (!selectedDay || !byDay.has(selectedDay)) { $('times').hidden = true; area.classList.remove('has-times'); return; }
    $('times').hidden = false; area.classList.add('has-times');
    $('day-title').textContent = longDate(selectedDay);
    $('slot-list').innerHTML = byDay.get(selectedDay).map(s => `
      <div class="book-slot${s === chosen ? ' is-chosen' : ''}">
        <button type="button" class="time" data-slot="${s}">${timeText(s)}</button>
        ${s === chosen ? `<button type="button" class="confirm" id="confirm">${data.booking ? 'Move call' : 'Confirm'}</button>` : ''}
      </div>`).join('');
    $('slot-list').querySelectorAll('.time').forEach(b => b.onclick = () => { chosen = b.dataset.slot; renderTimes(); renderChosen(); });
    const c = $('confirm');
    if (c) { c.onclick = book; c.focus(); }
  }

  function renderChosen() {
    if (!chosen) { $('chosen-row').hidden = true; return; }
    const end = new Date(new Date(chosen).getTime() + data.callMinutes * 60e3).toISOString();
    $('chosen').textContent = fullWhen(chosen, end);
    $('chosen-row').hidden = false;
  }

  // ---- Booking ----
  async function book() {
    const c = $('confirm'); c.disabled = true; c.textContent = 'Booking…';
    status('');
    try {
      const res = await fetch('/api/booking', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ t: token, start: chosen, tz }) });
      const d = await res.json();
      if (!res.ok) throw new Error(d.error || 'Something went wrong.');
      $('pick').hidden = true; $('done').hidden = false;
      $('done-when').textContent = fullWhen(d.booking.start, d.booking.end);
      const due = d.booking.deliverBy ? new Date(d.booking.deliverBy + 'T12:00:00Z').toLocaleDateString('en-GB', { weekday: 'long', day: 'numeric', month: 'long', timeZone: 'UTC' }) : null;
      $('done-text').textContent = `We've emailed your invite (with the video link) to the address you ordered with. ${due ? `Your ${data.plan === 'double' ? 'statement and audit report arrive' : 'new statement arrives'} by ${due}.` : ''}`;
      $('progress').querySelectorAll('li').forEach(li => { li.className = 'is-done'; });
    } catch (err) {
      status(err.message, true);
      c.disabled = false; c.textContent = 'Confirm';
      if (/gone/.test(err.message)) reload();
    }
  }

  function status(text, bad) { const s = $('status'); s.textContent = text; s.className = 'book-status' + (bad ? ' bad' : ''); }

  function stop(text) {
    $('loading').hidden = true;
    $('pick').innerHTML = `<h2>Book your call</h2><p>${text}</p>`;
  }

  async function reload() {
    const res = await fetch('/api/booking?t=' + encodeURIComponent(token));
    data = await res.json().catch(() => ({ error: 'Could not load.' }));
    $('loading').hidden = true;
    if (!res.ok) { $('card').hidden = false; stop(data.error || 'This link does not work.'); return; }

    $('pkg').textContent = data.pkg;
    $('call-title').textContent = `${data.callMinutes}-minute call`;
    $('len').textContent = `${data.callMinutes} min`;
    $('about').textContent = data.results
      ? `Hi ${data.first}. A ${data.callMinutes}-minute video call with the EDIT team, to go through your ${data.plan === 'double' ? 'new statement and audit report' : 'website audit report'} together.`
      : `Hi ${data.first}. A ${data.callMinutes}-minute video call with ${data.who}, to talk through your work and what you want from it.` +
        ` Your ${data.plan === 'double' ? 'statement and audit report arrive' : 'new statement arrives'} within ${data.deliverDays} days of the call.`;
    $('tz-row').hidden = false; $('tz-name').textContent = tz.replace(/_/g, ' ');

    if (data.booking) {
      $('current').hidden = false;
      $('current').textContent = `Your call is booked for ${fullWhen(data.booking.start, data.booking.end)}.` +
        (data.canChange ? ' To move it, pick a new time.' : ` It's less than ${data.noticeHours} hours away, so to change it please email us.`);
      $('pick-title').textContent = 'Pick a new time';
    }
    if (data.notBookable) return stop(data.message);
    if (data.booking && !data.canChange) return stop('See you on the call.');
    if (data.notReady) return stop('Online booking is not open yet. Email <a href="mailto:words@editeditedit.com">words@editeditedit.com</a> and we\'ll find a time with you.');

    slots = data.slots || [];
    if (!slots.length) return stop('There are no free times in the next few weeks. Email <a href="mailto:words@editeditedit.com">words@editeditedit.com</a> and we\'ll find one.');
    group();
    const firstKey = [...byDay.keys()].sort()[0];
    month = [+firstKey.slice(0, 4), +firstKey.slice(5, 7) - 1];
    renderMonth(); renderTimes();
  }

  $('prev').onclick = () => shiftMonth(-1);
  $('next').onclick = () => shiftMonth(1);
  fillZones();
  $('tz').addEventListener('change', () => { $('tz-name').textContent = tz.replace(/_/g, ' '); });
  if (!/^[0-9a-f]{48}$/.test(token)) { $('loading').hidden = true; stop('This booking link is not complete. Use the button in your email, or email words@editeditedit.com.'); }
  else reload();
})();
