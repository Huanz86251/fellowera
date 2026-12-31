import { previewScript } from './parser-preload.js';
import { AnnotationMode, AnnotationType, GlobalWorkerOptions, OPS, PDFWorker, PasswordResponses, PermissionFlag, TextLayer, getDocument } from 'pdfjs-dist';
import workerSource from './pdf.worker.js?worker&url';
import rendererSource from './pdf.renderer.js?worker&url';
import { readBlobBytes } from '../shared/io.js';
import { pdfLinkHref } from './pdf-link-url.js';
import { evidenceArchiveKey } from '../evidence/evidence-archive.js';
import { formNumberAppearance, formNumberRule } from './edit/form-number.js';
import { linkRectangles } from './viewport.js';
import { readBookmarks } from './bookmarks.js';
import { nativeDateRules } from './form-date.js';
import { readerImagePixelLimit, readerPdfByteLimit } from './engine-limits.js';
import { locateText, pageTextLimit, readingLayout, readingProjection } from './layout.js';
import { printedTextStream, readPrintedPage } from './text-accents.js';
import { findPageOccurrence, searchTextProjection } from './reader-find.js';
import { recognitionAssets, recognitionRasterLimits, recognizeImage } from './ocr.js';
import { composeStaticStampPreview, planStaticStampPreview, staticStampOperatorsSafe } from './static-stamp-preview.js';

export const pdfWorkerUrl = workerSource;
export const pdfRendererUrl = rendererSource;
GlobalWorkerOptions.workerSrc = pdfWorkerUrl;
const assets = (folder, base = document.baseURI) => new URL('engines/' + folder + '/', base).href;
const blankLayout = { blocks: [], text: '', truncated: false };
const editableWidgetTypes = new Set(['text', 'checkbox', 'radiobutton', 'combobox', 'listbox']);
const readerXmpCharacterLimit = 2 * 1024 * 1024;
const hiddenAnnotationFlag = 0x02;
const noZoomAnnotationFlag = 0x08;

export async function destinationPage(reader, dest) {
  const destination = await reader.destination(dest);
  const number = typeof destination === 'number' ? destination : destination?.page;
  return Number.isSafeInteger(number) && number > 0 ? number : undefined;
}

function widgetReadingValue({ fieldType, fieldValue, options, choiceDisplayLabels }) {
  if (fieldType !== 'Ch' || !options?.length) return Array.isArray(fieldValue) ? fieldValue.join(', ') : fieldValue;
  if (choiceDisplayLabels) return choiceDisplayLabels.join(', ');
  const values = Array.isArray(fieldValue) ? fieldValue : [fieldValue];
  const labels = new Map(values.map((value) => [value, undefined]));
  for (const { exportValue, displayValue } of options) {
    if (!labels.has(exportValue)) continue;
    const label = typeof displayValue === 'string' ? displayValue : exportValue;
    const previous = labels.get(exportValue);
    // Conflicting labels leave the saved export value as the only reliable text.
    labels.set(exportValue, previous === undefined || previous === label ? label : null);
  }
  return values.map((value) => labels.get(value) ?? value).join(', ');
}

function verifiedNumberAppearance({ actions, comb, fieldType, fieldValue, hasAppearance, multiLine, textContent }) {
  if (fieldType !== 'Tx' || !hasAppearance || comb || multiLine || typeof fieldValue !== 'string' ||
      !Array.isArray(textContent) || textContent.length !== 1) return undefined;
  const [text] = textContent;
  if (typeof text !== 'string' || !text || /[\r\n\u2028\u2029]/u.test(text)) return undefined;
  const format = actions instanceof Map ? actions.get('Format') : undefined;
  if (format?.length !== 1 || typeof format[0] !== 'string') return undefined;
  const field = { kind: 'text', actions: { format: { root: { type: 'javascript', script: format[0] } } } };
  return formNumberAppearance(formNumberRule(field), fieldValue)?.fallbackText === text ? text : undefined;
}

function annotationOutsidePage(rect, visible) {
  if (visible?.length !== 4 || rect?.length !== 4 || !rect.every(Number.isFinite)) return false;
  const [left, bottom, right, top] = rect;
  return right > left && top > bottom &&
    (right <= visible[0] || top <= visible[1] || left >= visible[2] || bottom >= visible[3]);
}

