import { PDFDocument, PDFHexString, PDFName, PDFString } from 'pdf-lib';
import { linkFixture } from './pdf-links-fixture.mjs';
import { taggedPagesPdf } from './pdf-tagged-pages-fixture.mjs';

const name = PDFName.of;
const heading = (title) => PDFHexString.fromText(title);
export const contentsChineseTitle = '北侧站点 / Pressure valve';
export const longContentsTitle = 'A long checklist for pressure, inspection records, running totals and the orientation of cross-page references';

export async function pdfContentsFixture({ count = 0, chinese = false, tagged = false, inherited = false } = {}) {
  const bytes = tagged ? await taggedPagesPdf('Tagged source', { pageCount: 3 }) : await linkFixture();
  const pdf = await PDFDocument.load(bytes, { updateMetadata: false });
  const { context, catalog } = pdf, [cover, plan, last] = pdf.getPages();
  if (inherited) {
    catalog.Pages().set(name('Rotate'), context.obj(90));
    catalog.Pages().set(name('CropBox'), context.obj([60, 110, 510, 630]));
  }
  const modernName = PDFString.of('section-view');
  const view = [plan.ref, name('XYZ'), 186, 329, 1.5];
  const dests = catalog.lookup(name('Names')) ?? context.obj({});
  const previous = dests.lookup(name('Dests'))?.lookup(name('Names'))?.asArray() ?? [];
  dests.set(name('Dests'), context.obj({ Names: [...previous, modernName, { D: view }] }));
  catalog.set(name('Names'), dests);
  catalog.set(name('Dests'), context.obj({ 'section-view': [last.ref, name('FitR'), 51, 96, 295, 385] }));

  const root = context.nextRef();
  const chapters = [
    { title: 'Station overview', Dest: [cover.ref, name('Fit')] },
    { title: 'Maintenance sections', entries: [
      { title: chinese ? contentsChineseTitle : 'Pressure valve', A: { S: 'GoTo', D: modernName } },
      { title: longContentsTitle, Dest: name('section-view') },
      ...Array.from({ length: count }, (_, index) => ({ title: 'Inspection checkpoint ' + String(index + 1).padStart(2, '0'),
        Dest: [plan.ref, name('XYZ'), null, 329, null] })),
    ] },
    { title: 'Archive appendix', Dest: [last.ref, name('Fit')] },
    { title: 'Vendor website', A: { S: 'URI', URI: PDFString.of('https://example.invalid/reference') } },
    { title: 'Missing page reference', A: { S: 'GoTo', D: PDFString.of('unavailable') } },
  ];
  function install(items, parent) {
    const refs = items.map(() => context.nextRef());
    let count = items.length;
    items.forEach(({ title, entries, ...target }, index) => {
      const ref = refs[index];
      const nested = entries && install(entries, ref);
      if (nested) count += nested.Count;
      context.assign(ref, context.obj({ Title: heading(title), Parent: parent,
        ...(refs[index - 1] && { Prev: refs[index - 1] }), ...(refs[index + 1] && { Next: refs[index + 1] }),
        ...nested, ...target,
      }));
    });
    return { First: refs[0], Last: refs.at(-1), Count: count };
  }
  context.assign(root, context.obj({ Type: 'Outlines', ...install(chapters, root) }));
  catalog.set(name('Outlines'), root);
  return pdf.save({ updateFieldAppearances: false });
}

export async function pdfContentsFontFixture({ title, chinese = false } = {}) {
  const pdf = await PDFDocument.load(await pdfContentsFixture({ chinese }), { updateMetadata: false });
  const outline = pdf.catalog.lookup(name('Outlines'));
  const first = outline.lookup(name('First'));
  const sections = first.lookup(name('Next'));
  const target = sections.lookup(name(chinese ? 'Next' : 'First'));
  first.set(name('Title'), heading(''));
  if (title) target.set(name('Title'), heading(title));
  pdf.setCreationDate(new Date('2026-05-15T09:00:00Z'));
  pdf.setModificationDate(new Date('2026-05-15T09:00:00Z'));
  return pdf.save({ updateFieldAppearances: false });
}
