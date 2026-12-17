// The blog: articles are written in the Notion "Blog" database (child of the
// EDIT EDIT EDIT page). Tick "Published" and the article shows at
// /blog/<slug>. Pages are cached for 5 minutes, so edits show within ~5 min.
import { notion, esc } from './index.js';

export const BLOG_DATA_SOURCE = '43935c1c-8500-811b-bc49-000bf7cb846d';
const CACHE_SECONDS = 300;
// The real address of the site. Canonical links and structured data always point here,
// so search engines never index the test address (workers.dev) by mistake.
export const SITE = 'https://editeditedit.com';
// Fixed pages for the sitemap (blog articles are added automatically from Notion).
const STATIC_PAGES = ['/', '/about', '/faq', '/blog', '/terms', '/privacy'];

export async function handleBlog(request, env, ctx) {
  const url = new URL(request.url);
  if (request.method !== 'GET' && request.method !== 'HEAD') return new Response('Method not allowed', { status: 405 });
  const path = url.pathname.replace(/\/+$/, '') || '/blog';
  if (path !== '/blog' && !/^\/blog\/[a-z0-9-]{1,120}$/.test(path)) return notFound(env, request);

  const cache = typeof caches !== 'undefined' ? caches.default : null;
  const key = new Request(url.origin + path, { method: 'GET' });
  if (cache && !url.searchParams.has('fresh')) {
    const hit = await cache.match(key);
    if (hit) return hit;
  }
  if (!env.NOTION_TOKEN) return page('Blog', '<p>The blog is not connected yet.</p>', { status: 503 });

  let res;
  try {
    const posts = await listPosts(env);
    if (path === '/blog') res = listPage(posts, url.origin);
    else {
      const post = posts.find(p => p.slug === path.slice(6));
      if (!post) return notFound(env, request);
      res = await postPage(env, post, url.origin);
    }
  } catch (err) {
    console.error('Blog failed', err);
    return page('Blog', '<p>Sorry, the blog could not be loaded just now. Please try again in a minute.</p>', { status: 502 });
  }
  if (cache && res.status === 200) {
    const put = cache.put(key, res.clone());
    if (ctx && ctx.waitUntil) ctx.waitUntil(put); else await put;
  }
  return res;
}

// /sitemap.xml: the fixed pages plus every published blog article, so new articles
// are found by Google and AI search without anyone updating a file.
export async function handleSitemap(env, ctx) {
  const cache = typeof caches !== 'undefined' ? caches.default : null;
  const key = new Request(SITE + '/sitemap.xml');
  if (cache) { const hit = await cache.match(key); if (hit) return hit; }
  let posts = [];
  if (env.NOTION_TOKEN) {
    try { posts = await listPosts(env); } catch (err) { console.error('Sitemap: blog list failed', err); }
  }
  const urls = STATIC_PAGES.map(p => `  <url><loc>${SITE}${p}</loc></url>`)
    .concat(posts.map(p => `  <url><loc>${SITE}/blog/${p.slug}</loc>${p.edited || p.date ? `<lastmod>${p.edited || p.date}</lastmod>` : ''}</url>`));
  const res = new Response(`<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n${urls.join('\n')}\n</urlset>\n`,
    { headers: { 'content-type': 'application/xml; charset=utf-8', 'cache-control': `public, max-age=${CACHE_SECONDS}` } });
  if (cache) { const put = cache.put(key, res.clone()); if (ctx && ctx.waitUntil) ctx.waitUntil(put); else await put; }
  return res;
}

async function notFound(env, request) {
  if (env.ASSETS) {
    const r = await env.ASSETS.fetch(new Request(new URL('/404.html', request.url)));
    return new Response(r.body, { status: 404, headers: { 'content-type': 'text/html; charset=utf-8' } });
  }
  return new Response('Not found', { status: 404 });
}

// ---------- Reading Notion ----------
export function slugify(s) {
  return String(s || '').normalize('NFKD').replace(/[\u0300-\u036f]/g, '').toLowerCase()
    .replace(/&/g, ' and ').replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 80) || 'article';
}
const plain = rich => (rich || []).map(t => t.plain_text || '').join('');

function fileUrl(f) {
  if (!f) return '';
  return f.type === 'external' ? f.external.url : f.file ? f.file.url : '';
}

export async function listPosts(env) {
  const res = await notion(env, 'POST', `/v1/data_sources/${BLOG_DATA_SOURCE}/query`, {
    filter: { property: 'Published', checkbox: { equals: true } },
    sorts: [{ property: 'Date', direction: 'descending' }, { timestamp: 'created_time', direction: 'descending' }],
    page_size: 100,
  });
  const seen = new Set();
  return (res.results || []).map(p => {
    const pr = p.properties || {};
    const title = plain(pr.Title && pr.Title.title) || 'Untitled';
    let slug = slugify(plain(pr.Slug && pr.Slug.rich_text) || title);
    while (seen.has(slug)) slug += '-2';
    seen.add(slug);
    const cover = pr['Cover image'] && pr['Cover image'].files && pr['Cover image'].files[0];
    return {
      id: p.id, title, slug,
      date: (pr.Date && pr.Date.date && pr.Date.date.start) || (p.created_time || '').slice(0, 10),
      summary: plain(pr.Summary && pr.Summary.rich_text),
      cover: fileUrl(cover),
      edited: (p.last_edited_time || '').slice(0, 10),
    };
  });
}

