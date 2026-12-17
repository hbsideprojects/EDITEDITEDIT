# EDIT EDIT EDIT

The website for editeditedit.com: artist statements rewritten by real humans.

## How this folder works

- `public/` is the website. Every file in it is published as-is.
  - `index.html` is the homepage (the words and the structure).
  - `styles.css` is the look (colours, fonts, spacing).
  - `images/` holds the photos.
- `wrangler.jsonc` tells Cloudflare how to publish `public/`.

Every change pushed to the `main` branch on GitHub goes live automatically on Cloudflare.

## Status

- Test address: the `edit` Worker on workers.dev (see Cloudflare dashboard).
- Live domain editeditedit.com: not switched yet (still on Canva).
- The page has a `noindex` tag so Google ignores the test version. Remove it at launch.

## Orders and payments

- `/api/order` saves uploaded files to the private R2 bucket `edit-uploads` (folder `orders/<date-id>/`), adds a row to the Notion Submissions database ("Awaiting payment"), and opens Stripe's embedded payment form.
- After paying, Stripe sends the visitor to `/thanks`, which marks the Notion row "Paid".
- `/api/health` shows which accounts are connected (true/false only, never the keys).
- Secrets (`STRIPE_SECRET_KEY`, `NOTION_TOKEN`) are set in Cloudflare: Worker "edit" > Settings > Variables and secrets (the runtime section, not the Build section).
- `/files/<secret>`: private page with an order's files (previews, downloads, zip). Link is in the Notion "Order files" column; expires after 60 days.
- New-order email: sent once per paid order via Resend from orders@editeditedit.com to the addresses in the `ORDER_ALERT_TO` secret (comma-separated). Needs the `RESEND_API_KEY` secret.

## Call booking (step 5, after payment)

- `/book?t=<secret>`: the booking page (two panels: call details | month calendar, times, time zone). Each paid order gets its own link; it is in the artist's "Got it" email and the thank-you page sends Edit and Double buyers straight there. The Audit has no booking step (its call presents the report afterwards).
- `src/booking/`: the reusable part (slot engine, Google Calendar source, .ics invite, settings store). Nothing EDIT-specific, so it can be copied to another project. To use a different source of availability, write an object with the same four functions as `google.js`: `busy()`, `pauses()`, `createEvent()`, `deleteEvent()`.
- `src/calls.js`: the EDIT part: Edit calls on Cameron's calendar, Audit on Hugo's, Double only when both are free; Notion "Call time", "Call link", "Deliver by" (call date + 10 days); emails with the .ics invite to the artist and to `ORDER_ALERT_TO`.
- Holiday pause: an all-day event called "EDIT pause" in Hugo's or Cameron's Google Calendar hides their call times and pauses their packages on the order form (from 10 days before it).
- Secrets: `GOOGLE_SERVICE_ACCOUNT` (the whole JSON key file of the Google service account), `ADMIN_PASSWORD`.

## Admin dashboard

- `/admin`: password-protected (`ADMIN_PASSWORD` secret). Change call length, notice, booking window, gaps, working hours per person, calendars, video links and how many days before time off new orders pause. "Test calendars" shows the next free times.
- Settings are saved in R2 (`settings/booking.json`). `config/blackouts.json` is only the starting list now; the dashboard's list wins once saved.
- Clients tab (`src/clients.js`, `public/admin-assets/clients.js`): every paid order from Notion Submissions with a progress bar (Edit/Double: Paid → Call booked → Writing → Second check → Delivered; Audit: Paid → Auditing → Second check → Report call → Delivered; Double also has Report call before Delivered). Buttons move a client along (updates Notion Status, no email). "Deliver" uploads the finished files (saved to `orders/<id>/delivered/`), shows an email preview, then emails the artist (BCC `ORDER_ALERT_TO`) and sets Delivered + "Delivered on". Audit and Double add a "Report call" stage before Delivered: "Email: report ready, book your call" sends a booking link (no attachment; stored as `meta/<id>.callinvite`), the artist's booking moves them to "Report call booked" (saved in `meta/<id>.booking-report.json`), and after the call "Deliver" sends the files.
- Availability tab (`src/availability.js`): one "Time off" list (art fairs, projects, holidays) for Hugo, Cameron or both, whole days or hours, once or every week (optionally until a date). Stored in the settings (`timeoff`), not in Google Calendar. It hides booking slots (`src/booking/slots.js` `blockCoversDay`), and one-off entries ticked "pause new orders" also pause the packages those people work on from `pauseDaysBefore` days before. Older saved settings (art fair blackouts + per-person blocks) are converted on load (`withTimeoff` in `src/calls.js`). The tab also lists Google busy times for the next 21 days and holds the weekly working hours.
