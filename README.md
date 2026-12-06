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
