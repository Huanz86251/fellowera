import { readPublicRating } from './feedback.mjs';
import { validRating } from './rating-policy.mjs';

const dayMs = 86_400_000;

// All home page languages share one small, anonymous snapshot per edge location.
// Never derive a cache key from the URL, request headers, or the visitor.
async function dailySnapshot(db, ctx) {
  const day = Math.floor(Date.now() / dayMs);
  const cache = await globalThis.caches?.open('app-ratings-v1');
  const key = 'https://fellowera.com/.internal/ratings/' + day;
  const hit = await cache?.match(key);
  if (hit) return hit.json();
  const rating = await readPublicRating(db);
  if (cache && ctx?.waitUntil) {
    const ttl = Math.max(1, Math.floor(((day + 1) * dayMs - Date.now()) / 1000));
    ctx.waitUntil(cache.put(key, Response.json(rating, {
      headers: { 'Cache-Control': 'public, max-age=' + ttl },
    })).catch(() => {}));
  }
  return rating;
}

async function currentRating(db, ctx) {
  let timer;
  try {
    const data = await Promise.race([
      dailySnapshot(db, ctx),
      new Promise(resolve => { timer = setTimeout(resolve, 750); }),
    ]);
    if (validRating(data)) return data;
  } catch { /* A missed snapshot must never block access to the app. */ }
  finally { clearTimeout(timer); }
}

const heading = /class="home-hero-copy"><h1>.*?<\/h1>/su;
const escapeText = text => text.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;');

export function ratedHtml(html, path, [id, locale], rating, labels) {
  if (id !== 'home' || !validRating(rating) || !Object.hasOwn(labels, locale) ||
      !html.includes('<link rel="canonical" href="https://fellowera.com' + path + '">') ||
      !html.includes('</head>') || !heading.test(html) || html.includes('data-app-rating') ||
      /<meta name="robots"[^>]*noindex/iu.test(html)) return html;

  // Rate only the FellowEra software people can launch from this page. Do
  // not attach a suite score to the publisher, WebSite or individual tools.
  const application = {
    '@context': 'https://schema.org', '@type': 'WebApplication',
    '@id': 'https://fellowera.com/#app', name: 'FellowEra', url: 'https://fellowera.com/',
    applicationCategory: 'UtilitiesApplication', operatingSystem: 'Any',
    browserRequirements: 'Requires JavaScript', isAccessibleForFree: true,
    offers: { '@type': 'Offer', price: 0 },
    aggregateRating: { '@type': 'AggregateRating', ratingValue: rating.value, ratingCount: rating.count,
      bestRating: 5, worstRating: 1 },
  };
  const markup = '<script type="application/ld+json">' + JSON.stringify(application) + '</script>';
  const { summary, count } = labels[locale];
  const result = '<div class="app-rating" data-app-rating="" data-value="' + rating.value +
    '" data-count="' + rating.count + '"><span>' + escapeText(summary) + '</span>' +
    '<bdi dir="ltr"><span aria-hidden="true">★ </span>' + rating.value.toFixed(1) + ' / 5</bdi>' +
    '<span>' + escapeText(count) + ' <bdi>' + rating.count + '</bdi></span></div>';
  return html.replace('</head>', markup + '</head>').replace(heading, title => title + result);
}

// Resolve the snapshot before static asset revalidation. An ETag for yesterday's
// blank page must not prevent a new score being shown today.
export async function ratedAsset(labels, request, env, ctx, page) {
  const method = request.method;
  if (page[0] !== 'home' || !env.FEEDBACK_DB || !['GET', 'HEAD'].includes(method) ||
      request.headers.has('Range')) return env.ASSETS.fetch(request);
  const rating = await currentRating(env.FEEDBACK_DB, ctx);
  if (!rating) return env.ASSETS.fetch(request);

  const source = new Request(request, { method: 'GET' });
  source.headers.delete('If-None-Match');
  source.headers.delete('If-Modified-Since');
  source.headers.set('Accept-Encoding', 'identity');
  const asset = await env.ASSETS.fetch(source);
  if (asset.status !== 200 || !/^text\/html\b/iu.test(asset.headers.get('Content-Type') || '') ||
      asset.headers.has('Content-Range') || asset.headers.has('Content-Disposition') ||
      asset.headers.has('Content-Encoding')) return asset;
  const headers = new Headers(asset.headers);
  for (const name of ['ETag', 'Last-Modified', 'Content-Length', 'Content-MD5', 'Content-Digest']) headers.delete(name);
  headers.set('Cache-Control', 'public, max-age=0, must-revalidate');
  headers.set('Accept-Ranges', 'none');
  const html = ratedHtml(await asset.text(), new URL(request.url).pathname, page, rating, labels);
  // Hash the final representation so a snapshot, label or page change invalidates
  // both HEAD and GET. The validator remains weak across content encodings.
  const hash = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(html));
  const tag = '"' + Array.from(new Uint8Array(hash), value => value.toString(16).padStart(2, '0')).join('') + '"';
  headers.set('ETag', 'W/' + tag);
  const condition = request.headers.get('If-None-Match');
  if (condition?.split(',').some(item => item.trim() === '*' || item.trim().replace(/^W\//u, '') === tag)) {
    return new Response(null, { status: 304, headers });
  }
  return new Response(method === 'HEAD' ? null : html, { headers });
}
