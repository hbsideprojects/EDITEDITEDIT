// Admin dashboard, Clients tab: progress bar per client, move them along,
// and send the finished work (which emails the artist).
(function () {
  const view = document.getElementById('clients-view');
  const PKG = { edit: 'Edit', audit: 'Audit', double: 'Double' };
  const h = s => String(s == null ? '' : s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  let data = null, show = 'active', open = null;

  const today = new Date().toLocaleDateString('en-CA', { timeZone: 'Europe/London' });
  const dateText = d => d ? new Date(d.length > 10 ? d : d + 'T12:00:00Z').toLocaleDateString('en-GB', { weekday: 'short', day: 'numeric', month: 'short', timeZone: d.length > 10 ? 'Europe/London' : 'UTC' }) : '';
  const timeText = d => new Date(d).toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit', timeZone: 'Europe/London' });
  const daysTo = d => Math.round((new Date(d + 'T12:00:00Z') - new Date(today + 'T12:00:00Z')) / 864e5);
  const label = (c, st) => (data.labels[c.plan] || {})[st] || st;

  async function load() {
    const r = await fetch('/admin/api/clients');
    if (r.status === 401) { location.href = '/admin'; return; }
    const d = await r.json().catch(() => ({ error: 'Could not load.' }));
    if (!r.ok) { view.innerHTML = `<p class="admin-error">${h(d.error)}</p>`; return; }
    data = d; render();
  }

  function card(c) {
    const stages = data.stages[c.plan];
    const i = stages.indexOf(c.status);
    const pct = Math.round((Math.max(i, 0) / (stages.length - 1)) * 100);
    const done = c.status === 'Delivered';
    let due = '';
    if (c.deliverBy && !done) {
      const n = daysTo(c.deliverBy);
      due = `<span class="due ${n < 0 ? 'late' : n <= 2 ? 'soon' : ''}">Deliver by ${h(dateText(c.deliverBy))} · ${n < 0 ? `${-n} day${n === -1 ? '' : 's'} late` : n === 0 ? 'today' : `${n} day${n === 1 ? '' : 's'} left`}</span>`;
    } else if (!c.deliverBy && !done && c.plan !== 'audit') due = '<span class="due">Deliver by: set when the call is booked</span>';
    const prev = i > 0 ? stages[i - 1] : null, next = i >= 0 && i < stages.length - 1 ? stages[i + 1] : null;
    return `<article class="client" data-id="${c.id}">
      <header><strong>${h(c.name)}</strong><span class="pkg pkg-${c.plan}">${PKG[c.plan]}</span>
        <span class="links"><a href="${h(c.notion)}" target="_blank" rel="noopener">Notion</a>${c.filesUrl ? ` · <a href="${h(c.filesUrl)}" target="_blank" rel="noopener">Order files</a>` : ''}</span></header>
      <div class="bar" role="progressbar" aria-valuenow="${pct}" aria-valuemin="0" aria-valuemax="100" aria-label="Progress"><span style="width:${pct}%"></span></div>
      <ol class="stages">${stages.map((st, k) => `${k ? '<li class="arrow" aria-hidden="true">→</li>' : ''}<li class="${k < i ? 'done' : k === i ? 'now' : ''}">${h(label(c, st))}</li>`).join('')}</ol>
      ${c.invited && c.status === 'Second check' ? `<p class="meta"><span class="due soon">Call invite sent ${h(dateText(c.invited))} · waiting for them to book</span></p>` : ''}
      <p class="meta">${h(c.email)} · ordered ${h(dateText(c.ordered))}${c.call ? ` · call ${h(dateText(c.call))} ${h(timeText(c.call))}` : ''}${c.deliveredOn ? ` · delivered ${h(dateText(c.deliveredOn))}` : ''} ${due}</p>
      <div class="actions">
        ${prev ? `<button type="button" class="pill small" data-move="${h(prev)}">← ${h(label(c, prev))}</button>` : ''}
        ${next === 'Report call booked' ? `<button type="button" class="pill small fwd" data-invite>${c.invited ? 'Send the call invite again' : 'Email: report ready, book your call →'}</button>
          <button type="button" class="link-btn" style="color:inherit" data-move="${h(next)}">Mark call as booked (arranged by email)</button>` : ''}
        ${next && next !== 'Delivered' && next !== 'Report call booked' ? `<button type="button" class="pill small fwd" data-move="${h(next)}">Move to ${h(label(c, next))} →</button>` : ''}
        ${next === 'Delivered' ? `<button type="button" class="pill small fwd" data-deliver>Deliver and email the artist →</button>` : ''}
      </div>
      ${open === c.id ? (next === 'Report call booked' ? invitePanel(c) : deliverPanel(c)) : ''}
    </article>`;
  }

  function deliverPanel(c) {
    const what = { edit: 'the new statement', audit: 'the audit report (PDF)', double: 'the new statement and the audit report' }[c.plan];
    return `<div class="deliver">
      <label>Attach ${what}<input type="file" name="files" multiple accept=".pdf,.doc,.docx,.txt,.rtf,.pages,.odt"></label>
      <label>A personal line (optional)<textarea name="note" rows="3" placeholder="e.g. It was lovely talking to you about the new series. (Hi and the sign-off are added for you.)"></textarea></label>
      <p class="help">Hugo and Cameron get a copy (BCC).</p>
      <div class="actions"><button type="button" class="pill small" data-preview>Preview email</button>
      <button type="button" class="pill small send" data-send>Send to ${h(c.email)} and mark Delivered</button>
      <button type="button" class="link-btn" data-cancel>Cancel</button></div>
      <iframe class="preview" title="Email preview" sandbox hidden></iframe>
      <p class="msg" role="status"></p>
    </div>`;
  }

  function invitePanel(c) {
    return `<div class="deliver">
      <p class="help" style="margin-top:0">Emails ${h(c.email)} that ${c.plan === 'double' ? 'the statement and report are' : 'the report is'} ready, with a button to book a 30-minute call${c.plan === 'double' ? ' (times when Hugo and Cameron are both free)' : ''}. No attachment: you share it on the call, then send it with "Deliver". Their booking moves them to <b>Report call</b> automatically.</p>
      <label>A personal line (optional)<textarea name="note" rows="3" placeholder="Usually leave empty. Hi, the main message and the sign-off are added for you."></textarea></label>
      <div class="actions"><button type="button" class="pill small" data-preview="invite">Preview email</button>
      <button type="button" class="pill small send" data-send-invite>Send to ${h(c.email)}</button>
      <button type="button" class="link-btn" data-cancel>Cancel</button></div>
      <iframe class="preview" title="Email preview" sandbox hidden></iframe>
      <p class="msg" role="status"></p>
    </div>`;
  }

  function render() {
    const active = data.clients.filter(c => c.status !== 'Delivered')
      .sort((a, b) => (a.deliverBy || '9999').localeCompare(b.deliverBy || '9999'));
    const delivered = data.clients.filter(c => c.status === 'Delivered');
    const list = show === 'active' ? active : delivered;
    view.innerHTML = `<div class="card"><div class="client-tabs">
        <button type="button" data-show="active" aria-pressed="${show === 'active'}">In progress (${active.length})</button>
        <button type="button" data-show="delivered" aria-pressed="${show === 'delivered'}">Delivered (${delivered.length})</button>
        <button type="button" class="link-btn" data-reload style="margin-left:auto;color:inherit">Refresh</button></div>
      ${list.length ? list.map(card).join('') : '<p class="help">Nothing here yet.</p>'}</div>`;
    view.querySelectorAll('[data-show]').forEach(b => b.onclick = () => { show = b.dataset.show; render(); });
    view.querySelector('[data-reload]').onclick = load;
    view.querySelectorAll('.client').forEach(el => {
      const c = data.clients.find(x => x.id === el.dataset.id);
      el.querySelectorAll('[data-move]').forEach(b => b.onclick = () => move(c, b.dataset.move, b));
      const d = el.querySelector('[data-deliver]') || el.querySelector('[data-invite]');
      if (d) d.onclick = () => { open = open === c.id ? null : c.id; render(); };
      const p = el.querySelector('[data-preview]'); if (p) p.onclick = () => preview(c, el, p.dataset.preview);
      const si = el.querySelector('[data-send-invite]'); if (si) si.onclick = () => sendInvite(c, el, si);
      const s = el.querySelector('[data-send]'); if (s) s.onclick = () => send(c, el, s);
      const x = el.querySelector('[data-cancel]'); if (x) x.onclick = () => { open = null; render(); };
    });
  }

  async function move(c, to, btn) {
    btn.disabled = true;
    const r = await fetch('/admin/api/clients/move', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ pageId: c.id, to }) });
    const d = await r.json().catch(() => ({}));
    if (!r.ok) { alert(d.error || 'Could not move.'); btn.disabled = false; return; }
    c.status = to; render();
  }

  async function preview(c, el, kind) {
    const note = el.querySelector('[name=note]').value;
    const r = await fetch('/admin/api/clients/preview?' + new URLSearchParams({ pageId: c.id, note, kind: kind || 'delivered' }));
    const d = await r.json().catch(() => ({}));
    const f = el.querySelector('.preview');
    if (!r.ok) { el.querySelector('.msg').textContent = d.error || 'Preview failed.'; return; }
    f.hidden = false;
    f.srcdoc = `<p style="font:13px Arial;color:#666">To: ${h(d.to)}<br>Subject: <b>${h(d.subject)}</b></p><hr>` + d.html;
  }

  async function send(c, el, btn) {
    const files = el.querySelector('[name=files]').files;
    const msg = el.querySelector('.msg');
    if (!files.length) { msg.textContent = 'Attach the finished work first.'; return; }
    if (!confirm(`Email ${files.length} file(s) to ${c.email} and mark ${c.name} as Delivered?`)) return;
    const fd = new FormData();
    fd.append('pageId', c.id);
    fd.append('note', el.querySelector('[name=note]').value);
    for (const f of files) fd.append('files', f);
    btn.disabled = true; msg.textContent = 'Sending…';
    const r = await fetch('/admin/api/clients/deliver', { method: 'POST', body: fd });
    const d = await r.json().catch(() => ({}));
    if (!r.ok) { msg.textContent = d.error || 'Could not send.'; btn.disabled = false; return; }
    c.status = 'Delivered'; c.deliveredOn = d.deliveredOn; open = null; render();
    alert(`Sent to ${d.sentTo}. Marked Delivered.`);
  }

  async function sendInvite(c, el, btn) {
    const msg = el.querySelector('.msg');
    if (!confirm(`Email ${c.email} that the work is ready, with a link to book the call?`)) return;
    btn.disabled = true; msg.textContent = 'Sending…';
    const r = await fetch('/admin/api/clients/invite', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ pageId: c.id, note: el.querySelector('[name=note]').value }) });
    const d = await r.json().catch(() => ({}));
    if (!r.ok) { msg.textContent = d.error || 'Could not send.'; btn.disabled = false; return; }
    c.invited = d.invited; open = null; render();
    alert(`Sent to ${d.sentTo}. They'll move to "Report call" when they book.`);
  }

  load();
})();
