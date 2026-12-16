import { PDFBool, PDFDict, PDFName, encodeToBase64 } from 'pdf-lib';
import { correctTerminalCrossReference } from './terminal-cross-reference.js';
import { propertySettings } from './document-properties-settings.js';
import { validOpeningTarget } from './opening-view.js';
import { localOpeningOperand, readNativePageDestination } from './page-extract-links.js';
import { decodePdfTextString } from './pdf-object-graph.js';
import { readPdfXmp, writePdfXmpTitle } from './pdf-xmp.js';
import { QpdfCrossReferenceOffsetError, QpdfObjectCountWarning, qpdfObjectEdits, qpdfObjectKey as objectKey } from './qpdf-json.js';
import { loadRewritablePdf, pdfVersion } from './rewritable-pdf.js';

const key = PDFName.of;
const object = (value) => value && typeof value === 'object' && !Array.isArray(value);
const nameValue = (value) => value instanceof PDFName ? value.decodeText() : null;
const text = (value, utf8Allowed) => decodePdfTextString(value, utf8Allowed)?.trim() ?? '';

function openingProperties(pdf) {
  const { catalog } = pdf;
  const openingLayout = nameValue(catalog.lookup(key('PageLayout')));
  const openingPanel = nameValue(catalog.lookup(key('PageMode')));
  let openingTarget = null;
  try {
    const operand = localOpeningOperand(pdf);
    const target = operand && readNativePageDestination(pdf, operand);
    if (target && validOpeningTarget(target)) openingTarget = target;
  } catch {
    // Other properties can still be edited when the existing destination is unreadable.
  }
  const openingAction = catalog.has(key('OpenAction')) ? openingTarget ? 'page' : 'other' : 'default';
  return { openingLayout, openingPanel, openingTarget, openingAction };
}

function properties(pdf, xmp) {
  const { catalog, context } = pdf;
  const info = context.lookup(context.trailerInfo.Info);
  const viewer = catalog.lookup(key('ViewerPreferences'));
  const effectiveVersion = pdfVersion(pdf).toFixed(1);
  const utf8Allowed = effectiveVersion === '2.0';
  return {
    title: xmp.defaultTitle ?? '',
    alternativeTitle: xmp.title ?? '',
    legacyTitle: info instanceof PDFDict ? text(info.lookup(key('Title')), utf8Allowed).slice(0, 1024) : '',
    legacyTitlePresent: info instanceof PDFDict && info.has(key('Title')),
    archiveFour: Boolean(xmp.profiles?.archive.part?.includes('4')),
    language: text(catalog.lookup(key('Lang')), utf8Allowed).slice(0, 128),
    displayTitle: viewer instanceof PDFDict && viewer.lookup(key('DisplayDocTitle')) === PDFBool.True,
    titleEditable: xmp.state === 'missing' || Boolean(xmp.editable),
    displayEditable: !catalog.has(key('ViewerPreferences')) || viewer instanceof PDFDict,
    effectiveVersion,
    pages: pdf.getPageCount(),
    ...openingProperties(pdf),
  };
}

export async function inspectPdfProperties(bytes) {
  const { pdf, status } = await loadRewritablePdf(bytes);
  if (!pdf) return { status };
  const current = properties(pdf, readPdfXmp(pdf.catalog));
  return Number(current.effectiveVersion) >= 1.4 ? { status, ...current } : { status: 'version' };
}