async function includeVisibleEdits(source, layout) {
  const annotations = await source.getAnnotations({ intent: 'display' }).catch(() => []);
  const edits = new Set();
  const visible = source.view;
  let remaining = Math.max(0, pageTextLimit - layout.text.length);
  let truncated = layout.truncated;
  for (const entry of annotations) {
    if (entry.hidden || (entry.annotationFlags & hiddenAnnotationFlag)) continue;
    let text;
    if (entry.annotationType === AnnotationType.FREETEXT) text = entry.contentsObj?.str;
    if (entry.annotationType === AnnotationType.WIDGET && !entry.password && !entry.pushButton) {
      if (entry.radioButton && (entry.radioAppearanceOff === true ||
          typeof entry.buttonValue === 'string' && entry.buttonValue &&
          typeof entry.fieldValue === 'string' && entry.fieldValue !== entry.buttonValue)) continue;
      const value = verifiedNumberAppearance(entry) ?? widgetReadingValue(entry);
      const label = entry.alternativeText || entry.fieldName;
      if (typeof value === 'string' && value && (entry.fieldType !== 'Btn' || value !== 'Off')) text = label ? label + '\n' + value : value;
    }
    text = text?.trim().replace(/\r\n?/g, '\n');
    if (!text) continue;
    // Both boxes use PDF.js page coordinates before display rotation and UserUnit scaling.
    if (!entry.noRotate && !(entry.annotationFlags & noZoomAnnotationFlag) && annotationOutsidePage(entry.rect, visible)) continue;
    if (edits.has(text) || layout.text.includes(text)) continue;
    if (text.length + 2 > remaining || edits.size >= 250) { truncated = true; break; }
    remaining -= text.length + 2;
    edits.add(text);
  }
  return { ...layout, sourceText: Boolean(layout.text), truncated,
    text: [layout.text, ...edits].filter(Boolean).join('\n\n'), blocks: [...layout.blocks, ...[...edits].map((text) => ({ kind: 'annotation', text }))] };
}

function openWorkerPort(source, url) {
  const objectUrl = source && URL.createObjectURL(source);
  try {
    const port = new Worker(objectUrl || url, { type: 'module' });
    return { port, dispose() {
      port.terminate();
      if (objectUrl) URL.revokeObjectURL(objectUrl);
    } };
  } catch (error) {
    if (objectUrl) URL.revokeObjectURL(objectUrl);
    throw error;
  }
}

// PDF.js assumes that a supplied port already works. A browser can reject
// blob workers asynchronously, even while allowing same-origin workers.
// Wait for the parser's initial handshake before handing it document data.
async function preloadedParserPort(script, signal) {
  let local;
  try { local = openWorkerPort(script); }
  catch { return null; }
  const ready = await new Promise(resolve => {
    const timer = setTimeout(failed, 10_000);
    const { port } = local;
    function finish(ok) {
      clearTimeout(timer);
      port.removeEventListener('message', started);
      port.removeEventListener('error', failed);
      signal.removeEventListener('abort', failed);
      resolve(ok);
    }
    function started(event) {
      if (event.data?.action === 'ready') finish(true);
    }
    function failed() { finish(false); }
    port.addEventListener('message', started);
    port.addEventListener('error', failed);
    signal.addEventListener('abort', failed);
  });
  if (ready) return local;
  local.dispose();
  return null;
}

// PDF.js isolates each document by docId when callers supply a PDFWorker.
// Keep that parser alive for simultaneous original and working-copy previews.
let sharedParser;
function borrowParser(local, releaseOnClose) {
  if (!sharedParser || sharedParser.parser.destroyed) {
    try {
      const parser = PDFWorker.create(local ? { port: local.port } : {});
      sharedParser = { parser, local, users: 0, releaseWhenUnused: false };
    } catch (error) { local?.dispose(); throw error; }
  } else local?.dispose(); // Another preview won the race during startup.
  const entry = sharedParser;
  clearTimeout(entry.idle);
  entry.users++;
  let closed = false;
  return {
    parser: entry.parser,
    dispose() {
      if (closed) return;
      closed = true;
      // Short-lived comparisons can reuse the parser between previews. A
      // closed workspace leaves no warm parser behind, even if a preview
      // finishes its asynchronous cleanup after the main document.
      if (releaseOnClose) entry.releaseWhenUnused = true;
      if (--entry.users) return;
      function release() {
        if (entry === sharedParser) sharedParser = null;
        entry.parser.destroy();
        entry.local?.dispose();
      }
      if (entry.releaseWhenUnused) release();
      else entry.idle = setTimeout(release, 15_000);
    },
  };
}

