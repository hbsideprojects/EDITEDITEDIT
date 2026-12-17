// Admin dashboard: loads the booking settings, lets Hugo change them, saves them.
(function () {
  const root = document.getElementById('app');
  root.innerHTML = `<nav class="tabs" aria-label="Dashboard sections">
      <button type="button" data-tab="clients" aria-pressed="true">Clients</button>
      <button type="button" data-tab="avail" aria-pressed="false">Availability</button>
      <button type="button" data-tab="settings" aria-pressed="false">Settings</button></nav>
    <div id="clients-view" data-view="clients"><p>Loading clients…</p></div>
    <div id="avail-view" data-view="avail" hidden><div id="avail-blocks"></div><div id="avail-hosts"></div></div>
    <div id="settings-view" data-view="settings" hidden></div>`;
  const app = document.getElementById('settings-view');
  const hostsBox = document.getElementById('avail-hosts');
  const show = tab => {
    root.querySelectorAll('[data-tab]').forEach(x => x.setAttribute('aria-pressed', x.dataset.tab === tab));
    root.querySelectorAll('[data-view]').forEach(v => { v.hidden = v.dataset.view !== tab; });
    if (tab === 'avail' && window.EDIT_AVAIL) window.EDIT_AVAIL.load();
    history.replaceState(null, '', '#' + tab);
  };
  root.querySelectorAll('[data-tab]').forEach(b => b.onclick = () => show(b.dataset.tab));
  if (['avail', 'settings'].includes(location.hash.slice(1))) setTimeout(() => show(location.hash.slice(1)), 0);
  const DAYS = ['mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun'];
  const PLANS = { edit: 'the Edit', audit: 'the Audit', double: 'the Double' };
  let S = null, robot = null;

  const h = s => String(s == null ? '' : s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const zones = (Intl.supportedValuesOf ? Intl.supportedValuesOf('timeZone') : ['Europe/London', 'America/New_York']);

  async function load() {
    const r = await fetch('/admin/api/settings');
    if (r.status === 401) { location.href = '/admin'; return; }
    const d = await r.json();
    S = d.settings; robot = d.robotEmail;
    render();
  }

  function num(label, key, help) {
    return `<label>${label}<input type="number" data-k="${key}" value="${h(S[key])}">${help ? `<small style="font-weight:400;color:#6d685e">${help}</small>` : ''}</label>`;
  }

  function hostCard(id, x) {
    return `<div class="card" data-host="${id}">
      <h2>${h(x.name)}'s calls</h2>
      <p class="help">Used for: ${Object.entries(S.plans).filter(([, ids]) => ids.includes(id)).map(([p]) => PLANS[p]).join(', ')}.</p>
      <label>Google Calendar ID<input type="text" data-h="calendarId" value="${h(x.calendarId)}" placeholder="name@gmail.com"></label>
      <label>Time zone<select data-h="timeZone">${zones.map(z => `<option${z === x.timeZone ? ' selected' : ''}>${h(z)}</option>`).join('')}</select></label>
      <label>Video link for calls (Teams, Zoom or Meet)<input type="url" data-h="videoLink" value="${h(x.videoLink)}" placeholder="https://teams.microsoft.com/…"></label>
      <p style="font-weight:500;margin:.8rem 0 .3rem">Working hours, in ${h(x.timeZone)}</p>
      <p class="help" style="margin:0 0 .5rem;font-size:.8rem;color:#6d685e">Like 09:00-17:00, or 09:00-12:00, 14:00-17:00. Leave empty for a day off.</p>
      <div class="hours">${DAYS.map(d => `<label><span style="width:2.4rem">${d}</span><input type="text" data-day="${d}" value="${h((x.hours || {})[d])}"></label>`).join('')}</div>
    </div>`;
  }

  function render() {
    app.innerHTML = `
    <div class="card"><h2>Call settings</h2>
      <p class="help">These apply to every call booked on the website.</p>
      <div class="grid">
        ${num('Call length (minutes)', 'callMinutes')}
        ${num('Notice needed (hours)', 'noticeHours', 'No calls sooner than this.')}
        ${num('Booking window (days ahead)', 'daysAhead', 'Up to 90.')}
        ${num('Gap around other events (minutes)', 'gapMinutes')}
        ${num('A call can start every (minutes)', 'stepMinutes')}
        ${num('Work due (days after the call)', 'deliverDays', 'The Edit and the Double.')}
        ${num('Pause new orders (days before time off)', 'pauseDaysBefore', 'For time off ticked "pause new orders" (Availability tab).')}
      </div>
      <label>Google Calendar pause word<input type="text" data-k="pauseKeyword" value="${h(S.pauseKeyword)}"><small style="font-weight:400;color:#6d685e">Optional shortcut: an all-day event with this title in someone's Google Calendar (one day or several, e.g. Mon to Fri) works like time off with "pause new orders" ticked. Usually easier to use Time off on the Availability tab.</small></label>
    </div>
    <div class="card"><h2>Check the connection</h2>
      <p class="help">${robot ? `Service account: <code>${h(robot)}</code>. Each calendar must be shared with this address ("Make changes to events").` : 'Google is not connected yet: add the GOOGLE_SERVICE_ACCOUNT secret in Cloudflare.'}</p>
      <button type="button" class="pill" id="check">Test calendars and show next free times</button>
      <div id="check-out"></div>
    </div>
    <div class="savebar"><span class="msg" id="msg"></span><button type="button" class="pill" id="save" style="background:var(--yellow)">Save changes</button></div>`;

    hostsBox.innerHTML = `<h2 class="section-title">Working hours</h2>
      <p class="help">The hours each person is normally open to calls, every week. Calls can only be booked inside these hours; anything outside them is never offered. Fairs, holidays and other days off go in "Time off" above.</p>
      <div class="hosts">${Object.entries(S.hosts).map(([id, x]) => hostCard(id, x)).join('')}</div>
      <p><button type="button" class="pill" id="save2" style="background:var(--yellow)">Save working hours</button> <span class="msg" id="msg2"></span></p>`;
    hostsBox.querySelector('#save2').onclick = () => save(hostsBox.querySelector('#msg2'));
    app.querySelector('#save').onclick = () => save(app.querySelector('#msg'));
    app.querySelector('#check').onclick = runCheck;
  }

  function collect() {
    app.querySelectorAll('[data-k]').forEach(i => { S[i.dataset.k] = i.type === 'number' ? Number(i.value) : i.value.trim(); });
    document.querySelectorAll('[data-host]').forEach(card => {
      const x = S.hosts[card.dataset.host];
      card.querySelectorAll('[data-h]').forEach(i => { x[i.dataset.h] = i.type === 'checkbox' ? i.checked : i.value.trim(); });
      card.querySelectorAll('[data-day]').forEach(i => { x.hours[i.dataset.day] = i.value.trim(); });
    });
  }

  async function save(msg) {
    collect();
    msg.className = 'msg'; msg.textContent = 'Saving…';
    const r = await fetch('/admin/api/settings', { method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify(S) });
    const d = await r.json().catch(() => ({}));
    if (r.status === 401) { location.href = '/admin'; return; }
    if (!r.ok) { msg.className = 'msg bad'; msg.textContent = (d.errors || [d.error || 'Could not save.']).join(' '); return; }
    const which = msg.id;
    S = d.settings; render();
    const m = document.getElementById(which); m.className = 'msg ok'; m.textContent = 'Saved. The website uses the new settings within a minute.';
  }

  async function runCheck() {
    const out = app.querySelector('#check-out');
    out.innerHTML = '<p>Checking…</p>';
    const d = await fetch('/admin/api/check').then(r => r.json()).catch(() => null);
    if (!d) { out.innerHTML = '<p class="admin-error">Check failed.</p>'; return; }
    const fmt = (iso, tz) => new Date(iso).toLocaleString('en-GB', { weekday: 'short', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit', timeZone: tz });
    out.innerHTML = `<ul class="status-list">
      ${Object.entries(d.hosts).map(([id, v]) => `<li><b>${h(S.hosts[id].name)}'s calendar:</b> ${h(v)}</li>`).join('')}
      ${Object.entries(d.plans).map(([p, v]) => `<li><b>${PLANS[p]}:</b> ${v.error ? h(v.error) : `${v.count} free times. Next: ${v.next.map(x => h(fmt(x, 'Europe/London'))).join(' · ') || 'none'} (UK time)`}</li>`).join('')}
    </ul>`;
  }

  load();
  window.EDIT_ADMIN = { h, hosts: () => S && S.hosts };
})();
