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

  function formatDate(iso) {
    return new Date(iso + 'T12:00:00').toLocaleDateString('en-GB', { day: 'numeric', month: 'long' });
  }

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
        return;
      }
      if (el.type === 'checkbox') {
        if (el.required && !el.checked) { ok = false; flag(el.closest('.tick'), 'Please tick this box to continue.'); }
        return;
      }
      if (!el.checkValidity()) {
        ok = false;
        flag(el, el.validity.valueMissing ? 'Please fill this in.'
          : el.type === 'email' ? 'Please check your email address.'
          : el.type === 'url' ? 'Please enter a full web address, starting https://'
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
      const res = await fetch('/api/order', { method: 'POST', body: new FormData(form) });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || 'Something went wrong.');
      status.textContent = '';
      await showPayment(data);
    } catch (err) {
      status.textContent = err.message + ' Please try again, or email words@editeditedit.com.';
    } finally {
      button.disabled = false;
      button.textContent = 'Continue to payment';
    }
  });

  // Stripe embedded checkout: the card form appears inside our page.
  async function showPayment(data) {
    if (!window.Stripe) {
      await new Promise((ok, fail) => {
        const s = document.createElement('script');
        s.src = 'https://js.stripe.com/v3/';
        s.onload = ok; s.onerror = fail;
        document.head.appendChild(s);
      });
    }
    const stripe = window.Stripe(data.publishableKey);
    const checkout = await stripe.initEmbeddedCheckout({ clientSecret: data.clientSecret });
    checkout.mount('#checkout');
  }
})();