export function pdfPageReading(page, view, items, options, project = (item) => readingProjection(view, item)) {
  return includeVisibleEdits(page, readingLayout(items, view.width, project, options));
}

export function startPdf(file, signal, password, { assetBase, sharedPreview = false, releaseParserOnClose = false,
  cachedWorker = false, workerScript, onProgress, workerRendering = false } = {}) {
  let task;
  let pdf;
  let closing;
  let localPort;
  let renderer;
  let parser;
  let closed = false;
  function disposePorts() {
    localPort?.dispose();
    renderer?.dispose();
  }
  const cache = new Map();
  const ocr = new Map();
  const pendingTexts = new Map();
  let positionedPage;
  const info = (async () => {
    if (file.size > readerPdfByteLimit) throw new Error('PDF files can be up to 180 MiB in this browser workspace.');
    const pdfAssets = assets('pdf', assetBase);
    const data = new Uint8Array(await readBlobBytes(file, onProgress && ((read, total) => onProgress({ phase: 'pdf-read', read, total })), signal));
    signal.throwIfAborted();
    onProgress?.({ phase: 'pdf-open' });
    const canRender = workerRendering && typeof Worker !== 'undefined' && typeof OffscreenCanvas !== 'undefined' && document.fonts;
    // Start both reads together. A slow or missing optional renderer must
    // leave PDF.js free to paint on the main thread.
    const [script, raster] = await Promise.all([
      workerScript || (cachedWorker && previewScript(pdfWorkerUrl, signal)),
      canRender && cachedWorker && previewScript(pdfRendererUrl,
        AbortSignal.any([signal, AbortSignal.timeout(750)])).catch(() => null),
    ]);
    signal.throwIfAborted();
    if (closed) throw new DOMException('PDF closed', 'AbortError');
    const share = sharedPreview && typeof window !== 'undefined' && typeof Worker !== 'undefined' && !workerRendering && !cachedWorker;
    const local = script && (!share || !sharedParser || sharedParser.parser.destroyed)
      ? await preloadedParserPort(script, signal) : null;
    if (closed || signal.aborted) {
      local?.dispose();
      signal.throwIfAborted();
      throw new DOMException('PDF closed', 'AbortError');
    }
    if (share) {
      localPort = borrowParser(local, releaseParserOnClose);
      parser = localPort.parser;
    } else if (local) {
      try { parser = PDFWorker.create({ port: local.port }); }
      catch (error) { local.dispose(); throw error; }
      localPort = { dispose() { parser.destroy(); local.dispose(); } };
    }
    if (canRender && (!cachedWorker || raster)) {
      try { renderer = openWorkerPort(raster, pdfRendererUrl); }
      catch { /* PDF.js can still render on the main thread. */ }
    }
    // PDF.js takes its renderer port synchronously and bounds the port handshake.
    const rendererPorts = GlobalWorkerOptions.rendererPorts;
    if (renderer) GlobalWorkerOptions.rendererPorts = [renderer.port];
    try {
      task = getDocument({
        data, worker: parser, cMapUrl: pdfAssets + 'cmaps/', cMapPacked: true, standardFontDataUrl: pdfAssets + 'standard_fonts/',
        iccUrl: pdfAssets + 'iccs/', wasmUrl: pdfAssets + 'wasm/', useWorkerFetch: true,
        enableXfa: false, maxImageSize: readerImagePixelLimit, canvasMaxAreaInBytes: 64 * 1024 * 1024,
        disableWorkerRendering: !renderer,
      });
    } finally {
      if (renderer) GlobalWorkerOptions.rendererPorts = rendererPorts;
      if (!task) disposePorts();
    }
    task.onPassword = (submit, reason) => {
      const retry = reason === PasswordResponses.INCORRECT_PASSWORD;
      if (typeof password === 'function') password(submit, retry);
      else if (password && !retry) submit(password);
      else void task.destroy().catch(() => {});
    };
    pdf = await task.promise;
    signal.throwIfAborted();
    const rights = await pdf.getPermissions();
    signal.throwIfAborted();
    const allowed = (permission) => rights === null || rights.has(permission);
    const highQualityPrint = allowed(PermissionFlag.PRINT_HIGH_QUALITY);
    return { mode: 'pdf', name: file.name, size: file.size, total: pdf.numPages, dirty: false, encrypted: rights !== null,
      documentId: pdf.fingerprints[0], revisionId: pdf.fingerprints[1],
      printAllowed: highQualityPrint || allowed(PermissionFlag.PRINT), highQualityPrint,
      accessibilityAllowed: allowed(PermissionFlag.COPY_FOR_ACCESSIBILITY),
      extractAllowed: allowed(PermissionFlag.COPY), editAllowed: allowed(PermissionFlag.MODIFY_CONTENTS),
      annotateAllowed: allowed(PermissionFlag.MODIFY_ANNOTATIONS), assembleAllowed: allowed(PermissionFlag.ASSEMBLE),
      fillAllowed: allowed(PermissionFlag.FILL_INTERACTIVE_FORMS) || allowed(PermissionFlag.MODIFY_ANNOTATIONS) };
  })();

  async function page(number) {
    signal.throwIfAborted();
    const result = await pdf.getPage(number);
    signal.throwIfAborted();
    return result;
  }
  async function readPageText(number, positioned = false) {
    const source = await page(number);
    const { items } = await readPrintedPage(source);
    signal.throwIfAborted();
    const view = source.getViewport({ scale: 1 });
    const searchBreaks = [];
    const layout = await pdfPageReading(source, view, items, { retainRuns: positioned, searchBreaks },
      positioned ? searchTextProjection(view, items) : undefined);
    signal.throwIfAborted();
    return { ...layout, searchBreaks, recognized: false };
  }
  async function text(number) {
    signal.throwIfAborted();
    if (ocr.has(number)) return ocr.get(number);
    if (cache.has(number)) return cache.get(number);
    if (pendingTexts.has(number)) return pendingTexts.get(number);
    const read = (async () => {
      const result = await readPageText(number);
      if (cache.size >= 18) cache.delete(cache.keys().next().value);
      cache.set(number, result);
      return result;
    })();
    pendingTexts.set(number, read);
    try { return await read; } finally { pendingTexts.delete(number); }
  }
  async function destination(dest) {
    signal.throwIfAborted();
    const resolved = typeof dest === 'string' ? await pdf.getDestination(dest) : dest;
    if (!Array.isArray(resolved) || !resolved.length) return undefined;
    const target = resolved[0];
    const index = Number.isInteger(target) ? target : await pdf.getPageIndex(target);
    signal.throwIfAborted();
    if (index >= 0 && index < pdf.numPages) return { page: index + 1, destination: resolved };
  }
  return {
    async fileIndicators() {
      const [files, active] = await Promise.all([pdf.getAttachments().catch(() => null), pdf.hasJSActions().catch(() => false)]);
      signal.throwIfAborted();
      return { attachments: files?.size ?? 0, active };
    },
    async namedDestinations() {
      const names = await pdf.getDestinations();
      signal.throwIfAborted();
      return names;
    },
    async signatures() {
      signal.throwIfAborted();
      const signatures = await pdf.getSignatures();
      signal.throwIfAborted();
      return signatures ?? [];
    },
    async signatureData(id) {
      signal.throwIfAborted();
      const payload = await pdf.getSignatureData(id);
      signal.throwIfAborted();
      return payload;
    },
    async formAvailability() {
      signal.throwIfAborted();
      const fields = await pdf.getFieldObjects();
      signal.throwIfAborted();
      let present = false;
      for (const entries of fields?.values() ?? []) {
        present ||= entries.some((field) => field.page >= 0);
        if (entries.some((field) => editableWidgetTypes.has(field.type) && field.editable && !field.hidden && field.page >= 0)) {
          return { present: true, fillable: true };
        }
      }
      return { present, fillable: false };
    },
    async formDateRules() {
      signal.throwIfAborted();
      const fields = await pdf.getFieldObjects();
      signal.throwIfAborted();
      return nativeDateRules(fields);
    },
    info, page, text, destination,
    async openingView() {
      signal.throwIfAborted();
      const [action, layout] = await Promise.all([
        pdf.getOpenAction().catch(() => null),
        pdf.getPageLayout().catch(() => ''),
      ]);
      const target = await destination(action?.get('dest')).catch(() => undefined);
      signal.throwIfAborted();
      return { target, layout, mode: action?.get('navigation') };
    },
    async pageLabels() {
      signal.throwIfAborted();
      const labels = await pdf.getPageLabels();
      signal.throwIfAborted();
      return labels;
    },
    async optionalContent(intent = 'display') {
      const config = await pdf.getOptionalContentConfig({ intent });
      signal.throwIfAborted();
      return config;
    },
    async metadata() {
      const meta = await pdf.getMetadata();
      let title = meta.info.Title;
      const xml = title?.trim() ? null : meta.metadata?.getRaw();
      if (xml && xml.length <= readerXmpCharacterLimit) {
        try {
          const { readXmpSummary } = await import('./xmp-packet.js');
          title = readXmpSummary(xml).title || title;
        } catch {
          // The reader can still use the information dictionary.
        }
      }
      return { title, author: meta.info.Author, creator: meta.info.Creator,
        evidenceArchive: meta.info.Custom?.get(evidenceArchiveKey) };
    },
    async hasReadingTags() {
      const info = await pdf.getMarkInfo();
      signal.throwIfAborted();
      return info?.Marked === true || Boolean(await (await page(1)).getStructTree());
    },
    async outline() {
      return readBookmarks(await pdf.getOutline());
    },
    async links(number, { describeDestination = false } = {}) {
      const source = await page(number);
      const annotations = await source.getAnnotations({ intent: 'display' });
      const { extractAllowed } = await info;
      signal.throwIfAborted();
      const links = annotations.filter((item) => item.annotationType === AnnotationType.LINK).map((item) => {
        const wording = [item.contentsObj?.str, item.alternativeText, extractAllowed ? item.overlaidText : null]
          .find((text) => typeof text === 'string' && text.trim());
        return { href: pdfLinkHref(item.url), dest: item.dest, rect: item.rect, areas: linkRectangles(item.rect, item.quadPoints),
          label: wording?.trim().slice(0, 180) || '' };
      }).filter((link) => link.href || link.dest).slice(0, 200);
      if (!describeDestination) return links;
      const described = await Promise.all(links.map(async (link) => {
        if (link.label || link.href) return link;
        const target = await destination(link.dest).catch(() => null);
        return target ? { ...link, targetPage: target.page } : link;
      }));
      signal.throwIfAborted();
      return described;
    },
    async findPosition(number, term, occurrence, options) {
      const recognized = ocr.get(number);
      if (recognized) return findPageOccurrence(recognized, term, occurrence, options);
      if (positionedPage?.number !== number) positionedPage = { number, result: readPageText(number, true) };
      const pending = positionedPage;
      try {
        const content = await pending.result;
        signal.throwIfAborted();
        return findPageOccurrence(ocr.get(number) ?? content, term, occurrence, options);
      } catch (issue) {
        if (positionedPage === pending) positionedPage = undefined;
        throw issue;
      }
    },
    async search(term, onProgress, cancel, options) {
      const matches = [];
      const total = pdf.numPages;
      let scanned = 0;
      let emptyPages = 0;
      let partialPages = 0;
      let skipped = 0;
      for (let number = 1; number <= total; number++) {
        cancel.throwIfAborted();
        let content;
        try { content = await text(number); }
        catch (error) { cancel.throwIfAborted(); signal.throwIfAborted(); skipped++; }
        if (content) {
          if (!content.text) emptyPages++;
          if (content.truncated) partialPages++;
          const match = locateText(content.text, term, { ...options, searchBreaks: content.searchBreaks, columnBreaks: content.columnBreaks });
          if (match) matches.push({ ...match, number });
        }
        if (++scanned % 3 === 0 || scanned === total) onProgress({ scanned, total, hits: matches.length });
      }
      cancel.throwIfAborted();
      return { matches, emptyPages, partialPages, skipped };
    },
    async recognize(number, language, progress, cancel) {
      const combined = AbortSignal.any([signal, cancel, AbortSignal.timeout(120_000)]);
      const source = await page(number);
      combined.throwIfAborted();
      const { blob } = await recognitionRaster(source, document.createElement('canvas'), combined);
      const content = await recognizeImage(await blob.arrayBuffer(), language, recognitionAssets(), progress, combined);
      const value = content.slice(0, pageTextLimit);
      const paragraphs = value.split(/\n\s*\n/).filter(Boolean);
      const result = paragraphs.length ? {
        text: paragraphs.join('\n\n'), blocks: paragraphs.map((text) => ({ kind: 'paragraph', text })),
        truncated: content.length > value.length,
      } : blankLayout;
      const extracted = { ...await includeVisibleEdits(source, result), recognized: true };
      combined.throwIfAborted();
      if (ocr.size >= 36 && !ocr.has(number)) ocr.delete(ocr.keys().next().value);
      ocr.set(number, extracted);
      return extracted;
    },
    async textFile(progress, cancel) {
      const total = pdf.numPages;
      const parts = [];
      let units = 0;
      for (let number = 1; number <= total; number++) {
        cancel.throwIfAborted();
        const current = await text(number);
        const pageHeading = 'Page ' + number + (current.recognized ? ' (OCR)' : '') + '\n';
        const part = pageHeading + (current.text || '[No selectable text]') + (current.truncated ? '\n[Text was truncated]' : '') + '\n\n';
        units += part.length;
        if (units > 20_000_000) throw new Error('Full text export exceeds 20 million characters. Copy individual pages instead.');
        parts.push(part);
        if (number % 3 === 0 || number === total) progress({ scanned: number, total });
      }
      cancel.throwIfAborted();
      return new Blob(parts, { type: 'text/plain;charset=utf-8' });
    },
    close() {
      closed = true;
      cache.clear();
      ocr.clear();
      pendingTexts.clear();
      positionedPage = undefined;
      pdf = null;
      if (task && !closing) closing = task.destroy().catch(() => {}).finally(disposePorts);
    },
  };
}

