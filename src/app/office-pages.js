// Separate reading guides share one file converter. Languages without a
// format-specific guide always open the converter in the selected language.
import { toolHref } from './web-locales.js';

export const officePages = {
  'word-to-pdf': ['Word to PDF', 'Turn a Word document into a PDF on this device. Check the page breaks, fonts and footnotes before sharing.'],
  'excel-to-pdf': ['Excel to PDF', 'Save a workbook as a PDF with its print settings or fit each sheet on one page. Review wide tables before printing.'],
  'powerpoint-to-pdf': ['PowerPoint to PDF', 'Save slides as PDF pages, choose a slide range or include speaker notes. Your presentation stays in this browser.'],
};

export function officeRoute(edition, locale) {
  return locale === 'en' && Object.hasOwn(officePages, edition) ? edition : 'office-to-pdf';
}

export function officeCopy(copy, edition, locale) {
  if (locale !== 'en' || !Object.hasOwn(officePages, edition)) return copy;
  const { tools } = copy;
  return { ...copy, tools: { ...tools, 'office-to-pdf': [...officePages[edition], ...tools['office-to-pdf'].slice(2)] } };
}

export function officeHref(edition, locale) {
  return toolHref(officeRoute(edition, locale), locale);
}
