import { PDFDict, PDFDocument, PDFName, PDFNumber, PDFObjectCopier } from 'pdf-lib';
import { contentOperations, contentText, pageContentStreams } from '../content-stream.js';
import { only, simpleStream, supportedFont } from './fonts.js';
import { archiveLinks } from './links.js';

const key = PDFName.of;
const operators = new Set(('q Q cm gs w J j M d m l c v y h re S s f f* B B* b b* n W W* g G rg RG ' +
  'BT ET Tc Tw Tz TL Tf Tr Ts Td TD Tm T* Tj TJ BMC BDC EMC').split(' '));

// LibreOffice escapes spaces in tags such as /Preformatted#20Text.
// Check the decoded tag as well, so optional content cannot be smuggled in.
function markedTag(value) {
  if (!/^\/(?:[\w.-]|#[\da-fA-F]{2}){1,100}$/u.test(value)) return false;
  const tag = value.slice(1).replace(/#([\da-fA-F]{2})/gu, (_, hex) => String.fromCharCode(parseInt(hex, 16)));
  return tag !== 'OC' && /^[\w. -]+$/u.test(tag);
}

// Chromium and Office may explicitly select fully opaque, normal paint.
// Never copy soft masks, transparency or any linked graphics resources.
function opaqueState(state) {
  return only(state, ['Type', 'CA', 'ca', 'BM']) && state.entries().every(([k, value]) => {
    if (k === key('Type')) return value === key('ExtGState');
    if (k === key('BM')) return value === key('Normal');
    return value instanceof PDFNumber && value.asNumber() === 1;
  });
}

function knownContent(text, fonts, states) {
  let depth = 0, marks = 0, inText = false, hasText = false;
  const used = new Map(), graphics = new Map();
  for (const { value, operands } of contentOperations(text)) {
    if (!operators.has(value)) return;
    if (value === 'q' && ++depth > 28 || value === 'Q' && --depth < 0) return;
    if (value === 'BDC' || value === 'BMC') {
      if (++marks > 64 || !markedTag(operands[0]?.value)) return;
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
    if (value === 'gs') {
      if (!(states instanceof PDFDict) || operands.length !== 1 || !/^\/[\w.-]{1,100}$/u.test(operands[0].value)) return;
      const name = key(operands[0].value.slice(1));
      if (!opaqueState(states.lookup(name))) return;
      graphics.set(name, states.get(name));
    }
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
  if (hasText && !inText && !depth && !marks) return { used, graphics };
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
  const links = archiveLinks(source, pdf);
  const copier = PDFObjectCopier.for(source.context, pdf.context);
  function plan(index, { width, height }) {
    const page = source.getPage(index);
    if (page.getRotation().angle || page.node.has(key('Group')) ||
      page.node.has(key('UserUnit')) || page.node.has(key('AA'))) return;
    for (const box of [page.getMediaBox(), page.getCropBox()]) {
      if (box.x !== 0 || box.y !== 0 || Math.abs(box.width - width) > .00001 || Math.abs(box.height - height) > .00001) return;
    }
    const resources = page.node.Resources();
    if (!only(resources, ['Font', 'ProcSet', 'ExtGState'])) return;
    const fonts = resources.lookup(key('Font'));
    const streams = pageContentStreams(page);
    if (!(fonts instanceof PDFDict) || streams?.length !== 1 || !simpleStream(streams[0])) return;
    const used = knownContent(contentText(streams, 4 * 1024 * 1024), fonts, resources.lookup(key('ExtGState')));
    const annotations = used && links.plan(page);
    if (annotations) return { ...used, stream: streams[0], annotations };
  }

  function append(index, geometry) {
    let candidate;
    try { candidate = plan(index, geometry); }
    catch { return false; }
    if (!candidate) return false;
    const page = pdf.addPage([geometry.width, geometry.height]);
    const resources = pdf.context.obj({});
    for (const [type, entries] of [['Font', candidate.used], ['ExtGState', candidate.graphics]]) {
      if (!entries.size) continue;
      const dict = pdf.context.obj({});
      for (const [name, resource] of entries) dict.set(name, copier.copy(resource));
      resources.set(key(type), dict);
    }
    page.node.set(key('Resources'), resources);
    page.node.set(key('Contents'), pdf.context.register(copier.copy(candidate.stream)));
    links.add(page, candidate.annotations);
    return true;
  }
  append.finish = links.finish;
  return append;
}