async function verifyStaticStampOperators(page, plan, signal) {
  const deadline = AbortSignal.any([signal, AbortSignal.timeout(1500)]);
  if (deadline.aborted) return false;
  let stop;
  const expired = new Promise((resolve) => {
    stop = () => resolve(null);
    deadline.addEventListener('abort', stop, { once: true });
  });
  try {
    const operators = await Promise.race([expired, page.getOperatorList({ intent: 'display', annotationMode: AnnotationMode.ENABLE })]);
    return staticStampOperatorsSafe(operators, plan.stamps, OPS);
  } catch { return false; }
  finally { deadline.removeEventListener('abort', stop); }
}

async function paintPdfCanvas(page, canvas, scale, ratio, signal, rotation, intent = 'display', annotationMode = AnnotationMode.ENABLE, optionalContent, area,
  { recordImages = false, recordOperations = false, acceptStaticStamps, onImageLimit } = {}) {
  signal.throwIfAborted();
  const viewport = page.getViewport({ scale, rotation, ...(area && { offsetX: -area.x * scale, offsetY: -area.y * scale }) });
  const width = area ? area.width * scale : viewport.width;
  const height = area ? area.height * scale : viewport.height;
  canvas.width = Math.max(1, Math.floor(width * ratio));
  canvas.height = Math.max(1, Math.floor(height * ratio));
  canvas.style.width = width + 'px';
  canvas.style.height = height + 'px';
  const options = { canvas, viewport, intent, annotationMode, recordImages, recordOperations, onImageLimit,
    ...(optionalContent && { optionalContentConfigPromise: Promise.resolve(optionalContent) }),
    transform: ratio !== 1 ? [ratio, 0, 0, ratio, 0, 0] : null };
  async function paint(paintOptions) {
    signal.throwIfAborted();
    const render = page.render(paintOptions);
    const cancel = () => render.cancel();
    signal.addEventListener('abort', cancel, { once: true });
    try { await render.promise; signal.throwIfAborted(); }
    finally { signal.removeEventListener('abort', cancel); }
  }
  if (acceptStaticStamps && viewport.rotation % 360) {
    const annotations = await page.getAnnotations({ intent: 'display' }).catch(() => []);
    signal.throwIfAborted();
    const plan = planStaticStampPreview(annotations, viewport, ratio);
    if (plan && acceptStaticStamps(plan.stamps, viewport) && await verifyStaticStampOperators(page, plan, signal)) {
      try {
        await paint({ ...options, viewport: plan.viewport, annotationCanvasMap: plan.annotationCanvasMap });
        if (composeStaticStampPreview(canvas, plan, ratio)) return { viewport, stamps: plan.stamps };
      } catch {
        signal.throwIfAborted();
      } finally {
        for (const entry of plan.annotationCanvasMap.values()) {
          for (const layer of Array.isArray(entry) ? entry : [entry]) layer.width = layer.height = 0;
        }
        plan.annotationCanvasMap.clear();
      }
      canvas.width = Math.max(1, Math.floor(width * ratio));
    }
  }
  try {
    await paint(options);
  } catch (failure) {
    signal.throwIfAborted();
    const message = failure?.message;
    if (message !== 'Renderer worker was destroyed.' && message !== 'Renderer worker was destroyed during rendering.') throw failure;
    // PDF.js disables the failed raster worker. Repaint this page through its main-thread path.
    canvas.width = Math.max(1, Math.floor(width * ratio));
    await paint(options);
  }
  return { viewport, stamps: [] };
}

