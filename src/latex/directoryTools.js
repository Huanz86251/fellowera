import { officeHref, officePages } from '../app/office-pages.js';
import { searchHelp } from '../app/search-help.js';
import { searchPublicToolPages } from '../app/tool-copy.js';
import { toolHref } from '../app/web-locales.js';

// The palette can search the rest of the site without navigating away from
// the draft. Only an explicit selection opens a page. Neither the query nor
// project data is included in its address.
export function directoryTools(input, copy, language) {
  if (!copy || !input.trim()) return [];
  const { results, conversion, fragment, unsupported } = searchPublicToolPages(input, copy);
  if (unsupported) {
    const help = searchHelp(unsupported, language, input);
    if (!help || !copy.tools[help.tool]) return [];
    return [{ kind: 'directory', id: help.tool, displayLabel: copy.tools[help.tool][0], description: help.message,
      href: '.' + toolHref(help.tool, language), score: 0 }];
  }
  // LaTeX results are handled in place by the workbench commands.
  if (results[0]?.id.startsWith('latex-')) return [];
  return results.filter(({ id, score }) => score <= 1 && !id.startsWith('latex-')).slice(0, 4).map(({ id, name, score }) => {
    const office = id === 'office-to-pdf';
    const hash = id === 'yaml-json' && conversion?.direction ? '#' + conversion.direction :
      (id === 'compress-pdf' || id === 'pdf-editor') && fragment ? fragment : '';
    const href = office ? officeHref(conversion?.edition, language) : toolHref(id, language);
    return { kind: 'directory', id, score, href: '.' + href + hash,
      displayLabel: office && language === 'en' ? officePages[conversion?.edition]?.[0] ?? name : name };
  });
}
