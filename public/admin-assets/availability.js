// Admin dashboard, Availability tab: block out days or times for each person.
// Blocks are kept by the website (not in Google Calendar) and hide those
// times on the booking page. They can repeat every week.
(function () {
  const box = document.getElementById('avail-blocks');
  const h = s => String(s == null ? '' : s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  let data = null, loading = false;
  const today = new Date().toLocaleDateString('en-CA', { timeZone: 'Europe/London' });

  const fmtDay = (iso, tz = 'UTC') => new Date(iso.length > 10 ? iso : iso + 'T12:00:00Z').toLocaleDateString('en-GB', { weekday: 'short', day: 'numeric', month: 'short', timeZone: iso.length > 10 ? tz : 'UTC' });
  const fmtTime = (iso, tz) => new Date(iso).toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit', timeZone: tz });
  const dayKey = (iso, tz) => new Date(iso).toLocaleDateString('en-CA', { timeZone: tz });

  const WD = iso => new Date(iso + 'T12:00:00Z').toLocaleDateString('en-GB', { weekday: 'long', timeZone: 'UTC' });
  function blockText(b) {
    const time = b.allDay ? 'all day' : `${b.from}–${b.to}`;
    if (b.repeat === 'weekly') {
      const days = b.end && b.end !== b.start ? `${WD(b.start)} to ${WD(b.end)}` : WD(b.start);
      return `Every ${days}, ${time} · from ${fmtDay(b.start)}${b.until ? ` until ${fmtDay(b.until)}` : ''}`;
    }
    const days = b.end && b.end !== b.start ? `${fmtDay(b.start)} to ${fmtDay(b.end)}` : fmtDay(b.start);
    return `${days}, ${time}`;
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
    return `<div class="card" data-avail="${id}">
      <h2>${h(x.name)}</h2><p class="help">Times in ${h(tz.replace('_', ' '))}. Blocked times only hide call slots on the booking page; nothing is added to ${h(x.name)}'s Google Calendar.</p>
      <div class="block-form">
        <label>From<input type="date" name="startDate" value="${today}" min="${today}"></label>
        <label>To<input type="date" name="endDate" value="${today}" min="${today}"></label>
        <label class="check"><input type="checkbox" name="allDay" checked> All day</label>
        <label class="times" hidden>From<input type="time" name="from" value="09:00" step="900"></label>
        <label class="times" hidden>To<input type="time" name="to" value="13:00" step="900"></label>
        <label>Repeat<select name="repeat"><option value="none">Just once</option><option value="weekly">Every week</option></select></label>
        <label class="until" hidden>Until (optional)<input type="date" name="until" min="${today}"></label>
        <label>Note (optional)<input type="text" name="note" maxlength="80" placeholder="e.g. school run, holiday"></label>
        <button type="button" class="pill small fwd" data-add>Block out</button>
      </div>
      <p class="msg" role="status"></p>
      <h3>Blocked from here</h3>
      ${x.blocks.length ? `<ul class="status-list">${x.blocks.map(b => `<li>${h(blockText(b))}${b.note ? ` · ${h(b.note)}` : ''} <button type="button" class="link-btn" data-del="${h(b.id)}">Remove</button></li>`).join('')}</ul>` : '<p class="help">None yet.</p>'}
      <details><summary>Also busy in Google Calendar, next ${data.days} days</summary>${x.busy ? busyList(x.busy, tz) : `<p class="help">${h(x.busyNote || '')}</p>`}</details>
    </div>`;
  }

  function render() {
    if (data.error) { box.innerHTML = `<div class="card"><h2>Block out time</h2><p class="admin-error">${h(data.error)}</p></div>`; return; }
    box.innerHTML = `<h2 class="section-title">Block out time</h2>
      <p class="help">Days or hours when no calls can be booked, once or every week. Anything busy in your Google Calendar is also hidden automatically. For a holiday that should also pause new orders, add an all-day "EDIT pause" event in Google Calendar.</p>
      <div class="hosts">${Object.entries(data.hosts).map(([id, x]) => hostPanel(id, x)).join('')}</div>`;
    box.querySelectorAll('[data-avail]').forEach(el => {
      const id = el.dataset.avail;
      const all = el.querySelector('[name=allDay]');
      const start = el.querySelector('[name=startDate]'), end = el.querySelector('[name=endDate]');
      start.onchange = () => { if (end.value < start.value) end.value = start.value; end.min = start.value; };
      all.onchange = () => el.querySelectorAll('.times').forEach(t => { t.hidden = all.checked; });
      const rp = el.querySelector('[name=repeat]');
      rp.onchange = () => { el.querySelector('.until').hidden = rp.value !== 'weekly'; };
      el.querySelector('[data-add]').onclick = async e => {
        const msg = el.querySelector('.msg'); e.target.disabled = true; msg.textContent = 'Saving…';
        const body = { host: id, startDate: start.value, endDate: end.value, allDay: all.checked,
          from: el.querySelector('[name=from]').value, to: el.querySelector('[name=to]').value, note: el.querySelector('[name=note]').value,
          repeat: rp.value, until: el.querySelector('[name=until]').value };
        const r = await fetch('/admin/api/availability/block', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
        const d = await r.json().catch(() => ({}));
        if (!r.ok) { msg.textContent = d.error || 'Could not add.'; e.target.disabled = false; return; }
        load(true);
      };
      el.querySelectorAll('[data-del]').forEach(b => b.onclick = async () => {
        if (!confirm('Remove this blocked time?')) return;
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
    data = await r.json().catch(() => ({ error: 'Could not load.' }));
    if (!r.ok && !data.error) data = { error: 'Could not load.' };
    render();
  }

  window.EDIT_AVAIL = { load };
  if (location.hash === '#avail') load();
})();