export async function paintPage(page, canvas, scale, ratio, signal, rotation, intent, annotationMode, optionalContent, area, paintOptions) {
  return (await paintPdfCanvas(page, canvas, scale, ratio, signal, rotation, intent, annotationMode, optionalContent, area, paintOptions)).viewport;
}

export function paintInteractivePage(page, canvas, scale, ratio, signal, rotation, optionalContent,
  { acceptStaticStamps = () => true, onImageLimit } = {}) {
  return paintPdfCanvas(page, canvas, scale, ratio, signal, rotation, 'display', AnnotationMode.ENABLE, optionalContent, undefined,
    { acceptStaticStamps, onImageLimit });
}

export async function canvasPng(canvas, signal) {
  const blob = await new Promise((resolve) => canvas.toBlob(resolve, 'image/png'));
  signal.throwIfAborted();
  if (!blob) throw new Error('The page image could not be rendered.');
  return blob;
}

export async function pagePng(page, canvas, scale, signal, rotation, intent, optionalContent, area, annotationMode, paintOptions) {
  await paintPage(page, canvas, scale, 1, signal, rotation, intent, annotationMode, optionalContent, area, paintOptions);
  return canvasPng(canvas, signal);
}

export async function recognitionRaster(page, canvas, signal, { area, annotationMode = AnnotationMode.DISABLE, prepareCanvas, optionalContent } = {}) {
  const { width, height } = area ?? page.getViewport({ scale: 1 });
  const { pixels, edge } = recognitionRasterLimits;
  const scale = Math.min(3, Math.sqrt(pixels / (width * height)), edge / Math.max(width, height));
  if (!Number.isFinite(scale) || scale <= 0) throw new Error('This PDF page has invalid dimensions.');
  try {
    const viewport = await paintPage(page, canvas, scale, 1, signal, undefined, 'display', annotationMode, optionalContent, area);
    prepareCanvas?.(canvas, scale);
    const blob = await canvasPng(canvas, signal);
    const corners = [[0, canvas.height], [canvas.width, canvas.height], [0, 0]].map((point) => viewport.convertToPdfPoint(...point));
    return { blob, corners, scale };
  } finally { canvas.width = 0; canvas.height = 0; }
}

export async function paintText(page, viewport, container, signal, textContentSource) {
  signal.throwIfAborted();
  container.style.setProperty('--total-scale-factor', viewport.scale * viewport.userUnit);
  const source = textContentSource ?? page.streamTextContent();
  let language;
  const withLanguage = (content) => {
    // Canvas measurement and DOM text must use the same fallback font.
    // A PDF without a declared language uses the browser language for both.
    if (language === undefined) {
      language = content.lang || navigator.language || 'en';
      container.lang = language;
    }
    return content.lang === language ? content : { ...content, lang: language };
  };
  const measuredSource = source instanceof ReadableStream
    ? printedTextStream(source, withLanguage)
    : withLanguage(source);
  const layer = new TextLayer({ textContentSource: measuredSource, container, viewport });
  const cancel = () => layer.cancel();
  signal.addEventListener('abort', cancel, { once: true });
  try { await layer.render(); } finally { signal.removeEventListener('abort', cancel); }
  return layer.textDivs;
}
