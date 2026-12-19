import React from 'react';
import latex from '../src/app/guides/latex.js';
import pdf from '../src/app/guides/pdf.js';
import sheets from '../src/app/guides/sheets.js';
import json from '../src/app/guides/json.js';
import organize from '../src/app/guides/pdf-organize.js';
import convert from '../src/app/guides/pdf-convert.js';
import more from '../src/app/guides/more-tools.js';
import office from '../src/app/guides/office.js';
import formats from '../src/app/guides/office-formats.js';
import archive from '../src/app/guides/archive.js';
import yaml from '../src/app/guides/yaml.js';
import screenshots from '../src/app/guides/screens.js';
import localized from '../src/app/guides/localized.js';
import { canonicalToolHref, webLocale } from '../src/app/web-locales.js';

const english = { ...latex, ...pdf, ...sheets, ...json, ...organize, ...convert, ...more, ...office, ...formats, ...archive, ...yaml };

export function guideFor(id, language) {
  return language === 'en' ? english[id] : localized[language]?.[id];
}

// Build only. The browser reuses this page's article without downloading any of the other guides.
export function ReadingGuide({ id, tool = id, copy, language = 'en' }) {
  const { sections, faq, related, sample, labels, image = screenshots[id] } = guideFor(id, language);
  const editor = id === 'latex-editor';
  const base = editor ? '../' : './';
  return <article className="reading-guide" id={editor ? 'latex-quick-guide' : 'tool-guide'}
    data-guide={tool} data-language={language} lang={webLocale(language).tag}>
    {sections.map(({ heading, paragraphs, steps, example, comparison }, index) =>
      <section key={heading} id={example && sample ? 'example' : undefined}>
        <h2>{heading}</h2>
        {paragraphs.map(line => <p key={line}>{line}</p>)}
        {steps && <ol>{steps.map(step => <li key={step}>{step}</li>)}</ol>}
        {example && <pre><code>{example}</code></pre>}
        {comparison && <table>
          <caption>{comparison.caption}</caption>
          <thead><tr>{comparison.columns.map(label => <th scope="col" key={label}>{label}</th>)}</tr></thead>
          <tbody>{comparison.rows.map(([key, ...values]) =>
            <tr key={key}><th scope="row">{key}</th>{values.map((value, i) =>
              <td key={comparison.columns[i + 1]}>{value}</td>)}</tr>)}</tbody>
        </table>}
        {sample && example && <div className="guide-sample"><span data-open-example="" />
          <a href={'./' + sample.file} download="">{sample.label}</a>
        </div>}
        {index === 0 && language === 'en' && image &&
          <figure><img src={base + 'images/guides/' + id + '.webp'} width={image.width} height={image.height}
            alt={image.alt} loading="lazy" decoding="async" /></figure>}
      </section>)}
    <section>
      <h2>{labels?.faq ?? 'Frequently asked questions'}</h2>
      {faq.map(([question, answer]) => <details key={question}>
        <summary>{question}</summary><p>{answer}</p>
      </details>)}
    </section>
    <nav aria-label={labels?.related ?? 'Further reading'}>
      {related.map(slug => <a key={slug} href={base + canonicalToolHref(slug, language).slice(2)}>
        {copy.tools[slug][0]}
      </a>)}
      {id.startsWith('latex-') && <>
        {language === 'en' && <a href={base + 'learn/latex/'}>Learn LaTeX with practice projects</a>}
        <a href={base + 'latex-package-compatibility.html'}>Check supported LaTeX packages</a>
        <a href={base + 'latex-mcp/'}>Connect an AI client to a LaTeX project with MCP</a>
      </>}
      {language === 'en' ? <a href={base + 'support/#local-processing'}>How to check local file processing</a>
        : <a href={base + 'privacy/'} hrefLang="en">{labels.privacy}</a>}
    </nav>
  </article>;
}
