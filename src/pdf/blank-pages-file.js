import { PDFBool, PDFDict, PDFName, PDFRawStream } from 'pdf-lib';
import { contentOperations, contentText, pageContentStreams } from './content-stream.js';
import { openPageReview, pageRemovalProtection } from './page-removal-safety.js';
import { tagValue } from './tagged-page-objects.js';

const name = PDFName.of;
const numeric = /^[+-]?(?:\d+(?:\.\d*)?|\.\d+)$/u;
const drawingSetup = new Map([['q', 0], ['Q', 0], ['cm', 6], ['re', 4], ['W', 0], ['W*', 0], ['n', 0]]);
const textOperators = new Set(['Tj', 'TJ', "'", '"']);
const textSetup = new Map([['Tc', 1], ['Tw', 1], ['Tz', 1], ['TL', 1], ['Tr', 1], ['Ts', 1],
  ['Td', 2], ['TD', 2], ['Tm', 6], ['T*', 0], ['g', 1], ['G', 1], ['rg', 3], ['RG', 3], ['k', 4], ['K', 4]]);

function pageProgram(streams, resources, forms = new Set()) {
  let objectKind, textObject = false;
  for (const { value, operands: tokens } of contentOperations(contentText(streams, 96 * 1024))) {
    if (textOperators.has(value)) return 'text';
    const operands = tokens.map((token) => token.value);
    if (value === 'BT' && !textObject && !operands.length) { textObject = true; continue; }
    if (textObject) {
      if (value === 'ET' && !operands.length) { textObject = false; continue; }
      if (value === 'Tf' && operands.length === 2 && operands[0].startsWith('/') && numeric.test(operands[1])) continue;
      if (operands.length === textSetup.get(value) && operands.every((operand) => numeric.test(operand))) continue;
      return 'artwork';
    }
    if (value === 'Do' && operands.length === 1 && operands[0].startsWith('/') && !objectKind) {
      const images = tagValue(resources, 'XObject');
      const object = images instanceof PDFDict && images.lookup(name(operands[0].slice(1)));
      if (!(object instanceof PDFRawStream) || object.dict.has(name('OC')) || object.dict.has(name('StructParents'))) return 'artwork';
      const type = tagValue(object.dict, 'Subtype');
      if (type === name('Image') && !object.dict.has(name('SMask')) && !object.dict.has(name('Mask')) &&
          tagValue(object.dict, 'ImageMask') !== PDFBool.True) {
        objectKind = 'scan';
      } else if (type === name('Form') && !object.dict.has(name('Group')) && !forms.has(object) && forms.size < 8) {
        forms.add(object);
        objectKind = pageProgram([object], tagValue(object.dict, 'Resources') ?? resources, forms);
        if (objectKind !== 'scan' && objectKind !== 'blank') return objectKind;
      } else return 'artwork';
    } else if (operands.length !== drawingSetup.get(value) || operands.some((operand) => !numeric.test(operand))) return 'artwork';
  }
  return textObject ? 'unreadable' : objectKind ?? 'blank';
}

export async function inspectBlankPages(bytes) {
  const { status, pdf } = await openPageReview(bytes);
  if (status !== 'ready') return { status };
  const pages = pdf.getPages();
  const protection = pageRemovalProtection(pdf, pages);
  const rows = pages.map((page, index) => {
    let kind = protection[index];
    if (!kind) {
      try { kind = pageProgram(pageContentStreams(page), page.node.Resources()); }
      catch { kind = 'unreadable'; }
    }
    return { page: index + 1, kind };
  });
  return { status, rows };
}
