// =========================================================
// EDIT EDIT EDIT order form
// Moves between the steps, shows the right questions for each package,
// checks answers, then sends the order to our Worker (/api/order) and
// shows the Stripe payment form.
// =========================================================
(function () {
  const form = document.getElementById('order');
  const steps = [...form.querySelectorAll('.step')];
  const progress = [...document.querySelectorAll('.progress li')];
  let current = 1;

  // ---------- Package choice ----------
  const planRadios = [...form.querySelectorAll('input[name=plan]')];
  const wanted = new URLSearchParams(location.search).get('plan');
  const preset = planRadios.find(r => r.value === wanted);
  if (preset) preset.checked = true;

  function plan() {
    const r = planRadios.find(r => r.checked);
    return r ? r.value : null;
  }

  // Show only the questions for the chosen package. Hidden questions are
  // switched off so they are not checked or sent.
  function applyPlan() {
    const p = plan();
    form.querySelectorAll('[data-for]').forEach(group => {
      const on = p && group.dataset.for.split(' ').includes(p);
      group.hidden = !on;
      group.querySelectorAll('input, textarea, select').forEach(el => { el.disabled = !on; });
    });
  }
  planRadios.forEach(r => r.addEventListener('change', applyPlan));
  applyPlan();

  // ---------- Paused packages (art fairs, holidays) ----------
  fetch('/api/availability').then(r => r.ok ? r.json() : null).then(data => {
    if (data && data.turnstileSiteKey) loadTurnstile(data.turnstileSiteKey);
    if (!data || !data.paused) return;
    const notes = [];
    for (const [p, until] of Object.entries(data.paused)) {
      const radio = planRadios.find(r => r.value === p);
      if (!radio) continue;
      radio.disabled = true;
      if (radio.checked) radio.checked = false;
      const label = radio.closest('.choice').querySelector('strong').textContent;
      notes.push(`${label[0].toUpperCase() + label.slice(1)} is paused. Back on ${formatDate(until)}.`);
    }
    if (notes.length) {
      const el = form.querySelector('.paused-note');
      el.textContent = notes.join(' ');
      el.hidden = false;
    }
    applyPlan();
  }).catch(() => {});

  // ---------- Spam check (Cloudflare Turnstile) ----------
  // Usually invisible; sometimes asks the visitor to tick a box.
  let turnstileId = null;
  function loadTurnstile(sitekey) {
    window.onTurnstileLoad = () => {
      const box = document.getElementById('turnstile');
      box.hidden = false;
      turnstileId = window.turnstile.render(box, { sitekey, theme: 'light' });
    };
    const s = document.createElement('script');
    s.src = 'https://challenges.cloudflare.com/turnstile/v0/api.js?onload=onTurnstileLoad&render=explicit';
    s.async = true;
    document.head.appendChild(s);
  }

  function formatDate(iso) {
    return new Date(iso + 'T12:00:00').toLocaleDateString('en-GB', { day: 'numeric', month: 'long' });
  }

  // ---------- Adding files one at a time ----------
  // Normally a second pick replaces the first. Here each pick is added to the
  // list, shown underneath with a "remove" link.
  const picked = new Map();
  form.querySelectorAll('input[type=file][multiple]').forEach(input => {
    picked.set(input, []);
    const list = document.createElement('ul');
    list.className = 'file-list';
    input.after(list);
    function sync() {
      const dt = new DataTransfer();
      picked.get(input).forEach(f => dt.items.add(f));
      input.files = dt.files;
      list.innerHTML = '';
      picked.get(input).forEach((f, i) => {
        const li = document.createElement('li');
        li.textContent = f.name + ' ';
        const x = document.createElement('button');
        x.type = 'button'; x.className = 'file-remove'; x.textContent = 'remove';
        x.addEventListener('click', () => { picked.get(input).splice(i, 1); sync(); });
        li.appendChild(x);
        list.appendChild(li);
      });
    }
    input.addEventListener('change', () => {
      const have = picked.get(input);
      for (const f of input.files) {
        if (!have.some(h => h.name === f.name && h.size === f.size)) have.push(f);
      }
      sync();
    });
  });

  // Websites: accept "yourname.com" and add https:// for them.
  form.querySelectorAll('input[data-web]').forEach(el => {
    el.addEventListener('blur', () => {
      const v = el.value.trim();
      if (v && !/^https?:\/\//i.test(v)) el.value = 'https://' + v;
    });
  });

  // ---------- Checking answers ----------
  function clearErrors(scope) {
    scope.querySelectorAll('.has-error').forEach(el => el.classList.remove('has-error'));
    scope.querySelectorAll('.error-msg').forEach(el => el.remove());
  }
  function flag(el, msg) {
    const box = el.closest('.q') || el;
    if (box.classList.contains('has-error')) return;
    box.classList.add('has-error');
    const p = document.createElement('p');
    p.className = 'error-msg';
    p.textContent = msg;
    box.appendChild(p);
  }

  function validStep(n) {
    const section = steps[n - 1];
    clearErrors(section);
    let ok = true;

    section.querySelectorAll('input, textarea').forEach(el => {
      if (el.disabled || el.closest('[hidden]')) return;
      if (el.type === 'radio') return;
      if (el.type === 'file') {
        const files = [...el.files];
        const min = +el.dataset.minFiles || (el.required ? 1 : 0);
        const max = +el.dataset.maxFiles || 20;
        const mb = +el.dataset.maxMb || 10;
        if (files.length < min) { ok = false; flag(el, min > 1 ? `Please add at least ${min} files.` : 'Please add a file.'); }
        else if (files.length > max) { ok = false; flag(el, `Please add no more than ${max} files.`); }
        else if (files.some(f => f.size > mb * 1024 * 1024)) { ok = false; flag(el, `Each file must be under ${mb} MB.`); }
        else if (el.name === 'images' && files.some(f => /\.(heic|heif)$/i.test(f.name))) { ok = false; flag(el, 'Please use JPG or PNG photos (HEIC files can\'t be opened by our writers).'); }
        return;
      }
      if (el.type === 'checkbox') {
        if (el.required && !el.checked) { ok = false; flag(el.closest('.tick'), 'Please tick this box to continue.'); }
        return;
      }
      if (el.dataset.web !== undefined && el.value.trim() && !/\.[a-z]{2,}/i.test(el.value)) {
        ok = false; flag(el, 'Please check the web address, for example yourname.com'); return;
      }
      if (!el.checkValidity()) {
        ok = false;
        flag(el, el.validity.valueMissing ? 'Please fill this in.'
          : el.type === 'email' ? 'Please check your email address.'
          : 'Please check this answer.');
      }
    });

    // Package must be chosen
    if (n === 1 && !plan()) { ok = false; flag(planRadios[0].closest('fieldset'), 'Please choose a package.'); }

    // "Tick at least one" groups
    section.querySelectorAll('fieldset[data-min-checked]').forEach(fs => {
      if (fs.closest('[hidden]')) return;
      const n = fs.querySelectorAll('input[type=checkbox]:checked').length;
      if (n < +fs.dataset.minChecked) { ok = false; flag(fs, 'Please tick at least one.'); }
    });

    if (!ok) {
      const first = section.querySelector('.has-error');
      if (first) first.scrollIntoView({ behavior: 'smooth', block: 'center' });
    }
    return ok;
  }

  // ---------- Moving between steps ----------
  function go(n) {
    current = n;
    steps.forEach(s => { s.hidden = +s.dataset.step !== n; });
    progress.forEach(li => {
      const s = +li.dataset.step;
      li.classList.toggle('is-current', s === n);
      li.classList.toggle('is-done', s < n);
    });
    window.scrollTo({ top: 0, behavior: 'smooth' });
  }

  form.addEventListener('click', e => {
    if (e.target.matches('.prev')) go(current - 1);
    if (e.target.matches('button.next[type=button]') && validStep(current)) go(current + 1);
  });

  // ---------- Sending the order ----------
  form.addEventListener('submit', async e => {
    e.preventDefault();
    if (!validStep(3)) return;
    const button = form.querySelector('button[type=submit]');
    const status = form.querySelector('.form-status');
    button.disabled = true;
    button.textContent = 'Sending…';
    go(4);
    status.textContent = 'Uploading your files and preparing payment…';

    try {
      const body = new FormData(form);
      // Make sure the spam-check token is sent, wherever the widget put it.
      if (turnstileId !== null && window.turnstile) body.set('cf-turnstile-response', window.turnstile.getResponse(turnstileId) || '');
      const res = await fetch('/api/order', { method: 'POST', body });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || 'Something went wrong.');
      status.textContent = '';
      await showPayment(data);
    } catch (err) {
      status.textContent = err.message + ' Please try again, or email words@editeditedit.com.';
      if (turnstileId !== null && window.turnstile) window.turnstile.reset(turnstileId);
    } finally {
      button.disabled = false;
      button.textContent = 'Continue to payment';
    }
  });

  // Stripe embedded checkout: the card form appears inside our page.
  // After paying, Stripe sends the visitor to /thanks.
  let checkout = null;
  async function showPayment(data) {
    if (!window.Stripe) {
      await new Promise((ok, fail) => {
        const s = document.createElement('script');
        s.src = 'https://js.stripe.com/endive/stripe.js';
        s.onload = ok; s.onerror = () => fail(new Error('The payment form could not load.'));
        document.head.appendChild(s);
      });
    }
    const stripe = window.Stripe(data.publishableKey);
    if (checkout) checkout.destroy();
    const make = stripe.createEmbeddedCheckoutPage || stripe.initEmbeddedCheckout;
    checkout = await make.call(stripe, { fetchClientSecret: async () => data.clientSecret });
    checkout.mount('#checkout');
    // The form is sent: hide the Back button so the order isn't sent twice.
    const back = steps[3].querySelector('.prev');
    if (back) back.hidden = true;
  }
})();
