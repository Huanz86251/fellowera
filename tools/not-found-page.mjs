import { readFileSync } from 'node:fs';
import { escapeUTF8 } from 'entities';
import { siteBrand } from '../src/shared/site-name.js';
import { toolPages } from '../src/app/tool-pages.js';
import { toolHref, webLocales } from '../src/app/web-locales.js';

const featured = new Map([
  ['pdf-editor', 'Edit a PDF'], ['compress-pdf', 'Compress a PDF'], ['merge-pdf', 'Merge PDFs'],
  ['latex', 'LaTeX editor'], ['csv-to-excel', 'CSV to Excel'], ['json-formatter', 'Format JSON'],
]);

// This HTML is served under the *missing* path, at any depth. It cannot rely on
// relative URLs, the SPA, a successful module fetch or a particular site origin.
function searchTools() {
  const form = document.querySelector('form');
  const input = document.querySelector('input');
  const links = Array.from(document.querySelectorAll('li'));
  const title = document.querySelector('h2');
  const status = document.querySelector('[role=status]');
  const normalize = value => value.normalize('NFKC').toLowerCase().replace(/[^\p{L}\p{M}\p{N}]+/gu, ' ').trim();
  const index = links.map(link => normalize(link.textContent + ' ' + link.dataset.terms));
  function filter() {
    const words = normalize(input.value).split(' ').filter(Boolean);
    let count = 0;
    links.forEach((link, i) => {
      link.hidden = input.value.trim() ? !words.length || !words.every(word => index[i].includes(word)) : !link.hasAttribute('data-featured');
      if (!link.hidden) count++;
    });
    title.textContent = input.value.trim() ? 'Search results' : 'Popular tools';
    status.textContent = !input.value.trim() ? '' : !count ? 'No matching tools. Try PDF, Excel or LaTeX.'
      : count === 1 ? '1 tool found' : count + ' tools found';
  }
  form.addEventListener('submit', event => {
    event.preventDefault();
    const result = document.querySelector('li:not([hidden]) a');
    if (result) result.focus();
    else input.focus();
  });
  input.addEventListener('input', filter);
  form.hidden = false;
  filter();
}

export function notFoundPage() {
  // Index only the translated titles at build time. A missing page can be
  // searched in any supported language, without loading a locale bundle.
  const catalogs = webLocales.filter(({ id }) => !['en', 'zh'].includes(id)).map(({ id }) =>
    JSON.parse(readFileSync(new URL('../src/app/locales/' + id + '.json', import.meta.url), 'utf8')).tools);
  const keys = [...featured.keys(), ...Object.keys(toolPages).filter(id => !featured.has(id))];
  const items = keys.map(id => {
    const page = toolPages[id];
    const latex = id === 'latex';
    const url = latex ? '/latex/' : toolHref(id, 'en').slice(1);
    const label = featured.get(id) ?? page.title[1];
    const terms = latex ? 'tex editor compile manuscript' :
      [...new Set([id, ...page.title, ...(page.searchTerms?.flat() ?? []), ...catalogs.map(tools => tools[id]?.[0])])].join(' ');
    return '<li' + (featured.has(id) ? ' data-featured' : '') + ' data-terms="' + escapeUTF8(terms) +
      '"><a href="' + escapeUTF8(url) + '">' + escapeUTF8(label) + '</a></li>';
  });
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="robots" content="noindex">
<meta name="referrer" content="no-referrer">
<title>Page not found | ${siteBrand}</title>
<link rel="icon" href="/favicon.svg">
<style>
*{box-sizing:border-box}
:root{color-scheme:light dark;--paper:#faf8f2;--ink:#172829;--accent:#196953;--line:#dcd7cb;--card:#fff;--muted:#50615b}
@media(prefers-color-scheme:dark){:root{--paper:#17211f;--ink:#f7f6ee;--accent:#a8edc4;--line:#45534f;--card:#222f2b;--muted:#b8ccc2}}
body{margin:0;background:var(--paper);color:var(--ink);font:1rem/1.55 system-ui,sans-serif}
header{background:var(--card);border-bottom:1px solid var(--line)}
nav,main{width:min(100% - 2.25rem,54rem);margin:auto}
nav,.brand,li a{display:flex;align-items:center;gap:.6rem}
nav{min-height:4.5rem;flex-wrap:wrap;padding-block:.6rem;column-gap:1.25rem}
a{color:var(--accent);text-underline-offset:.2em}
.brand{margin-right:auto;font:bold 1.3rem Georgia,serif;color:var(--ink);text-decoration:none}
main{padding-block:clamp(2rem,8vh,6rem)}
strong{color:var(--accent);letter-spacing:.08em}
h1{font:600 clamp(2.25rem,6vw,3.5rem)/1.12 Georgia,serif;letter-spacing:-.035em;margin:.25rem 0 .8rem}
p{color:var(--muted);margin:0 0 1.6rem}
label,h2{display:block;font-weight:650;font-size:1rem;margin:0 0 .5rem}
form{margin-bottom:2rem}
input{display:block;width:100%;padding:.75rem 1rem;font:inherit;color:inherit;background:var(--card);border:1px solid var(--muted);border-radius:.5rem}
:focus-visible{outline:3px solid var(--accent);outline-offset:3px}
ul{display:grid;gap:.65rem;grid-template-columns:repeat(auto-fit,minmax(min(100%,15rem),1fr));list-style:none;padding:0;margin:0}
li a{justify-content:space-between;min-height:3.5rem;height:100%;background:var(--card);border:1px solid var(--line);border-radius:.5rem;padding:.75rem 1rem;text-decoration:none;font-weight:550}
li a::after{content:'→' / ''}li a:hover{border-color:var(--accent);text-decoration:underline}
[role=status]{color:var(--muted)}[role=status]:not(:empty){margin:0 0 1rem}
</style>
</head>
<body>
<header><nav aria-label="Site"><a class="brand" href="/"><img src="/favicon.svg" width="32" height="32" alt="">${siteBrand}</a><a href="/">All tools</a><a href="/support/">Support</a></nav></header>
<main>
<strong>404</strong>
<h1>Page not found</h1>
<p>The link may be out of date. Check the address or choose a tool below.</p>
<form role="search" hidden><label for="tool">Find a tool</label>
<input id="tool" type="search" placeholder="Try “split PDF” or “Excel”" autocomplete="off" aria-controls="results"></form>
<h2 id="results-title">All tools</h2>
<div role="status" aria-atomic="true"></div>
<ul id="results" aria-labelledby="results-title">${items.join('\n')}</ul>
</main>
<script>(${searchTools.toString()})();</script>
</body>
</html>
`;
}
