import React from 'react';
import latex from '../src/app/guides/latex.js';
import pdf from '../src/app/guides/pdf.js';
import sheets from '../src/app/guides/sheets.js';
import json from '../src/app/guides/json.js';
import { canonicalToolHref } from '../src/app/web-locales.js';

export const guides = { ...latex, ...pdf, ...sheets, ...json };

// Build only. The browser reuses this page's article without downloading any of the other guides.
export function ReadingGuide({ id, copy }) {
  const { sections, faq, related, sample } = guides[id];
  const editor = id === 'latex-editor';
  return <article className="reading-guide" id={editor ? 'latex-quick-guide' : 'tool-guide'} data-guide={id} lang="en">
    {sections.map(({ heading, paragraphs, steps, example }) =>
      <section key={heading} id={example && sample ? 'example' : undefined}>
        <h2>{heading}</h2>
        {paragraphs.map(line => <p key={line}>{line}</p>)}
        {steps && <ol>{steps.map(step => <li key={step}>{step}</li>)}</ol>}
        {example && <pre><code>{example}</code></pre>}
        {sample && example && <div className="guide-sample"><span data-open-example="" />
          <a href={'./' + sample.file} download="">{sample.label}</a>
        </div>}
      </section>)}
    <section>
      <h2>Frequently asked questions</h2>
      {faq.map(([question, answer]) => <details key={question}>
        <summary>{question}</summary><p>{answer}</p>
      </details>)}
    </section>
    <nav aria-label="Further reading">
      {related.map(slug => <a key={slug} href={(editor ? '../' : './') + canonicalToolHref(slug, 'en').slice(2)}>
        {copy.tools[slug][0]}
      </a>)}
      {id.startsWith('latex-') && <a href={(editor ? '../' : './') + 'latex-package-compatibility.html'}>Check supported LaTeX packages</a>}
    </nav>
  </article>;
}
