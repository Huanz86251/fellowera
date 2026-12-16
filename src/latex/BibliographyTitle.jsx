import { createElement, Fragment } from 'react';

const elements = { bold: 'strong', italic: 'em', smallcaps: 'span', sup: 'sup', sub: 'sub', span: 'span' };

export function BibliographyTitle({ parts, children }) {
  if (!parts) return children;
  return parts.map((part, index) => typeof part === 'string'
    ? <Fragment key={index}>{part}</Fragment>
    : createElement(elements[part.style], { key: index, className: part.style === 'smallcaps' ? 'latex-citation-small-caps' : undefined },
      <BibliographyTitle parts={part.children} />));
}