async function children(env, id, depth = 0) {
  const out = [];
  let cursor;
  do {
    const r = await notion(env, 'GET', `/v1/blocks/${id}/children?page_size=100${cursor ? '&start_cursor=' + cursor : ''}`);
    out.push(...(r.results || []));
    cursor = r.has_more ? r.next_cursor : null;
  } while (cursor && out.length < 1000);
  if (depth < 2) {
    for (const b of out) if (b.has_children && b.type !== 'child_page' && b.type !== 'child_database') b.children = await children(env, b.id, depth + 1);
  }
  return out;
}

// ---------- Turning Notion blocks into HTML ----------
function safeHref(u) {
  const s = String(u || '');
  if (/^https?:\/\//i.test(s) || s.startsWith('/') || /^mailto:/i.test(s)) return esc(s);
  return '';
}

export function richText(rich) {
  return (rich || []).map(t => {
    let s = esc(t.plain_text || '').replace(/\n/g, '<br>');
    const a = t.annotations || {};
    if (a.code) s = `<code>${s}</code>`;
    if (a.bold) s = `<strong>${s}</strong>`;
    if (a.italic) s = `<em>${s}</em>`;
    if (a.strikethrough) s = `<s>${s}</s>`;
    if (a.underline) s = `<u>${s}</u>`;
    const href = safeHref(t.href);
    if (href) s = `<a href="${href}">${s}</a>`;
    return s;
  }).join('');
}

export function blocksToHtml(blocks) {
  let html = '';
  for (let i = 0; i < blocks.length; i++) {
    const b = blocks[i];
    const t = b.type;
    if (t === 'bulleted_list_item' || t === 'numbered_list_item') {
      const tag = t === 'bulleted_list_item' ? 'ul' : 'ol';
      let items = '';
      while (i < blocks.length && blocks[i].type === t) {
        const it = blocks[i];
        items += `<li>${richText(it[t].rich_text)}${it.children ? blocksToHtml(it.children) : ''}</li>`;
        i++;
      }
      i--;
      html += `<${tag}>${items}</${tag}>\n`;
      continue;
    }
    const d = b[t] || {};
    const kids = b.children ? blocksToHtml(b.children) : '';
    switch (t) {
      case 'paragraph': html += d.rich_text && d.rich_text.length ? `<p>${richText(d.rich_text)}</p>\n` : ''; break;
      case 'heading_1': html += `<h2>${richText(d.rich_text)}</h2>\n`; break;
      case 'heading_2': html += `<h2>${richText(d.rich_text)}</h2>\n`; break;
      case 'heading_3': html += `<h3>${richText(d.rich_text)}</h3>\n`; break;
      case 'quote': html += `<blockquote>${richText(d.rich_text)}${kids}</blockquote>\n`; break;
      case 'callout': html += `<aside class="callout">${richText(d.rich_text)}${kids}</aside>\n`; break;
      case 'divider': html += '<hr>\n'; break;
      case 'toggle': html += `<details><summary>${richText(d.rich_text)}</summary>${kids}</details>\n`; break;
      case 'image': {
        const src = safeHref(fileUrl(d));
        const cap = plain(d.caption);
        if (src) html += `<figure><img src="${src}" alt="${esc(cap)}" loading="lazy">${cap ? `<figcaption>${richText(d.caption)}</figcaption>` : ''}</figure>\n`;
        break;
      }
      case 'bookmark': case 'embed': case 'link_preview': case 'video': {
        const href = safeHref(d.url || fileUrl(d));
        if (href) html += `<p><a href="${href}">${esc(plain(d.caption) || d.url || 'Link')}</a></p>\n`;
        break;
      }
      case 'column_list': case 'column': case 'synced_block': html += kids; break;
      default: break; // tables, code, etc. are left out
    }
  }
  return html;
}

// ---------- Pages ----------
const dateText = d => d ? new Date(d + (d.length === 10 ? 'T12:00:00Z' : '')).toLocaleDateString('en-GB', { day: 'numeric', month: 'long', year: 'numeric', timeZone: 'Europe/London' }) : '';

function page(title, body, { status = 200, description = '', canonical = '', image = '', wide = false, type = 'website', ld = null } = {}) {
  const html = `<!DOCTYPE html>
<html lang="en-GB">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>${esc(title)}</title>
  ${description ? `<meta name="description" content="${esc(description)}">` : ''}
  <!-- TEST VERSION: remove this line when the site goes live on editeditedit.com -->
  <meta name="robots" content="noindex">
  ${canonical ? `<link rel="canonical" href="${esc(canonical)}">` : ''}
  <meta property="og:title" content="${esc(title)}">
  ${description ? `<meta property="og:description" content="${esc(description)}">` : ''}
  ${image ? `<meta property="og:image" content="${esc(image)}">` : `<meta property="og:image" content="${SITE}/images/og.jpg">`}
  <meta property="og:type" content="${type}">
  ${canonical ? `<meta property="og:url" content="${esc(canonical)}">` : ''}
  <meta property="og:site_name" content="EDIT EDIT EDIT">
  ${ld ? `<script type="application/ld+json">${JSON.stringify(ld).replace(/</g, '\\u003c')}</script>` : ''}
  <link rel="preconnect" href="https://fonts.googleapis.com">
  <link rel="preconnect" href="https://fonts.gstatic.com" crossorigin>
  <link href="https://fonts.googleapis.com/css2?family=Tinos:ital,wght@1,400;1,700&family=Work+Sans:ital,wght@0,400;0,500;0,600;1,400&display=swap" rel="stylesheet">
  <link rel="stylesheet" href="/styles.css">
</head>
<body>
  <main class="page blog${wide ? ' blog-wide' : ''}">
    <nav class="nav" aria-label="Main">
      <a class="pill" href="/">home</a>
      <a class="pill" href="/blog">blog</a>
      <a class="pill" href="/#pricing">pricing</a>
    </nav>
${body}
  </main>
  <footer class="footer">
    <p class="mono wordmark-small">EDIT_EDIT_EDIT</p>
    <p class="footer-line">Send us <span class="selected">your statement,</span> we'll make it better</p>
    <a class="pill" href="/#pricing">Get started</a>
    <p class="contact"><a href="mailto:words@editeditedit.com">words@editeditedit.com</a> · <a href="/blog">Blog</a> · <a href="/about">About</a> · <a href="/faq">FAQ</a> · <a href="/terms">Terms &amp; credits</a> · <a href="/privacy">Privacy</a> · © 2026 EDIT EDIT EDIT</p>
  </footer>
</body>
</html>`;
  return new Response(html, { status, headers: { 'content-type': 'text/html; charset=utf-8', 'cache-control': `public, max-age=${CACHE_SECONDS}` } });
}

const BLOG_INTRO = 'The EDIT EDIT EDIT blog: plain-English notes on artist statements, websites, and getting people to actually read about your work.';

function listPage(posts, origin) {
  const items = posts.map(p => `
    <article class="post-card">
      <a class="thumb" href="/blog/${p.slug}" tabindex="-1" aria-hidden="true">${p.cover ? `<img src="${safeHref(p.cover)}" alt="" loading="lazy">` : '<span class="thumb-empty mono">EDIT_</span>'}</a>
      <h2><a href="/blog/${p.slug}">${esc(p.title)}</a></h2>
      ${p.summary ? `<p>${esc(p.summary)}</p>` : ''}
    </article>`).join('');
  return page('Blog · EDIT EDIT EDIT', `    <header class="blog-head">
      <h1 class="eyebrow">Blog · Musings from the team</h1>
      <p class="lead">${esc(BLOG_INTRO)}</p>
    </header>
    ${items ? `<div class="post-grid">${items}</div>` : '<p>First articles coming soon.</p>'}`,
  { description: BLOG_INTRO, canonical: SITE + '/blog', wide: true,
    ld: { '@context': 'https://schema.org', '@type': 'Blog', name: 'EDIT EDIT EDIT blog', url: SITE + '/blog', description: BLOG_INTRO,
      publisher: { '@id': SITE + '/#org' },
      blogPost: posts.map(p => ({ '@type': 'BlogPosting', headline: p.title, url: `${SITE}/blog/${p.slug}`, datePublished: p.date })) } });
}

async function postPage(env, post, origin) {
  const blocks = await children(env, post.id);
  return page(`${post.title} · EDIT EDIT EDIT`, `    <article class="post">
      <p class="post-date">${esc(dateText(post.date))}</p>
      <h1>${esc(post.title)}</h1>
      ${post.cover ? `<img class="post-cover" src="${safeHref(post.cover)}" alt="">` : ''}
      ${blocksToHtml(blocks)}
    </article>
    <p class="post-cta">Want your statement to read like you? <a class="pill" href="/#pricing">See the packages</a></p>
    <p><a href="/blog">← All articles</a></p>`,
  { description: post.summary, canonical: `${SITE}/blog/${post.slug}`, type: 'article',
    image: post.cover && !/amazonaws|notion/.test(post.cover) ? post.cover : '',
    ld: { '@context': 'https://schema.org', '@type': 'BlogPosting', headline: post.title, description: post.summary || undefined,
      datePublished: post.date, dateModified: post.edited || post.date, url: `${SITE}/blog/${post.slug}`,
      mainEntityOfPage: `${SITE}/blog/${post.slug}`, inLanguage: 'en-GB',
      image: post.cover && !/amazonaws|notion/.test(post.cover) ? post.cover : `${SITE}/images/og.jpg`,
      author: { '@type': 'Organization', '@id': SITE + '/#org', name: 'EDIT EDIT EDIT' },
      publisher: { '@type': 'Organization', '@id': SITE + '/#org', name: 'EDIT EDIT EDIT', logo: { '@type': 'ImageObject', url: SITE + '/images/og.jpg' } } } });
}
