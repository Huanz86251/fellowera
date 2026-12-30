import { PDFDocument, PDFHexString, PDFName, PDFString } from 'pdf-lib';
import { combineFixture } from './pdf-combine-fixture.mjs';

const name = PDFName.of;
const settings = { updateMetadata: false };
const fixtureDate = new Date('2026-11-30T12:00:00Z');

export const relativeWebPath = '../checklists/harbor.pdf#page=2';
export const absoluteWebAddress = 'https://reference.example.invalid/unchanged.pdf';

export function relativeWebBase(host) {
  return `https://${host}.example.invalid/fleet/2026/`;
}

export async function relativeWebLinksPdf({
  label = 'Dispatch', host = 'incoming', base = relativeWebBase(host), relativeOnly = false, compound, wrapped = [],
} = {}) {
  const pdf = relativeOnly
    ? await PDFDocument.create(settings)
    : await PDFDocument.load(await combineFixture(label), settings);
  const { catalog, context } = pdf;
  pdf.setCreationDate(fixtureDate);
  pdf.setModificationDate(fixtureDate);
  const string = (key, value) => wrapped.includes(key)
    ? PDFHexString.of(Buffer.from(value, 'ascii').toString('hex').replace(/.{7}/gu, '$&\r\n'))
    : PDFString.of(value);
  if (base) catalog.set(name('URI'), context.register(context.obj({ Base: string('Base', base) })));
  const page = relativeOnly ? pdf.addPage() : pdf.getPage(0);
  if (relativeOnly) pdf.addPage();

  const addLink = (value, index = 0) => {
    const y = 204 - index * 23;
    const action = { S: 'URI', URI: string('URI', value) };
    if (!index && compound === 'next') {
      action.Next = { S: 'URI', URI: PDFString.of(absoluteWebAddress + '#next') };
    }
    const annotation = context.obj({
      Type: 'Annot', Subtype: 'Link', P: page.ref, Rect: [48, y, 168, y + 15],
      Contents: string('Contents', index ? 'Absolute control' : 'Relative guide'), Border: [0, 0, 0],
      A: action,
    });
    if (!index && compound === 'additional') {
      annotation.set(name('AA'), context.obj({ U: { S: 'URI', URI: PDFString.of(absoluteWebAddress + '#additional') } }));
    }
    page.node.addAnnot(context.register(annotation));
  };

  addLink(relativeWebPath);
  if (!relativeOnly) addLink(absoluteWebAddress, 1);
  if (compound === 'ambiguous') addLink(relativeWebPath);
  return pdf.save({ useObjectStreams: false, updateFieldAppearances: false });
}
