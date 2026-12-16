// Admin dashboard, Availability tab: block out days or times for each person.
// Blocks are written into their Google Calendar as busy events.
(function () {
  const box = document.getElementById('avail-blocks');
  const h = s => String(s == null ? '' : s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  let data = null, loading = false;
  const today = new Date().toLocaleDateString('en-CA', { timeZone: 'Europe/London' });

  const fmtDay = (iso, tz) => new Date(iso.length > 10 ? iso : iso + 'T12:00:00Z').toLocaleDateString('en-GB', { weekday: 'short', day: 'numeric', month: 'short', timeZone: iso.length > 10 ? tz : 'UTC' });
  const fmtTime = (iso, tz) => new Date(iso).toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit', timeZone: tz });
  const dayKey = (iso, tz) => new Date(iso).toLocaleDateString('en-CA', { timeZone: tz });

  function blockText(b, tz) {
    if (b.allDay) return b.start === b.end ? `${fmtDay(b.start, tz)} (all day)` : `${fmtDay(b.start, tz)} to ${fmtDay(b.end, tz)} (all day)`;
    return `${fmtDay(b.start, tz)}, ${fmtTime(b.start, tz)}–${fmtTime(b.end, tz)}`;
  }

  function busyList(busy, tz) {
    const days = new Map();
    for (const b of busy) {
      const k = dayKey(b.start, tz);
      if (!days.has(k)) days.set(k, []);
      days.get(k).push(`${fmtTime(b.start, tz)}–${fmtTime(b.end, tz)}`);
    }
    if (!days.size) return '<p class="help">Nothing busy in the next three weeks.</p>';
    return `<ul class="status-list">${[...days].map(([k, t]) => `<li><b>${h(fmtDay(k, tz))}</b> ${h(t.join(', '))}</li>`).join('')}</ul>`;
  }

  function hostPanel(id, x) {
    const tz = x.timeZone;
    if (!x.connected) return `<div class="card"><h2>${h(x.name)}</h2><p class="admin-error">${h(x.reason || 'Not connected.')}</p></div>`;
    return `<div class="card" data-avail="${id}">
      <h2>${h(x.name)}</h2><p class="help">Times in ${h(tz.replace('_', ' '))}. Blocks go into ${h(x.name)}'s Google Calendar as busy events, so no calls can be booked then.</p>
      <div class="block-form">
        <label>From<input type="date" name="startDate" value="${today}" min="${today}"></label>
        <label>To<input type="date" name="endDate" value="${today}" min="${today}"></label>
        <label class="check"><input type="checkbox" name="allDay" checked> All day</label>
        <label class="times" hidden>From<input type="time" name="from" value="09:00" step="900"></label>
        <label class="times" hidden>To<input type="time" name="to" value="13:00" step="900"></label>
        <label>Note (optional)<input type="text" name="note" maxlength="80" placeholder="e.g. dentist, holiday"></label>
        <button type="button" class="pill small fwd" data-add>Block out</button>
      </div>
      <p class="msg" role="status"></p>
      <h3>Blocked from here</h3>
      ${x.blocks.length ? `<ul class="status-list">${x.blocks.map(b => `<li>${h(blockText(b, tz))}${b.summary.includes(':') ? ` · ${h(b.summary.split(':').slice(1).join(':').trim())}` : ''} <button type="button" class="link-btn" data-del="${h(b.id)}">Remove</button></li>`).join('')}</ul>` : '<p class="help">None yet.</p>'}
      <details><summary>Busy in Google Calendar, next ${data.days} days</summary>${busyList(x.busy, tz)}</details>
    </div>`;
  }

  function render() {
    if (!data.ready) { box.innerHTML = `<div class="card"><h2>Block out time</h2><p class="admin-error">${h(data.reason)}</p></div>`; return; }
    box.innerHTML = `<h2 class="section-title">Block out time</h2>
      <p class="help">Days off or busy hours for calls. You can also just add an event in your own Google Calendar: the booking page sees it either way. For a holiday that should also pause new orders, add an all-day "EDIT pause" event instead.</p>
      <div class="hosts">${Object.entries(data.hosts).map(([id, x]) => hostPanel(id, x)).join('')}</div>`;
    box.querySelectorAll('[data-avail]').forEach(el => {
      const id = el.dataset.avail;
      const all = el.querySelector('[name=allDay]');
      const start = el.querySelector('[name=startDate]'), end = el.querySelector('[name=endDate]');
      start.onchange = () => { if (end.value < start.value) end.value = start.value; end.min = start.value; };
      all.onchange = () => el.querySelectorAll('.times').forEach(t => { t.hidden = all.checked; });
      el.querySelector('[data-add]').onclick = async e => {
        const msg = el.querySelector('.msg'); e.target.disabled = true; msg.textContent = 'Adding to Google Calendar…';
        const body = { host: id, startDate: start.value, endDate: end.value, allDay: all.checked,
          from: el.querySelector('[name=from]').value, to: el.querySelector('[name=to]').value, note: el.querySelector('[name=note]').value };
        const r = await fetch('/admin/api/availability/block', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
        const d = await r.json().catch(() => ({}));
        if (!r.ok) { msg.textContent = d.error || 'Could not add.'; e.target.disabled = false; return; }
        load(true);
      };
      el.querySelectorAll('[data-del]').forEach(b => b.onclick = async () => {
        if (!confirm('Remove this block from the Google Calendar?')) return;
        b.disabled = true;
        const r = await fetch('/admin/api/availability/block', { method: 'DELETE', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ host: id, id: b.dataset.del }) });
        const d = await r.json().catch(() => ({}));
        if (!r.ok) { alert(d.error || 'Could not remove.'); b.disabled = false; return; }
        load(true);
      });
    });
  }

  async function load(force) {
    if (loading || (data && !force)) return;
    loading = true;
    if (!data) box.innerHTML = '<p>Loading calendars…</p>';
    const r = await fetch('/admin/api/availability');
    loading = false;
    if (r.status === 401) { location.href = '/admin'; return; }
    data = await r.json().catch(() => ({ ready: false, reason: 'Could not load.' }));
    if (!r.ok && !data.reason) data = { ready: false, reason: data.error || 'Could not load.' };
    render();
  }

  window.EDIT_AVAIL = { load };
  if (location.hash === '#avail') load();
})();
