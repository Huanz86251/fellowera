import { PDFArray, PDFDict, PDFDocument, PDFName, PDFNumber, PDFObjectCopier, PDFRawStream, PDFRef, PDFString } from 'pdf-lib';
import { contentOperations, contentText, pageContentStreams } from '../content-stream.js';

const key = PDFName.of;
const numeric = value => value instanceof PDFNumber && Number.isFinite(value.asNumber());
const only = (dict, keys) => dict instanceof PDFDict && dict.keys().every(k => keys.includes(k.decodeText()));
const safeName = value => value instanceof PDFName && value.asString().length <= 127;

function numbers(value, count) {
  return value instanceof PDFArray && value.size() === count && value.asArray().every(numeric);
}

function simpleStream(stream) {
  if (!(stream instanceof PDFRawStream) || !only(stream.dict, ['Length', 'Length1', 'Length2', 'Length3', 'Filter'])) return false;
  return stream.dict.entries().every(([k, v]) => k === key('Filter') ? v === key('FlateDecode') :
    numeric(v) || v instanceof PDFRef && numeric(stream.dict.lookup(k)));
}

// Copy only the referenced embedded font, never any page dictionaries or
// document actions. More complex encodings and resources use the image path.
function supportedFont(font) {
  if (!only(font, ['Type', 'Subtype', 'BaseFont', 'FirstChar', 'LastChar', 'Widths', 'FontDescriptor', 'ToUnicode']) ||
    font.get(key('Type')) !== key('Font') || !safeName(font.get(key('BaseFont'))) ||
    !simpleStream(font.lookup(key('ToUnicode')))) return false;
  const type = font.get(key('Subtype'));
  const program = type === key('TrueType') ? 'FontFile2' : type === key('Type1') ? 'FontFile' : null;
  if (!program || !numeric(font.get(key('FirstChar'))) || !numeric(font.get(key('LastChar')))) return false;
  const first = font.get(key('FirstChar')).asNumber();
  const last = font.get(key('LastChar')).asNumber();
  if (first < 0 || last > 255 || !numbers(font.lookup(key('Widths')), last - first + 1)) return false;
  const descriptor = font.lookup(key('FontDescriptor'));
  if (!only(descriptor, ['Type', 'FontName', 'Flags', 'FontBBox', 'ItalicAngle', 'Ascent', 'Descent',
    'CapHeight', 'XHeight', 'StemV', 'CharSet', program]) ||
    descriptor.get(key('Type')) !== key('FontDescriptor') || descriptor.get(key('FontName')) !== font.get(key('BaseFont')) ||
    !numbers(descriptor.get(key('FontBBox')), 4) || !simpleStream(descriptor.lookup(key(program)))) return false;
  return descriptor.entries().every(([k, value]) => numeric(value) || safeName(value) ||
    k === key('CharSet') && value instanceof PDFString ||
    k === key('FontBBox') || k === key(program));
}

const operators = new Set(('q Q cm w J j M d m l c v y h re S s f f* B B* b b* n W W* g G rg RG ' +
  'BT ET Tc Tw Tz TL Tf Tr Ts Td TD Tm T* Tj TJ BMC BDC EMC').split(' '));

function knownContent(text, fonts) {
  let depth = 0, marks = 0, inText = false, hasText = false;
  const used = new Map();
  for (const { value, operands } of contentOperations(text)) {
    if (!operators.has(value)) return;
    if (value === 'q' && ++depth > 28 || value === 'Q' && --depth < 0) return;
    if (value === 'BDC' || value === 'BMC') {
      if (++marks > 64 || !/^\/[\w.-]{1,100}$/u.test(operands[0]?.value) || operands[0].value === '/OC') return;
      if (value === 'BDC' && !(operands.length === 5 && operands[1].value === '<<' && operands[4].value === '>>' &&
        (operands[2].value === '/MCID' && /^\d+$/u.test(operands[3].value) ||
         operands[2].value === '/ActualText' && !operands[3].value))) return;
    }
    if (value === 'EMC' && --marks < 0) return;
    if (value === 'BT' || value === 'ET') {
      if (inText === (value === 'BT')) return;
      inText = value === 'BT';
    }
    if (value === 'Tr' && !['0', '1', '2'].includes(operands[0]?.value)) return;
    if (value === 'Tf') {
      if (!/^\/[\w.-]{1,100}$/u.test(operands[0]?.value)) return;
      const name = key(operands[0].value.slice(1));
      if (!used.has(name)) {
        if (!supportedFont(fonts.lookup(name))) return;
        used.set(name, fonts.get(name));
      }
    }
    if (value === 'Tj' || value === 'TJ') {
      if (!inText || !used.size) return;
      hasText = true;
    }
  }
  if (hasText && !inText && !depth && !marks) return used;
}

// PDF.js remains the authority for permissions, page count, orientation and
// dimensions. The second parser is optional and bounded to small text files.
export async function vectorSource(file, count, signal) {
  if (!file || file.size > 32 * 1024 * 1024) return;
  try {
    const bytes = await file.arrayBuffer();
    signal.throwIfAborted();
    const source = await PDFDocument.load(bytes, { updateMetadata: false, throwOnInvalidObject: true });
    if (source.getPageCount() !== count || source.catalog.has(key('OCProperties'))) return;
    return source;
  } catch { signal.throwIfAborted(); }
}

export function vectorAppender(pdf, source) {
  const copier = PDFObjectCopier.for(source.context, pdf.context);
  function plan(index, { width, height }) {
    const page = source.getPage(index);
    if (page.getRotation().angle || page.node.has(key('Annots')) || page.node.has(key('Group')) ||
      page.node.has(key('UserUnit')) || page.node.has(key('AA'))) return;
    for (const box of [page.getMediaBox(), page.getCropBox()]) {
      if (box.x !== 0 || box.y !== 0 || Math.abs(box.width - width) > .00001 || Math.abs(box.height - height) > .00001) return;
    }
    const resources = page.node.Resources();
    if (!only(resources, ['Font', 'ProcSet'])) return;
    const fonts = resources.lookup(key('Font'));
    const streams = pageContentStreams(page);
    if (!(fonts instanceof PDFDict) || streams?.length !== 1 || !simpleStream(streams[0])) return;
    const used = knownContent(contentText(streams, 4 * 1024 * 1024), fonts);
    if (used) return { used, stream: streams[0] };
  }

  return (index, geometry) => {
    let candidate;
    try { candidate = plan(index, geometry); }
    catch { return false; }
    if (!candidate) return false;
    const page = pdf.addPage([geometry.width, geometry.height]);
    const fonts = pdf.context.obj({});
    for (const [name, resource] of candidate.used) fonts.set(name, copier.copy(resource));
    page.node.set(key('Resources'), pdf.context.obj({ Font: fonts }));
    page.node.set(key('Contents'), pdf.context.register(copier.copy(candidate.stream)));
    return true;
  };
}