function createPatch(read, pdf, before, xmp, settings) {
  const [header, { trailer }] = read('trailer');
  const rootRef = trailer.value['/Root'];
  const infoRef = trailer.value['/Info'];
  const [, objects] = read(rootRef, ...(infoRef ? [infoRef] : []));
  const root = objects[objectKey(rootRef)]?.value;
  if (!object(root)) throw new Error('The PDF catalog is missing.');
  const edits = { [objectKey(rootRef)]: { value: root } };
  let next = header.maxobjectid;
  const add = (entry) => {
    if (!Number.isSafeInteger(next) || next < 1 || next >= 2147483646) throw new Error('The PDF object range is unsupported.');
    const ref = String(++next) + ' 0 R';
    edits[objectKey(ref)] = entry;
    return ref;
  };

  if ('language' in settings) root['/Lang'] = 'u:' + settings.language;
  if ('openingTarget' in settings) {
    const target = settings.openingTarget;
    if (target === null) delete root['/OpenAction'];
    else {
      const pageRef = pdf.getPage(target.page - 1).ref.toString();
      if (read(pageRef)[1][objectKey(pageRef)]?.value?.['/Type'] !== '/Page') throw new Error('The opening page is unavailable.');
      root['/OpenAction'] = [pageRef, '/' + target.type, ...target.values];
    }
  }
  for (const [property, nativeKey] of [['openingLayout', '/PageLayout'], ['openingPanel', '/PageMode']]) {
    if (!(property in settings)) continue;
    if (settings[property] === null) delete root[nativeKey];
    else root[nativeKey] = '/' + settings[property];
  }
  if ('displayTitle' in settings) {
    const ref = root['/ViewerPreferences'];
    const viewer = typeof ref === 'string' ? read(ref)[1][objectKey(ref)]?.value : ref;
    if (ref !== undefined && !object(viewer)) throw new Error('The PDF viewer preferences are invalid.');
    root['/ViewerPreferences'] = { ...viewer, '/DisplayDocTitle': settings.displayTitle };
  }
  if ('title' in settings) {
    const oldXmp = root['/Metadata'];
    const dict = oldXmp ? read(oldXmp)[1][objectKey(oldXmp)]?.stream?.dict : {};
    if (!object(dict) || dict['/F']) throw new Error('The PDF metadata stream is unsupported.');
    const { '/Filter': filter, '/DecodeParms': parameters, '/DL': length, ...retained } = dict;
    const data = encodeToBase64(writePdfXmpTitle(xmp, settings.title));
    root['/Metadata'] = add({ stream: { dict: { ...retained, '/Type': '/Metadata', '/Subtype': '/XML' }, data } });
    const info = infoRef ? objects[objectKey(infoRef)]?.value : {};
    if (!object(info)) throw new Error('The PDF information dictionary is invalid.');
    if (!before.archiveFour && (before.effectiveVersion.startsWith('1.') || Object.hasOwn(info, '/Title'))) {
      trailer.value['/Info'] = add({ value: { ...info, '/Title': 'u:' + settings.title } });
      edits.trailer = trailer;
    }
    if (before.archiveFour && Object.hasOwn(info, '/Title')) {
      const { '/Title': previousTitle, ...otherInfo } = info;
      if (Object.keys(otherInfo).length) trailer.value['/Info'] = add({ value: otherInfo });
      else delete trailer.value['/Info'];
      edits.trailer = trailer;
    }
  }
  return edits;
}

function strictCrossReferenceEdits(qpdf, bytes) {
  const edits = qpdfObjectEdits(qpdf, bytes);
  return edits.passesStrictCheck() ? edits : null;
}

function recoveredStreamRotation(qpdf, previous, corrected, page) {
  try {
    const readPage = (edits) => {
      const { pages, encrypt } = edits.readPageAudit();
      if (encrypt?.encrypted !== false || pages.filter(({ object }) => object === page).length !== 1) return null;
      return { refs: pages.map(({ object }) => object), page: edits.read(page)[1][objectKey(page)]?.value };
    };
    const prior = qpdfObjectEdits(qpdf, previous, { strictRead: true });
    if (!prior.passesStrictCheck()) return false;
    const before = readPage(prior);
    const after = readPage(qpdfObjectEdits(qpdf, corrected, { strictRead: true }));
    if (!before || !after || before.refs.length !== after.refs.length || before.refs.some((ref, index) => ref !== after.refs[index])) return false;
    const originalPage = before.page, revisedPage = after.page;
    return originalPage?.['/Type'] === '/Page' && revisedPage?.['/Type'] === '/Page' &&
      [0, 90, 180, 270].includes(revisedPage['/Rotate']) && originalPage['/Rotate'] !== revisedPage['/Rotate'] &&
      [...new Set([...Object.keys(originalPage), ...Object.keys(revisedPage)])].every((key) =>
        key === '/Rotate' || JSON.stringify(originalPage[key]) === JSON.stringify(revisedPage[key]));
  } catch { return false; }
}

function verifiedTerminalCorrection(bytes, offset, pdf, engine) {
  return correctTerminalCrossReference(bytes, offset, pdf, async (previous, corrected, page) =>
    recoveredStreamRotation(await engine(), previous, corrected, page));
}

