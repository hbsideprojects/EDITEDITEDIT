// Admin dashboard, Availability tab: one "Time off" list for Hugo and/or
// Cameron. Kept by the website (not in Google Calendar): hides those times
// on the booking page, can repeat every week, and can pause new orders.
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
    const time = b.allDay ? 'all day' : `${b.from}–${b.to}${tzText(b)}`;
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

  function whoText(who) {
    const ids = Object.keys(data.hosts);
    if (ids.every(id => who.includes(id))) return 'Both';
    return who.map(id => data.hosts[id] ? data.hosts[id].name : id).join(' & ');
  }
  function tzText(b) {
    if (b.allDay || !b.tz) return '';
    return b.tz === 'Europe/London' ? ' UK time' : b.tz === 'America/New_York' ? ' New York time' : ' ' + b.tz.replace('_', ' ');
  }
  const PLAN = { edit: 'the Edit', audit: 'the Audit', double: 'the Double' };
  function pausedPlansFor(who) {
    return Object.entries(data.plans).filter(([, ids]) => ids.some(id => who.includes(id))).map(([p]) => PLAN[p]);
  }
  const isPast = b => (b.repeat === 'weekly' ? (b.until && b.until < today) : (b.end || b.start) < today);

  function busyPanel(id, x) {
    return `<details class="card busy-card"><summary><b>${h(x.name)}</b>: also busy in Google Calendar, next ${data.days} days</summary>
      ${x.busy ? busyList(x.busy, x.timeZone) : `<p class="help">${h(x.busyNote || '')}</p>`}</details>`;
  }

  function render() {
    if (data.error) { box.innerHTML = `<div class="card"><h2>Time off</h2><p class="admin-error">${h(data.error)}</p></div>`; return; }
    const ids = Object.keys(data.hosts);
    const list = data.timeoff.filter(b => !isPast(b));
    box.innerHTML = `<h2 class="section-title">Time off: art fairs, projects &amp; holidays</h2>
      <p class="help">Days or hours when no calls can be booked, for one of you or both, once or every week. It only changes the booking page; nothing is added to your Google Calendars. Anything already busy in your Google Calendar is hidden automatically too.</p>
      <div class="card" id="to-form">
        <div class="block-form">
          <label>Who<select name="who"><option value="both">Both of us</option>${ids.map(id => `<option value="${id}">${h(data.hosts[id].name)}</option>`).join('')}</select></label>
          <label>Note (optional)<input type="text" name="note" maxlength="80" placeholder="e.g. AAF Battersea, holiday, school run"></label>
          <label>From<input type="date" name="startDate" value="${today}" min="${today}"></label>
          <label>To<input type="date" name="endDate" value="${today}" min="${today}"></label>
          <label class="check"><input type="checkbox" name="allDay" checked> All day</label>
          <span></span>
          <label class="times" hidden>From<input type="time" name="from" value="09:00" step="900"></label>
          <label class="times" hidden>To<input type="time" name="to" value="13:00" step="900"></label>
          <label>Repeat<select name="repeat"><option value="none">Just once</option><option value="weekly">Every week</option></select></label>
          <label class="until" hidden>Until (optional)<input type="date" name="until" min="${today}"></label>
        </div>
        <p class="help times-note" hidden></p>
        <label class="check pause-row"><input type="checkbox" name="pauseOrders"> Also pause new orders from ${h(data.pauseDaysBefore)} days before until it ends <span class="help pause-which"></span></label>
        <p><button type="button" class="pill small fwd" data-add>Add time off</button> <span class="msg" role="status"></span></p>
      </div>
      <div class="card">
        <h2>Coming up</h2>
        ${list.length ? `<ul class="status-list">${list.map(b => `<li><b>${h(whoText(b.who))}</b> · ${h(blockText(b))}${b.note ? ` · ${h(b.note)}` : ''}${b.pauseOrders ? ' · <span class="tag">orders paused</span>' : ''} <button type="button" class="link-btn" data-del="${h(b.id)}">Remove</button></li>`).join('')}</ul>` : '<p class="help">Nothing booked off.</p>'}
      </div>
      <div class="hosts">${Object.entries(data.hosts).map(([id, x]) => busyPanel(id, x)).join('')}</div>`;

    const el = box.querySelector('#to-form');
    const q = n => el.querySelector(`[name=${n}]`);
    const all = q('allDay'), start = q('startDate'), end = q('endDate'), rp = q('repeat'), who = q('who');
    const sync = () => {
      el.querySelectorAll('.times').forEach(t => { t.hidden = all.checked; });
      el.querySelector('.until').hidden = rp.value !== 'weekly';
      const ids2 = who.value === 'both' ? ids : [who.value];
      const note = el.querySelector('.times-note');
      note.hidden = all.checked;
      note.textContent = who.value === 'both' ? 'Times are in UK time.' : `Times are in ${data.hosts[who.value].name}'s time (${data.hosts[who.value].timeZone.replace('_', ' ')}).`;
      el.querySelector('.pause-row').hidden = rp.value === 'weekly';
      el.querySelector('.pause-which').textContent = `(${pausedPlansFor(ids2).join(', ')})`;
    };
    start.onchange = () => { if (end.value < start.value) end.value = start.value; end.min = start.value; };
    [all, rp, who].forEach(x => x.onchange = sync);
    sync();
    el.querySelector('[data-add]').onclick = async e => {
      const msg = el.querySelector('.msg'); e.target.disabled = true; msg.textContent = 'Saving…';
      const body = { who: who.value, startDate: start.value, endDate: end.value, allDay: all.checked,
        from: q('from').value, to: q('to').value, note: q('note').value,
        repeat: rp.value, until: q('until').value, pauseOrders: q('pauseOrders').checked };
      const r = await fetch('/admin/api/availability/block', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
      const d = await r.json().catch(() => ({}));
      if (!r.ok) { msg.textContent = d.error || 'Could not add.'; e.target.disabled = false; return; }
      load(true);
    };
    box.querySelectorAll('[data-del]').forEach(b => b.onclick = async () => {
      if (!confirm('Remove this time off?')) return;
      b.disabled = true;
      const r = await fetch('/admin/api/availability/block', { method: 'DELETE', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ id: b.dataset.del }) });
      const d = await r.json().catch(() => ({}));
      if (!r.ok) { alert(d.error || 'Could not remove.'); b.disabled = false; return; }
      load(true);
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
