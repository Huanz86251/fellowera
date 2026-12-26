import { readFile } from 'node:fs/promises';
import guides from '../learn/guides.json' with { type: 'json' };
import { learningPaths, lessonSlugs } from '../src/latex/lesson-slugs.js';

const courses = {
  'first-document': ['Your first LaTeX document', 6, 'Typeset a field note. Change the title in the source, then click a sentence in the PDF to edit the same file from the other side.'],
  equations: ['Write and number equations', 8, 'A cyclist rides out at 12 km/h and back at 24. Set the fractions side by side, then use a numbered equation to explain why the average is 16.'],
  'figures-tables': ['Pair a figure with a table', 10, 'Make a table of butterfly counts, size a chart to the page and keep its number correct when a second figure moves ahead of it.'],
  references: ['Cite a paper with BibTeX', 8, 'Two papers sit in reading.bib, but only one appears in the PDF. Add the missing citation and find out why the first citation changes number.'],
  troubleshooting: ['Debug a LaTeX file', 8, 'A percent sign hides half a sentence. A missing dollar sign stops the build. Learn which clues to trust when a PDF looks almost right.'],
  templates: ['Make a reusable lab report', 12, 'Separate pendulum readings from the page design, check the arithmetic and turn a worked report into a blank template for the next lab.'],
  'ai-review': ['Check a claim with an AI reviewer', 15, 'Two bike racks, one rainy Tuesday and a claim about a roof. Check the evidence and use MCP to review an AI suggestion before it reaches your paper.'],
};
const [hub] = learningPaths;
const escape = text => text.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;').replaceAll('"', '&quot;');
const number = index => String(index + 1).padStart(2, '0');
const arrow = '<span aria-hidden="true">→</span>';
const read = path => readFile(new URL('../learn/' + path, import.meta.url), 'utf8');
const parts = lessonSlugs.map((slug, i) => {
  const [title, time, intro] = courses[slug];
  return { path: learningPaths[i + 1], slug, i, title, time, intro, updated: slug === 'ai-review' ? '2026-12-26' : '2026-12-21' };
});
export const learningPages = [{ path: hub, updated: '2026-12-21', title: 'Learn LaTeX', intro: 'Seven hands-on LaTeX tutorials with editable projects and compiled PDFs. Practice equations, figures, citations, debugging and AI-assisted review.' }, ...parts];