export async function verifyPdfOpeningRecovery(bytes, offset, loadQpdf) {
  const { pdf } = await loadRewritablePdf(bytes);
  if (!pdf || pdfVersion(pdf) < 1.4) return null;
  let runtime;
  const engine = () => runtime ??= loadQpdf();
  const corrected = await verifiedTerminalCorrection(bytes, offset, pdf, engine);
  if (!corrected) return null;
  const restored = await loadRewritablePdf(corrected);
  if (!restored.pdf) return null;

  const qpdf = await engine();
  try { qpdfObjectEdits(qpdf, bytes).read('trailer'); }
  catch (error) {
    if (!(error instanceof QpdfCrossReferenceOffsetError) || error.offset !== offset) return null;
    return strictCrossReferenceEdits(qpdf, corrected) ? new Uint8Array(corrected) : null;
  }
  return null;
}

export async function writePdfPropertiesCopy(qpdf, bytes, changes) {
  const { settings, issue } = propertySettings(changes);
  if (issue || !Object.keys(settings).length) throw new Error('Choose valid document properties to update.');
  const { pdf, status } = await loadRewritablePdf(bytes);
  if (!pdf) return { status };
  const xmp = readPdfXmp(pdf.catalog);
  const before = properties(pdf, xmp);
  if (!(Number(before.effectiveVersion) >= 1.4)) return { status: 'version' };
  if ('title' in settings && !before.titleEditable || 'displayTitle' in settings && !before.displayEditable) {
    throw new Error('The selected PDF property could not be updated safely.');
  }
  if (settings.openingTarget?.page > before.pages ||
      settings.openingLayout?.startsWith('TwoPage') && Number(before.effectiveVersion) < 1.5 ||
      settings.openingPanel === 'UseOC' && Number(before.effectiveVersion) < 1.5 ||
      settings.openingPanel === 'UseAttachments' && Number(before.effectiveVersion) < 1.6) {
    throw new Error('The opening view is unavailable in this PDF.');
  }

  const edits = qpdfObjectEdits(qpdf, bytes);
  let result;
  try { result = edits.apply(createPatch(edits.read, pdf, before, xmp, settings)); }
  catch (error) {
    const misplaced = error instanceof QpdfCrossReferenceOffsetError;
    if (!misplaced && !(error instanceof QpdfObjectCountWarning)) throw error;
    const normalized = misplaced ? await verifiedTerminalCorrection(bytes, error.offset, pdf, () => qpdf) : edits.normalize();
    if (!normalized) throw error;
    const normalizedEdits = misplaced ? strictCrossReferenceEdits(qpdf, normalized) : qpdfObjectEdits(qpdf, normalized);
    if (!normalizedEdits) throw error;
    // Match the properties against the corrected source before applying the requested edits.
    const { pdf: source } = await loadRewritablePdf(normalized);
    if (!source || source.context.header.toString() !== pdf.context.header.toString()) throw error;
    const metadata = readPdfXmp(source.catalog);
    if (metadata.xml !== xmp.xml || JSON.stringify(properties(source, metadata)) !== JSON.stringify(before)) throw error;
    result = normalizedEdits.apply(createPatch(normalizedEdits.read, source, before, metadata, settings));
    if (misplaced && !qpdfObjectEdits(qpdf, result).passesStrictCheck()) throw error;
  }
  const restored = await loadRewritablePdf(result);
  if (!restored.pdf) throw new Error('Could not open the corrected PDF.');
  const updatedXmp = readPdfXmp(restored.pdf.catalog);
  const after = properties(restored.pdf, updatedXmp);
  const differences = ['title', 'language', 'displayTitle'].filter((property) =>
    after[property] !== (settings[property] ?? before[property]));
  const expectedOpening = (key) => Object.hasOwn(settings, key) ? settings[key] : before[key];
  const checkedOpening = ['openingLayout', 'openingPanel', 'openingTarget'].every((key) =>
    JSON.stringify(after[key]) === JSON.stringify(expectedOpening(key))) &&
    after.openingAction === ('openingTarget' in settings ? settings.openingTarget ? 'page' : 'default' : before.openingAction);
  if (differences.length || !checkedOpening || before.pages !== after.pages || before.effectiveVersion !== after.effectiveVersion ||
      pdf.context.header.toString() !== restored.pdf.context.header.toString() ||
      !('title' in settings) && xmp.xml !== updatedXmp.xml ||
      ('title' in settings) && after.legacyTitle !== expectedLegacyTitle(before, settings.title) ||
      xmp.state === 'read' && JSON.stringify(xmp.profiles) !== JSON.stringify(updatedXmp.profiles)) {
    throw new Error('The corrected PDF did not pass the readback check.');
  }
  return { status: 'ready', bytes: result, after };
}

function expectedLegacyTitle(before, title) {
  if (before.archiveFour) return '';
  return before.effectiveVersion.startsWith('1.') || before.legacyTitlePresent ? title : '';
}
