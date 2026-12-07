// =========================================================
// EDIT EDIT EDIT: the Worker (the small piece of server code)
// Cloudflare runs this only for addresses starting /api/.
// Every other address is a normal page from the public/ folder.
// =========================================================
import blackouts from '../config/blackouts.json';

export default {
  async fetch(request, env) {
    const url = new URL(request.url);

    if (url.pathname === '/api/availability' && request.method === 'GET') {
      return json({ paused: pausedPlans(new Date()) });
    }

    if (url.pathname === '/api/order' && request.method === 'POST') {
      return handleOrder(request, env);
    }

    return json({ error: 'Not found' }, 404);
  },
};

// ---------- Which packages are paused today ----------
// Art fair blackouts: paused from N days before a fair starts until it ends,
// so no 10-day delivery lands during a fair. Returns { plan: 'YYYY-MM-DD' }
// where the date is the day bookings reopen.
export function pausedPlans(now) {
  const today = now.toISOString().slice(0, 10);
  const paused = {};
  for (const p of blackouts.periods) {
    const from = addDays(p.start, -blackouts.pause_orders_days_before);
    if (today >= from && today <= p.end) {
      const reopen = addDays(p.end, 1);
      for (const plan of blackouts.applies_to) {
        if (!paused[plan] || reopen > paused[plan]) paused[plan] = reopen;
      }
    }
  }
  // TODO (booking step): add holiday pauses from "EDIT pause" events in
  // Hugo's and Cameron's Google Calendars.
  return paused;
}

function addDays(iso, n) {
  const d = new Date(iso + 'T12:00:00Z');
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
}

// ---------- New order ----------
async function handleOrder(request, env) {
  // Until the accounts are connected (Stripe, R2, Notion), say so politely.
  if (!env.STRIPE_SECRET_KEY || !env.UPLOADS || !env.NOTION_TOKEN) {
    return json({ error: "Payments aren't switched on yet: this is the test version of the form, and your answers were not sent." }, 503);
  }

  const form = await request.formData();
  const plan = form.get('plan');
  if (!['edit', 'audit', 'double'].includes(plan)) return json({ error: 'Please choose a package.' }, 400);
  if (pausedPlans(new Date())[plan]) return json({ error: 'That package is paused at the moment.' }, 409);

  // TODO (next build step): check Turnstile, save files to R2, add the Notion
  // row (Awaiting payment), create the Stripe embedded Checkout session and
  // return { clientSecret, publishableKey }.
  return json({ error: 'Order saving is not finished yet.' }, 501);
}

function json(data, status = 200) {
  return new Response(JSON.stringify(data), {
    status,
    headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' },
  });
}