// Keep the source examples, links and English lesson URLs shared. Native
// disclosures also work for visitors using just the HTML and downloaded ZIPs.
function readingGuides(slug) {
  const inline = text => escape(text).replace(/`([^`]+)`/gu, '<code>$1</code>');
  return '<div class="lesson-languages">' + Object.entries(guides).map(([lang, guide]) => {
    const [title, ...steps] = slug ? guide[slug] : [guide.intro];
    const list = slug ? steps.map(step => '<li>' + inline(step) + '</li>') :
      parts.map(p => '<li><a href="' + p.slug + '/">' + escape(guide[p.slug][0]) + '</a></li>');
    return '<details name="reading-guide" lang="' + lang + '"><summary>' + escape(guide.label) +
      '</summary><p>' + (slug ? '<strong>' + escape(title) + '</strong>' : escape(title)) +
      '</p><ol>' + list.join('') + '</ol></details>';
  }).join('') + '</div>';
}

function indexContent() {
  return `<section class="cover">
  <div><p class="kicker">FellowEra &nbsp; / &nbsp; Field guide</p>
    <h1>Learn LaTeX</h1>
    <p class="deck">Start with a sentence about birds at dusk. By the last lesson, you’ll be checking whether the evidence in a paper supports its conclusion.</p>
    <div class="actions"><a class="primary" href="first-document/">Start the first lesson ${arrow}</a><a href="#teaching">For instructors</a></div>
    ${readingGuides()}
  </div>
  <img src="mill.svg" width="540" height="370" alt="Swifts circling an old mill at sunset, the subject of the first field note.">
  </section>
  <section aria-labelledby="syllabus">
    <div class="list-head"><h2 id="syllabus">The lessons</h2><span>7 projects &nbsp; / &nbsp; about ${parts.reduce((total, p) => total + p.time, 0)} minutes</span></div>
    <p class="intro">Pick any lesson. Each opens a fresh local copy in your browser and includes a source ZIP and a PDF to compare. Only the connected AI exercise needs an account.</p>
    <ol class="syllabus">${parts.map(p => `<li><a href="${p.slug}/">
      <span class="num">${number(p.i)}</span><span class="brief"><strong>${p.title}</strong><span>${p.intro}</span></span>
      <span class="time">${p.time} min</span>${arrow}</a></li>`).join('')}</ol>
  </section>
  <section class="teaching" id="teaching"><div><p class="kicker">For instructors</p><h2>A 30-minute lab</h2></div>
    <div><p>Give pairs the <a href="first-document/project.zip" download="swifts.zip">field note</a> and the <a href="troubleshooting/project.zip" download="water-audit.zip">water audit</a>. One student reads the PDF while the other works in the source. Swap roles after the first task.</p>
    <ol><li><b>10 minutes.</b> Change the title from the left and a sentence from the right. Have each pair show where the two edits ended up in <code>main.tex</code>.</li>
    <li><b>15 minutes.</b> Follow <a href="troubleshooting/">the debugging exercise</a>. Ask for one error the compiler caught and one it missed. Compare the repaired output with the <a href="troubleshooting/example.pdf">reference PDF</a>.</li>
    <li><b>5 minutes.</b> Exchange source ZIPs. Can a classmate rebuild the same page? Collect the ZIP and PDF together.</li></ol>
    <p>On a shared computer, download your work before leaving and clear your local drafts. For offline classes, distribute the ZIPs in advance and use a desktop TeX installation with pdfLaTeX.</p></div>
  </section>`;
}

async function article(p) {
  const { slug, i, title, intro, time } = p;
  const sections = [];
  const text = (await read(slug + '/lesson.html')).replace(/<h2>([^<]+)<\/h2>/gu, (_, label) => {
    const id = label.toLowerCase().replace(/[^a-z0-9]+/gu, '-').replace(/^-|-$/gu, '');
    sections.push(`<li><a href="#${id}">${label}</a></li>`);
    return `<h2 id="${id}">${label}</h2>`;
  });
  const next = parts[i + 1];
  const previous = parts[i - 1];
  return `<div class="layout"><article>
    <header class="lesson-head">
      <p class="kicker"><a href="../">Learn LaTeX</a> / ${number(i)} of 07 / ${time}&nbsp;min</p>
      <h1>${title}</h1><p class="deck">${intro}</p>
      <div class="actions"><a class="primary" href="../../../latex/?lesson=${slug}" target="_blank" rel="noopener nofollow">Open in editor <span aria-hidden="true">→</span></a>
      <a download="fellowera-${slug}.zip" href="project.zip">Download ZIP</a>
      <a href="example.pdf">View PDF</a></div>
      <p class="hint">Opens a local copy in a new tab. ${slug === 'ai-review' ? 'Sign in only when you reach the connected review.' : 'No sign-in needed.'}</p>
      ${readingGuides(slug)}
    </header>
    <div class="prose">${text}
    <details class="source"><summary>Full starting file · main.tex</summary><pre><code>${escape((await read(slug + '/main.tex')).trimEnd())}</code></pre><p>The <a href="project.zip" download="fellowera-${slug}.zip">project ZIP</a> includes all files needed to compile this example.</p></details>
    </div>
  </article>
  <aside class="rail"><div>
    <figure><a href="example.pdf"><img src="preview.png" width="850" height="1100" alt="Open the compiled PDF for ${title}"></a>
    <figcaption>Starting PDF &nbsp; · &nbsp; 1 page</figcaption></figure>
    <nav aria-label="On this page"><p class="kicker">In this lesson</p><ol>${sections.join('')}</ol></nav>
  </div></aside></div>
  <nav class="adjacent" aria-label="More lessons">
    <a href="${previous ? '../' + previous.slug + '/' : '../'}">← ${previous?.title ?? 'All lessons'}</a>
    <a href="${next ? '../' + next.slug + '/' : '../'}">${next?.title ?? 'Back to all lessons'} ${arrow}</a></nav>`;
}

function learningSchema(page, canonical) {
  const home = new URL('/', canonical).href;
  const course = new URL(hub, home).href;
  const item = (name, url) => ({ name, url, '@id': url });
  const trail = [item('FellowEra', home), item(learningPages[0].title, course)];
  if (page.slug) trail.push(item(page.title, canonical));
  const breadcrumb = {
    '@type': 'BreadcrumbList',
    itemListElement: trail.map(({ name, url }, i) => ({ '@type': 'ListItem', position: i + 1, name, item: url })),
  };
  const resource = {
    ...item(page.title, canonical), description: page.intro, inLanguage: 'en', dateModified: page.updated,
    ...(page.slug ? {
      '@type': 'LearningResource', learningResourceType: 'Tutorial',
      educationalLevel: ['templates', 'ai-review'].includes(page.slug) ? 'Intermediate' : 'Beginner',
      timeRequired: 'PT' + page.time + 'M', isPartOf: { '@id': course },
    } : {
      '@type': 'CollectionPage',
      hasPart: parts.map(part => ({ '@type': 'LearningResource', ...item(part.title, new URL(part.path, home).href) })),
    }),
  };
  return JSON.stringify({ '@context': 'https://schema.org', '@graph': [breadcrumb, resource] }).replaceAll('<', '\\u003c');
}

export async function learningHtml(page, site) {
  const base = page.slug ? '../../../' : '../../';
  const course = page.slug ? '../' : './';
  const canonical = new URL(page.path, site || 'https://fellowera.com/').href;
  const url = escape(canonical);
  const title = page.title + (page.slug ? ' | FellowEra LaTeX' : ' with seven practical projects | FellowEra');
  return `<!doctype html>
<html lang="en"><head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>${title}</title>
  <meta name="description" content="${escape(page.intro)}">
  <link rel="canonical" href="${url}">
  <script type="application/ld+json">${learningSchema(page, canonical)}</script>
  <meta property="og:url" content="${url}">
  <meta property="og:title" content="${title}">
  <meta property="og:description" content="${escape(page.intro)}">
  <link rel="icon" href="${base}favicon.svg" type="image/svg+xml">
  <link rel="stylesheet" href="${course}guide.css">
</head>
<body><a class="skip" href="#main">Skip to content</a>
  <header class="mast"><nav class="wrap" aria-label="Main">
    <a class="brand" href="${base}"><img width="32" height="32" alt="" src="${base}favicon.svg">FellowEra</a>
    <a href="${course}#syllabus">Lessons</a><a class="mcp" href="${base}latex-mcp/">MCP guide</a>
    <a class="editor" href="${base}latex/">LaTeX editor ${arrow}</a>
  </nav></header>
  <main class="wrap" id="main">${page.slug ? await article(page) : indexContent()}</main>
  <footer class="wrap"><span>FellowEra &nbsp; / &nbsp; Learn LaTeX</span><a href="${base}latex-mcp/">MCP guide</a><a href="${base}support/">Support</a><a href="${base}privacy/">Privacy</a><a href="https://github.com/Huanz86251/fellowera/tree/main/learn">Lesson sources</a></footer>
</body></html>`;
}
