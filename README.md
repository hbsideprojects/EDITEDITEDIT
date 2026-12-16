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
