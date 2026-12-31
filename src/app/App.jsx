import { isCompositionKey } from '../shared/keyboard.js';
import { PdfCopyEntry } from '../pdf/PdfCopyEntry.jsx';
import { FailureMessage } from '../shared/FailureMessage.jsx';
import { AssetActivity } from '../shared/AssetActivity.jsx';
import { preloadPdfParser } from '../pdf/parser-preload.js';
import { useCallback, useEffect, useEffectEvent, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { ArrowDownToLine, ArrowLeft, ArrowUpFromLine, ChevronDown, FileSpreadsheet, FileStack, FileText, Keyboard, Minus, Plus, Redo2, Undo2, X } from 'lucide-react';
import { createDocumentClient } from '../data/client.js';
import { Button, DiagnosticDetails, Dialog, DownloadCopyNotice, FormatIcon, IconButton, Loader, StartupNotice, Toast, formatName, sizeLabel,
  useFeatureView, useFocusRequest } from '../shared/ui.jsx';
import { createFeatureLoader, FeatureLoadError } from '../shared/feature-module.js';
import { SiteRecoveryNotice } from '../shared/SiteRecoveryNotice.jsx';
import { documentCopyFilename, isPdf, saveCopy, withCleanFilename } from '../shared/io.js';
import { samples } from '../shared/samples.js';
import { delimitedSampleBytes, sampledRecordWidths } from '../shared/tabular.js';
import { LanguageProvider, useLanguage } from '../shared/locale.jsx';
import { ReaderViewChoices } from '../reader/ReaderViewChoices.jsx';
import { FormatterPaste } from '../reader/JsonFormatter.jsx';
import { ReaderFailure } from '../reader/ReaderFeedback.jsx';
import { WorkbookFailure } from '../spreadsheet/WorkbookFeedback.jsx';
import { DuplicateKeysNotice, RecoveryDialog } from './RecoveryDialog.jsx';
import { TemporaryCopies } from './TemporaryCopies.jsx';
import { onTemporaryCopiesCleared } from '../shared/temporary-copies.js';
import { createDocumentRefresh, refreshKey } from './document-refresh.js';
import { MagnetParser } from './MagnetParser.jsx';
import { Feedback } from './Feedback.jsx';
import { officeCopy, officeRoute } from './office-pages.js';
import { imageConversionAccept } from './image-conversion.js';
import { WorkspaceGuide, WorkspaceHeader } from './WorkspaceHeader.jsx';
import { HomeHero } from './HomeDiscovery.jsx';
import { HomeActions, HomePdfActions, HomeToolSearch, ToolDirectory, ToolLanding, comparisonFileHint, toolFileLabel, toolPasteLabel } from './ToolDiscovery.jsx';
import { pdfActionSearchTerms, toolPageMetadata } from './tool-copy.js';
import { toolPages } from './tool-pages.js';
import { pdfEntryAction } from './pdf-directory.js';
import { hasLatexSource, homeConverterAccept, homeFileRoute } from './home-file-route.js';
import { officeBatchLimits } from './office/batch.js';
import { searchHelp } from './search-help.js';
import { stageLocalTransfer, takeLocalTransfer } from '../shared/local-file-transfer.js';
import { latexToolFiles } from '../shared/latex-tool-file.js';
import { rememberWebLanguageChoice, defaultWebLocale, latexWorkbenchHref, toolHref, webLocales } from './web-locales.js';
import { cachedWebCopy, loadWebCopy } from './web-locale-loader.js';
import { BatchCompressionEntry } from '../pdf/BatchCompressionEntry.jsx';
import { BatchNumberingEntry } from '../pdf/BatchNumberingEntry.jsx';
import { BatchFillEntry } from '../pdf/BatchFillEntry.jsx';
import { FormResponsesEntry, formResponseFileAccept } from '../pdf/FormResponsesEntry.jsx';
import { PhotoPdfEntry } from '../pdf/PhotoPdfEntry.jsx';
import { PdfCombineEntry } from '../pdf/PdfCombineEntry.jsx';
import { invalidPdfKind, recoverPdfOpeningCopy } from '../pdf/reader-recovery.js';
import { isPhotoPdfInput, photoPdfInputAccept } from '../pdf/tiff-input.js';
import { isPhotoInput, photoInputAccept } from '../pdf/edit/photo-settings.js';
import { address, columnName, maxText, readRange, stringCell } from '../spreadsheet/cells.js';
import { delimitedPreviewRows } from '../spreadsheet/delimited-preview.js';
import { bookFormat, isWorkbookInput, workbookFileFormat, workbookInputAccept, worksheetPdfLimits } from '../spreadsheet/format.js';
import { drawingImageSource, drawingImageType, externalDrawingAccept, externalDrawingFormat } from '../diagram/external-drawing.js';
import { mermaidAccept, mermaidFile } from '../diagram/mermaid-format.js';
import { graphmlFile } from '../diagram/graphml-format.js';
import { markdownOutlineAccept } from '../diagram/outline-format.js';

function looksLikePastedWorksheet(text) {
  if (!text.includes('\t') || /^[\s﻿]*[\[{]/u.test(text)) return false;
  const widths = sampledRecordWidths(text.slice(0, delimitedSampleBytes), '\t', text.length <= delimitedSampleBytes);
  return Boolean(widths && widths.length >= 2 && widths[0] >= 2 && widths.every((width) => width === widths[0]));
}

const loadAccount = createFeatureLoader('WorkspaceAccount', ['WorkspaceAccountDialog'], () => import('./WorkspaceAccount.jsx'));

function DeferredAccount(props) {
  const { t } = useLanguage();
  const { View, failed, retry } = useFeatureView(loadAccount, 'WorkspaceAccountDialog');
  if (View) return <View {...props} />;
  const title = t('账号', 'Account');
  return <Dialog title={title} dismiss={props.close}>
    <StartupNotice label={title} loading={!failed}
      message={failed ? t('账号服务暂时不可用，请重试。', 'The account service is temporarily unavailable. Try again.')
        : t('正在检查你的 FellowEra 账号…', 'Checking your FellowEra account…')}
      retry={failed ? { label: t('重试', 'Retry'), run: retry } : undefined}
      dismiss={{ label: t('关闭', 'Close'), run: props.close }} />
  </Dialog>;
}

const loadStructuredReader = createFeatureLoader('StructuredReader', ['StructuredReader'], () => import('../reader/StructuredReader.jsx'));
const loadPdfEngine = createFeatureLoader('engine', ['startPdf'], () => import('../pdf/engine.js'));
const loadPdfReader = createFeatureLoader('PdfReader', ['default'], () => import('../pdf/PdfReader.jsx'));
const loadWorkbookClient = createFeatureLoader('client', ['createWorkbookClient'], () => import('../spreadsheet/client.js'));
const loadWorkbookPdf = createFeatureLoader('workbook-pdf', ['workbookPdf'], () => import('../pdf/edit/workbook-pdf.js'));
const loadSpreadsheet = createFeatureLoader('Spreadsheet', ['default'], () => import('../spreadsheet/Spreadsheet.jsx'));
const loadTreeDrawing = createFeatureLoader('project-import', ['structuredTreeProject'], () => import('../diagram/project-import.js'));
const loadDrawingStore = createFeatureLoader('local-store', ['openDrawingStore', 'saveLocalDrawings'], () => import('../diagram/local-store.js'));
const loadImageConverter = createFeatureLoader('ImageConverter', ['ImageConverter'], () => import('./ImageConverter.jsx'));
const loadDiagram = createFeatureLoader('DrawingHub', ['default'], () => import('../diagram/DrawingHub.jsx'));
const loadYamlConverter = createFeatureLoader('YamlConverter', ['default'], () => import('../data/YamlConverter.jsx'));
const loadPdfConverter = createFeatureLoader('PdfConverter', ['default'], () => import('./PdfConverter.jsx'));

function ConverterEntry({ input }) {
  const { t } = useLanguage();
  const { View, failed, retry } = useFeatureView(input === 'yaml' ? loadYamlConverter : loadPdfConverter, 'default');
  if (View) return <View input={input} />;
  if (!failed) return <Loader>{t('正在加载转换器…', 'Loading converter…')}</Loader>;
  return <div role="alert">
    <p>{t('无法加载本地转换器。请检查网络后重试。', 'The local converter could not load. Check your connection and try again.')}</p>
    <Button onClick={retry}>{t('重试', 'Retry')}</Button>
  </div>;
}

function ImageConverterEntry({ title, initialFile, close }) {
  const { t, direction } = useLanguage();
  const { View, failed, retry } = useFeatureView(loadImageConverter, 'ImageConverter');
  if (View) return <View title={title} initialFile={initialFile} close={close} />;
  return <Dialog title={title} dir={direction} dismiss={close}>
    <StartupNotice label={title} loading={!failed}
      message={failed ? t('图片转换器无法加载。', 'The image converter could not load.') : t('正在打开图片转换器…', 'Opening image converter…')}
      retry={failed ? { label: t('重试', 'Retry'), run: retry } : undefined}
      dismiss={{ label: t('关闭', 'Close'), run: close }} />
  </Dialog>;
}
const tableWorkbookCodec = { address, columnName, maxText, readRange, stringCell,
  isInput: isWorkbookInput, inputAccept: workbookInputAccept, pdfLimits: worksheetPdfLimits, async createReader(signal) {
  const { createWorkbookClient } = await loadWorkbookClient(signal);
  signal.throwIfAborted();
  return createWorkbookClient();
}, async write(options) {
  const { makeExcel } = await import('../spreadsheet/ooxml.js');
  return makeExcel(options);
} };
const minFont = 13;
const maxFont = 26;
const diagramExtension = /\.strata-(diagram|template|library)$/i;
const pdfAccept = '.pdf,application/pdf';
const pdfBatchIntake = { accept: pdfAccept, multiple: true };
const toolFileTypes = {
  ...latexToolFiles,
  pdf: { accept: pdfAccept },
  photos: { accept: photoPdfInputAccept, multiple: true },
  merge: { accept: [pdfAccept, photoInputAccept, workbookInputAccept].join(','), multiple: true },
  'batch-compress': pdfBatchIntake,
  'batch-numbering': pdfBatchIntake,
  'form-responses': { accept: formResponseFileAccept, multiple: true },
  json: { accept: '.json,.txt,application/json' },
  lines: { accept: '.jsonl,.ndjson,.ldjson,.jsonlines,.txt,application/x-ndjson' },
  excel: { accept: '.xlsx,.xlsm', formats: ['xlsx', 'xlsm'] },
  csv: { accept: '.csv,.tsv,.txt,text/csv,text/tab-separated-values', formats: ['csv', 'tsv'] },
  image: { accept: imageConversionAccept },
};

async function openWorkbook(file, candidate, onProgress, preview) {
  const { signal } = candidate;
  const { createWorkbookClient } = await loadWorkbookClient(signal);
  const { default: View } = await loadSpreadsheet(signal);
  signal.throwIfAborted();
  candidate.client = createWorkbookClient();
  const info = await candidate.client.call(preview ? 'openPreview' : 'open', { file, ...preview }, onProgress);
  signal.throwIfAborted();
  return { info, View };
}

function DelimitedPreviewDialog({ request, close }) {
  const { t, direction, formatNumber } = useLanguage();
  const [count, setCount] = useState(delimitedPreviewRows[0]);
  return <Dialog title={t('打开只读预览', 'Open a read-only preview')} dismiss={close} dir={direction}>
    <p><bdi dir="auto">{request.file}</bdi></p>
    <WorkbookFailure error={request.error} action="open" />
    <label className="field-row">{t('预览行数', 'Rows to preview')}
      <select value={count} onChange={(event) => setCount(Number(event.target.value))}>
        {delimitedPreviewRows.map((rows) => <option key={rows} value={rows}>{formatNumber(rows)}</option>)}
      </select>
    </label>
    <div className="dialog-actions">
      <Button onClick={close}>{t('取消', 'Cancel')}</Button>
      <Button variant="primary" onClick={() => request.open(count)}>{t('预览', 'Preview')}</Button>
    </div>
  </Dialog>;
}

const articleMeta = typeof document !== 'undefined' && document.querySelector('#root #tool-guide') && {
  id: document.getElementById('root').dataset.tool, language: document.getElementById('root').dataset.language,
  title: document.title,
  description: document.head.querySelector('meta[name="description"]')?.content,
};

// A language change can stay on the same document while a file is open.
// A tool may have fewer search alternates than it has selectable languages.
function routeForLocale(toolId, locale) {
  return toolId === 'office-to-pdf' ? officeRoute(document.getElementById('root').dataset.officeEdition, locale) : toolId;
}

function updateToolLanguage(canonical, toolId, locale) {
  const href = language => new URL(toolHref(routeForLocale(toolId, language), language), canonical.href).href;
  const target = href(locale.id);
  if (canonical.href === target) return;
  canonical.href = target;
  document.head.querySelector('meta[property="og:url"]')?.setAttribute('content', target);
  // In-place workspace changes can originate from a noindex tool. Diagram
  // Studio has a translated landing page in every locale.
  const scope = document.getElementById('root').dataset.indexLanguages;
  const languages = scope !== undefined && toolId !== 'diagram-editor' ? scope.split(' ') : webLocales.map(lang => lang.id);
  for (const link of document.head.querySelectorAll('link[rel="alternate"][hreflang]')) link.remove();
  const robots = document.head.querySelector('meta[name="robots"]');
  if (!languages.includes(locale.id)) {
    if (!robots) {
      const tag = document.createElement('meta');
      tag.name = 'robots';
      tag.content = 'noindex, follow';
      document.head.append(tag);
    }
    return;
  }
  robots?.remove();
  const add = (tag, language) => {
    const link = document.createElement('link');
    link.rel = 'alternate';
    link.hreflang = tag;
    link.href = href(language);
    document.head.append(link);
  };
  for (const { id, searchTag } of webLocales) if (languages.includes(id)) add(searchTag, id);
  add('x-default', defaultWebLocale);
}

function usePageMetadata(toolId, copy, locale) {
  useLayoutEffect(() => {
    const { document } = window;
    const { title, description } = articleMeta && articleMeta.id === toolId && locale.id === articleMeta.language
      ? articleMeta : toolPageMetadata(toolId, copy);
    document.documentElement.lang = locale.tag;
    document.documentElement.dir = locale.dir;
    document.title = title;
    document.head.querySelector('meta[name="description"]')?.setAttribute('content', description);
    document.head.querySelector('meta[property="og:title"]')?.setAttribute('content', title);
    document.head.querySelector('meta[property="og:description"]')?.setAttribute('content', description);

    const canonical = document.head.querySelector('link[rel="canonical"]');
    if (canonical) updateToolLanguage(canonical, toolId, locale);
  }, [locale, copy, toolId]);
}

export function App({ toolId, initialLocale, initialCopy, languageSuggestion }) {
  const [{ locale, copy: commonCopy }, setLocale] = useState({ locale: initialLocale, copy: initialCopy });
  const copy = useMemo(() => officeCopy(commonCopy, document.getElementById('root').dataset.officeEdition, locale.id), [commonCopy, locale]);
  const switchNumber = useRef(0);
  const loadWorkspace = useCallback((onError) => {
    if (cachedWebCopy(locale)) return;
    void loadWebCopy(locale).then(full => {
      setLocale(current => current.locale === locale ? { locale, copy: full } : current);
    }, onError);
  }, [locale]);

  async function changeLanguage(next, onError) {
    const attempt = ++switchNumber.current;
    if (next.id === locale.id && cachedWebCopy(locale)) return;
    try {
      const nextCopy = await loadWebCopy(next);
      if (attempt !== switchNumber.current) return;
      const here = new URL(window.location.href);
      const url = new URL(toolHref(routeForLocale(toolId, next.id), next.id), here);
      here.searchParams.delete('lang');
      url.search = here.search;
      url.hash = here.hash;
      window.history.replaceState(window.history.state, '', url);
      rememberWebLanguageChoice(next.id);
      setLocale({ locale: next, copy: nextCopy });
    } catch {
      if (attempt === switchNumber.current) onError(copy.site.loadError);
    }
  }
  return <LanguageProvider language={locale.base} locale={locale.tag} direction={locale.dir} messages={copy.messages}>
    <AssetActivity />
    <ReaderApp toolId={toolId} locale={locale} copy={copy} loadWorkspace={loadWorkspace} changeLanguage={changeLanguage}
      languageSuggestion={locale.id === defaultWebLocale ? languageSuggestion : null} />
  </LanguageProvider>;
}

function drawingHref(localeId, projectId) {
  const params = new URLSearchParams({ tool: 'diagram' });
  if (projectId != null) params.set('project', projectId);
  else params.set('view', 'projects');
  return toolHref('diagram-editor', localeId) + '?' + params;
}

function setDrawingProject(id) {
  const url = new URL(window.location.href);
  const state = { ...window.history.state };
  url.searchParams.set('tool', 'diagram');
  if (url.searchParams.get('view') === 'projects') url.searchParams.delete('view');
  if (id) {
    url.searchParams.set('project', id);
    delete state.drawingGallery;
  } else {
    url.searchParams.delete('project');
    state.drawingGallery = true;
  }
  if (url.href === window.location.href && state.drawingGallery === window.history.state?.drawingGallery) return;
  try { window.history.replaceState(state, '', url); }
  catch (error) {
    // Changing the location can be denied during navigation. The local save is independent.
    if (error.name !== 'SecurityError') throw error;
  }
}

const structuredMode = (mode) => mode === 'json' || mode === 'lines';
const lineFile = /\.(?:jsonl|ndjson|ldjson|jsonlines)$/i;
const structuredFile = /\.(?:json|jsonl|ndjson|ldjson|jsonlines)$/i;

function workspaceSession(key) {
  const lifetime = new AbortController();
  const session = { key, signal: lifetime.signal, close() {
    if (lifetime.signal.aborted) return;
    lifetime.abort();
    session.client?.close();
    session.pdf?.close();
  } };
  return session;
}

function openStructuredDocument(session, file, settings, onProgress) {
  session.client = createDocumentClient();
  return session.client.call('open', { file, ...settings }, onProgress);
}

function DocumentRefreshNotice({ status }) {
  const { t } = useLanguage();
  if (status === 'partial') return t('已打开上次的恢复副本。最近的改动可能未能恢复。',
    'The last recovery copy was opened. Recent changes may be missing.');
  if (status === 'read') return t('刷新后无法恢复此文件。', 'The file could not be restored after refresh.');
  return t('无法为刷新保留此文件。离开前请下载副本。',
    'The file could not be kept for refresh. Download a copy before leaving.');
}

function ReaderApp({ toolId, locale, copy, loadWorkspace, changeLanguage, languageSuggestion }) {
  const pdfTerms = useMemo(() => pdfActionSearchTerms(copy, locale.id), [copy, locale.id]);
  const { language, t, formatNumber } = useLanguage();
  const tool = toolPages[toolId];
  const converter = ['office', 'archive', 'yaml'].includes(tool?.input);
  const filelessTool = converter || tool?.input === 'magnet' || tool?.input === 'diagram' || tool?.input === 'latex-templates';
  const [document, setDocument] = useState(null);
  const [retainedDocuments, setRetainedDocuments] = useState([]);
  const [linkedBook, setLinkedBook] = useState(null);
  const [hasEditorDrafts, setHasEditorDrafts] = useState(false);
  const [reading, setReading] = useState(null);
  const [failedOpen, setFailedOpen] = useState(null);
  const [failedLanguage, setFailedLanguage] = useState(null);
  const [notice, setNotice] = useState(null);
  const [refreshNotice, setRefreshNotice] = useState(null);
  const [dialog, setDialog] = useState(() => window.location.hash === '#temporary-copies' ? { type: 'privacy' } : null);
  useEffect(() => {
    function openCopies() {
      if (window.location.hash !== '#temporary-copies') return;
      try { window.history.replaceState(window.history.state, '', window.location.pathname + window.location.search); }
      catch { /* The dialog still works when history changes are restricted. */ }
      setDialog(current => current ?? { type: 'privacy' });
    }
    openCopies();
    window.addEventListener('hashchange', openCopies);
    return () => window.removeEventListener('hashchange', openCopies);
  }, []);
  const [photoIntake, setPhotoIntake] = useState(null);
  const [combineIntake, setCombineIntake] = useState(null);
  const needsWorkspace = Boolean(reading || document || dialog || photoIntake || combineIntake || failedOpen);
  useEffect(() => {
    if (!needsWorkspace) return;
    let active = true;
    loadWorkspace(() => {
      if (active) setFailedLanguage({ locale, message: copy.site.loadError });
    });
    return () => { active = false; };
  }, [needsWorkspace, loadWorkspace, locale, copy.site.loadError]);
  const [drop, setDrop] = useState(false);
  const [font, setFont] = useState(17);
  const [findSignals, setFindSignals] = useState({ document: 0, workbook: 0 });
  const [writing, setWriting] = useState(false);
  const [writeProgress, setWriteProgress] = useState(null);
  const [preparingRefresh, setPreparingRefresh] = useState(false);
  const [dismissedDuplicateNotice, setDismissedDuplicateNotice] = useState(null);
  const fileInput = useRef(null);
  const filePickerTrigger = useRef(null);
  const startupNoticeRoot = useRef(null);
  const documentHeading = useRef(null);
  const diagramIntake = useRef(null);
  const diagramProjects = useRef(null);
  const copyingTree = useRef(false);
  const wasDrawing = useRef(false);
  const previousToolHash = useRef('');
  const leaving = useRef(false);
  const activeSession = useRef(null);
  const activeDocument = useRef(null);
  const retained = useRef([]);
  const activeInfo = useRef(null);
  const linkedSession = useRef(null);
  const linkedInfo = useRef(null);
  const pendingSession = useRef(null);
  const imageProbe = useRef(null);
  const writeLock = useRef(false);
  const editorDrafts = useRef(new Set());
  const pendingPdfAnnotation = useRef(null);
  const pdfShortcuts = useRef(null);
  const [pdfStatus, setPdfStatus] = useState(null);
  const workbookDownload = useRef(null);
  const linkedWorkbookDownload = useRef(null);
  const workbookCopyAttempt = useRef(null);
  const runNumber = useRef(0);
  const sessionNumber = useRef(0);
  const intakeNumber = useRef(0);
  const refreshStarted = useRef(false);
  const [refresh] = useState(() => createDocumentRefresh(window, toolId ?? null));
  useEffect(() => onTemporaryCopiesCleared(window, () => {
    void refresh.forgetSnapshots().catch(() => {});
  }), [refresh]);
  const showingBook = Boolean(linkedBook?.visible);
  const currentDocument = showingBook ? linkedBook : document;
  const hasUnsavedChanges = Boolean(document?.info.dirty || linkedBook?.info.dirty || hasEditorDrafts ||
    retainedDocuments.some(({ info }) => info.dirty));
  const [sourceButton, focusSourceButton] = useFocusRequest();
  const [documentPicker, focusDocumentPicker] = useFocusRequest();
  const report = useCallback((text, error = false) => setNotice({ text, error }), []);
  const isDocumentWriting = useCallback(() => writeLock.current, []);
  const onEditorDraftChange = useCallback((session, pending) => {
    if (pending) editorDrafts.current.add(session);
    else editorDrafts.current.delete(session);
    setHasEditorDrafts(editorDrafts.current.size > 0);
  }, []);
  const recoveryFailure = useCallback((session) => {
    if (!leaving.current && !session.signal.aborted) setRefreshNotice('write');
  }, []);
  const writeRecovery = useCallback(async (session, version) => {
    if (session.signal.aborted || leaving.current) return false;
    try {
      const written = await refresh.save(session.refresh.snapshot, version);
      if (written && version && session.refresh.pending === version && activeSession.current === session) {
        setRefreshNotice((current) => current === 'write' ? null : current);
      }
      return written;
    } catch {
      if (!version || session.refresh.pending === version) recoveryFailure(session);
      return false;
    }
  }, [refresh, recoveryFailure]);
  const markRecovery = useCallback((session, options) => {
    try {
      const version = refresh.mark(session.refresh.snapshot.id, options);
      session.refresh.pending = version;
      return version;
    } catch {
      recoveryFailure(session);
      return null;
    }
  }, [refresh, recoveryFailure]);
  const commitRecovery = useCallback(async (session, version) => {
    const recovery = session.refresh;
    const snapshot = recovery.snapshot;
    const written = await writeRecovery(session, version);
    if (written && recovery.pending === version) {
      recovery.pending = null;
      if (snapshot !== recovery.snapshot) void writeRecovery(session);
    }
    return written;
  }, [writeRecovery]);
  const captureStructuredRecovery = useCallback((session, info) => {
    const recovery = session.refresh;
    if (!recovery || session.signal.aborted || leaving.current) return;
    if (recovery.revision === info.revision && recovery.dirty === info.dirty) return;
    const version = markRecovery(session);
    if (!version) return;
    recovery.revision = info.revision;
    recovery.dirty = info.dirty;
    void session.client.call('recovery').then((result) => {
      if (recovery.pending !== version || session.signal.aborted || result.revision !== info.revision) return;
      recovery.snapshot = { ...recovery.snapshot, checkpoint: result.checkpoint, dirty: info.dirty };
      return commitRecovery(session, version);
    }).catch(() => { if (recovery.pending === version) recoveryFailure(session); });
  }, [commitRecovery, markRecovery, recoveryFailure]);
  const activateRecovery = useCallback((session, info, restored = false) => {
    setPreparingRefresh(false);
    setRefreshNotice(null);
    const recovery = session.refresh;
    if (!recovery) { void refresh.clear().catch(() => {}); return; }
    const ids = [...retained.current.map((document) => document.session), session]
      .sort((first, second) => first.key - second.key).map((opened) => opened.refresh?.snapshot.id).filter(Boolean);
    try { refresh.select(recovery.snapshot.id, ids); }
    catch { recoveryFailure(session); return; }
    if (restored) return;
    if (structuredMode(info.mode) && (recovery.revision !== info.revision || recovery.dirty !== info.dirty)) {
      recovery.revision = undefined;
      captureStructuredRecovery(session, info);
      return;
    }
    if (recovery.started) return;
    const version = markRecovery(session);
    if (version) {
      recovery.started = true;
      setPreparingRefresh(true);
      void commitRecovery(session, version).then((written) => {
        if (!written && recovery.pending === version) recovery.started = false;
        if (activeSession.current === session) setPreparingRefresh(false);
      });
    }
  }, [captureStructuredRecovery, commitRecovery, markRecovery, recoveryFailure, refresh]);
  const keepDocuments = useCallback((next) => {
    retained.current = next;
    setRetainedDocuments(next);
  }, []);
  useLayoutEffect(() => {
    activeDocument.current = document;
    activeInfo.current = document?.info;
    linkedInfo.current = linkedBook?.info;
    retained.current = retainedDocuments;
  }, [document, linkedBook, retainedDocuments]);
  useEffect(() => { if (showingBook) focusSourceButton(); }, [showingBook, focusSourceButton]);

  useEffect(() => {
    if (!notice) return;
    const timer = setTimeout(() => setNotice(null), notice.error ? 12000 : 4200);
    return () => clearTimeout(timer);
  }, [notice]);

  const cancelOpen = useCallback(() => {
    ++runNumber.current;
    imageProbe.current?.abort();
    imageProbe.current = null;
    pendingSession.current?.close();
    pendingSession.current = null;
    setReading(null);
    setFailedOpen(null);
  }, []);

  const closeLinkedBook = useCallback(() => {
    linkedSession.current?.close();
    linkedSession.current = null;
    setLinkedBook(null);
  }, []);

  const closeRetainedDocuments = useCallback(() => {
    for (const { session } of retained.current) session.close();
    keepDocuments([]);
  }, [keepDocuments]);

  const clear = useCallback(() => {
    cancelOpen();
    closeLinkedBook();
    closeRetainedDocuments();
    activeSession.current?.close();
    activeSession.current = null;
    pendingPdfAnnotation.current = null;
    if (fileInput.current) fileInput.current.value = '';
    setDocument(null);
    setDialog(null);
    setPhotoIntake(null);
    setCombineIntake(null);
    setNotice(null);
    setRefreshNotice(null);
    setWriting(false);
    setPreparingRefresh(false);
  }, [cancelOpen, closeLinkedBook, closeRetainedDocuments]);

  const startSession = useCallback(() => {
    workbookCopyAttempt.current?.abort();
    cancelOpen();
    const candidate = workspaceSession(++sessionNumber.current);
    pendingSession.current = candidate;
    return candidate;
  }, [cancelOpen]);

  const prepareRecovery = useCallback(async (candidate, file, info, { copy, encoding, initialView, restored, recoverySource }) => {
    const original = restored?.source ?? recoverySource?.source ?? file;
    const source = original.name === info.name ? original :
      new File([original], info.name, { type: original.type, lastModified: original.lastModified });
    const view = restored?.view ?? copy?.readerView ?? recoverySource?.view ?? (initialView ? { view: initialView } : null);
    const checkpoint = restored?.checkpoint ?? (info.mode === 'json' && encoding && encoding !== 'auto' ?
      (await candidate.client.call('recovery')).checkpoint : undefined);
    candidate.signal.throwIfAborted();
    const snapshot = {
      id: restored?.id ?? recoverySource?.id ?? refreshKey(window.crypto),
      mode: info.mode,
      source,
      working: copy ? file : restored?.working,
      dirty: info.dirty,
      incomplete: restored?.incomplete,
      repaired: Boolean(candidate.repairOriginal),
      checkpoint,
      view,
    };
    const recovery = { snapshot, revision: info.revision, dirty: info.dirty, pending: null, started: Boolean(restored) };
    candidate.refresh = recovery;
    if (restored) candidate.recoveredView = restored.view;
    candidate.onRecoveryView = (next) => {
      if (candidate.signal.aborted || activeSession.current !== candidate || leaving.current) return;
      recovery.snapshot = { ...recovery.snapshot, view: { ...recovery.snapshot.view, ...next } };
      if (!recovery.pending) void writeRecovery(candidate);
    };
    candidate.onRecoveryPending = (options) => {
      if (!candidate.signal.aborted && activeSession.current === candidate && !leaving.current) markRecovery(candidate, options);
    };
    candidate.onRecoveryCopy = (working, { page, dirty, incomplete, annotationDrafts, signal }) => {
      if (signal.aborted || candidate.signal.aborted || activeSession.current !== candidate || leaving.current) return false;
      const version = markRecovery(candidate, { annotationDrafts });
      if (!version) return false;
      recovery.snapshot = { ...recovery.snapshot, working: working === source ? undefined : working,
        dirty, incomplete, view: { ...recovery.snapshot.view, page, ...(annotationDrafts && { annotationDrafts }) } };
      return commitRecovery(candidate, version);
    };
    if (info.mode === 'pdf') {
      candidate.hasRecoveryCopy = () => activeSession.current === candidate && !candidate.signal.aborted && !leaving.current &&
        !linkedSession.current && !writeLock.current && refresh.hasSavedCopy(snapshot.id);
      candidate.reloadRecoveryCopy = () => {
        if (candidate.hasRecoveryCopy()) window.location.reload();
        else if (activeSession.current === candidate) recoveryFailure(candidate);
      };
    }
  }, [commitRecovery, markRecovery, recoveryFailure, refresh, writeRecovery]);

  const openFile = useCallback(async (file, sample = false, hint = 'auto', settings = null, onOpened) => {
    file = withCleanFilename(file);
    const candidate = startSession();
    const request = runNumber.current;
    const restoredDocuments = [];
    const closingCompanions = new Set();
    const closeCompanions = () => closingCompanions.forEach((session) => session.close());
    candidate.signal.addEventListener('abort', closeCompanions, { once: true });
    const { copy, clipboardAlternate, drawingImage, encoding, exactLines, initialAction, initialPdfAction, initialView, keepDocument,
      openTrigger, projectId, selectedFile, returnToRecovery, restored, recoverySource, workbookFormat, workbookPreview } = settings ?? {};
    const jsonAction = tool?.input === 'json' && (!restored || tool.action === 'format-json') ? tool.action : undefined;
    candidate.initialAction = workbookPreview ? undefined : initialAction;
    candidate.initialView = initialView;
    const isCurrent = () => runNumber.current === request;
    let startedAt = performance.now();
    let workbook = workbookFormat ?? bookFormat(file.name);
    const openingExcel = ['auto', 'workbook'].includes(hint) && (workbook === 'xlsx' || workbook === 'xlsm');
    let openingPdf = hint === 'pdf' || hint === 'auto' && (file.type === 'application/pdf' || /\.pdf$/iu.test(file.name));
    let openingStructured = hint === 'json' || hint === 'lines';
    const onProgress = (progress) => {
      if (isCurrent()) setReading({ name: file.name, startedAt, openingExcel, openingPdf, openingStructured, openTrigger, ...progress });
    };
    onProgress();
    setNotice(null);
    const diagram = ['diagram-hub', 'resume-diagram'].includes(hint) || hint === 'auto' &&
      (drawingImage || diagramExtension.test(file.name) || externalDrawingFormat(file.name) || graphmlFile(file.name) || mermaidFile(file.name));
    let structured = false;
    let detectedLines;
    try {
      let info;
      let View;
      if (!workbook && !diagram && (hint === 'auto' || hint === 'workbook') && /\.txt$/iu.test(file.name)) {
        workbook = await workbookFileFormat(file);
        if (!isCurrent()) return;
      }
      if (diagram) {
        ({ default: View } = await loadDiagram(candidate.signal));
        candidate.diagram = { resume: hint === 'resume-diagram', file: hint === 'auto' ? file : null, image: drawingImage, projectId };
        info = { name: file.name, mode: 'diagram', size: file.size, dirty: false };
      } else if (hint === 'pdf' || (hint === 'auto' && !workbook && await isPdf(file))) {
        openingPdf = true;
        onProgress();
        candidate.initialAction ??= initialPdfAction;
        if (toolId === 'pdf-editor' && candidate.initialAction === 'edit') {
          candidate.initialAction = pdfEntryAction(window.location.hash) ?? 'edit';
        }
        if (settings?.comparisonFile) candidate.comparisonFile = settings.comparisonFile;
        if (hint === 'auto' && (tool?.action === 'image-export' || tool?.action === 'image-export-jpg')) {
          candidate.initialAction ??= tool.action;
        }
        const workerScript = preloadPdfParser(candidate.signal);
        const [{ startPdf }, { default: PdfView }] = await Promise.all([
          loadPdfEngine(candidate.signal), loadPdfReader(candidate.signal),
        ]);
        if (!isCurrent()) return;
        View = PdfView;
        candidate.onEditorDraftChange = (pending) => onEditorDraftChange(candidate, pending);
        const repaired = !copy && await recoverPdfOpeningCopy(file, candidate.signal);
        if (!isCurrent()) return;
        candidate.file = repaired?.file ?? file;
        candidate.repairOriginal = repaired?.original ?? copy?.repairOriginal;
        candidate.password = copy?.password;
        let autoPassword = Boolean(candidate.password);
        candidate.pdf = startPdf(candidate.file, candidate.signal, (submit, retry) => {
          if (!isCurrent()) return;
          if (autoPassword) { autoPassword = false; submit(candidate.password); return; }
          setReading(null);
          let submitted = false;
          setDialog({ type: 'password', retry, file: file.name, submit: (password) => {
            if (!isCurrent() || submitted) return;
            submitted = true;
            startedAt = performance.now();
            onProgress({ phase: 'pdf-open' });
            candidate.password = password;
            submit(password);
          } });
        }, { onProgress, workerScript, sharedPreview: true, releaseParserOnClose: true });
        info = { ...await candidate.pdf.info, openingView: await candidate.pdf.openingView() };
        if (copy) {
          info = { ...info, dirty: copy.dirty, modified: true, readingPage: copy.page };
          candidate.recoveredView = copy.readerView;
        }
        if (restored) info = { ...info, readingPage: restored.view?.page };
      } else if (workbook && ['auto', 'workbook'].includes(hint)) {
        if (!workbookPreview && toolFileTypes[tool?.input]?.formats?.includes(workbook)) candidate.initialAction ??= tool.action;
        let openingWorksheet = false;
        // The workbook worker's byte counts cover individual archive parts and XML scans.
        const workbookProgress = openingExcel ? ({ phase }) => {
          if (phase !== 'worksheet-open' || openingWorksheet) return;
          openingWorksheet = true;
          onProgress({ phase });
        } : onProgress;
        ({ info, View } = await openWorkbook(file, candidate, workbookProgress, workbookPreview));
      } else {
        if (!isCurrent()) return;
        structured = true;
        openingStructured = true;
        onProgress();
        // Keep the current document mounted until both the new file and its reader are ready.
        [{ StructuredReader: View }, { detectedLines, ...info }] = await Promise.all([
          loadStructuredReader(candidate.signal),
          openStructuredDocument(candidate, file, { hint, clipboardAlternate, encoding,
            exactLines: exactLines || restored?.mode === 'lines', recovery: restored?.checkpoint }, onProgress),
        ]);
        if (info.mode === 'json') {
          candidate.initialAction ??= jsonAction;
        } else if (info.mode === 'lines' && jsonAction === 'format-json') {
          candidate.initialAction = 'format-json';
        }
        if (candidate.initialAction === 'format-json') candidate.file = file;
      }
      if (!isCurrent()) return;
      if (restored && info.mode !== restored.mode) throw new Error('The recovered file changed format.');
      if (structuredMode(info.mode) || info.mode === 'pdf' && !info.encrypted && !candidate.password) {
        await prepareRecovery(candidate, file, info, { copy, encoding, initialView, restored, recoverySource });
      }
      let partial = restored?.partial;
      if (restored?.retained?.length && structuredMode(info.mode)) {
        const order = new Map(restored.order.map((id) => [id, ++sessionNumber.current]));
        candidate.key = order.get(restored.id) ?? candidate.key;
        for (const other of restored.retained) {
          const session = workspaceSession(order.get(other.id) ?? ++sessionNumber.current);
          closingCompanions.add(session);
          try {
            const details = await openStructuredDocument(session, other.source, {
              hint: other.mode, exactLines: other.mode === 'lines', recovery: other.checkpoint,
            });
            if (details.mode !== other.mode || !structuredMode(details.mode)) throw new Error('The recovered file changed format.');
            session.initialAction = jsonAction;
            if (jsonAction === 'format-json') session.file = other.source;
            await prepareRecovery(session, other.source, details, { restored: other });
            restoredDocuments.push({ session, info: details, sample: false, View });
          } catch {
            session.close();
            closingCompanions.delete(session);
            partial = true;
          }
          if (!isCurrent()) return;
        }
      }
      if (!isCurrent()) return;
      setReading(null);
      const retainSource = keepDocument && structuredMode(info.mode) && structuredMode(activeInfo.current?.mode);
      const closeRetained = !structuredMode(info.mode);
      const finish = () => {
        if (!isCurrent()) return;
        pendingSession.current = null;
        closeLinkedBook();
        const source = activeDocument.current;
        if (retainSource && source) keepDocuments([...retained.current, source]);
        else activeSession.current?.close();
        if (closeRetained) closeRetainedDocuments();
        if (restoredDocuments.length) keepDocuments(restoredDocuments);
        candidate.signal.removeEventListener('abort', closeCompanions);
        pendingPdfAnnotation.current = null;
        activeSession.current = candidate;
        activateRecovery(candidate, info, Boolean(restored));
        setDocument({ session: candidate, info, sample, View });
        // Returning to reading keeps the pending close of the same document.
        setDialog((current) => copy && current?.clearing ? current : null);
        if (partial) setRefreshNotice('partial');
        else if (detectedLines) report(<DetectedJsonLinesNotice />);
        onOpened?.();
      };
      const linkedDraft = linkedInfo.current?.dirty || editorDrafts.current.has(linkedSession.current);
      const activeDraft = activeInfo.current?.dirty || editorDrafts.current.has(activeSession.current);
      const annotationDraft = pendingPdfAnnotation.current?.session === activeSession.current ? pendingPdfAnnotation.current : null;
      if (annotationDraft || linkedDraft || closeRetained && retained.current.some(({ info }) => info.dirty) ||
        !retainSource && !copy && !drawingImage && activeInfo.current?.mode !== 'diagram' && activeDraft) {
        setDialog({ type: 'discard', run: finish, annotationDraft, workbook: linkedDraft ? linkedInfo.current?.name : null,
          cancel: () => { cancelOpen(); setDialog(returnToRecovery ?? null); } });
      } else finish();
    } catch (error) {
      candidate.close();
      if (!isCurrent()) return;
      pendingSession.current = null;
      setReading(null);
      if (error instanceof FeatureLoadError && (!restored || structured)) {
        setFailedOpen({ name: file.name, drawing: diagram, projectId, retry: () => openFile(file, sample, hint, settings, onOpened) });
        return;
      }
      if (restored) {
        const other = restored.retained?.at(-1);
        if (other) return openFile(other.source, false, other.mode, {
          restored: { ...other, partial: true, retained: restored.retained.slice(0, -1),
            order: restored.order.filter((id) => id !== restored.id) },
        });
        setRefreshNotice('read');
        return;
      }
      const previewSource = error.details?.previewSource;
      if (!workbookPreview && (workbook === 'csv' || workbook === 'tsv') && previewSource &&
          ['workbook-cell-limit', 'workbook-row-limit', 'workbook-column-limit'].includes(error.issue)) {
        const request = { type: 'workbook-preview', file: file.name, error, open(rows) {
          setDialog(null);
          void openFile(file, sample, hint, { ...settings, returnToRecovery: request,
            workbookPreview: { rows, source: previewSource, format: workbook } }, onOpened);
        } };
        setDialog(request);
        return;
      }
      const inlineRepair = error.name === 'SyntaxError' && file.size <= 1_000_000;
      const largeRepair = !inlineRepair && error.issue === 'json-intake-syntax';
      if (structured && (inlineRepair || largeRepair ||
          ['json-intake-encoding', 'json-intake-expected-lines', 'json-intake-array-size'].includes(error.issue))) {
        setDialog({ type: 'recover', file, reason: largeRepair ? undefined : error.message, largeRepair, issue: error.issue,
          details: error.details, hint, encoding, initialAction: initialAction ?? jsonAction, initialView, keepDocument });
        return;
      }
      setDialog((current) => current?.type === 'password' ? null : current);
      if (error.name !== 'AbortError') {
        if (selectedFile && candidate.pdf && candidate.file === file && error.name === 'InvalidPDFException') {
          const kind = await invalidPdfKind(file).catch(() => null);
          if (isCurrent()) setFailedOpen({ name: file.name, invalidPdf: error, kind, file });
          return;
        }
        const workbookFailure = !structured && !diagram && ['auto', 'workbook'].includes(hint) && workbook;
        report(structured ? <ReaderFailure error={error} /> : workbookFailure ? <WorkbookFailure error={error} action="open" /> : <FailureMessage failure={error} />, true);
      }
    }
  }, [activateRecovery, cancelOpen, closeLinkedBook, closeRetainedDocuments, keepDocuments, onEditorDraftChange, prepareRecovery, report, startSession, tool]);

  async function openLinkedBook(sourceSession, blob, name, signal) {
    signal.throwIfAborted();
    if (activeSession.current !== sourceSession || linkedSession.current) throw new DOMException('The source changed.', 'AbortError');
    const candidate = startSession();
    const abort = () => candidate.close();
    signal.addEventListener('abort', abort, { once: true });
    try {
      const file = new File([blob], name, { type: blob.type });
      const ready = await openWorkbook(file, candidate);
      signal.throwIfAborted();
      if (pendingSession.current !== candidate || activeSession.current !== sourceSession) {
        throw new DOMException('The source changed.', 'AbortError');
      }
      linkedSession.current = candidate;
      setLinkedBook({ ...ready, session: candidate, visible: true });
    } finally {
      signal.removeEventListener('abort', abort);
      if (pendingSession.current === candidate) pendingSession.current = null;
      if (linkedSession.current !== candidate) candidate.close();
    }
  }

  function showLinkedBook(visible) {
    if (!visible) workbookCopyAttempt.current?.abort();
    setLinkedBook((previous) => previous && { ...previous, visible });
  }

  async function copyTreeDrawing(source, snapshot) {
    const info = activeInfo.current;
    if (activeSession.current !== source || info?.mode !== 'json' || copyingTree.current) return;
    // Reserve the tab while the browser still has the click's user activation.
    const next = window.open('', '_blank');
    if (!next) { report(t('浏览器阻止了打开新的绘图标签页。', 'The browser blocked the new drawing tab.'), true); return; }
    copyingTree.current = true;
    let placeholder;
    const ownsTab = () => {
      try { return placeholder && !next.closed && next.document === placeholder && next.location.href === 'about:blank'; }
      catch { return false; }
    };
    const closeTab = () => { if (ownsTab()) next.close(); };
    source.signal.addEventListener('abort', closeTab, { once: true });
    window.addEventListener('pagehide', closeTab, { once: true });
    let db;
    let saved;
    try {
      placeholder = next.document;
      if (!ownsTab()) return;
      next.opener = null;
      placeholder.title = t('正在打开绘图工作台…', 'Opening Diagram Studio…');
      const [{ structuredTreeProject }, { openDrawingStore, saveLocalDrawings }] = await Promise.all([
        loadTreeDrawing(source.signal), loadDrawingStore(source.signal),
      ]);
      source.signal.throwIfAborted();
      const title = t('树状图', 'Tree diagram') + ' — ' + info.name.replace(/\.json$/i, '');
      const project = structuredTreeProject(title, snapshot);
      db = await openDrawingStore();
      source.signal.throwIfAborted();
      if (!ownsTab()) return;
      // The captured drawing becomes independent of the reader when the save starts.
      source.signal.removeEventListener('abort', closeTab);
      ({ headers: [saved] } = await saveLocalDrawings(db, [{ ...project, kind: 'project' }], project.assets));
    } catch (error) {
      closeTab();
      if (source.signal.aborted || leaving.current) return;
      const messages = {
        capacity: t('可见树图超过单页绘图的对象上限。可收起分支后再试。', 'The visible tree exceeds the drawing page capacity. Close some branches and try again.'),
        label: t('可见节点的文字超过绘图标签上限。可选取较小的分支后再试。', 'A visible node has too much text for a drawing label. Try a smaller branch.'),
        bounds: t('可见树图超出绘图区域。可收起分支后再试。', 'The visible tree is too large for the drawing area. Close some branches and try again.'),
      };
      report(messages[error.sourceIssue?.code] ?? t('无法创建树图的本地绘图副本。', 'The local drawing copy could not be created.'), true);
      return;
    } finally {
      source.signal.removeEventListener('abort', closeTab);
      window.removeEventListener('pagehide', closeTab);
      db?.close();
      copyingTree.current = false;
    }
    if (ownsTab()) {
      try {
        next.location.replace(new URL(drawingHref(locale.id, saved.id), window.location.href).href);
        return;
      } catch { closeTab(); }
    }
    if (!leaving.current) report(t('绘图副本已保存到本地项目。', 'The drawing copy is saved in Local projects.'));
  }

  // Loading a workspace translation changes t. Keep the page lifecycle stable
  // so its cleanup cannot cancel the first document opened in that language.
  const resumeDrawing = useEffectEvent(() => {
    const params = new URLSearchParams(window.location.search);
    if (params.get('tool') === 'diagram') {
      const name = t('未命名绘图', 'Untitled drawing');
      const projectId = params.get('project');
      const gallery = projectId == null && (params.get('view') === 'projects' || window.history.state?.drawingGallery);
      void openFile(new File([], name), false, gallery ? 'diagram-hub' : 'resume-diagram', { projectId });
    }
  });
  useEffect(() => { resumeDrawing(); }, []);
  useEffect(() => {
    if (refreshStarted.current) return;
    refreshStarted.current = true;
    const request = runNumber.current;
    void refresh.read().then((record) => {
      if (!record || request !== runNumber.current || leaving.current) return;
      const { working, source, mode, dirty, view, repaired } = record;
      const copy = working ? { dirty, page: view?.page, repairOriginal: repaired ? source : undefined } : undefined;
      return openFile(working ?? source, false, mode, { copy, restored: record });
    }).catch(() => {
      if (request === runNumber.current && !leaving.current) setRefreshNotice('read');
    });
  }, [openFile, refresh]);

  useEffect(() => {
    const onPageHide = () => { leaving.current = true; clear(); };
    const onPageShow = (event) => {
      leaving.current = false;
      if (!event.persisted) return;
      // A cached history return skipped the startup admission check and no longer has an open file.
      void refresh.clear().catch(() => {});
      resumeDrawing();
    };
    window.addEventListener('pagehide', onPageHide);
    window.addEventListener('pageshow', onPageShow);
    return () => { window.removeEventListener('pagehide', onPageHide); window.removeEventListener('pageshow', onPageShow); clear(); };
  }, [clear, refresh]);

  useLayoutEffect(() => {
    if (!hasUnsavedChanges && !preparingRefresh) return;
    const confirmLeave = (event) => {
      if (!activeSession.current && !linkedSession.current) return;
      event.preventDefault();
      event.returnValue = true;
    };
    window.addEventListener('beforeunload', confirmLeave);
    return () => window.removeEventListener('beforeunload', confirmLeave);
  }, [hasUnsavedChanges, preparingRefresh]);

  function accept(file, sample = false, hint = 'auto', settings, onOpened) {
    if (!file) return;
    if (activeInfo.current?.mode === 'diagram' && diagramProjects.current) {
      const replace = () => { setDialog(null); return openFile(file, sample, hint, settings, onOpened); };
      return diagramProjects.current.finish().then((saved) => {
        if (saved === null) return;
        if (saved) return replace();
        setDialog({ type: 'discard', run: replace });
      });
    }
    setDialog(null);
    return openFile(file, sample, hint, settings, onOpened);
  }
  async function openToolFile(entry, file, sample = false) {
    if (entry.input === 'image') {
      cancelOpen();
      setDialog({ type: 'image-converter', file, key: runNumber.current });
      return;
    }
    const type = toolFileTypes[entry.input];
    let format = bookFormat(file.name);
    if (entry.input === 'csv' && !format && /\.txt$/iu.test(file.name)) {
      const request = intakeNumber.current;
      const run = runNumber.current;
      format = await workbookFileFormat(file).catch(() => undefined);
      if (request !== intakeNumber.current || run !== runNumber.current) return;
    }
    if (type.formats && !type.formats.includes(format)) {
      const legacy = entry.input === 'excel' && (format === 'xls' || /\.ods$/iu.test(file.name));
      const message = legacy ? <WorkbookFailure error={{ issue: 'workbook-legacy' }} action="open" /> :
        entry.input === 'excel' ? t('选择 Excel 文件', 'Choose Excel file') + ' (.xlsx, .xlsm)' :
          t('请选择 CSV 或 TSV。', 'Choose a CSV or TSV file.');
      report(message, true);
      return;
    }
    const hint = type.formats ? 'workbook' : entry.action === 'format-json' && lineFile.test(file.name) ? 'lines' : entry.input;
    return accept(file, sample, hint, {
      initialAction: entry.action, selectedFile: entry.input === 'pdf' && !sample, workbookFormat: type.formats ? format : undefined,
    });
  }

  async function openExample(example, entry, trigger) {
    cancelOpen();
    const request = ++intakeNumber.current;
    const run = runNumber.current;
    const current = () => request === intakeNumber.current && run === runNumber.current;
    try {
      const file = await example.create(language, { stringCell, write: tableWorkbookCodec.write, async printTable(options) {
        const signal = new AbortController().signal;
        const { workbookPdf } = await loadWorkbookPdf(signal);
        return workbookPdf(options, signal);
      } });
      if (!current()) return;
      if (entry) return openToolFile(entry, file, example.id);
      return accept(file, example.id, example.mode, { initialAction: example.action });
    } catch {
      if (current()) setFailedOpen({ example, entry, trigger });
    }
  }

  async function combineFiles(files, request, run) {
    const known = await Promise.all(files.map((file) => isPhotoInput(file) || isWorkbookInput(file) || isPdf(file).catch(() => false)));
    if (request !== intakeNumber.current || run !== runNumber.current) return;
    if (!known.every(Boolean)) {
      report(!activeSession.current && tool?.input === 'merge' ?
        t('合并支持 PDF、照片和工作表。', 'Choose PDFs, photos or worksheets to combine.') :
        t('请一次打开一个文件。', 'Open one document at a time.'), true);
      return;
    }
    cancelOpen(); setDialog(null); setPhotoIntake(null);
    setCombineIntake({ files: files.map((file) => isPhotoInput(file) || isWorkbookInput(file) || file.type === 'application/pdf' || /\.pdf$/iu.test(file.name) ? file :
      new File([file], file.name, { type: 'application/pdf', lastModified: file.lastModified })) });
  }

  function openPhotos(files = [], restore) {
    cancelOpen();
    setDialog(null);
    setCombineIntake(null);
    setPhotoIntake({ files, restore });
  }

  async function onFiles(input, openTrigger) {
    if (!input?.length || filelessTool && !activeSession.current) return;
    imageProbe.current?.abort();
    imageProbe.current = null;
    const files = Array.from(input, withCleanFilename);
    const request = ++intakeNumber.current;
    const run = runNumber.current;
    const file = files[0];
    const entry = activeSession.current ? null : tool;
    const route = !entry && !activeSession.current ? homeFileRoute(files, locale.id) : null;
    if (route?.issue) {
      switch (route.issue) {
        case 'heic': return report(searchHelp('heic', locale.id, '').message, true);
        case 'legacy': return report(t('请先将 {from} 文件另存为 {to} 格式，再选择新副本。',
          'Save the {from} file as {to}, then choose the new copy.', route), true);
        case 'batch': return report(t('每批最多选择 {count} 个文件，总大小不能超过 {size}。',
          'Choose up to {count} files totaling no more than {size} per batch.',
          { count: formatNumber(officeBatchLimits.files), size: sizeLabel(officeBatchLimits.bytes, locale.tag) }), true);
        case 'large-yaml': return report(t('请缩小输入或减少嵌套。输入上限为 2 MiB。', 'Reduce the input size or nesting. Input limit 2 MiB.'), true);
        default: return report(t('请一次打开一个文件。', 'Open one document at a time.'), true);
      }
    }
    if (entry?.group === 'latex') {
      const { accept } = latexToolFiles[entry.input];
      if (files.length !== 1 || !file.size || !accept.split(',').some(ext => file.name.toLowerCase().endsWith(ext))) {
        report(<>{toolFileLabel(entry, t)} <bdi dir="ltr">({accept.replaceAll(',', ', ')})</bdi></>, true);
        return;
      }
    }
    if (route || entry?.group === 'latex') {
      if (files.some(item => !item.size)) return report(t('文件打开失败', 'Could not open file'), true);
      report(t('正在打开文件', 'Opening document'));
      try {
        const { kind, href: target } = route ?? { kind: 'file', href: latexWorkbenchHref(locale.id) };
        if (route && kind === 'file' && /\.zip$/iu.test(file.name)) {
          const latex = await hasLatexSource(file);
          if (request !== intakeNumber.current || run !== runNumber.current || leaving.current) return;
          if (!latex) return report(t('ZIP 中未找到 .tex 文档。', 'No .tex document was found in the ZIP.'), true);
        }
        const href = await stageLocalTransfer(kind, kind === 'file' ? file : files, target);
        if (request === intakeNumber.current && run === runNumber.current && !leaving.current) location.assign(href);
        else await takeLocalTransfer(kind, new URL(href, location.href).hash);
      } catch (error) {
        if (request !== intakeNumber.current || run !== runNumber.current || leaving.current) return;
        if (error instanceof RangeError && /\.zip$/iu.test(file.name)) {
          return report(t('展开后的项目过大。', 'The expanded project is too large.'), true);
        }
        report(t('文件打开失败', 'Could not open file'), true);
      }
      return;
    }
    if (toolId === 'pdf-editor' && entry && pdfEntryAction(window.location.hash) === 'repair') {
      setDialog({ type: 'repair-pdf', file });
      return;
    }
    if (entry?.action === 'compare' && files.length > 1) {
      if (files.length > 2) { report(comparisonFileHint(t), true); return; }
      return accept(file, false, 'pdf', { initialAction: 'compare', comparisonFile: files[1], selectedFile: true });
    }
    if (entry?.input === 'photos') return openPhotos(files, focusDocumentPicker);
    if (entry?.input === 'merge') return combineFiles(files, request, run);
    if (entry?.input === 'batch-compress') {
      setDialog({ type: 'batch-compression', files });
      return;
    }
    if (entry?.input === 'batch-numbering') {
      setDialog({ type: 'batch-numbering', files, key: request });
      return;
    }
    if (entry?.input === 'form-responses') {
      setDialog({ type: 'form-responses', files, key: request });
      return;
    }
    if (entry) {
      if (files.length > 1) { report(t('请一次打开一个文件。', 'Open one document at a time.'), true); return; }
      return openToolFile(entry, file);
    }
    if (diagramIntake.current?.(files)) return;
    const format = externalDrawingFormat(file.name);
    if (files.length === 1 && format && !drawingImageType(file)) { setPhotoIntake(null); setCombineIntake(null); accept(file); return; }
    if (files.length === 1 && drawingImageType(file)) {
      const controller = new AbortController();
      imageProbe.current = controller;
      let found;
      try {
        found = await drawingImageSource(file, controller.signal, format);
      } catch {
        // Ordinary images still reach the photo workflow when probing is unavailable.
      } finally {
        if (imageProbe.current === controller) imageProbe.current = null;
      }
      if (controller.signal.aborted) return;
      if (found) {
        setPhotoIntake(null);
        setCombineIntake(null);
        accept(file, false, 'auto', { drawingImage: found });
        return;
      }
    }
    if (files.every(isPhotoPdfInput)) return openPhotos(files);
    if (files.length > 1) return combineFiles(files, request, run);
    setPhotoIntake(null);
    setCombineIntake(null);
    const initialPdfAction = ['find-text', 'edit', 'text', 'image', 'replace', 'batch-replace', 'page-images', 'embedded-images', 'word-export', 'forms',
      'fixed-form', 'batch-fill', 'attachments', 'attachment-add', 'watermark', 'organize-pages', 'rotate-pages', 'page-size', 'delete-pages', 'straighten', 'spread-split',
      'blank-pages', 'duplicate-pages', 'replace-pages', 'insert-pages', 'copy-pages', 'privacy-metadata', 'review-copy', 'bookmarks',
      'contents-pages', 'booklet', 'page-crop', 'extract-pages', 'split-pages', 'protection', 'remove-protection'].includes(tool?.action)
      ? tool.action : undefined;
    accept(file, false, 'auto', { initialPdfAction, selectedFile: true, openTrigger });
  }

  useEffect(() => {
    let dragDepth = 0;
    const fileDrag = (event) => event.dataTransfer?.types.includes('Files');
    const onDragEnter = (event) => {
      if (fileDrag(event) && (!filelessTool || activeSession.current) && !window.document.querySelector('dialog[open]')) {
        // An inner file target can show its own placement hint. Keep tracking the
        // depth so moving off that target still restores the open-file prompt.
        const claimed = event.defaultPrevented && event.target.closest?.('[data-file-drop]');
        event.preventDefault(); dragDepth++; setDrop(!claimed);
      }
    };
    const onDragOver = (event) => {
      if (!fileDrag(event)) return;
      event.preventDefault();
      event.dataTransfer.dropEffect = filelessTool && !activeSession.current ? 'none' : 'copy';
    };
    const onDragLeave = (event) => {
      if (!fileDrag(event)) return;
      event.preventDefault();
      if (--dragDepth <= 0) { dragDepth = 0; setDrop(false); }
    };
    const clearDropOverlay = (event) => {
      if (!fileDrag(event)) return;
      dragDepth = 0;
      setDrop(false);
    };
    const onDrop = (event) => {
      if (!fileDrag(event)) return;
      event.preventDefault();
      if (!window.document.querySelector('dialog[open]')) onFiles(event.dataTransfer.files);
    };
    const onPaste = (event) => {
      if ((filelessTool || tool?.group === 'latex') && !activeSession.current) return;
      if (event.defaultPrevented || writeLock.current || window.document.querySelector('dialog[open]') ||
        event.target.closest?.('input, textarea, [contenteditable]:not([contenteditable=false]), select, [role=textbox], [role=searchbox]')) return;
      const clipboard = event.clipboardData;
      if (clipboard?.files.length) {
        event.preventDefault();
        pasteFiles(clipboard.files);
        return;
      }
      const text = clipboard?.getData('text/plain');
      if (!text?.trim()) return;
      if (canPasteWorksheet() && looksLikePastedWorksheet(text)) {
        event.preventDefault();
        pasteWorksheet(text);
      } else if (activeSession.current ? structuredMode(activeInfo.current?.mode) : structuredMode(tool?.input)) {
        event.preventDefault();
        pasteText(text);
      }
    };
    window.addEventListener('dragenter', onDragEnter);
    window.addEventListener('dragover', onDragOver);
    window.addEventListener('dragleave', onDragLeave);
    window.addEventListener('drop', clearDropOverlay, true);
    window.addEventListener('drop', onDrop);
    window.addEventListener('paste', onPaste);
    return () => {
      window.removeEventListener('dragenter', onDragEnter);
      window.removeEventListener('dragover', onDragOver);
      window.removeEventListener('dragleave', onDragLeave);
      window.removeEventListener('drop', clearDropOverlay, true);
      window.removeEventListener('drop', onDrop);
      window.removeEventListener('paste', onPaste);
    };
  }, [dialog, openFile, report, language, t, tool, filelessTool, locale, formatNumber]);

  function canPasteWorksheet() {
    return !activeSession.current && (!tool || tool.input === 'csv');
  }
  function pasteWorksheet(text) {
    const file = new File([text], 'clipboard.tsv', { type: 'text/tab-separated-values' });
    return tool ? openToolFile(tool, file) : accept(file, false, 'workbook');
  }
  function pasteText(text, initialView = 'list', openTrigger) {
    if (canPasteWorksheet() && looksLikePastedWorksheet(text)) return pasteWorksheet(text);
    const hint = tool?.input === 'lines' ? 'lines' : 'json';
    const names = new Set([activeInfo.current?.name, ...retained.current.map(({ info }) => info.name)]);
    const stamp = new Date().toLocaleString('sv-SE', { hour12: false }).replaceAll(':', '-');
    function clipboardName(suffix) {
      // Browsers replace invisible joining controls with underscores on download.
      const label = t('粘贴的内容', 'Pasted content').replace(/[\u200c\u200d]/gu, ' ');
      const title = `${label} ${suffix.slice(1).toUpperCase()} ${stamp}`;
      let name = title + suffix;
      for (let next = 2; names.has(name); next++) name = title + '-' + next + suffix;
      return name;
    }
    const name = clipboardName(hint === 'lines' ? '.jsonl' : '.json');
    const clipboardAlternate = text.trim().includes('\n') ? clipboardName(hint === 'lines' ? '.json' : '.jsonl') : undefined;
    return accept(new File([text], name, { type: 'text/plain' }), false, hint,
      { initialView, keepDocument: true, clipboardAlternate, openTrigger });
  }

  function pasteFiles(files, initialView = 'list') {
    const file = files[0];
    if (files.length === 1 && structuredMode(activeInfo.current?.mode) && structuredFile.test(file.name) && !writeLock.current) {
      return accept(file, false, 'auto', { initialView, keepDocument: true });
    }
    return onFiles(files);
  }

  function activateDocument(next) {
    if (writeLock.current || pendingSession.current || !retained.current.includes(next)) return;
    const previous = activeDocument.current;
    keepDocuments([...retained.current.filter((item) => item !== next), previous]);
    activeSession.current = next.session;
    activateRecovery(next.session, next.info);
    setDocument(next);
    setNotice(null);
  }

  function updateInfo(session, info, expectedRevision) {
    const update = (current) => current?.session === session &&
      (expectedRevision === undefined || current.info.revision === expectedRevision) ? { ...current, info } : current;
    setDocument(update);
    setLinkedBook(update);
    setRetainedDocuments((items) => items.some(({ session: item }) => item === session) ? items.map(update) : items);
    if (structuredMode(info.mode) && (expectedRevision === undefined || activeInfo.current?.revision === expectedRevision &&
      activeSession.current === session)) {
      captureStructuredRecovery(session, info);
    }
  }

  async function history(action) {
    if (!currentDocument?.session.client || currentDocument.info.preview || currentDocument.info.readOnly || writeLock.current) return;
    const { session, info } = currentDocument;
    writeLock.current = true;
    setWriting(true);
    try { updateInfo(session, await session.client.call(action)); }
    catch (error) {
      if (error.name !== 'AbortError') report(info.mode === 'workbook' ? <WorkbookFailure error={error} /> :
        <ReaderFailure error={error} fallback={t('无法完成编辑。', 'The edit could not be completed.')} />, true);
    }
    finally { writeLock.current = false; setWriting(false); }
  }

  useEffect(() => {
    const handler = (event) => {
      if (isCompositionKey(event) || event.altKey || window.document.querySelector('dialog[open]')) return;
      if (!(event.ctrlKey || event.metaKey)) {
        if (pdfShortcuts.current && event.key === '?' && !event.defaultPrevented &&
            (event.target === window.document.body || event.target.closest?.('.pdf-editor')) &&
            !event.target.isContentEditable && !event.target.closest?.('input, textarea, select')) {
          event.preventDefault();
          if (!event.repeat) setDialog({ type: 'shortcuts', groups: pdfShortcuts.current() });
        }
        return;
      }
      const key = event.key.toLowerCase();
      if (key === 'k' && currentDocument) {
        event.preventDefault();
        const target = showingBook ? 'workbook' : structuredMode(currentDocument.info.mode) ?
          currentDocument.session.key : 'document';
        setFindSignals((previous) => ({ ...previous, [target]: (previous[target] ?? 0) + 1 }));
      }
      if (key === 'o' && fileInput.current) {
        event.preventDefault();
        filePickerTrigger.current = null;
        fileInput.current.click();
      }
      if (event.target.closest?.('input, textarea, [contenteditable=true], select')) return;
      if (key === 'z' && currentDocument?.session.client) { event.preventDefault(); void history(event.shiftKey ? 'redo' : 'undo'); }
      if (key === 'y' && currentDocument?.session.client) { event.preventDefault(); void history('redo'); }
    };
    window.addEventListener('keydown', handler);
    return () => window.removeEventListener('keydown', handler);
  }, [currentDocument, showingBook, dialog]);

  async function exportDocument({ currentTarget }) {
    if (!currentDocument?.session.client || writeLock.current) return;
    const { session } = currentDocument;
    let { info } = currentDocument;
    const sessionRef = showingBook ? linkedSession : activeSession;
    const infoRef = showingBook ? linkedInfo : activeInfo;
    const editableWorkbook = info.mode === 'workbook' && !info.preview && !info.readOnly;
    const workbook = showingBook ? linkedWorkbookDownload.current : workbookDownload.current;
    if (editableWorkbook && workbook?.session !== session) return;
    const attempt = editableWorkbook ? new AbortController() : null;
    const signal = attempt ? AbortSignal.any([session.signal, attempt.signal]) : session.signal;
    const isCurrent = () => sessionRef.current === session && !signal.aborted;
    if (!isCurrent()) return;
    workbookCopyAttempt.current = attempt;
    try {
      if (editableWorkbook) currentTarget.focus({ preventScroll: true });
      // Preparation takes the worksheet lock before this action reserves the document lock.
      const preparation = editableWorkbook ? workbook.prepareCopy() : undefined;
      writeLock.current = true;
      setWriting(true);
      if (editableWorkbook) {
        const prepared = await preparation;
        if (!prepared || !isCurrent()) return;
        info = prepared;
      }
      const extension = info.mode === 'workbook' ? '.' + info.format : info.mode === 'lines' ? '.jsonl' : '.json';
      const edited = info.edits || info.mode === 'workbook' && info.dirty;
      const name = info.preview || info.readOnly ? info.name : documentCopyFilename(info.name, (edited ? '.edited' : '') + extension);
      const delivery = await saveCopy(name, info.size, async () => {
        setWriteProgress({});
        const blob = await session.client.call('export', undefined, (progress) => {
          if (isCurrent()) setWriteProgress(progress);
        });
        if (isCurrent()) setWriteProgress({ phase: 'saving-output' });
        return blob;
      }, signal);
      if (!isCurrent()) return;
      if (delivery === 'written' && !info.preview && !info.readOnly && infoRef.current?.revision === info.revision) {
        const saved = await session.client.call('markSaved', { revision: info.revision });
        if (!isCurrent()) return;
        if (saved.revision === info.revision) updateInfo(session, saved, info.revision);
      }
      report(<DownloadCopyNotice name={name} written={delivery === 'written'} />);
    } catch (error) {
      if (isCurrent() && error.name !== 'AbortError') report(info.mode === 'workbook' ? <WorkbookFailure error={error} action="save" /> :
        <ReaderFailure error={error} fallback={t('无法生成下载文件。', 'The download could not be created.')} />, true);
    } finally {
      workbookCopyAttempt.current = null;
      writeLock.current = false;
      setWriteProgress(null);
      setWriting(false);
    }
  }

  function clearRequest({ closeWorkspace = false, returnToPicker = false, directoryHash = '' } = {}) {
    workbookCopyAttempt.current?.abort();
    const annotationDraft = pendingPdfAnnotation.current?.session === activeSession.current ? pendingPdfAnnotation.current : null;
    if (!closeWorkspace && retainedDocuments.length) {
      const closeCurrent = () => {
        cancelOpen();
        activeSession.current?.close();
        pendingPdfAnnotation.current = null;
        const next = retainedDocuments.at(-1);
        keepDocuments(retainedDocuments.slice(0, -1));
        activeSession.current = next.session;
        activateRecovery(next.session, next.info);
        setDocument(next);
        setDialog(null);
        setNotice(null);
      };
      if (annotationDraft || document.info.dirty || editorDrafts.current.has(activeSession.current)) {
        setDialog({ type: 'discard', run: closeCurrent, annotationDraft });
      }
      else closeCurrent();
      return;
    }
    const close = () => {
      clear();
      void refresh.clear().catch(() => {});
      if (closeWorkspace && toolId) {
        leaving.current = true;
        window.location.assign(toolHref(null, locale.id) + directoryHash);
      } else if (directoryHash) window.history.replaceState(window.history.state, '', directoryHash);
      else if (returnToPicker && toolId) focusDocumentPicker();
    };
    if (document?.info.mode === 'diagram' && diagramProjects.current) {
      void diagramProjects.current.finish().then((saved) => {
        if (saved === null) return;
        if (saved) close();
        else setDialog({ type: 'discard', run: close, clearing: true });
      });
      return;
    }
    const closeWorkbook = () => { closeLinkedBook(); setDialog(null); };
    const closeBookOnly = showingBook && !closeWorkspace;
    if (linkedBook && (linkedBook.info.dirty || editorDrafts.current.has(linkedBook.session))) {
      setDialog({ type: 'discard', workbook: linkedBook.info.name, annotationDraft: !closeBookOnly && annotationDraft,
        run: closeBookOnly ? closeWorkbook : close });
    } else if (closeBookOnly) closeWorkbook();
    else if (annotationDraft || hasUnsavedChanges) setDialog({ type: 'discard', run: close, annotationDraft, clearing: true });
    else { close(); report(t('文件已关闭。', 'File closed.')); }
  }

  function workbookView(book, findSignal) {
    const { View, session, info } = book;
    return <View key={session.key} session={session} info={info} active={book === currentDocument} findSignal={findSignal} writing={writing}
      isDocumentWriting={isDocumentWriting} downloadRef={book === document ? workbookDownload : linkedWorkbookDownload}
      allowEncodingCopy={book === document && !info.preview}
      font={font} onInfo={(next) => updateInfo(session, next)} onDraftChange={onEditorDraftChange} report={report}
      onOpenCopy={(blob, name) => accept(new File([blob], name, { type: blob.type }))} />;
  }

  function startDiagram() {
    accept(new File([], t('绘图工作台', 'Diagram Studio')), false, 'diagram-hub');
  }

  const info = currentDocument?.info;
  const count = info?.total == null ? '' : formatNumber(info.workingPageCount ?? info.total);
  const landing = !info && tool;
  const landingType = landing?.action === 'compare' ? pdfBatchIntake : landing && toolFileTypes[landing.input];
  const landingAccept = landing?.action === 'format-json' || landing?.input === 'lines' ?
    [toolFileTypes.json.accept, toolFileTypes.lines.accept].join(',') : landingType?.accept;
  const magnetLanding = landing?.input === 'magnet';
  const pasteLabel = toolPasteLabel(landing, t);
  const [exampleLead, exampleTail] = failedOpen?.example ?
    t('无法打开样例 {name}。', 'Could not open the example {name}.').split('{name}') : [];
  const homeExample = !info && !landing;
  const exampleNotice = failedOpen?.example && <StartupNotice floating={homeExample}
    label={t('文件打开失败', 'Could not open file')}
    message={<>{exampleLead}<bdi>{t(failedOpen.example.zh, failedOpen.example.en)}</bdi>{exampleTail}</>}
    retry={{ label: t('重试', 'Retry'), run: (event) => {
      const { example, entry, trigger } = failedOpen;
      if (trigger?.isConnected && event.currentTarget === event.currentTarget.ownerDocument.activeElement) {
        trigger.focus({ preventScroll: true });
      }
      void openExample(example, entry, trigger);
    } }}
    dismiss={{ label: t('关闭提示', 'Dismiss file message'), run: () => setFailedOpen(null) }} />;
  const failedFileOpen = failedOpen && !failedOpen.example && !failedOpen.invalidPdf;
  const openPicker = ({ currentTarget }) => {
    if (landing?.input === 'merge') { setCombineIntake({ files: [] }); return; }
    if (import.meta.env.PROD && landing?.input === 'pdf' && !navigator.connection?.saveData) {
      // Start warming only once the visitor asks to choose a PDF.
      const signal = AbortSignal.timeout(30_000);
      preloadPdfParser(signal);
      void loadPdfEngine(signal).catch(() => {});
      void loadPdfReader(signal).then(reader => reader.preloadPdfEditor?.(tool.action, signal)).catch(() => {});
    }
    filePickerTrigger.current = info?.mode === 'workbook' && currentTarget === documentPicker.current ? currentTarget : null;
    fileInput.current.click();
  };
  const pdfReplacementMessage = failedOpen?.invalidPdf && document?.info.mode === 'pdf' && t(
    '无法打开 {name}。上一份 PDF 仍保持打开。请选择完整的 PDF 重试。',
    'Could not open {name}. The previous PDF is still open. Choose a complete PDF to try again.',
  ).split('{name}');
  const fileIssue = failedOpen?.kind === 'empty' ? t('文件为空。请选择其他 PDF。', 'This file is empty. Choose another PDF.') :
    failedOpen?.kind === 'html' ? t('这是 HTML 网页。请选择 PDF。', 'This file is an HTML page. Choose a PDF.') :
    failedOpen?.kind ? t('这是 {format} 图片。请选择 PDF。', 'This file is a {format} image. Choose a PDF.', { format: failedOpen.kind }) : null;
  const invalidPdfNotice = failedOpen?.invalidPdf && <StartupNotice label={t('文件打开失败', 'Could not open file')}
    message={pdfReplacementMessage ? <>{pdfReplacementMessage[0]}<bdi>{failedOpen.name}</bdi>{pdfReplacementMessage[1]} {fileIssue}</> :
      <><bdi>{failedOpen.name}</bdi>{' · '}{fileIssue || t('该文件不是完整有效的 PDF。请选择其他 PDF。',
        'The file is not a complete, valid PDF. Choose another PDF.')}</>}
    retry={{ label: t('选择 PDF', 'Choose PDF'), run: openPicker }}
    dismiss={{ label: t('关闭提示', 'Dismiss file message'), run: () => setFailedOpen(null) }}>
    {!failedOpen.kind && <Button onClick={() => setDialog({ type: 'repair-pdf', file: failedOpen.file })}>{t('修复 PDF', 'Repair PDF')}</Button>}
    <DiagnosticDetails label={t('技术详情', 'Technical details')} message={failedOpen.invalidPdf.message} />
  </StartupNotice>;
  function selectLanguage(next) {
    setFailedLanguage(null);
    void changeLanguage(next, (message) => setFailedLanguage({ locale: next, message }));
  }
  const cancelDiscard = dialog?.cancel ?? (() => setDialog(null));
  const drawing = info?.mode === 'diagram';
  const activeTool = drawing ? 'diagram-editor' : toolId;
  usePageMetadata(activeTool, copy, locale);
  const Diagram = drawing ? currentDocument.View : null;
  const structured = structuredMode(info?.mode);
  const workspaceFallback = info && info.mode !== 'pdf' && locale.id !== locale.base && !structured;
  const structuredDocuments = structured ? [...retainedDocuments, document].sort((a, b) => a.session.key - b.session.key) : [];
  const openPaste = ({ currentTarget }) => setDialog({ type: 'paste', trigger: currentTarget });
  const downloadLabel = info?.preview || info?.readOnly ? t('下载原始 {name}', 'Download original {name}', { name: info.format.toUpperCase() }) :
    t('下载副本', 'Download copy') + (currentDocument?.session.initialAction === 'format-json' ?
    ' · ' + t('原始文件', 'Original') : '');
  const retainDownloadFocus = structured || info?.mode === 'workbook' && !info.preview && !info.readOnly;
  useLayoutEffect(() => {
    if (leaving.current || (!drawing && !wasDrawing.current)) return;
    const url = new URL(window.location.href);
    const state = { ...window.history.state };
    url.pathname = new URL(toolHref(routeForLocale(activeTool, locale.id), locale.id), url).pathname;
    if (drawing) {
      if (!wasDrawing.current) previousToolHash.current = url.hash;
      url.hash = '';
      url.searchParams.set('tool', 'diagram');
    }
    else {
      url.hash = previousToolHash.current;
      url.searchParams.delete('tool');
      url.searchParams.delete('project');
      delete state.drawingGallery;
    }
    try { window.history.replaceState(state, '', url); }
    catch (error) {
      if (error.name !== 'SecurityError') throw error;
    }
    wasDrawing.current = drawing;
  }, [drawing, locale.id, activeTool]);
  const discovery = !drawing && !info;
  const [feedbackHost, setFeedbackHost] = useState(null);
  const [compactFeedback, setCompactFeedback] = useState(() => window.matchMedia('(max-width: 760px)').matches);
  useEffect(() => {
    const media = window.matchMedia('(max-width: 760px)');
    const sync = () => setCompactFeedback(media.matches);
    sync();
    media.addEventListener('change', sync);
    return () => media.removeEventListener('change', sync);
  }, []);
  const feedback = (import.meta.env.DEV || window.location.hostname === 'fellowera.com') &&
    <Feedback locale={locale.id} tool={routeForLocale(toolId, locale.id) || 'home'} compactHost={feedbackHost}
      hidden={Boolean(!discovery || reading || writing || drop || dialog || photoIntake || combineIntake || failedOpen)} />;
  return <div className={'shell reader-shell' + (drawing ? ' diagram-active' :
    discovery ? ' public-discovery ' + (toolId ? 'public-tool' : 'public-home') : '')} data-structured={structured || undefined} data-document={Boolean(info && !drawing) || undefined}
    style={{ '--reading-font': font + 'px' }}>
    <WorkspaceHeader discovery={discovery}
      renderSearch={(inputRef, close) => <HomeToolSearch locale={locale} copy={copy} inputRef={inputRef} close={close} />}
      accountDialog={DeferredAccount} onDocuments={() => {
      if (info || reading || failedOpen || toolId) clearRequest({ closeWorkspace: true });
    }}
      onDraw={() => { if (drawing) diagramProjects.current?.show(); else startDiagram(); }}
      onDirectory={info || reading || failedOpen ? (directoryHash) => clearRequest({ closeWorkspace: true, directoryHash }) : undefined}
      onGuide={() => setDialog({ type: 'guide' })}
      onPrivacy={() => setDialog({ type: 'privacy' })}
      locale={locale} toolId={toolId} copy={copy}
      preserveAccountTab={Boolean(info || failedOpen || reading || drawing || combineIntake || photoIntake)}
      onLanguage={info || reading || failedOpen || dialog || combineIntake || photoIntake || magnetLanding || converter ? selectLanguage : undefined} />
    {(!landing || !filelessTool) && <input ref={fileInput} className="sr-only" type="file" multiple={!landing || landingType.multiple} tabIndex={-1}
      aria-hidden={landing ? true : undefined}
      aria-label={landingType ? toolFileLabel(landing, t) : t('选择本地文件', 'Choose a local file')}
      accept={landingAccept ?? '.json,.jsonl,.ndjson,.ldjson,.jsonlines,.pdf,.txt,.xlsx,.xlsm,.csv,.tsv,.png,.jpg,.jpeg,.webp,.avif,.tif,.tiff,.graphml,.graphmlz,.strata-diagram,.strata-template,.strata-library,application/pdf,application/json,application/x-ndjson,' + externalDrawingAccept + ',' + mermaidAccept + (!info ? ',' + homeConverterAccept : '') + (drawing ? ',image/*,.xls,' + markdownOutlineAccept : '')}
      onCancelCapture={() => { filePickerTrigger.current = null; }}
      onChange={({ currentTarget }) => {
        const trigger = filePickerTrigger.current;
        filePickerTrigger.current = null;
        onFiles(currentTarget.files, trigger);
        currentTarget.value = '';
      }} />}
    <main className="workspace">
      {(!info || drawing) && invalidPdfNotice}
      {drawing ? (
        <Diagram key={document.session.key} session={document.session} report={report} intakeRef={diagramIntake} projectControls={diagramProjects}
          onProjectChange={(id) => {
            if (!leaving.current && activeSession.current === document.session && !document.session.signal.aborted) setDrawingProject(id);
          }}
          onDirty={(dirty) => setDocument((current) => current?.session === document.session && current.info.dirty !== dirty ?
            { ...current, info: { ...current.info, dirty } } : current)} />
      ) : info ? <>
        {linkedBook && <div className="linked-workbook-bar">
          <Button ref={sourceButton} icon={showingBook ? ArrowLeft : FileSpreadsheet} disabled={writing} onClick={() => showLinkedBook(!showingBook)}>
            {showingBook ? t('返回 PDF', 'Back to PDF') : t('返回工作簿', 'Return to workbook')}</Button>
          <span dir="auto" title={showingBook ? document.info.name : linkedBook.info.name}>
            {showingBook ? document.info.name : linkedBook.info.name}</span>
        </div>}
        <div className="document-heading" ref={documentHeading}>
          <div className="document-ident">
            <FormatIcon mode={info.mode} large />
            <div className="document-name"><h1 dir="auto" title={info.name}><bdi>{info.name.replace(/\.[^.]+$/, '') || info.name}</bdi></h1>
              <div className="file-meta" ref={info.mode === 'pdf' ? setPdfStatus : undefined}>
                <span className="file-format">{info.format?.toUpperCase() ?? formatName(info.mode)}</span><i />
                <span>{info.mode === 'pdf' ? t('{count} 页', (info.workingPageCount ?? info.total) === 1 ? '{count} page' : '{count} pages', { count }) : info.mode === 'workbook' ?
                  (info.total === 1 ? t('{count} 张工作表', '{count} worksheet', { count }) : t('{count} 张工作表', '{count} worksheets', { count })) :
                  info.mode === 'lines' ? t('{count} 条记录', info.total === 1 ? '{count} record' : '{count} records', { count }) :
                    t('{count} 个主要分支', info.total === 1 ? '{count} branch' : '{count} branches', { count })}</span><i />
                <span dir="ltr">{sizeLabel(info.size, locale.tag)}</span>
                {currentDocument.sample && <span className="sample-tag">{t('样例', 'Example')}</span>}
                {info.dirty && <span className="edited-tag">{t('有未保存的改动', 'Unsaved changes')}</span>}
              </div>
            </div>
          </div>
          <div className="document-actions">
            <IconButton ref={documentPicker} icon={ArrowUpFromLine} className="open-document" label={t('打开文件', 'Open file')} onClick={openPicker} />
            {!showingBook && currentDocument.sample && <Examples current={currentDocument.sample} open={openExample} />}
            <div className="button-cluster font-control" role="group" aria-label={t('阅读字号', 'Reading font size')}>
              <IconButton icon={Minus} label={t('缩小字号', 'Decrease reading font size')} disabled={font <= minFont} onClick={() => setFont((size) => size - 1)} />
              <output title={t('阅读字号', 'Reading font size')}>{font}<span> px</span></output>
              <IconButton icon={Plus} label={t('放大字号', 'Increase reading font size')} disabled={font >= maxFont} onClick={() => setFont((size) => size + 1)} />
            </div>
            {info.mode !== 'pdf' && !info.preview && !info.readOnly && <div className="button-cluster">
              <IconButton icon={Undo2} label={t('撤销改动', 'Undo edit')} disabled={!info.canUndo || writing} onClick={() => history('undo')} />
              <IconButton icon={Redo2} label={t('重做改动', 'Redo edit')} disabled={!info.canRedo || writing} onClick={() => history('redo')} />
            </div>}
            {info.mode !== 'pdf' && <Button icon={ArrowDownToLine} className="download-copy" aria-label={downloadLabel} title={downloadLabel}
              onClick={exportDocument} disabled={!retainDownloadFocus && writing} aria-disabled={retainDownloadFocus && writing || undefined}>
              <span className="file-action-label">{downloadLabel}</span></Button>}
            <IconButton className="clear-button" icon={X} label={showingBook ? t('关闭工作簿', 'Close workbook') : t('关闭文件', 'Close file')}
              onClick={({ currentTarget }) => clearRequest({ returnToPicker: currentTarget === currentTarget.ownerDocument.activeElement })} />
          </div>
        </div>
        {invalidPdfNotice}
        {structuredDocuments.length > 1 && <nav className="structured-documents" aria-label={t('已打开的文件', 'Open documents')}>
          {structuredDocuments.map((item) => <Button key={item.session.key} icon={FileText}
            aria-current={item === document ? 'true' : undefined} disabled={writing || Boolean(reading)}
            onClick={() => activateDocument(item)} title={item.info.name}><bdi>{item.info.name}</bdi>
            {item.info.dirty && <span className="edited-document-dot" aria-label={t('有未保存的改动', 'Unsaved changes')} />}</Button>)}
        </nav>}
        {structured && info.duplicateKeys && dismissedDuplicateNotice !== document.session.key &&
          <div className="duplicate-key-notice" role="status"><DuplicateKeysNotice duplicates={info.duplicateKeys}
            onDismiss={() => setDismissedDuplicateNotice(document.session.key)} /></div>}
        {!structured && <div className="reader-document-view" dir={info.mode === 'pdf' ? locale.dir : 'ltr'} hidden={showingBook}>
          {document.info.mode === 'pdf' ?
            <document.View key={document.session.key} session={document.session} active={!showingBook} info={document.info} findSignal={findSignals.document} shortcutsRef={pdfShortcuts} pdfStatus={pdfStatus}
              fileOpenNotice={Boolean(reading || failedOpen)} startupNoticeRoot={startupNoticeRoot}
              recoveredView={document.session.recoveredView} onRecoveryView={document.session.onRecoveryView}
              onRecoveryCopy={document.session.onRecoveryCopy} onRecoveryPending={document.session.onRecoveryPending}
              report={report} tableWorkbookCodec={tableWorkbookCodec}
              onPhotos={(restore) => openPhotos([], restore)}
              onCombine={(file, restore) => setCombineIntake({ files: [file], restore })}
              exactActionTerms={pdfTerms}
              tableWorkspace={{ visible: showingBook, hasWorkbook: Boolean(linkedBook),
                open: (blob, name, signal) => openLinkedBook(document.session, blob, name, signal), resume: () => showLinkedBook(true) }}
              onDirty={(dirty, workingPageCount, { annotationDraft = false, annotationDetached = false } = {}) => {
                if (activeSession.current !== document.session) return;
                pendingPdfAnnotation.current = annotationDraft ? { session: document.session, detached: annotationDetached } : null;
                updateInfo(document.session, { ...document.info, dirty, workingPageCount });
              }}
              onReadCopy={(blob, dirty, page, readerView) => openFile(blob instanceof File ? blob : new File([blob], document.info.name, { type: 'application/pdf' }), document.sample, 'pdf',
                { copy: { dirty, page, readerView, password: document.session.password, repairOriginal: document.session.repairOriginal },
                  recoverySource: document.session.refresh?.snapshot })} /> : document.info.mode === 'workbook' ?
            workbookView(document, findSignals.document) : null}
        </div>}
        {structuredDocuments.map(({ session, info: details, View: StructuredReader }) => {
          const active = session === document.session;
          return <div key={session.key} className="reader-document-view" hidden={!active}>
            <StructuredReader session={session} info={details} active={active} findSignal={findSignals[session.key] ?? 0}
              recoveredView={session.recoveredView} onRecoveryView={session.onRecoveryView} onDraftChange={onEditorDraftChange}
              writing={writing} font={font} onPasteNew={openPaste} onPasteText={pasteText} onPasteFiles={pasteFiles}
              onCopyDrawing={(snapshot) => copyTreeDrawing(session, snapshot)}
              onInfo={(next) => updateInfo(session, next)} report={report} />
          </div>;
        })}
        {linkedBook && <div className="reader-document-view" dir={locale.dir === 'rtl' ? 'ltr' : undefined}
          hidden={!showingBook}>{workbookView(linkedBook, findSignals.workbook)}</div>}
      </> : <div className="discovery-scroll" ref={compactFeedback ? setFeedbackHost : null}>{landing ?
        <ToolLanding id={toolId} locale={locale} copy={copy} actions={magnetLanding ? <MagnetParser /> :
          converter ? <ConverterEntry key={landing.input} input={landing.input} /> : undefined}
          controls={landingType && { picker: documentPicker, openPicker, openPaste, openExample,
            formatter: landing.action === 'format-json' && <FormatterPaste inline onText={pasteText} onFiles={pasteFiles} /> }} /> : <>
          <HomeEntry locale={locale} copy={copy} picker={documentPicker} open={openPicker} paste={openPaste} languageSuggestion={languageSuggestion}
            combinePdfs={() => setCombineIntake({ files: [] })}
            photos={() => openPhotos()} compress={() => setDialog({ type: 'batch-compression' })}
            numberPdfs={() => setDialog({ type: 'batch-numbering' })} collectForms={() => setDialog({ type: 'form-responses' })}
            batchFill={() => setDialog({ type: 'batch-fill' })} samples={openExample} exampleNotice={exampleNotice} />
        </>}
      </div>}
      <footer className="statusbar">
        <span className={drawing || workspaceFallback ? undefined : 'session-status'}>{info && (workspaceFallback ? copy.site.fallbackNotice :
          drawing ? t('绘图内容在本机处理', 'Drawing stays on this device') : t('文件在本机处理', 'Files are processed on your device'))}</span>
        <button type="button" onClick={() => setDialog({ type: 'shortcuts', groups: pdfShortcuts.current?.() })}><Keyboard size={15} />{t('快捷键', 'Shortcuts')}</button>
        {feedback}
      </footer>
    </main>
    {failedLanguage && <div className="language-load-error">
      <StartupNotice floating label={copy.site.language} message={failedLanguage.message}
        retry={{ label: copy.site.retry, run: () => selectLanguage(failedLanguage.locale) }}
        dismiss={{ label: t('关闭', 'Close'), run: () => setFailedLanguage(null) }} />
    </div>}
    <div className="reader-startup-notices" ref={startupNoticeRoot}>
      {!homeExample && exampleNotice}
      {failedFileOpen && <StartupNotice label={failedOpen.drawing ? t('绘图工作台', 'Diagram Studio') : t('文件打开失败', 'Could not open file')}
        message={failedOpen.drawing ? t('绘图工作台未能加载。', 'Diagram Studio could not load.') :
          t('读取工具加载失败。可以重试打开「{name}」。', 'The reader could not load. You can try opening “{name}” again.', { name: failedOpen.name })}
        retry={{ label: failedOpen.drawing ? t('重试', 'Retry') : t('重试打开文件', 'Retry opening file'), run: failedOpen.retry }}
        dismiss={{ label: t('关闭提示', 'Dismiss file message'), run: () => setFailedOpen(null) }}>
        {failedOpen.drawing && <a className="button" href={drawingHref(locale.id, failedOpen.projectId)} target="_blank" rel="noopener">
          {t('在新标签页中打开', 'Open in a new tab')}</a>}
      </StartupNotice>}
      <SiteRecoveryNotice floating={false} />
    </div>
    {writeProgress && !reading && <div className="open-progress">
      <Loader value={writeProgress.scanned ?? writeProgress.read} max={writeProgress.total} phase={writeProgress.phase}>
        {t('正在生成下载文件…', 'Creating download…')}
      </Loader>
    </div>}
    {reading && <div key={reading.startedAt} className={'open-progress' + (reading.openingPdf || reading.openingStructured ? ' delayed-wait' : '')}>
      <Loader value={reading.openingStructured && reading.read === reading.total ? undefined : reading.read ?? reading.scanned}
        max={reading.total} phase={reading.phase ?? reading.stage}
        startedAt={reading.openingExcel || reading.openingPdf || reading.openingStructured ? reading.startedAt : undefined}
        progressLabel={reading.openingExcel ? undefined : t('文件读取进度', 'File reading progress')}>
        {reading.openingExcel ? (reading.phase === 'worksheet-open' ? t('正在打开工作表…', 'Opening worksheet…') :
          t('正在打开工作簿…', 'Opening workbook…')) : reading.phase === 'records' ? t('正在准备记录', 'Preparing records') :
          reading.phase === 'pdf-read' ? t('正在读取 PDF…', 'Reading the PDF…') : t('正在打开文件', 'Opening document')}
      </Loader>
      <span className="clip-text" title={reading.name}>{reading.name}</span>
      <IconButton icon={X} label={t('取消打开', 'Cancel opening file')} onClick={({ currentTarget }) => {
        const trigger = reading.openTrigger;
        const restoreFocus = trigger?.isConnected && currentTarget === currentTarget.ownerDocument.activeElement;
        cancelOpen();
        if (restoreFocus) trigger.focus({ preventScroll: true });
        else if (reading.openingExcel && landing) focusDocumentPicker();
      }} />
    </div>}
    {drop && !dialog && <div className="drop-overlay"><div><ArrowUpFromLine size={30} /><strong>{t('松开就能打开', 'Drop to open')}</strong><span>{drawing ?
      'diagrams.net · Mermaid · GraphML · DOT · D2 · DBML · SQL · Excel · FellowEra' : landing && tool.input === 'photos' ? 'JPG · PNG · WebP · AVIF · TIFF' :
        landing && tool.group === 'latex' ? <bdi dir="ltr">{landingAccept.replaceAll(',', ' · ')}</bdi> :
        landing && tool.input === 'batch-numbering' ? 'PDF' :
        landing && tool.input === 'form-responses' ? 'PDF · XFDF · JSON' :
        !landing && !info ? <bdi dir="ltr">PDF · Word · PowerPoint · Excel · CSV · JSON · YAML · LaTeX · ZIP · BibTeX · JPG · PNG</bdi> :
        'PDF · Excel · CSV · JSON · JSONL'}</span></div></div>}
    {dialog?.type === 'paste' && <PasteDialog onClose={() => setDialog(null)}
      onSubmit={(text, view) => { setDialog(null); void pasteText(text, view, dialog.trigger); }}
      onFiles={(files, view) => { setDialog(null); void pasteFiles(files, view); }} />}
    {photoIntake && <PhotoPdfEntry initialFiles={photoIntake.files} active={!dialog && !reading && !failedFileOpen} close={() => {
      setPhotoIntake(null);
      photoIntake.restore?.();
    }}
      open={(file) => openFile(file, false, 'pdf', null, () => setPhotoIntake(null))} />}
    {combineIntake && <PdfCombineEntry initialFiles={combineIntake.files} workbookCodec={tableWorkbookCodec} active={!dialog && !reading && !failedFileOpen}
      close={() => { setCombineIntake(null); combineIntake.restore?.(); }}
      open={(file) => accept(file, false, 'pdf', null, () => setCombineIntake(null))} />}
    {dialog?.type === 'batch-compression' && <BatchCompressionEntry initialFiles={dialog.files} close={() => setDialog(null)} />}
    {dialog?.type === 'image-converter' && <ImageConverterEntry key={dialog.key} initialFile={dialog.file}
      title={copy.tools['image-converter'][0]} close={() => setDialog(null)} />}
    {dialog?.type === 'batch-numbering' && <BatchNumberingEntry key={dialog.key} initialFiles={dialog.files} close={() => {
      setDialog(null);
      if (dialog.files) focusDocumentPicker();
    }} report={report} />}
    {dialog?.type === 'batch-fill' && <BatchFillEntry workbookCodec={tableWorkbookCodec} close={() => setDialog(null)} report={report} />}
    {dialog?.type === 'form-responses' && <FormResponsesEntry key={dialog.key} initialFiles={dialog.files} workbookCodec={tableWorkbookCodec} close={() => {
      setDialog(null);
      if (dialog.files) focusDocumentPicker();
    }} report={report} />}
    {dialog?.type === 'discard' && <Dialog title={t('丢弃未保存的改动？', 'Discard unsaved changes?')} dismiss={cancelDiscard}
      description={[
        dialog.workbook && t('如需保留改动，请先下载工作簿「{name}」。',
          'Download {name} first if you want to keep its edits.', { name: dialog.workbook }),
        dialog.annotationDraft && (dialog.annotationDraft.detached ?
          t('当前 PDF 版本中已找不到原标注。', 'The original annotation is unavailable in this PDF version.') :
          t('离开前，可使用「{action}」应用尚未保存的标注更改。',
            'Use {action} to apply the pending annotation changes before leaving.', { action: t('更新文字', 'Update annotation') })),
        !dialog.workbook && !dialog.annotationDraft && t('需要保留的话，可以先下载副本。', 'Download a copy first if you want to keep your edits.'),
      ].filter(Boolean).join(' ')}>
      <div className="dialog-actions"><Button onClick={cancelDiscard}>{t('继续编辑', 'Keep editing')}</Button><Button variant="danger" onClick={dialog.run}>{t('丢弃改动', 'Discard changes')}</Button></div>
    </Dialog>}
    {dialog?.type === 'repair-pdf' && <PdfCopyEntry file={dialog.file} close={() => setDialog(null)} />}
    {dialog?.type === 'password' && <PasswordDialog dialog={dialog} onCancel={() => { cancelOpen(); setDialog(null); }} />}
    {dialog?.type === 'workbook-preview' && <DelimitedPreviewDialog request={dialog} close={() => setDialog(null)} />}
    {dialog?.type === 'recover' && <RecoveryDialog key={reading?.name ?? dialog.file.name} file={dialog.file} reason={dialog.reason}
      issue={dialog.issue} details={dialog.details} hint={dialog.hint} encoding={dialog.encoding} largeRepair={dialog.largeRepair}
      resume={dialog.resume} onClose={() => {
        setDialog(null);
        if (dialog.largeRepair) focusDocumentPicker();
      }} onOpen={(file, hint, resume, options) => {
        const returnToRecovery = { ...dialog, resume };
        setDialog(null);
        void openFile(file, false, hint, { ...options, initialAction: hint === 'json' || dialog.initialAction === 'format-json' ? dialog.initialAction : undefined,
          returnToRecovery, initialView: dialog.initialView, keepDocument: dialog.keepDocument });
      }} />}
    {dialog?.type === 'guide' && <WorkspaceGuide close={() => setDialog(null)} />}
    {dialog?.type === 'privacy' && <Dialog title={t('文件在本机处理', 'Files are processed on your device')} dismiss={() => setDialog(null)}>
      <p>{t('此浏览器可以在本机保留当前的 PDF、JSON 或 JSONL 及已确认的修改，以便刷新同一个标签页时恢复。',
        'This browser can store the current PDF, JSON or JSONL and confirmed changes on this device to restore them when you refresh the same tab.')}</p>
      <p>{t('关闭文件即可移除恢复副本。最后一次更新后一天内可以恢复。',
        'Close the file to remove its recovery copy. Recovery is available for one day after the last update.')}</p>
      <p>{t('绘图工作台的项目和素材会保存在此浏览器的本地存储中。',
        'Diagram Studio saves its projects and assets in this browser’s local storage.')}</p>
      <p>{t('你下载的副本会留在保存位置。', 'Downloaded copies stay where you save them.')}</p>
      <TemporaryCopies locale={locale.id} refresh={refresh} />
      <div className="dialog-actions"><Button onClick={() => setDialog(null)}>{t('知道了', 'Done')}</Button></div>
    </Dialog>}
    {dialog?.type === 'shortcuts' && <ShortcutDialog pdf={info?.mode === 'pdf'} groups={dialog.groups} pasteLabel={pasteLabel}
      close={() => setDialog(null)} />}
    <Toast notice={refreshNotice ? { text: <DocumentRefreshNotice status={refreshNotice} />, error: true } : notice}
      onClose={() => { if (refreshNotice) setRefreshNotice(null); else setNotice(null); }} />
  </div>;
}

function fitHomeExamples({ currentTarget }) {
  if (!currentTarget.open) return;
  const scroller = currentTarget.closest('.discovery-scroll');
  if (!scroller) return;
  const bounds = scroller.getBoundingClientRect();
  const trigger = currentTarget.querySelector('summary').getBoundingClientRect();
  const list = currentTarget.querySelector('.example-menu');
  const above = trigger.top - bounds.top - 12;
  const below = bounds.bottom - trigger.bottom - 12;
  const upwards = below < list.scrollHeight + 2 && above > below;
  list.classList.toggle('above-trigger', upwards);
  list.style.maxHeight = Math.max(0, upwards ? above : below) + 'px';
}

function Examples({ current, open }) {
  const { t } = useLanguage();
  const label = t('试用样例', 'Try an example');
  return <details className="sample-options" onToggle={current ? undefined : fitHomeExamples} onBlur={(event) => {
    if (event.relatedTarget && !event.currentTarget.contains(event.relatedTarget)) event.currentTarget.open = false;
  }} onKeyDown={(event) => {
    if (event.key !== 'Escape' || !event.currentTarget.open) return;
    event.preventDefault();
    event.currentTarget.open = false;
    event.currentTarget.querySelector('summary').focus();
  }}>
    <summary className="button" aria-label={label} title={label}>
      <FileStack size={16} className="sample-icon" aria-hidden="true" />
      <span className="file-action-label">{label}</span><ChevronDown size={15} className="sample-chevron" aria-hidden="true" />
    </summary>
    <div className="example-menu">{samples.map((example) => <button key={example.id} type="button" aria-current={example.id === current ? 'true' : undefined}
      onClick={({ currentTarget }) => {
        const menu = currentTarget.closest('details');
        const summary = menu.querySelector('summary');
        if (currentTarget === currentTarget.ownerDocument.activeElement) summary.focus({ preventScroll: true });
        menu.open = false;
        open(example, undefined, summary);
      }}>
      <FormatIcon mode={example.mode} /><span>{t(example.zh, example.en)}</span><small>{example.fileFormat ?? formatName(example.mode)}</small>
    </button>)}</div>
  </details>;
}

function ShortcutDialog({ pdf, groups, pasteLabel, close }) {
  const { t } = useLanguage();
  const common = [
    [t('打开文件', 'Open file'), 'Ctrl / ⌘ + O'], [t('查找内容', 'Find in document'), 'Ctrl / ⌘ + K'],
    ...(pdf ? [[t('查找 PDF 正文', 'Find text in PDF'), 'Ctrl / ⌘ + F'],
      [t('查找 PDF 工具', 'Find PDF tools'), 'Ctrl / ⌘ + /'],
      [t('下一处匹配', 'Next match'), 'F3 · Ctrl / ⌘ + G'],
      [t('上一处匹配', 'Previous match'), '⇧ F3 · Ctrl / ⌘ + ⇧ G']] : []),
    ...(pasteLabel ? [[pasteLabel, 'Ctrl / ⌘ + V']] : []),
    [t('撤销改动', 'Undo edit'), 'Ctrl / ⌘ + Z'], [t('重做改动', 'Redo edit'), 'Ctrl / ⌘ + Shift + Z'],
    [t('关闭弹窗', 'Close dialog'), 'Esc'],
    ...(groups ? [[t('快捷键', 'Shortcuts'), '?']] : []),
  ];
  const list = (items) => <dl className="shortcuts">{items.map(([label, key]) =>
    <div key={key}><dt>{label}</dt><dd><kbd dir="ltr">{key}</kbd></dd></div>)}</dl>;
  return <Dialog title={t('快捷键', 'Keyboard shortcuts')} dismiss={close} wide={Boolean(groups)}>
    {groups ? <div className="pdf-shortcut-groups">
      {[[t('PDF 编辑器', 'PDF editor'), common], ...groups].map(([heading, items]) => items.length > 0 &&
        <section key={heading}><h3>{heading}</h3>{list(items)}</section>)}
    </div> : list(common)}
    <div className="dialog-actions"><Button onClick={close}>{t('关闭', 'Done')}</Button></div>
  </Dialog>;
}

function HomeEntry({ locale, copy, picker, open, paste, combinePdfs, photos, compress, numberPdfs, collectForms, batchFill, samples, exampleNotice, languageSuggestion }) {
  return <>
    <HomeHero copy={copy} languageSuggestion={languageSuggestion} search={<HomeToolSearch copy={copy} locale={locale} />}
      actions={<HomeActions picker={picker} open={open} paste={paste} examples={<><Examples open={samples} />{exampleNotice}</>} />} />
    <ToolDirectory locale={locale} copy={copy} pdfActions={<HomePdfActions combinePdfs={combinePdfs} photos={photos}
      compress={compress} numberPdfs={numberPdfs} collectForms={collectForms} batchFill={batchFill} />} />
  </>;
}

function DetectedJsonLinesNotice() {
  const { t } = useLanguage();
  return t('识别到多条 JSONL 记录', 'Detected multiple JSONL records');
}

function PasteDialog({ onClose, onSubmit, onFiles }) {
  const { t } = useLanguage();
  const [text, setText] = useState('');
  const [view, setView] = useState('list');
  const [editor, focusEditor] = useFocusRequest();
  useEffect(() => { focusEditor(); }, [focusEditor]);
  return <Dialog wide title={t('粘贴新内容', 'Paste new content')} dismiss={onClose} onPaste={(event) => {
      const files = Array.from(event.clipboardData.files);
      if (files.length) { event.preventDefault(); onFiles(files, view); }
    }}>
    <form onSubmit={(event) => { event.preventDefault(); if (text.trim()) onSubmit(text, view); }}>
      <textarea className="code-editor paste-editor" ref={editor} aria-label={t('粘贴的内容', 'Pasted content')} placeholder={'{"name": "Mint"}'} spellCheck={false}
        value={text} onChange={(event) => setText(event.target.value)} />
      <ReaderViewChoices view={view} onChange={setView} />
      <div className="dialog-actions"><Button onClick={onClose}>{t('取消', 'Cancel')}</Button>
        <button type="submit" className="button primary" disabled={!text.trim()}>{t('打开这段内容', 'Open pasted content')}</button></div>
    </form>
  </Dialog>;
}

function PasswordDialog({ dialog, onCancel }) {
  const { t } = useLanguage();
  const [password, setPassword] = useState('');
  const label = t('PDF 密码', 'PDF password');
  return <Dialog title={t('打开加密 PDF', 'Unlock PDF')} description={dialog.file} dismiss={onCancel}>
    <form onSubmit={(event) => { event.preventDefault(); dialog.submit(password); setPassword(''); }}>
      {dialog.retry && <p role="alert" className="error-text">{t('密码不正确，请重试。', 'Incorrect password. Try again.')}</p>}
      <label className="field">{label}<input type="password" aria-label={label} autoFocus autoComplete="off" autoCapitalize="off" spellCheck={false} value={password}
        onChange={(event) => setPassword(event.target.value)} /></label>
      <div className="dialog-actions"><Button onClick={onCancel}>{t('取消', 'Cancel')}</Button><button className="button primary" type="submit">{t('解锁', 'Unlock')}</button></div>
    </form>
  </Dialog>;
}
