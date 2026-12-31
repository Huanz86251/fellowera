import { PdfCopyEntry } from './PdfCopyEntry.jsx';
import { FailureMessage } from '../shared/FailureMessage.jsx';
import { RecognitionLoader } from './RecognitionLoader.jsx';
import { useCallback, useEffect, useEffectEvent, useId, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { fetchEditorRuntime, preloadEditorRuntime } from './editor-runtime.js';
import { DownloadDetails } from '../shared/DownloadProgress.jsx';
import { ArrowDownToLine, ArrowLeft, ArrowRight, ArrowRightLeft, ArrowUpRight, BadgeCheck, BookOpen, ChevronDown, ChevronLeft, ChevronRight, Copy, Crop, FileCheck2, FileImage, FileKey2, FileSpreadsheet, FileText, GitCompareArrows, Layers, LayoutGrid, Link2, ListOrdered, ListTree, LockKeyhole, Maximize2, Minimize2, PanelLeft, PanelRight, Paperclip, Pencil, Printer, ScanLine, ScanSearch, Scissors, Search, Share2, ShieldCheck, SquarePen, TriangleAlert, X, ZoomIn, ZoomOut } from 'lucide-react';
import { Button, Dialog, DownloadCopyNotice, Empty, IconButton, Loader, Segmented, SideHeader, StartupNotice, Workbench, number, useFeatureView, useFocusRequest } from '../shared/ui.jsx';
import { createFeatureLoader } from '../shared/feature-module.js';
import { downloadBlob, saveCopy } from '../shared/io.js';
import { useScopedCopy } from '../shared/use-scoped-copy.js';
import { isCompositionKey } from '../shared/keyboard.js';
import { toolHref } from '../app/web-locales.js';
import { useLanguage } from '../shared/locale.jsx';
import { evidencePageInCurrentRevision, isEvidenceArchiveName } from '../evidence/evidence-archive.js';
import { loadPdfEvidence, openAssistantPdfSource } from './evidence-source-client.js';
import { loadEvidencePageLayout, loadEvidenceRevision } from './evidence-delivery-client.js';
import { BookmarkList } from './BookmarkList.jsx';
import { bookmarkTree } from './bookmarks.js';
import { ArchivedEvidenceDialog } from './ArchivedEvidenceDialog.jsx';
import { PdfPageCanvas, pageLinkTitle, preventPdfCopy } from './PdfPageCanvas.jsx';
import { PdfArrangedPages } from './PdfArrangedPages.jsx';
import { captureEditorEntryPaint } from './entry-paint.js';
import { layoutPages, layoutRow, pageArrangement } from './pdf-page-arrangement.js';
import { HiddenMatchLayer, useMatchLayer } from './find-layers.jsx';
import { PdfLayerRail } from './PdfLayerRail.jsx';
import { usePdfRequest, usePdfValue } from './usePdfValue.js';
import { DeliveryDialog } from './DeliveryDialog.jsx';
import { ConfirmPdfDownload, PdfFileNotices, usePdfFileIndicators } from './PdfFileNotices.jsx';
import { pdfCopyName } from './pdf-file-name.js';
import { PdfWordDialog } from './PdfWordDialog.jsx';
import { BatchNumberingEntry } from './BatchNumberingEntry.jsx';
import { BatchFillEntry } from './BatchFillEntry.jsx';
import { FormResponsesEntry } from './FormResponsesEntry.jsx';
import { OcrLanguage } from './OcrLanguage.jsx';
import { defaultOcrLanguage } from './ocr-languages.js';
import { PageImageExportEntry } from './PageImageExportEntry.jsx';
import { EmbeddedImageEntry } from './EmbeddedImageEntry.jsx';
import { embeddedImagePdfLimit } from './engine-limits.js';
import { PageSizeEntry } from './PageSizeEntry.jsx';
import { PageCropEntry } from './PageCropEntry.jsx';
import { BookletEntry } from './BookletEntry.jsx';
import { PdfAttachmentsEntry } from './PdfAttachmentsEntry.jsx';
import { PdfContentsEntry } from './PdfContentsEntry.jsx';
import { PreflightDialog } from './PreflightDialog.jsx';
import { DocumentPropertiesDialog } from './DocumentPropertiesDialog.jsx';
import { RevisionDialog } from './RevisionDialog.jsx';
import { SignatureVerificationDialog } from './SignatureVerificationDialog.jsx';
import { StraightenPdfDialog } from './StraightenPdfDialog.jsx';
import { SpreadSplitEntry } from './SpreadSplitEntry.jsx';
import { FindOptions } from './FindOptions.jsx';
import { textMatches } from './layout.js';
import { matchDirection, nextMatchKeys, previousMatchKeys } from './find-shortcuts.js';
import { PdfToolButton, PdfToolFinder, usePdfToolFinder } from './PdfToolFinder.jsx';
import { PdfPageJump } from './PdfPageJump.jsx';
import { indexPageLabels } from './page-label-navigation.js';
import { readPdfPagePosition, readPdfTextPosition, restorePdfTextPosition } from './page-position.js';
import { emptyPdfViewHistory, recordPdfView, stepPdfView } from './view-history.js';
import { openingCanvasTarget, openingLayouts, openingMagnification, openingTargetFromDestination } from './opening-view.js';
import { bookmarkTransferTitle, editorToolPermissions, headingBookmarksTitle, pdfContentsTitle,
  embeddedImageRestrictions, encryptedPdfToolRequirements, encryptedPdfToolRestriction, pdfToolActions, pdfToolRestriction, readerEditorTools,
  removePasswordTitle, signedEditMessage, signedEditRestriction } from './tool-catalog.js';
import './pdf.css';

const loadEditor = createFeatureLoader('Editor', ['default', 'openPdfEditor', 'signedEditPolicy', 'ReplacementDialog', 'prepareReplacementPreview'],
  () => import('./edit/Editor.jsx'));
export function preloadPdfEditor(action, signal) {
  if (!readerEditorTools.includes(action) && !['edit', 'forms', 'bookmarks', 'certificate-sign'].includes(action)) return;
  preloadEditorRuntime(signal);
  void loadEditor(signal).catch(() => {});
}
const loadPdfThumbnails = createFeatureLoader('PdfThumbnailRail', ['PdfThumbnailRail'], () => import('./PdfThumbnailRail.jsx'));
const loadEvidenceArchive = createFeatureLoader('PdfEvidenceArchive', ['openEvidenceArchive'], () => import('./evidence-archive-client.js'));
const signatureModes = new Set(['signatures', 'signed-comparison', 'signed-location']);
const pdfZoomFactors = [75, 100, 125, 150, 200, 250];
const readingLayouts = [
  ['SinglePage', '单页', 'Single page'], ['OneColumn', '连续滚动', 'Continuous'],
  ['TwoPageLeft', '双页', 'Two pages'], ['TwoPageRight', '双页带封面', 'Two pages + cover'],
  ['TwoColumnLeft', '双列连续', 'Two columns'], ['TwoColumnRight', '双列带封面', 'Two columns + cover'],
];
const openingNavigation = { UseThumbs: 'thumbnails', UseOC: 'layers', UseAttachments: 'attachments' };
const layoutPreference = 'fellowera.pdf.reader.layout';
const pageEntryTasks = new Set(['delete-pages', 'copy-pages', 'rotate-pages', 'insert-pages', 'add-blank-page', 'organize-pages', 'blank-pages', 'duplicate-pages', 'replace-pages', 'page-labels', 'running-labels', 'extract-pages', 'split-pages']);

function initialReaderLayout(authored) {
  if (openingLayouts.includes(authored)) return authored;
  try {
    const saved = localStorage.getItem(layoutPreference);
    if (openingLayouts.includes(saved)) return saved;
  } catch { /* A blocked preference does not prevent opening the document. */ }
  return 'OneColumn';
}

const narrowReading = () => window.matchMedia('(max-width: 900px)').matches;
const floatingPageDetails = () => window.matchMedia('(min-width: 1281px)').matches;

function recoveryZoom(zoom) {
  if (typeof zoom !== 'string') return undefined;
  if (zoom === 'fit' || zoom === 'page' || zoom === 'height') return zoom;
  const percent = Number(zoom);
  if (Number.isFinite(percent) && percent > 0) return String(percent);
}

export default function PdfReader({ session, info, active: readerActive = true, findSignal, shortcutsRef, pdfStatus, report, onDirty, onReadCopy, tableWorkbookCodec,
  tableWorkspace, exactActionTerms, onPhotos, onCombine, recoveredView, onRecoveryView, onRecoveryPending, onRecoveryCopy, fileOpenNotice, startupNoticeRoot }) {
  const { t, locale, formatNumber, direction } = useLanguage();
  const pdf = session.pdf;
  const indicators = usePdfFileIndicators(session, info.encrypted);
  const restrictionId = useId();
  const [requestedFile, setRequestedFile] = useState(null);
  const [readerDownload, focusReaderDownload] = useFocusRequest();
  const readingPage = Number.isSafeInteger(recoveredView?.page) ? recoveredView.page : info.readingPage;
  const [opening] = useState(() => readingPage == null ? openingTargetFromDestination(info.openingView?.target) : null);
  const [current, setPage] = useState(() => Math.min(info.total, Math.max(1, readingPage ?? opening?.page ?? 1)));
  const [view, setView] = useState('pages');
  const [flatFillDismissed, setFlatFillDismissed] = useState(false);
  const [flatFillAction, focusFlatFill] = useFocusRequest();
  const [editing, setEditing] = useState(null);
  const recoveredAnnotations = useRef(recoveredView?.annotationDrafts);
  const [redactionDraft, setRedactionDraft] = useState(null);
  const [editorStart, setEditorStart] = useState(null);
  const editorWait = editorStart?.transfer ?? editorStart?.progress;
  const panel = Object.hasOwn(openingNavigation, info.openingView?.mode) ? openingNavigation[info.openingView.mode] : null;
  const [navigationTab, setNavigation] = useState(() => panel || 'outline');
  const [browse, setBrowse] = useState(() => info.openingView?.mode !== 'UseNone');
  const [layerVersion, setLayerVersion] = useState(0);
  const [mobile, setMobile] = useState('main');
  const [details, setDetails] = useState(false);
  const detailsId = useId();
  const [detailsTrigger, focusDetailsTrigger] = useFocusRequest();
  const [closeDetailsButton, focusCloseDetails] = useFocusRequest();
  const [readingSpace, setReadingSpace] = useState(() => ({
    expanded: !session.initialAction && window.matchMedia('(max-width: 560px) and (max-height: 600px)').matches,
    revision: 0,
  }));
  const { expanded } = readingSpace;
  const [zoom, setZoom] = useState(() => recoveryZoom(recoveredView?.zoom) ?? (openingMagnification(opening) || 'fit'));
  const [destination, setDestination] = useState(() => openingCanvasTarget(opening));
  const [layout, setLayout] = useState(() => initialReaderLayout(openingLayouts.includes(recoveredView?.layout) ?
    recoveredView.layout : info.openingView?.layout));
  const [arrival, setArrival] = useState(0);
  const [viewHistory, setViewHistory] = useState(emptyPdfViewHistory);
  const frameRevision = `${readingSpace.revision}:${viewHistory.revision}`;
  const [query, setQuery] = useState('');
  const [findOptions, setFindOptions] = useState({});
  const [search, setSearch] = useState(null);
  const [findHit, setFindHit] = useState(null);
  const initialStep = useRef(0);
  const readUnpositionedMatch = useCallback(() => setView('reading'), []);
  const [recognition, setRecognition] = useState(null);
  const [version, setVersion] = useState(0);
  const [focusSection, setFocusSection] = useState(null);
  const [language, setLanguage] = useState(() => defaultOcrLanguage(locale));
  const [exporting, setExporting] = useState(null);
  const [savingPdf, setSavingPdf] = useState(false);
  const cancelSourceDownload = useRef(null);
  const sourceWarning = useId();
  const [copyProgress, setCopyProgress] = useState(null);
  const [delivery, setDelivery] = useState(null);
  const [signedRevision, setSignedRevision] = useState(null);
  const [comparisonFile, setComparisonFile] = useState(null);
  const [signedLocation, setSignedLocation] = useState(null);
  const [signedPolicyAttempt, setSignedPolicyAttempt] = useState(0);
  const [printRequest, setPrintRequest] = useState(0);
  const [toolSearch, setToolSearch] = useState({ query: '', group: '' });
  const [evidenceMark, setEvidenceMark] = useState(null);
  const showingWorkbook = tableWorkspace?.visible;
  const recoveryViewChanged = useEffectEvent(() => {
    const magnification = recoveryZoom(zoom);
    onRecoveryView?.({ page: current, layout, ...(magnification && { zoom: magnification }) });
  });
  useEffect(() => {
    if (!editing && !showingWorkbook) recoveryViewChanged();
  }, [current, layout, zoom, editing, showingWorkbook]);
  const toolFinder = usePdfToolFinder(!showingWorkbook && !editing && !delivery && !editorStart?.loading);
  const searchController = useRef(null);
  const pendingMatch = useRef(null);
  const ocrController = useRef(null);
  const exportController = useRef(null);
  const savePdfPending = useRef(false);
  const editorController = useRef(null);
  const navigationRequest = useRef(0);
  const readingScale = useRef(null);
  const readingStage = useRef(null);
  const zoomAnchor = useRef(null);
  const pausedReading = useRef(null);
  const textPosition = useRef(null);
  const revealedFind = useRef(null);
  const [expandTrigger, focusExpandTrigger] = useFocusRequest();
  const [panelExpandTrigger, focusPanelExpandTrigger] = useFocusRequest();
  const findReturn = useRef({ tab: 'outline', browse: true });
  const [findTrigger, focusFindTrigger] = useFocusRequest();
  const [searchInput, requestFindFocus] = useFocusRequest();
  const [mobileMatchNext, requestMobileMatchFocus] = useFocusRequest();
  const [jumpTrigger, requestJumpTrigger] = useFocusRequest();
  const [jumpInput, requestJumpFocus] = useFocusRequest();
  const [previousViewButton, focusPreviousView] = useFocusRequest();
  const [nextViewButton, focusNextView] = useFocusRequest();
  const [attachmentPanelTrigger, focusAttachmentPanel] = useFocusRequest();
  const attachmentLaunch = useRef(false);
  const previousSignal = useRef(findSignal);
  const entryTask = useRef(session.initialAction);
  const [alreadyOpen, setAlreadyOpen] = useState(false);
  const [imageExport, setImageExport] = useState({ format: 'png' });
  const text = usePdfValue(current + ':' + version, () => pdf.text(current));
  const pageClipboard = useScopedCopy(current, {
    signal: session.signal, format: text.value, active: readerActive && !editing && !showingWorkbook,
  });
  const outline = usePdfValue('outline', () => pdf.outline());
  const pageLabels = usePdfValue('page-labels', () => pdf.pageLabels());
  const labelIndex = useMemo(() => indexPageLabels(pageLabels.value), [pageLabels.value]);
  const currentLabel = labelIndex?.labels[current - 1];
  const outlineTree = useMemo(() => outline.value && bookmarkTree(outline.value), [outline.value]);
  const metadata = usePdfValue('metadata', () => pdf.metadata());
  const archiveName = info.extractAllowed && metadata.value?.evidenceArchive;
  const archive = usePdfRequest(isEvidenceArchiveName(archiveName) ? archiveName : null, session.signal, async (signal) => {
    const { openEvidenceArchive } = await loadEvidenceArchive(signal);
    return openEvidenceArchive(session.file, pdf, archiveName, signal);
  });
  const [archiveOrigin, setArchiveOrigin] = useState(null);
  const [archiveFind, setArchiveFind] = useState(null);
  const [archiveButton, focusArchive] = useFocusRequest();
  const layers = usePdfValue('layers', () => pdf.optionalContent());
  const hasLayers = Boolean(layers.value?.getOrder()?.length);
  const layerPreview = hasLayers ? layers.value : undefined;
  const matchLayer = useMatchLayer(pdf, layerPreview, findHit?.number ?? search?.matches?.[0]?.number, findHit, session.signal, search);
  function changeLayer(id, visible) {
    layers.value.setVisibility(id, visible);
    setLayerVersion((version) => version + 1);
    setView('pages');
  }
  const layerNotice = matchLayer && <HiddenMatchLayer layer={matchLayer} show={(id) => {
    changeLayer(id, true);
    if (!findHit) void showHit(search.matches[0], 0, true);
  }} />;
  const [imageLimits, setImageLimits] = useState(null);
  const reportPageImageLimit = useCallback((page, omitted) => {
    setImageLimits((previous) => {
      const sameDocument = previous?.pdf === pdf;
      if (Boolean(sameDocument && previous.pages.has(page)) === omitted) return previous;
      const pages = new Set(sameDocument ? previous.pages : undefined);
      if (omitted) pages.add(page);
      else pages.delete(page);
      return { pdf, pages };
    });
  }, [pdf]);
  const arrangement = pageArrangement(layout);
  const imageLimitedPages = view === 'pages' && imageLimits?.pdf === pdf
    ? layoutPages(layoutRow(current, arrangement), info.total, arrangement).filter((page) => imageLimits.pages.has(page))
    : [];
  const forms = usePdfValue('form-availability', () => pdf.formAvailability());
  const signatures = usePdfValue('certificate-signatures', () => pdf.signatures());
  const hasSignatures = Boolean(signatures.value?.length);
  const signedPolicy = usePdfValue(hasSignatures ? 'signed-edit-policy:' + signedPolicyAttempt : null, async () => {
    const signal = AbortSignal.any([session.signal, AbortSignal.timeout(60_000)]);
    const { signedEditPolicy } = await loadEditor(signal);
    return signedEditPolicy(session, signatures.value, signal);
  });
  const signedEdit = hasSignatures ? signedPolicy.value ??
    { issue: signedPolicy.error ? 'unsupported' : 'checking', editableFields: [], review: false } : null;
  const editorPermissions = editorToolPermissions(info, signedEdit);
  const hasSignatureInventory = !signatures.pending && !signatures.error;
  const canRecoverEdits = hasSignatureInventory && !hasSignatures && !info.encrypted && !session.password &&
    !metadata.pending && !metadata.error && !isEvidenceArchiveName(metadata.value?.evidenceArchive);
  const pendingRedaction = hasSignatureInventory && editorPermissions.redaction && redactionDraft?.file === session.file ? redactionDraft : null;
  const fillable = hasSignatureInventory && editorPermissions.forms && forms.value?.fillable;
  const fillOnPage = session.initialAction === 'forms' && hasSignatureInventory && forms.value &&
    !forms.value.present && editorPermissions.text;
  const editEnabled = hasSignatureInventory && (signedEdit ? fillable || editorPermissions.review :
    info.editAllowed || info.annotateAllowed || info.assembleAllowed);
  const links = usePdfValue(current, () => pdf.links(current, { describeDestination: true }));
  const navigation = [
    { id: 'outline', label: t('目录', 'Outline'), icon: ListTree },
    { id: 'thumbnails', label: t('缩略图', 'Thumbnails'), icon: LayoutGrid },
    { id: 'find', label: t('搜索', 'Find'), icon: Search },
  ];
  if (hasLayers || panel === 'layers') navigation.push({ id: 'layers', label: t('图层', 'Layers'), icon: Layers });
  if (panel === 'attachments') navigation.push({ id: panel, label: t('附件', 'Attachments') });
  const views = [{ id: 'pages', label: t('页面', 'Pages'), icon: FileText }, { id: 'reading', label: t('文字阅读', 'Reading'), icon: BookOpen }];
  function matchCount(count) {
    const values = { count: formatNumber(count) };
    return count === 1 ? t('{count} 处匹配', '{count} match', values) : t('{count} 处匹配', '{count} matches', values);
  }
  const matchPosition = findHit && search?.totalHits && (locale.startsWith('en') ?
    `Match ${formatNumber(findHit.ordinal + 1)} of ${formatNumber(search.totalHits)}` :
    t('第 {current} 处，共 {total} 处', '{current} of {total}', {
      current: formatNumber(findHit.ordinal + 1), total: formatNumber(search.totalHits),
    }));
  const previousView = viewHistory.back.at(-1);
  const nextView = viewHistory.forward.at(-1);
  const viewLabel = (location) => labelIndex?.labels[location.page - 1] || formatNumber(location.page);
  const previousViewLabel = previousView
    ? t('返回 {page}', 'Back to {page}', { page: viewLabel(previousView) }) : t('返回', 'Back');
  const nextViewLabel = nextView
    ? t('前进到 {page}', 'Forward to {page}', { page: viewLabel(nextView) }) : t('前进', 'Forward');
  async function previewArchivedScan(note, signal) {
    const { previewArchivedPdfArea } = await loadPdfEvidence(signal);
    return previewArchivedPdfArea(archive.value.original, note.location, signal);
  }

  async function locateArchiveNote(note, signal) {
    if (note.historical) return;
    const { relocateArchivedPdfQuote, relocateArchivedPdfArea } = await loadPdfEvidence(signal);
    const { ocr } = note.location;
    const page = evidencePageInCurrentRevision(archive.value, note.location);
    const source = page && await pdf.page(page);
    const match = source && (ocr ? archive.value.originalIsCurrent && relocateArchivedPdfArea(source, note.location) :
      await relocateArchivedPdfQuote(source, note.location, signal));
    signal.throwIfAborted();
    if (!match) throw new Error(ocr ?
      t('扫描页区需要重新定位。可下载本次审阅所用的普通稿。', 'Locate this scan region again or download the manuscript used for this review.') :
      t('当前页上无法确认这处论断，请重新选择正文。', 'This claim could not be confirmed on the current page. Select the text again.'));
    setArchiveOrigin(null);
    setView('pages');
    go(page, false, { reviewRect: match.bounds });
    setEvidenceMark({ ...match, page });
  }

  async function readVerifiedArchive(signal) {
    if (archive.error) return null;
    let accepted = archive.value;
    if (!accepted) {
      const { openEvidenceArchive } = await loadEvidenceArchive(signal);
      accepted = await openEvidenceArchive(session.file, pdf, archiveName, signal).catch(() => null);
      signal.throwIfAborted();
    }
    return accepted;
  }

  async function saveEvidenceLayout(document, signal) {
    const accepted = await readVerifiedArchive(signal);
    if (!accepted) return null;
    const { saveReviewedPageLayout } = await loadEvidencePageLayout(signal);
    return saveReviewedPageLayout(document, { file: session.file, archive: accepted, name: archiveName }, signal);
  }

  async function prepareEvidenceRevision(draft, signal) {
    const accepted = await readVerifiedArchive(signal);
    if (!accepted) return null;
    const { prepareEvidenceRevisionDraft } = await loadEvidenceRevision(signal);
    return prepareEvidenceRevisionDraft({ draft, archive: accepted, name: archiveName, reviewedPdf: pdf }, signal);
  }

  useEffect(() => {
    if (view !== 'pages') {
      zoomAnchor.current = null;
      revealedFind.current = null;
    }
  }, [view]);


  useEffect(() => {
    if (delivery === 'page-jump' && !pageLabels.pending) requestJumpFocus();
  }, [delivery, pageLabels.pending, requestJumpFocus]);

  useEffect(() => {
    if (previousSignal.current === findSignal) return;
    previousSignal.current = findSignal;
    if (editing) return;
    showFind();
  }, [findSignal, requestFindFocus, editing]);

  function showFind() {
    showNavigation('find');
  }
  function showNavigation(tab) {
    if (tab === 'find') {
      if (navigationTab !== 'find') findReturn.current = { tab: navigationTab, browse };
      requestFindFocus();
      searchInput.current?.select();
    }
    setNavigation(tab);
    choosePanel('left');
  }
  function dismissFind(event) {
    if (event.key !== 'Escape' || event.defaultPrevented || isCompositionKey(event)) return;
    event.preventDefault();
    cancelSearch();
    setNavigation(findReturn.current.tab);
    setBrowse(findReturn.current.browse);
    choosePanel('main');
    focusFindTrigger();
  }
  function readPosition() {
    return view === 'pages' ? readPdfPagePosition(readingStage.current, current) : readPdfTextPosition(readingStage.current);
  }
  function resumablePosition() {
    const saved = pausedReading.current;
    const pending = view === 'pages' ? zoomAnchor.current : textPosition.current;
    return pending ?? readPosition() ?? (saved?.page === current && saved.view === view ? saved.point : null);
  }
  function choosePanel(next) {
    if (next === 'left') setBrowse(true);
    if (next === 'right') setDetails(true);
    if (next === 'main') pausedReading.current = null;
    else {
      const point = readPosition();
      if (point) pausedReading.current = { page: current, view, point };
    }
    setMobile(next);
  }
  function showDetails(open) {
    if (details === open) return;
    if (!floatingPageDetails()) {
      const point = resumablePosition();
      if (view === 'pages') {
        keepPagePosition(zoom, point);
        if (point && layout !== 'SinglePage') setArrival((request) => request + 1);
      } else textPosition.current = point;
    }
    setDetails(open);
  }
  function closePageDetails() {
    pageClipboard.cancel();
    showDetails(false);
    if (mobile === 'right') choosePanel('main');
    focusDetailsTrigger();
  }
  function showProgress() {
    if (narrowReading() || expanded) choosePanel('right');
    else showDetails(true);
  }
  function changeReadingSpace(enabled) {
    const point = resumablePosition();
    if (view === 'pages') {
      keepPagePosition(zoom, point);
      if (point && layout !== 'SinglePage') setArrival((request) => request + 1);
    } else textPosition.current = point;
    choosePanel('main');
    setReadingSpace((old) => ({ expanded: enabled, revision: old.revision + 1 }));
    if (enabled || narrowReading()) focusPanelExpandTrigger();
    else focusExpandTrigger();
  }
  useLayoutEffect(() => {
    if (!expanded || readingSpace.revision !== 0) return;
    const active = document.activeElement;
    // Move focus out of the shell controls hidden while the PDF is opening.
    if (active === document.body || !active?.getClientRects().length) focusPanelExpandTrigger();
  }, [expanded, readingSpace.revision, focusPanelExpandTrigger]);
  const exitReadingSpace = useEffectEvent((event) => {
    if (event.key !== 'Escape' || event.defaultPrevented || delivery || toolFinder.open || document.querySelector('dialog[open]')) return;
    event.preventDefault();
    changeReadingSpace(false);
  });
  useEffect(() => {
    if (!expanded || editing || showingWorkbook) return;
    window.addEventListener('keydown', exitReadingSpace);
    return () => window.removeEventListener('keydown', exitReadingSpace);
  }, [expanded, editing, showingWorkbook]);
  useEffect(() => () => {
    searchController.current?.abort();
    ocrController.current?.abort();
    exportController.current?.abort();
    editorController.current?.abort();
  }, []);
  const readingShortcut = useEffectEvent((event) => {
    const direction = navigationTab === 'find' && browse && !delivery && matchDirection(event, searchInput.current);
    if (direction && query.trim()) {
      event.preventDefault();
      if (event.repeat) return;
      if (query.trim() !== search?.term || search.error) void findText(query.trim(), direction);
      else if (search.running) initialStep.current = direction;
      else moveHit(direction, true);
      return;
    }
    if (event.defaultPrevented || isCompositionKey(event) || !(event.ctrlKey || event.metaKey) ||
        event.altKey || event.shiftKey || document.querySelector('dialog[open]')) return;
    if (event.key.toLowerCase() === 'f') {
      event.preventDefault();
      if (!event.repeat) showFind();
    } else if (event.key.toLowerCase() === 's') {
      event.preventDefault();
      if (event.repeat || savingPdf || delivery || toolFinder.open || editorStart?.loading) return;
      // A keyboard user has not explicitly chosen the labelled source-only download.
      if (pendingRedaction) setDelivery('download-source');
      else void savePdfCopy();
    } else if (event.key.toLowerCase() === 'p') {
      event.preventDefault();
      if (info.printAllowed) requestPrint();
    }
  });
  useEffect(() => {
    if (editing || showingWorkbook) return;
    window.addEventListener('keydown', readingShortcut);
    return () => window.removeEventListener('keydown', readingShortcut);
  }, [editing, showingWorkbook]);

  function requestPrint() {
    setPrintRequest((request) => request + 1);
    setDelivery('print');
  }

  function go(page, read = false, target = null) {
    navigationRequest.current++;
    if (!Number.isInteger(page)) return;
    zoomAnchor.current = null;
    textPosition.current = null;
    const number = Math.min(info.total, Math.max(1, page));
    setViewHistory((saved) => saved.forward.length ? { ...saved, forward: [] } : saved);
    setPage(number);
    setArrival((value) => value + 1);
    choosePanel('main');
    setFocusSection(null);
    setFindHit(null);
    setDestination(target);
    if (read) setView('reading');
  }
  function captureView() {
    const point = resumablePosition();
    const page = view === 'pages' ? point?.page ?? current : current;
    return { page, view, layout, zoom, point, destination: page === current ? destination : null,
      findHit: findHit?.number === page ? findHit : null, searchRun: searchController.current, focusSection };
  }
  function visit(page, target = null, prior = null) {
    if (page !== current || target) {
      const origin = prior ?? captureView();
      setViewHistory((saved) => recordPdfView(saved, origin));
    }
    go(page, false, target);
  }
  function moveView(direction) {
    if (!viewHistory[direction].length) return false;
    const { location, history } = stepPdfView(viewHistory, direction, captureView());
    const hit = search?.matches && searchController.current === location.searchRun ? location.findHit : null;
    go(location.page, false, location.destination);
    setViewHistory(history);
    setView(location.view);
    setLayout(location.layout);
    setZoom(location.zoom);
    setFindHit(hit);
    setFocusSection(location.focusSection);
    revealedFind.current = location.point && hit?.ranges?.length ? { find: hit.ranges, keepPosition: true } : null;
    if (location.view === 'pages') keepPagePosition(location.zoom, location.point);
    else textPosition.current = location.point;
    if (history.back.length && (direction === 'back' || !history.forward.length)) focusPreviousView();
    else focusNextView();
    return true;
  }
  const viewShortcut = useEffectEvent((event) => {
    if (event.defaultPrevented || !event.altKey || event.ctrlKey || event.metaKey || event.shiftKey ||
      event.target.closest?.('input,textarea,select,[contenteditable]') || document.querySelector('dialog[open]')) return;
    const direction = event.key === 'ArrowLeft' ? 'back' : event.key === 'ArrowRight' ? 'forward' : null;
    if (direction && moveView(direction)) event.preventDefault();
  });
  useEffect(() => {
    if (editing || showingWorkbook) return;
    window.addEventListener('keydown', viewShortcut);
    return () => window.removeEventListener('keydown', viewShortcut);
  }, [editing, showingWorkbook]);
  function changeZoom(value) {
    if (value === 'destination' || !destination && value === zoom) return;
    const anchor = zoomAnchor.current ?? readPdfPagePosition(readingStage.current, current);
    keepPagePosition(value, anchor);
    setZoom(value);
    setArrival((request) => request + 1);
    setDestination(null);
  }
  function keepPagePosition(value, anchor) {
    zoomAnchor.current = anchor && { ...anchor, zoom: value };
    const match = revealedFind.current;
    if (anchor && match && match.find === findHit?.ranges) match.keepPosition = true;
    if (anchor && anchor.page !== current) setPage(anchor.page);
  }
  function stepZoom(direction) {
    const preferred = !destination && Number(zoom) || (readingScale.current ?? 1) * 100;
    const target = direction > 0 ? pdfZoomFactors.find((factor) => factor > preferred + .25) :
      pdfZoomFactors.findLast((factor) => factor < preferred - .25);
    if (target) changeZoom(String(target));
  }
  function changeLayout(value) {
    navigationRequest.current++;
    zoomAnchor.current = null;
    revealedFind.current = null;
    setLayout(value);
    try { localStorage.setItem(layoutPreference, value); }
    catch { /* Keep the choice for the current visit when browser storage is unavailable. */ }
  }
  function followReadingScroll(page) {
    if (page === current) return;
    navigationRequest.current++;
    setPage(page);
    setDestination(null);
    setFocusSection(null);
  }
  function closePageJump() {
    setDelivery(null);
    requestJumpTrigger();
  }
  function openAttachments(panel = false) {
    attachmentLaunch.current = panel;
    setDelivery('attachments');
  }
  function closeAttachments() {
    setDelivery(null);
    if (attachmentLaunch.current === 'panel') focusAttachmentPanel();
    else toolFinder.close();
  }
  async function follow(dest, bookmarkId) {
    const request = ++navigationRequest.current;
    const prior = captureView();
    try {
      const target = await pdf.destination(dest);
      if (request !== navigationRequest.current || session.signal.aborted) return;
      if (!target) throw new Error('Destination is unavailable.');
      const coordinates = target.destination;
      const inheritedScale = coordinates?.[1]?.name === 'XYZ' && !coordinates[4] ? readingScale.current : null;
      visit(target.page, { ...target, bookmarkId, inheritedScale }, prior);
      setView('pages');
      requestJumpTrigger();
    } catch {
      if (request === navigationRequest.current && !session.signal.aborted) {
        report(t('无法打开 PDF 中的这个位置。', 'The PDF destination could not be opened.'), true);
      }
    }
  }
  function cancelSearch() {
    searchController.current?.abort();
    searchController.current = null;
    pendingMatch.current = null;
    setSearch(null);
    setFindHit(null);
  }
  function findArchivedWording(id, term) {
    setArchiveFind(id);
    setArchiveOrigin(null);
    setQuery(term);
    showFind();
    setFindOptions({});
    void findText(term, 0, {});
  }

  function configureFind(options) {
    setFindOptions(options);
    if (search && query.trim()) void findText(query.trim(), findHit || initialStep.current ? 1 : 0, options);
  }
  // OCR can finish after the user has changed or cleared the search. Refresh
  // the live query without jumping away from the page the user is reading.
  const refreshAfterRecognition = useEffectEvent(() => {
    if (search && !search.error) void findText(search.term);
  });
  useEffect(() => {
    if (version) refreshAfterRecognition();
  }, [version]);
  async function findText(term, direction = 0, options = findOptions) {
    cancelSearch();
    initialStep.current = direction;
    if (!term) return;
    const controller = new AbortController();
    searchController.current = controller;
    setSearch({ term, running: true });
    const active = () => searchController.current === controller && !session.signal.aborted;
    try {
      const result = await pdf.search(term, (progress) => {
        if (active()) setSearch({ term, running: true, progress });
      }, controller.signal, options);
      if (active()) {
        let totalHits = 0;
        const matches = result.matches.map((entry) => {
          const first = totalHits;
          totalHits += entry.count;
          return { ...entry, first };
        });
        const completed = { term, options, ...result, matches, totalHits };
        setSearch(completed);
        if (initialStep.current) moveHit(initialStep.current, true, completed);
      }
    } catch (error) {
      if (active() && error.name !== 'AbortError') setSearch({ term, error: error.message });
    }
  }
  async function showHit(match, index, focusResult, results = search) {
    const request = ++navigationRequest.current;
    const controller = searchController.current;
    const selected = { number: match.number, ordinal: match.first + index };
    const prior = captureView();
    pendingMatch.current = { request, ordinal: selected.ordinal };
    const position = await pdf.findPosition(match.number, results.term, index, results.options).catch(() => null);
    if (request !== navigationRequest.current || controller?.signal.aborted || session.signal.aborted) return;
    pendingMatch.current = null;
    setViewHistory((saved) => recordPdfView(saved, prior));
    if (match.number !== current) go(match.number);
    else {
      zoomAnchor.current = null;
      choosePanel('main');
      setFocusSection(null);
      setDestination(null);
    }
    setFindHit({ ...selected, ...position });
    setView(position?.ranges.length ? 'pages' : 'reading');
    if (focusResult) requestMobileMatchFocus();
  }

  function moveHit(direction, focusResult = false, fresh) {
    const results = fresh ?? search;
    const found = results?.matches;
    if (!found?.length) return;
    const entry = direction > 0 ? found.find((hit) => hit.number >= current) ?? found[0] :
      found.findLast((hit) => hit.number <= current) ?? found.at(-1);
    const pending = pendingMatch.current;
    const selected = fresh ? undefined : pending?.request === navigationRequest.current ? pending.ordinal : findHit?.ordinal;
    const start = selected ?? (direction > 0 ? entry.first - 1 : entry.first + entry.count);
    const ordinal = (start + direction + results.totalHits) % results.totalHits;
    const match = found.find((hit) => ordinal < hit.first + hit.count);
    void showHit(match, ordinal - match.first, focusResult, results);
  }

  function stepWithEnter(event) {
    if (event.key !== 'Enter' || isCompositionKey(event) || query.trim() !== search?.term || !search.totalHits) return;
    event.preventDefault();
    moveHit(event.shiftKey ? -1 : 1, true);
  }
  async function recognize() {
    if (!info.extractAllowed || ocrController.current) return;
    const controller = new AbortController();
    ocrController.current = controller;
    showProgress();
    setRecognition({ page: current, status: t('准备页面', 'Preparing the page') });
    try {
      const result = await pdf.recognize(current, language, (progress) => {
        if (!controller.signal.aborted && !session.signal.aborted) setRecognition({ page: current, ...progress });
      }, controller.signal);
      if (!session.signal.aborted) {
        setVersion((value) => value + 1);
        report(result.text ? t('已识别第 {page} 页的文字。', 'Recognized text on page {page}.', { page: current }) :
          t('第 {page} 页未识别出文字。', 'No text was recognized on page {page}.', { page: current }));
      }
    } catch (error) {
      if (!session.signal.aborted && !controller.signal.aborted) report(
        <FailureMessage failure={error} fallback={t('识别失败。', 'Recognition failed. ')} />, true);
    } finally {
      if (ocrController.current === controller) { ocrController.current = null; setRecognition(null); }
    }
  }
  async function copyPage() {
    if (!info.extractAllowed) return;
    try {
      if (await pageClipboard.copy(text.value.text)) report(t('已复制第 {page} 页的文字。', 'Copied page {page} text.', { page: current }));
    } catch (error) { report(<FailureMessage failure={error} />, true); }
  }
  async function exportText() {
    if (!info.extractAllowed || exportController.current) return;
    const controller = new AbortController();
    exportController.current = controller;
    showProgress();
    setExporting({ scanned: 0, total: info.total });
    try {
      const blob = await pdf.textFile(setExporting, controller.signal);
      session.signal.throwIfAborted();
      controller.signal.throwIfAborted();
      const name = info.name.replace(/\.pdf$/i, '') + '.txt';
      downloadBlob(blob, name);
      report(<DownloadCopyNotice name={name} />);
    } catch (error) {
      if (!session.signal.aborted && !controller.signal.aborted) report(<FailureMessage failure={error} />, true);
    } finally {
      if (exportController.current === controller) { exportController.current = null; setExporting(null); }
    }
  }
  const copyName = pdfCopyName(info.name, info.modified, session.repairOriginal);
  function markCopySaved(sourceUnavailable = false) {
    if (editorController.current || session.signal.aborted) return;
    if (pendingRedaction?.nativeDirty) setRedactionDraft((draft) => draft?.file === session.file ? { ...draft, nativeDirty: false } : draft);
    setRequestedFile(null);
    onDirty(Boolean(pendingRedaction));
    if (info.dirty && !sourceUnavailable) void onRecoveryCopy?.(session.file, {
      page: current, dirty: false, incomplete: Boolean(pendingRedaction), signal: session.signal,
    });
  }
  function saveRepairOriginal() {
    const original = session.repairOriginal;
    try {
      downloadBlob(original, original.name);
      report(<DownloadCopyNotice name={original.name} />);
    } catch (error) { report(<FailureMessage failure={error} />, true); }
  }

  async function savePdfCopy() {
    if (savePdfPending.current || session.signal.aborted) return;
    savePdfPending.current = true;
    setSavingPdf(true);
    try {
      let sourceUnavailable = false;
      const delivery = await saveCopy(copyName, info.size, () => session.file, session.signal, async (handle, source, signal) => {
        setCopyProgress({ written: 0, total: source.size });
        const { writeReaderPdfCopy } = await import('./reader-file-copy.js');
        const readable = await writeReaderPdfCopy(handle, source, signal, (written, total) => {
          if (!signal.aborted) setCopyProgress({ written, total });
        });
        signal.throwIfAborted();
        if (session.file !== source) return;
        if (readable) {
          session.file = readable;
          if (readable !== source) {
            setRedactionDraft((draft) => draft?.file === source ? { ...draft, file: readable } : draft);
          }
        } else sourceUnavailable = true;
      });
      session.signal.throwIfAborted();
      if (delivery === 'written') {
        markCopySaved(sourceUnavailable);
        report(sourceUnavailable ? t('已保存 PDF。请重新打开后再下载副本。',
          'Saved the PDF. Reopen it before downloading another copy.') : t('已下载 PDF。', 'Downloaded PDF.'), sourceUnavailable);
      } else {
        if (info.dirty && !pendingRedaction) setRequestedFile(session.file);
        report(<DownloadCopyNotice name={copyName} />);
      }
    } catch (error) { if (!session.signal.aborted && error.name !== 'AbortError') report(<FailureMessage failure={error} />, true); }
    finally {
      savePdfPending.current = false;
      if (!session.signal.aborted) {
        setCopyProgress(null);
        setSavingPdf(false);
      }
    }
  }
  function cancelEditor() {
    editorController.current?.abort();
    editorController.current = null;
    setEditorStart(null);
    setEditing(null);
  }

  function returnToReading(page, draft) {
    const readingPosition = editing?.readingPosition;
    setRedactionDraft(draft?.file === session.file ? draft : null);
    cancelEditor();
    if (page !== current) go(page);
    else if (view === 'pages' && !destination && readingPosition?.point?.page === page &&
             readingPosition.layout === layout && readingPosition.zoom === zoom) {
      keepPagePosition(zoom, readingPosition.point);
    }
  }

  async function startEditing(tool, initialAction = null) {
    tool ??= pageEntryTasks.has(initialAction) && editorPermissions.pages ? 'pages' : null;
    const allowed = initialAction === 'form-data' ? forms.value?.present && editorPermissions['form-data'] :
      initialAction === 'form-reset' ? fillable && editorPermissions['form-reset'] :
      ['review-exchange', 'attachments', 'heading-bookmarks', 'printed-bookmarks', 'bookmark-transfer'].includes(initialAction) ? editorPermissions[initialAction] :
      tool === 'certificate-sign' ? editorPermissions['certificate-sign'] :
      tool === 'forms' ? fillable : tool === 'bookmarks' ? editorPermissions.bookmarks : editEnabled;
    if (!hasSignatureInventory || !allowed) return;
    if (initialAction && !editorPermissions[initialAction]) return;
    if (editorController.current) return;
    const controller = new AbortController();
    const signal = AbortSignal.any([session.signal, controller.signal]);
    editorController.current = controller;
    setEditorStart({ tool, initialAction, loading: true, startedAt: performance.now() });
    try {
      // Join the idle preload if available, or start both downloads together.
      const runtime = fetchEditorRuntime(signal, transfer => {
        if (!signal.aborted && editorController.current === controller) {
          setEditorStart(state => ({ ...state, transfer: transfer.completed ? null : transfer }));
        }
      }).catch(() => null);
      const module = await loadEditor(signal);
      const opened = await module.openPdfEditor(session, signal, null, (progress) => {
        if (!signal.aborted && editorController.current === controller) {
          setEditorStart((state) => ({ ...state, progress }));
        }
      }, !hasSignatures && !info.encrypted, recoveredAnnotations.current, runtime);
      signal.throwIfAborted();
      const readingPosition = view === 'pages' && !destination ? { layout, zoom, point: resumablePosition() } : null;
      const canHoldPaint = readingPosition && (layout === 'SinglePage' || layout === 'OneColumn') && !tool && !initialAction &&
        !hasSignatures && !info.encrypted && !info.dirty && !session.password && info.extractAllowed && !session.repairOriginal &&
        !opened.editor.originalRevision && !pendingRedaction && !opened.recoveredDrafts?.length && !recoveredAnnotations.current?.length &&
        !isEvidenceArchiveName(archiveName) && layers.value?.getOrder() === null;
      const entryPaint = canHoldPaint ? captureEditorEntryPaint({ stage: readingStage.current, source: session,
        file: opened.inputFile, doc: opened.editor.document, page: opened.layout.pages[current - 1], signal }) : null;
      navigationRequest.current++;
      cancelSearch();
      ocrController.current?.abort();
      exportController.current?.abort();
      setEditorStart(null);
      const draft = pendingRedaction?.file === opened.inputFile ? pendingRedaction : null;
      setEditing({ Editor: module.default, tool, initialAction, opened, draft, readingPosition, entryPaint });
      recoveredAnnotations.current = null;
      setRedactionDraft(null);
    } catch {
      if (editorController.current !== controller || signal.aborted) return;
      controller.abort();
      editorController.current = null;
      setEditorStart({ tool, initialAction, loading: false });
    }
  }

  const verifySignatures = () => setDelivery('signatures');
  function backToSignatures() {
    setSignedRevision(null);
    setSignedLocation(null);
    setDelivery('signatures');
  }
  const signatureDialogs = <>
    {delivery === 'signed-comparison' && <RevisionDialog source={session} filename={info.name} loadFile={() => session.file} earlierFile={signedRevision}
      close={backToSignatures} />}
    {delivery === 'signed-location' && <SignedLocationDialog pdf={pdf} target={signedLocation} allowCopy={info.extractAllowed} back={backToSignatures} />}
    {signatureModes.has(delivery) && <SignatureVerificationDialog file={session.file} source={session} reader={pdf} inventory={signatures}
      allowCopy={info.extractAllowed}
      hidden={delivery !== 'signatures'} compare={(file) => { setSignedRevision(file); setDelivery('signed-comparison'); }}
      showLocation={(target) => { setSignedLocation(target); setDelivery('signed-location'); }} close={() => setDelivery(null)} />}
  </>;
  const editRestriction = !info.editAllowed && !info.annotateAllowed && !info.assembleAllowed
    ? t('此 PDF 限制编辑。', 'This PDF restricts editing.') : undefined;
  const printRestriction = !info.printAllowed ? t('此 PDF 限制打印。', 'This PDF restricts printing.') : undefined;
  const permission = signedEdit ? signedEditRestriction(signedEdit) : pdfToolRestriction;
  const signedRewrite = signedEdit ? signedEditRestriction(signedEdit, true) : pdfToolRestriction;
  const encryptedRequirements = signedEdit ? null : encryptedPdfToolRequirements(info, editorPermissions);
  const restrictionFor = (id, reason = permission) => encryptedRequirements?.has(id) ? encryptedPdfToolRestriction : reason;
  const printSourceLabel = pendingRedaction ? t('打印', 'Print') + ' · ' + t('原文件', 'Source PDF') : undefined;
  const shareSourceLabel = pendingRedaction ? ['分享原工作副本', 'Share source PDF'] : undefined;
  const downloadSourceLabel = pendingRedaction ? ['下载源文件', 'Download source file'] :
    session.repairOriginal && !info.modified ? ['下载修正副本', 'Download corrected copy'] : undefined;
  const savingToFileLabel = ['正在将 PDF 保存到文件…', 'Saving PDF to a file…'];
  const formUnavailable = editorPermissions.forms ? ['没有可填写的字段', 'This PDF has no fillable fields'] : permission;
  const action = (icon, run, allowed, reason = permission) => ({ icon, run, disabled: allowed ? null : reason });
  const embeddedImageRestriction = !info.extractAllowed ? embeddedImageRestrictions.permission :
    info.encrypted ? embeddedImageRestrictions.encrypted :
    session.file.size > embeddedImagePdfLimit ? embeddedImageRestrictions.size :
    hasSignatures ? embeddedImageRestrictions.signed :
    !hasSignatureInventory ? pdfToolRestriction : null;
  const openPageImages = (format, scope = 'current') => {
    const optionalContent = layerVersion && layerPreview
      ? layerPreview.constructor.fromSerializable(layerPreview.serializable) : undefined;
    setImageExport({ format: format === 'jpg' ? 'jpg' : 'png', scope, optionalContent });
    setDelivery('image-export');
  };
  const actions = {
    edit: action(Pencil, () => startEditing(), editEnabled),
    forms: action(SquarePen, () => startEditing('forms'), fillable, formUnavailable),
    bookmarks: action(ListTree, () => startEditing('bookmarks'), hasSignatureInventory && editorPermissions.bookmarks),
    'word-export': action(FileText, () => setDelivery('word-export'), info.extractAllowed),
    'image-export': action(FileImage, openPageImages, editorPermissions['image-export']),
    'embedded-images': action(FileImage, () => setDelivery('embedded-images'), !embeddedImageRestriction, embeddedImageRestriction),
    attachments: action(Paperclip, () => openAttachments(), editorPermissions.attachments),
    'table-extract': action(FileSpreadsheet, () => setDelivery('table-extract'), info.extractAllowed),
    'verify-signatures': action(BadgeCheck, verifySignatures, true),
    'certificate-sign': action(FileKey2, () => startEditing('certificate-sign'), hasSignatureInventory &&
      Boolean(globalThis.crypto?.subtle) && editorPermissions['certificate-sign']),
    compare: action(GitCompareArrows, () => setDelivery('compare'), true),
    'find-text': action(Search, (term) => {
      showFind();
      if (term) {
        setArchiveFind(null);
        setQuery(term);
        void findText(term, 1);
      }
    }, true),
    'previous-view': action(ArrowLeft, () => moveView('back'), Boolean(previousView), ['没有更早的阅读位置', 'No earlier view']),
    'next-view': action(ArrowRight, () => moveView('forward'), Boolean(nextView), ['没有更后的阅读位置', 'No later view']),
    ...(expanded ? { 'exit-reading-space': action(Minimize2, () => changeReadingSpace(false), true) } :
      { 'expand-reading-space': action(Maximize2, () => changeReadingSpace(true), true) }),
    reading: action(BookOpen, () => { setView('reading'); choosePanel('main'); }, true),
    'view-pages': action(FileText, () => { setView('pages'); choosePanel('main'); }, true),
    'view-bookmarks': action(ListTree, () => showNavigation('outline'), true),
    'view-thumbnails': action(LayoutGrid, () => showNavigation('thumbnails'), true),
    'view-layers': action(Layers, () => showNavigation('layers'), hasLayers || panel === 'layers',
      layers.pending ? ['正在读取图层', 'Reading the PDF layers'] : ['这份 PDF 没有可切换的图层', 'This PDF has no switchable layers']),
    'contents-pages': action(ListOrdered, () => setDelivery('contents-pages'),
      hasSignatureInventory && editorPermissions['contents-pages'], hasSignatures ? signedRewrite : restrictionFor('contents-pages')),
    'heading-bookmarks': { ...action(ScanSearch, () => startEditing('bookmarks', 'heading-bookmarks'),
      hasSignatureInventory && editorPermissions['heading-bookmarks'], restrictionFor('heading-bookmarks')), opensEditor: true },
    'printed-bookmarks': { ...action(ListOrdered, () => startEditing('bookmarks', 'printed-bookmarks'),
      hasSignatureInventory && editorPermissions['printed-bookmarks'], restrictionFor('printed-bookmarks')), opensEditor: true },
    'bookmark-transfer': { ...action(ArrowRightLeft, () => startEditing('bookmarks', 'bookmark-transfer'),
      hasSignatureInventory && editorPermissions['bookmark-transfer'], restrictionFor('bookmark-transfer')), opensEditor: true },
    'fixed-form': action(FileCheck2, () => setDelivery('fixed-form'), !hasSignatures && forms.value?.present,
      hasSignatures ? signedRewrite : ['没有可固定的表单字段', 'This PDF has no form fields to fix']),
    'review-copy': action(FileCheck2, () => setDelivery('review-copy'), !hasSignatures, signedRewrite),
    searchable: action(ScanLine, () => setDelivery('searchable'), info.extractAllowed && !hasSignatures, hasSignatures ? signedRewrite : permission),
    straighten: action(ScanLine, () => setDelivery('straighten'),
      hasSignatureInventory && info.editAllowed && info.extractAllowed && !info.encrypted && !hasSignatures,
      hasSignatures ? signedRewrite : restrictionFor('straighten')),
    'spread-split': action(Scissors, () => setDelivery('spread-split'), hasSignatureInventory && editorPermissions['spread-split'],
      restrictionFor('spread-split', signedRewrite)),
    'page-size': action(ScanLine, () => setDelivery('page-size'), hasSignatureInventory && editorPermissions['page-size'],
      hasSignatures ? signedRewrite : restrictionFor('page-size')),
    'page-crop': action(Crop, () => setDelivery('page-crop'), hasSignatureInventory && editorPermissions['page-crop'],
      hasSignatures ? signedRewrite : restrictionFor('page-crop')),
    'recognize-page': action(ScanLine, recognize, info.extractAllowed && !recognition,
      recognition ? ['正在识别本页', 'This page is being recognized'] : permission),
    'copy-text': action(Copy, copyPage, info.extractAllowed && text.value?.text,
      info.extractAllowed ? ['本页没有可复制的文字', 'No selectable text on this page'] : permission),
    'export-text': action(ArrowDownToLine, exportText, info.extractAllowed && !exporting,
      exporting ? ['正在导出文字', 'Text export is in progress'] : permission),
    repair: action(Minimize2, () => setDelivery('repair'), !info.encrypted && !hasSignatures, hasSignatures ? signedRewrite : permission),
    compress: action(Minimize2, () => setDelivery('compress'), !hasSignatures, signedRewrite),
    'batch-numbering': action(ListOrdered, () => setDelivery('batch-numbering'), hasSignatureInventory && editorPermissions['batch-numbering'],
      restrictionFor('batch-numbering', signedRewrite)),
    'form-responses': action(FileSpreadsheet, () => setDelivery('form-responses'), editorPermissions['form-responses']),
    'batch-fill': action(FileSpreadsheet, () => setDelivery('batch-fill'), hasSignatureInventory && forms.value?.present && editorPermissions['batch-fill'],
      hasSignatures ? signedRewrite : forms.value?.present ? permission : ['此 PDF 没有可填写字段', 'This PDF has no fillable fields']),
    booklet: action(BookOpen, () => setDelivery('booklet'), hasSignatureInventory && editorPermissions.booklet,
      hasSignatures ? signedRewrite : restrictionFor('booklet')),
    print: { ...action(Printer, requestPrint, info.printAllowed), label: printSourceLabel && [printSourceLabel, printSourceLabel] },
    ...(info.encrypted && { 'remove-protection': action(LockKeyhole, () => setDelivery('remove-protection'), hasSignatureInventory && !hasSignatures, signedRewrite) }),
    ...(onCombine && { 'merge-pdf': action(Layers, () => onCombine(session.file, toolFinder.close),
      hasSignatureInventory && editorPermissions['merge-pdf'] && !pendingRedaction, pendingRedaction ?
        ['隐去标记待应用', 'Redaction marks pending'] : hasSignatures ? signedRewrite : restrictionFor('merge-pdf')) }),
    protection: action(LockKeyhole, () => setDelivery('protection'), !hasSignatures, signedRewrite),
    privacy: action(ShieldCheck, () => setDelivery('privacy'), true),
    preflight: action(ScanSearch, () => setDelivery('preflight'), true),
    'document-properties': action(FileText, () => setDelivery('document-properties'),
      hasSignatureInventory && editorPermissions['document-properties'], hasSignatures ? signedRewrite : restrictionFor('document-properties')),
    'opening-view': action(BookOpen, () => setDelivery('opening-view'),
      hasSignatureInventory && editorPermissions['opening-view'], hasSignatures ? signedRewrite : restrictionFor('opening-view')),
    share: { ...action(Share2, () => setDelivery('share'), true), label: shareSourceLabel },
    download: { ...action(ArrowDownToLine, savePdfCopy, !savingPdf, savingToFileLabel), label: downloadSourceLabel },
  };
  function readerToolActions() { return [
    ...Object.entries(actions).map(([id, command]) => ({ id, ...command })),
    ...(onPhotos ? [{ id: 'photo-pdf', ...action(FileImage, () => onPhotos(toolFinder.close), true) }] : []),
    ...readerEditorTools.filter((id) => (id !== 'split-pages' || info.total > 1) && (id !== 'form-data' || forms.value?.present) &&
      (id !== 'form-reset' || fillable))
      .map((id) => ({ id, run: () => startEditing(undefined, id), opensEditor: true,
      disabled: hasSignatureInventory && editorPermissions[id] ? null : restrictionFor(id) })),
  ]; }
  const needsFormAvailability = ['forms', 'fixed-form', 'batch-fill', 'form-reset', 'form-data'].includes(entryTask.current);
  const entryChecking = signatures.pending || signedPolicy.pending || needsFormAvailability && forms.pending ||
    entryTask.current === 'view-layers' && layers.pending;
  const launchEntryTask = useEffectEvent((task) => {
    if (!task) { startEditing(); return; }
    if (task === 'remove-protection' && !info.encrypted) {
      setAlreadyOpen(true);
      return;
    }
    if (task === 'forms' && fillOnPage) return;
    if ((task === 'form-data' && !forms.value?.present) || (task === 'form-reset' && !fillable)) {
      report(t(...formUnavailable), true);
      return;
    }
    if (task === 'compare' && session.comparisonFile) {
      // Consume a pair only on initial entry. Reopening Compare starts with a blank second slot.
      setComparisonFile(session.comparisonFile);
      session.comparisonFile = null;
    }
    if (task === 'privacy-metadata') { setDelivery(task); return; }
    if (task === 'attachment-add') {
      if (hasSignatureInventory && editorPermissions[task]) startEditing(undefined, task);
      else report(t(...signedRewrite), true);
      return;
    }
    const commandId = ['rotate-pages', 'delete-pages', 'insert-pages', 'copy-pages'].includes(task) ? 'organize-pages' : task;
    const command = task === 'image-export' || task === 'image-export-jpg'
      ? { ...actions['image-export'], run: () => openPageImages(task === 'image-export-jpg' ? 'jpg' : 'png', 'all') } :
      readerToolActions().find(({ id }) => id === commandId);
    if (command && !command.disabled) command.run();
    else report(t(...(command?.disabled ?? (task === 'split-pages' && info.total === 1 ?
      ['请选择至少有两页的 PDF。', 'Choose a PDF with at least two pages to split.'] : permission))), true);
  });
  useEffect(() => {
    const task = entryTask.current;
    if ((!task && !recoveredAnnotations.current?.length) || entryChecking || session.signal.aborted) return;
    entryTask.current = null;
    launchEntryTask(task);
  }, [entryChecking, session.signal]);

  if (editing) {
    const { Editor, tool, initialAction, opened, draft, entryPaint } = editing;
    return <><Editor {...opened} source={session} info={info} findSignal={findSignal} shortcutsRef={shortcutsRef} initialPage={current} initialContinuous={layout === 'OneColumn'} initialTool={tool} initialAction={initialAction}
      initialRedactionDraft={draft} entryPaint={entryPaint}
      toolSearch={toolSearch} updateToolSearch={setToolSearch} verifyOriginal={verifySignatures} signedEdit={signedEdit}
      exactActionTerms={exactActionTerms} onPhotos={onPhotos} onCombine={onCombine}
      pdfStatus={pdfStatus} indicators={indicators} onDirty={onDirty} onReadCopy={(file, dirty, page, { resumeView } = {}) =>
        onReadCopy(file, dirty, page, resumeView ? { page, layout, zoom: recoveryZoom(zoom) } : undefined)}
      report={report} tableWorkbookCodec={tableWorkbookCodec}
      onRecoveryView={onRecoveryView} onRecoveryPending={onRecoveryPending} onRecoveryCopy={onRecoveryCopy} canRecoverEdits={canRecoverEdits}
      onSaveEvidenceLayout={isEvidenceArchiveName(archiveName) ? saveEvidenceLayout : undefined}
      onPrepareEvidenceRevision={isEvidenceArchiveName(archiveName) ? prepareEvidenceRevision : undefined}
      tableWorkspace={tableWorkspace} exit={returnToReading} />{signatureDialogs}</>;
  }

  const toolActions = toolFinder.open ? readerToolActions() : [];

  const sidebar = <>
    <div className="browse-head pdf-browse-head"><Segmented label={t('PDF 导航', 'PDF navigation')} value={navigationTab}
      onChange={showNavigation} items={navigation} /></div>
    <div className="pane-scroll pdf-outline" hidden={navigationTab !== 'outline'}>
      <PdfPageJump className="jump-form pdf-jump" current={current} pages={info.total} index={labelIndex}
        go={visit} disabled={pageLabels.pending} />
      <div className="pdf-bookmark-heading"><h3>{t('书签', 'Bookmarks')}</h3>
        <Button icon={Pencil} disabled={Boolean(actions.bookmarks.disabled) || editorStart?.loading} onClick={actions.bookmarks.run}>{t('编辑书签', 'Edit bookmarks')}</Button></div>
      {outline.pending && <Loader>{t('正在读取书签…', 'Reading bookmarks…')}</Loader>}
      {outline.error && <p className="error-text" role="alert"><FailureMessage failure={outline.error} /></p>}
      {outlineTree && <BookmarkList tree={outlineTree} selected={destination?.bookmarkId}
        open={(item) => follow(item.dest, item.id)} canOpen={(item) => Boolean(item.dest)} />}
      {outlineTree?.nodes.size > 0 && !actions['contents-pages'].disabled && <Button icon={ListOrdered}
        className="pdf-contents-launch" onClick={actions['contents-pages'].run}>{t(...pdfContentsTitle)}</Button>}
      {!actions['heading-bookmarks'].disabled && <Button icon={ScanSearch} className="pdf-contents-launch"
        disabled={editorStart?.loading} onClick={actions['heading-bookmarks'].run}>{t(...headingBookmarksTitle)}</Button>}
      {!actions['bookmark-transfer'].disabled && <Button icon={ArrowRightLeft} className="pdf-contents-launch"
        disabled={editorStart?.loading} onClick={actions['bookmark-transfer'].run}>{t(...bookmarkTransferTitle)}</Button>}
      {text.value?.blocks.some((block) => block.kind === 'heading') && <>
        <h3>{t('本页标题', 'On this page')}</h3>
        <div className="pdf-toc">{text.value.blocks.map((block, index) => block.kind === 'heading' &&
          <button key={index} type="button" title={block.text} style={{ '--indent': 0 }} onClick={() => {
            setView('reading');
            choosePanel('main');
            setFocusSection({ index });
          }}><BookOpen size={14} /><span>{block.text}</span></button>)}</div>
      </>}
    </div>
    {navigationTab === 'thumbnails' ? <ReaderThumbnailRail pdf={pdf} signal={session.signal} documentId={info.documentId}
      total={info.total} current={current} labels={labelIndex?.labels} go={(page) => {
        visit(page);
        setView('pages');
        if (expanded || narrowReading()) requestJumpTrigger();
      }} optionalContent={layerPreview}
      layerVersion={layerVersion} browseVisible={mobile === 'left'} /> : navigationTab === 'layers' ?
      <PdfLayerRail resource={layers} change={changeLayer} /> : navigationTab === 'attachments' ? <div className="pane-scroll pdf-attachments-rail">
      <SideHeader icon={Paperclip}>{t('文件附件', 'File attachments')}</SideHeader>
      <Button ref={attachmentPanelTrigger} icon={Paperclip} disabled={Boolean(actions.attachments.disabled)} onClick={() => openAttachments('panel')}>
        {t('查看附件', 'View attachments')}</Button>
    </div> : navigationTab === 'find' ? <>
      {archiveFind && <div className="pdf-archive-find-context">
        <Button onClick={() => { setMobile('main'); setArchiveOrigin('find'); }}>
          {t('返回稿件证据', 'Back to manuscript evidence')}</Button>
        <p>{t('候选位置，选中正文后发问。', 'Select the passage to review.')}</p>
      </div>}
      <form className="search-form" onKeyDown={dismissFind} onSubmit={(event) => { event.preventDefault(); void findText(query.trim()); }}>
        <div className="searchbox"><Search size={16} /><input ref={searchInput} onFocus={(event) => event.target.select()} aria-label={t('搜索 PDF 文字', 'Find PDF text')}
          placeholder={t('输入要找的文字…', 'Find PDF text…')} value={query}
          onChange={(event) => { cancelSearch(); setQuery(event.target.value); }} onKeyDown={stepWithEnter} />
          <FindOptions options={findOptions} change={configureFind} /></div>
        <div className="search-actions"><Button onClick={() => { cancelSearch(); setQuery(''); setFindOptions({}); setArchiveFind(null); }}>{t('清空', 'Reset')}</Button>
          <button type="submit" className="button primary">{t('搜索', 'Search')}</button></div>
      </form>
      <div className="search-subhead" onKeyDown={dismissFind}>
        {search?.running && <div className="scan-progress"><Loader value={search.progress?.scanned ?? 0} max={info.total}
          progressLabel={t('PDF 搜索进度', 'PDF search progress')}>{search.progress ? t('已搜索 {count} 页', '{count} pages searched', { count: search.progress.scanned }) : t('正在搜索…', 'Searching…')}</Loader>
          <IconButton icon={X} label={t('取消搜索', 'Cancel PDF search')} onClick={cancelSearch} />
        </div>}
        {search?.error && <p role="alert" className="error-text"><FailureMessage failure={search.error} /></p>}
        {search?.matches && <div><strong>{number(search.matches.length)} {t('页有匹配', search.matches.length === 1 ? 'matching page' : 'matching pages')}</strong><span className="result-controls">
          <IconButton icon={ChevronLeft} label={t('上一处匹配', 'Previous match')} aria-keyshortcuts={previousMatchKeys} disabled={!search.totalHits} onClick={() => moveHit(-1, true)} />
          <IconButton icon={ChevronRight} label={t('下一处匹配', 'Next match')} aria-keyshortcuts={nextMatchKeys} disabled={!search.totalHits} onClick={() => moveHit(1, true)} />
        </span>{Boolean(search.totalHits) && <p className="pdf-find-position muted" role="status">{matchPosition || matchCount(search.totalHits)}</p>}</div>}
        {layerNotice}
        {search?.emptyPages > 0 && <div>
          <p className="muted">{number(search.emptyPages)} {t('页没有可搜索的文字。', 'pages without selectable or recognized text.')}</p>
          <button type="button" className="subtle-button" onClick={() => setDelivery('searchable')}>
            {t('让扫描页可搜索', 'Make scanned pages searchable')}</button>
        </div>}
        {search?.partialPages > 0 && <p className="muted">{number(search.partialPages)} {t('页只读取了部分文字。', 'pages had partial extractions.')}</p>}
        {search?.skipped > 0 && <p className="muted">{number(search.skipped)} {t('页未能读取。', 'pages could not be read.')}</p>}
      </div>
      <div className="pane-scroll result-scroll" onKeyDown={dismissFind}>
        {archiveFind && search?.matches?.length === 0 && <Empty icon={Search} title={t('没有匹配', 'No matches')}>
          {t('可改用原句中更短的一段。', 'Try a shorter part of the saved passage.')}</Empty>}
        {!search && <Empty icon={Search} title={t('搜索这份 PDF', 'Search the PDF')}>
          {t('在原有文字和已识别的扫描页中查找。', 'Find words and phrases in selectable text and recognized pages.')}</Empty>}
        {search?.matches?.map((result) => <button key={result.number} type="button" className={'result-button' + (current === result.number ? ' selected' : '')}
          aria-current={findHit?.number === result.number || undefined} onClick={() => void showHit(result, 0, true)}><div><strong>{t('第 {page} 页', 'Page {page}', { page: formatNumber(result.number) })}</strong>
            <span>{matchCount(result.count)}</span></div>
          <span><Marked text={result.excerpt} term={search.term} options={search.options} /></span></button>)}
      </div>
    </> : null}
  </>;
  const archiveCount = archive.value ? ' · ' + archive.value.records.length : '';
  const archiveTitle = t('稿件证据', 'Manuscript evidence') + archiveCount;
  const fillTitle = t('填写表单', 'Fill form');
  const flatFillTitle = t('在页面上填写', 'Fill on the page');
  const editTitle = t('编辑 PDF', 'Edit PDF');
  const pageNumberLabel = formatNumber(current);
  const pageTotalLabel = formatNumber(info.total);
  const pageControls = <div className="pdf-location">
    <button className="pdf-location-target" type="button" aria-label={t('打开跳页', 'Open page jump')}
      data-page-count={pageNumberLabel + ' / ' + pageTotalLabel}
      aria-haspopup="dialog" title={t('跳到指定页', 'Jump to page')} ref={jumpTrigger} onClick={() => setDelivery('page-jump')}>
      <span className="pdf-location-count">{t('第 {page} 页，共 {total} 页', 'Page {page} of {total}',
        { page: pageNumberLabel, total: pageTotalLabel })}</span>
      {currentLabel && currentLabel !== String(current) && <bdi className="pdf-location-label" title={currentLabel}>{currentLabel}</bdi>}
      <ChevronDown size={13} aria-hidden="true" />
    </button>
    <div className="page-control">
      {!browse && <IconButton icon={PanelLeft} label={t('显示导航栏', 'Show navigation')} onClick={() => choosePanel('left')} />}
      {view === 'pages' && info.total > 1 && <select className="pdf-reading-layout" value={layout}
        aria-label={t('PDF 页面排列', 'PDF page layout')} onChange={(event) => changeLayout(event.target.value)}>
        {readingLayouts.map(([value, zh, en]) => <option key={value} value={value}>{t(zh, en)}</option>)}
      </select>}
      <IconButton icon={ChevronLeft} label={t('上一页', 'Previous PDF page')} onClick={() => go(current - 1)} disabled={current <= 1} />
      <IconButton icon={ChevronRight} label={t('下一页', 'Next PDF page')} onClick={() => go(current + 1)} disabled={current >= info.total} />
      <IconButton ref={detailsTrigger} className="pdf-details-toggle" icon={PanelRight} label={t('本页详情', 'Page details')}
        aria-expanded={details} aria-controls={details ? detailsId : undefined} onClick={() => {
          if (details) closePageDetails();
          else { showDetails(true); if (floatingPageDetails()) focusCloseDetails(); }
        }} />
      {!expanded && <Button ref={expandTrigger} icon={Maximize2} className="pdf-expand-desktop" aria-label={t('展开阅读区', 'Expand reading area')}
        title={t('展开阅读区', 'Expand reading area')} onClick={() => changeReadingSpace(true)}><span>{t('展开', 'Expand')}</span></Button>}
    </div>
    {(previousView || nextView) && <div className="pdf-view-history" role="group" aria-label={t('阅读位置历史', 'PDF reading history')}>
      <Button ref={previousViewButton} icon={ArrowLeft} aria-label={t('上一个阅读位置', 'Previous PDF view')}
        title={previousView ? previousViewLabel : undefined}
        aria-keyshortcuts="Alt+ArrowLeft" disabled={!previousView} onClick={() => moveView('back')}>
        <span>{previousViewLabel}</span>
      </Button>
      <Button ref={nextViewButton} icon={ArrowRight} aria-label={t('下一个阅读位置', 'Next PDF view')}
        title={nextView ? nextViewLabel : undefined}
        aria-keyshortcuts="Alt+ArrowRight" disabled={!nextView} onClick={() => moveView('forward')}>
        <span>{nextViewLabel}</span>
      </Button>
    </div>}
  </div>;
  const main = <>
    <div className="viewbar pdf-viewbar">
      <div className="pdf-reading-options">
        <Segmented label={t('PDF 阅读方式', 'PDF view')} value={view} onChange={setView} items={views} />
        {view === 'pages' && <div className="pdf-zoom pdf-zoom-controls" role="group" aria-label={t('PDF 缩放控件', 'PDF magnification')}>
          <IconButton icon={ZoomOut} label={t('缩小 PDF', 'Zoom out')} disabled={!destination && Number(zoom) > 0 && Number(zoom) <= pdfZoomFactors[0]}
            onClick={() => stepZoom(-1)} />
          <select aria-label={t('PDF 缩放', 'PDF zoom')} value={destination ? 'destination' : zoom}
            onChange={(event) => changeZoom(event.target.value)}>
            {destination && <option value="destination">{destination.opening ? t('打开视图', 'On open') : t('链接视图', 'Link view')}</option>}
            <option value="fit">{t('适合宽度', 'Fit width')}</option>
            <option value="page">{t('适合整页', 'Fit page')}</option>
            <option value="height">{t('适合高度', 'Fit height')}</option>
            {Number(zoom) > 0 && !pdfZoomFactors.includes(Number(zoom)) && <option value={zoom}>{number(Number(zoom))}%</option>}
            {pdfZoomFactors.map((value) => <option key={value} value={value}>{value}%</option>)}
          </select>
          <IconButton icon={ZoomIn} label={t('放大 PDF', 'Zoom in')} disabled={!destination && Number(zoom) >= pdfZoomFactors.at(-1)}
            onClick={() => stepZoom(1)} />
        </div>}
      </div>
      <div className="pdf-reader-actions">
        <Button ref={findTrigger} className="pdf-reader-find" icon={Search} aria-label={t('查找 PDF 正文', 'Find text in PDF')}
          title={t('查找 PDF 正文', 'Find text in PDF')} aria-keyshortcuts="Control+f Meta+f Control+k Meta+k" onClick={showFind}>
          <span>{t('查正文', 'Find')}</span></Button>
        <PdfToolButton show={toolFinder.show} disabled={editorStart?.loading} trigger={toolFinder.trigger} />
        {fillable && <Button icon={SquarePen} className="pdf-reader-fill" variant="primary" aria-label={fillTitle} title={fillTitle}
          disabled={editorStart?.loading} onClick={actions.forms.run}><span>{fillTitle}</span></Button>}
        {fillOnPage && flatFillDismissed && <IconButton ref={flatFillAction} icon={SquarePen} label={flatFillTitle}
          disabled={editorStart?.loading} onClick={() => startEditing(undefined, 'text')} />}
        <Button icon={Pencil} className="pdf-reader-edit" variant={fillable ? '' : 'primary'}
          aria-label={editTitle} title={editRestriction ?? editTitle} aria-describedby={editRestriction && restrictionId} disabled={!editEnabled || editorStart?.loading}
          onClick={actions.edit.run}><span>{editTitle}</span></Button>
        {info.encrypted && !hasSignatures && <Button icon={LockKeyhole} className="pdf-reader-unlock"
          title={t(...removePasswordTitle)} aria-label={t(...removePasswordTitle)} disabled={Boolean(actions['remove-protection'].disabled)}
          onClick={actions['remove-protection'].run}><span>{t(...removePasswordTitle)}</span></Button>}
        {hasSignatures && <IconButton icon={BadgeCheck} label={t('验证 PDF 签名', 'Verify PDF signatures')} onClick={actions['verify-signatures'].run} />}
        <IconButton className="pdf-reader-print" icon={Printer} label={printSourceLabel ?? t('打印 PDF', 'Print PDF')}
          title={printRestriction ?? printSourceLabel ?? t('打印 PDF', 'Print PDF')} aria-describedby={printRestriction && restrictionId}
          disabled={Boolean(actions.print.disabled)} onClick={actions.print.run} />
        {isEvidenceArchiveName(archiveName) && <Button className="pdf-archive-button" ref={archiveButton} icon={BookOpen}
          aria-label={archiveTitle} onClick={() => setArchiveOrigin('reader')}>
          <span className="pdf-archive-full-label">{archiveTitle}</span>
          <span className="pdf-archive-compact-label">{t('稿件证据', 'Evidence') + archiveCount}</span>
        </Button>}
        <IconButton className="pdf-reader-share" icon={Share2} label={t(...(shareSourceLabel ?? ['分享 PDF', 'Share PDF']))} onClick={actions.share.run} />
        <IconButton ref={readerDownload} className="pdf-reader-download" icon={ArrowDownToLine} label={t(...(downloadSourceLabel ?? ['下载这个 PDF', 'Download this PDF']))}
          aria-keyshortcuts="Control+s Meta+s" aria-disabled={savingPdf || undefined} onClick={actions.download.run} />
      </div>
      {pageControls}
    </div>
    <PdfFileNotices indicators={indicators} editRestriction={editRestriction} printRestriction={printRestriction} restrictionId={restrictionId}
      checkPrivacy={!info.encrypted && actions.privacy.run} openAttachments={!actions.attachments.disabled && actions.attachments.run}
      disabled={editorStart?.loading} />
    {requestedFile === session.file && info.dirty && !pendingRedaction && <ConfirmPdfDownload host={pdfStatus}
      disabled={savingPdf || editorStart?.loading} confirm={() => { markCopySaved(); focusReaderDownload(); }} />}
    {copyProgress && <div className="pdf-file-save-progress delayed-wait">
      <Loader value={copyProgress.written} max={copyProgress.total}>{t(...savingToFileLabel)}</Loader>
    </div>}
    {alreadyOpen && <div className="pdf-image-limit-status">
      <span role="status">{t('这份 PDF 没有设置密码，可以直接使用。', 'This PDF has no password. You can use it as it is.')}</span>
      <a href={toolHref('protect-pdf', locale)}>{t('PDF 密码保护', 'PDF password protection')}</a>
      <button type="button" onClick={() => setAlreadyOpen(false)}>{t('完成', 'Done')}</button>
    </div>}
    {pendingRedaction && <p className="muted" role="status">{t('隐去标记待应用', 'Redaction marks pending')}</p>}
    {session.repairOriginal && <div className="pdf-repair-status">
      <FileCheck2 size={16} aria-hidden="true" />
      <span role="status">{t('已打开修复后的 PDF 副本。', 'Opened a repaired PDF copy.')}</span>
      <Button icon={ArrowDownToLine} onClick={saveRepairOriginal}>
        {t('下载原始文件 {name}', 'Download original {name}', { name: session.repairOriginal.name })}</Button>
    </div>}
    {imageLimitedPages.length > 0 && <div className="pdf-image-limit-status" role="status">
      <TriangleAlert size={16} aria-hidden="true" />
      <span>{imageLimitedPages.length === 1 ? t('第 {page} 页有图片过大，无法在此预览。可下载 PDF 后用其他阅读器查看。',
        'Page {page} has an image too large for this preview. Download the PDF to view it in another reader.', { page: formatNumber(imageLimitedPages[0]) }) :
        t('第 {pages} 页均有图片过大，无法在此预览。可下载 PDF 后用其他阅读器查看。',
          'Pages {pages} have images too large for this preview. Download the PDF to view it in another reader.',
          { pages: new Intl.ListFormat(locale).format(imageLimitedPages.map(formatNumber)) })}</span>
    </div>}
    {fillOnPage && !flatFillDismissed && <div className="pdf-flat-fill-anchor"><div className="pdf-flat-fill">
      <p>{t('没有可填写的字段', 'This PDF has no fillable fields')}</p>
      <Button icon={SquarePen} variant="primary" disabled={editorStart?.loading} onClick={() => startEditing(undefined, 'text')}>
        {flatFillTitle}
      </Button>
      <IconButton className="pdf-flat-fill-close" icon={X} label={t('关闭', 'Close')}
        onClick={() => { setFlatFillDismissed(true); focusFlatFill(); }} />
    </div></div>}
    {archiveOrigin && <ArchivedEvidenceDialog archive={archive} open={locateArchiveNote} findWording={findArchivedWording}
      initialNote={archiveFind} previewScan={previewArchivedScan} openSource={openAssistantPdfSource} signal={session.signal}
      dismiss={() => {
        setArchiveOrigin(null);
        if (archiveOrigin === 'find') showFind();
        else focusArchive();
      }} />}
    {signedEdit && <div className="pdf-signed-status">
      {signedEdit.issue ? <LockKeyhole size={16} aria-hidden="true" /> : <BadgeCheck size={16} aria-hidden="true" />}
      <span role="status">{t(...signedEditMessage(signedEdit))}</span>
      {signedPolicy.error && <Button onClick={() => setSignedPolicyAttempt((prior) => prior + 1)}>
        {t('重试权限检查', 'Retry permissions check')}</Button>}
    </div>}
    {editorStart && !fileOpenNotice && createPortal(<StartupNotice floating={!startupNoticeRoot?.current}
      label={t('打开 PDF 编辑器', 'Open PDF editor')} loading={editorStart.loading}
      value={editorWait?.done ?? editorWait?.read} max={editorWait?.total} phase={editorWait?.phase}
      startedAt={editorStart.startedAt}
      message={editorStart.loading ? (editorWait?.phase === 'pdf-read' ? t('正在读取 PDF…', 'Reading the PDF…') :
        editorWait?.phase === 'download' || editorWait?.phase === 'pdf-runtime' ? t('正在加载 PDF 编辑引擎…', 'Loading the PDF editing engine…') :
        editorWait?.phase === 'pdf-open' ? t('正在本机准备 PDF…', 'Preparing the PDF on this device…') :
        t('正在本机打开 PDF 编辑器…', 'Opening the local PDF editor…')) :
        t('编辑器暂时无法打开。可以继续阅读，或再试一次。', 'The editor could not open. You can keep reading or try again.')}
      retry={!editorStart.loading && { label: t('重试打开编辑器', 'Retry opening editor'), run: () => startEditing(editorStart.tool, editorStart.initialAction) }}
      dismiss={{ label: editorStart.loading ? t('取消打开编辑器', 'Cancel opening editor') : t('继续阅读', 'Keep reading'), run: cancelEditor }}>
      {editorStart.transfer && <DownloadDetails progress={editorStart.transfer} />}
    </StartupNotice>,
      startupNoticeRoot?.current ?? document.body)}
    {matchPosition && <div className="pdf-mobile-find" role="group" aria-label={t('搜索结果导航', 'Search result navigation')}>
      <IconButton icon={Search} label={t('修改 PDF 搜索', 'Change PDF search')} onClick={showFind} />
      <span role="status">{matchPosition}</span>
      {layerNotice}
      <IconButton icon={ChevronLeft} label={t('上一处匹配', 'Previous match')} aria-keyshortcuts={previousMatchKeys} onClick={() => moveHit(-1)} />
      <IconButton ref={mobileMatchNext} icon={ChevronRight} label={t('下一处匹配', 'Next match')} aria-keyshortcuts={nextMatchKeys} onClick={() => moveHit(1)}
        onKeyDown={(event) => {
          if (isCompositionKey(event)) return;
          if (event.key !== 'Enter' || !event.shiftKey) return;
          event.preventDefault();
          moveHit(-1);
        }} />
    </div>}
    {view === 'pages' ? layout === 'SinglePage' ? <PdfPageCanvas pdf={pdf} page={current} zoom={zoom} links={links.value} follow={follow}
      destination={destination} allowCopy={info.extractAllowed} scaleRef={readingScale} optionalContent={layerPreview} layerVersion={layerVersion}
      onPageImageLimit={reportPageImageLimit} evidenceMark={evidenceMark}
      find={findHit?.number === current ? findHit.ranges : null} findUnavailable={readUnpositionedMatch}
      stageRef={readingStage} frameRevision={frameRevision} zoomAnchor={zoomAnchor} revealedFind={revealedFind} /> :
      <PdfArrangedPages key={`${layout}:${arrival}`} total={info.total} layout={layout} pdf={pdf} page={current} zoom={zoom} links={links.value}
        follow={follow} destination={destination} allowCopy={info.extractAllowed} scaleRef={readingScale} onVisiblePage={followReadingScroll}
        optionalContent={layerPreview} layerVersion={layerVersion} onPageImageLimit={reportPageImageLimit} evidenceMark={evidenceMark}
        findHit={findHit} findUnavailable={readUnpositionedMatch}
        stageRef={readingStage} zoomAnchor={zoomAnchor} revealedFind={revealedFind} /> :
      <ReadingView key={current} current={current} text={text} options={search?.options} term={search?.matches ? search.term : ''} focus={focusSection}
        finding={findHit?.number === current ? findHit.reading : undefined}
        recognize={recognize} recognizing={Boolean(recognition)} original={() => setView('pages')} allowCopy={info.extractAllowed}
        stageRef={readingStage} frameRevision={frameRevision} textPosition={textPosition} />}
    {delivery === 'compare' && <RevisionDialog source={session} filename={info.name} loadFile={() => session.file}
      revisedFile={comparisonFile} close={() => { setComparisonFile(null); setDelivery(null); }} />}
    {signatureDialogs}
    {toolFinder.open && <PdfToolFinder encrypted={info.encrypted} actions={toolActions} filename={info.name} search={toolSearch} update={setToolSearch}
      close={toolFinder.close} exactActionTerms={exactActionTerms} />}
    {delivery === 'preflight' && <PreflightDialog filename={copyName} page={current} pages={info.total} source={session}
      encrypted={info.encrypted} accessAllowed={info.accessibilityAllowed} reader={pdf} loadFile={() => session.file} close={() => setDelivery(null)}
      editProperties={!actions['document-properties'].disabled} openCopy={onReadCopy} report={report} />}
    {['document-properties', 'opening-view'].includes(delivery) && <DocumentPropertiesDialog key={delivery} filename={copyName}
      source={session} loadFile={() => session.file} currentPage={current} focusField={delivery === 'opening-view' ? 'openingTarget' : 'title'}
      encrypted={info.encrypted} close={() => { setDelivery(null); toolFinder.close(); }} />}
    {delivery === 'contents-pages' && <PdfContentsEntry filename={copyName} source={session} currentPage={current}
      loadFile={() => session.file} encrypted={info.encrypted} close={() => setDelivery(null)} openCopy={onReadCopy} report={report}
      editBookmarks={!actions.bookmarks.disabled ? () => { setDelivery(null); actions.bookmarks.run(); } : undefined}
      findHeadings={!actions['heading-bookmarks'].disabled ? () => { setDelivery(null); actions['heading-bookmarks'].run(); } : undefined} />}
    {delivery === 'straighten' && <StraightenPdfDialog filename={copyName} source={session} reader={pdf} page={current} pages={info.total}
      encrypted={info.encrypted} loadFile={() => session.file} close={() => setDelivery(null)} report={report} onReadCopy={onReadCopy}
      fixForm={!actions['fixed-form'].disabled ? actions['fixed-form'].run : undefined}
      reviewCopy={!actions['review-copy'].disabled ? actions['review-copy'].run : undefined} />}
    {delivery === 'spread-split' && <SpreadSplitEntry filename={copyName} source={session} reader={pdf} page={current}
      encrypted={info.encrypted} loadFile={() => session.file} close={() => { setDelivery(null); toolFinder.close(); }} report={report} onReadCopy={onReadCopy} />}
    {delivery === 'page-size' && <PageSizeEntry filename={copyName} source={session} reader={pdf} page={current}
      encrypted={info.encrypted} loadFile={() => session.file} close={() => { setDelivery(null); toolFinder.close(); }} report={report} onReadCopy={onReadCopy} />}
    {delivery === 'page-crop' && <PageCropEntry filename={copyName} source={session} reader={pdf} page={current}
      encrypted={info.encrypted} loadFile={() => session.file} close={() => { setDelivery(null); toolFinder.close(); }} report={report} onReadCopy={onReadCopy} />}
    {delivery === 'booklet' && <BookletEntry filename={copyName} source={session} page={current} pages={info.total}
      loadFile={() => session.file} close={() => { setDelivery(null); toolFinder.close(); }} />}
    {delivery === 'batch-numbering' && <BatchNumberingEntry sessionSignal={session.signal}
      initial={{ name: info.name, original: session.file, load: () => session.file }} close={() => setDelivery(null)} report={report} />}
    {delivery === 'form-responses' && <FormResponsesEntry sessionSignal={session.signal} workbookCodec={tableWorkbookCodec}
      initial={forms.value?.present ? { name: info.name, file: session.file, password: session.password } : undefined}
      tableWorkspace={tableWorkspace} close={() => { setDelivery(null); toolFinder.close(); }} report={report} />}
    {delivery === 'batch-fill' && <BatchFillEntry sessionSignal={session.signal} workbookCodec={tableWorkbookCodec}
      initial={{ file: session.file, password: session.password }} close={() => { setDelivery(null); toolFinder.close(); }} report={report} />}
    {delivery === 'image-export' && <PageImageExportEntry filename={copyName} page={current} pages={info.total} initialFormat={imageExport.format} initialScope={imageExport.scope}
      source={session} reader={pdf} optionalContent={imageExport.optionalContent}
      close={() => { setDelivery(null); toolFinder.close(); }} report={report} />}
    {delivery === 'embedded-images' && !embeddedImageRestriction && <EmbeddedImageEntry file={session.file} page={current} pages={info.total}
      allowCopy={info.extractAllowed} signal={session.signal} close={() => { setDelivery(null); toolFinder.close(); }} />}
    {delivery === 'attachments' && <PdfAttachmentsEntry filename={info.name} source={session} signal={session.signal}
      encrypted={info.encrypted} canRead={info.extractAllowed} close={closeAttachments} tableWorkspace={tableWorkspace}
      onEdit={hasSignatureInventory && editorPermissions['attachment-add'] ? () => {
        setDelivery(null);
        startEditing(undefined, 'attachments');
      } : undefined} locate={(row) => {
        setDelivery(null);
        setView('pages');
        visit(row.page, { page: row.page, reviewRect: row.rectangle });
      }} />}
    {delivery === 'download-source' && <Dialog title={t('隐去标记待应用', 'Redaction marks pending')}
      description={<span id={sourceWarning}>{t('此工作副本仍包含已标记为隐去的内容。', 'This working copy still contains the content marked for redaction.')}</span>}
      initialFocus={cancelSourceDownload} dismiss={() => setDelivery(null)}>
      <div className="dialog-actions">
        <Button ref={cancelSourceDownload} aria-describedby={sourceWarning} onClick={() => setDelivery(null)}>{t('取消', 'Cancel')}</Button>
        <Button aria-describedby={sourceWarning} onClick={() => { setDelivery(null); void savePdfCopy(); }}>
          {t('下载源文件', 'Download source file')}
        </Button>
      </div>
    </Dialog>}
    {delivery === 'page-jump' && <Dialog className="pdf-location-jump" title={t('跳到指定页', 'Jump to page')} dismiss={closePageJump}>
      <PdfPageJump compact current={current} pages={info.total} index={labelIndex} disabled={pageLabels.pending}
        inputRef={jumpInput} go={(next) => { visit(next); closePageJump(); }} />
    </Dialog>}
    {delivery === 'word-export' && <PdfWordDialog filename={copyName} page={current} pages={info.total} source={session}
      reader={pdf} close={() => setDelivery(null)} ocrLanguage={language} tableWorkbookCodec={tableWorkbookCodec} />}
    {delivery === 'repair' && <PdfCopyEntry file={session.file} close={() => setDelivery(null)} />}
    {delivery && !['repair', 'download-source', 'word-export', 'compare', 'preflight', 'document-properties', 'opening-view', 'straighten', 'spread-split', 'page-size', 'page-crop', 'booklet', 'batch-numbering', 'form-responses', 'batch-fill', 'image-export', 'embedded-images', 'attachments', 'page-jump'].includes(delivery) && !signatureModes.has(delivery) && <DeliveryDialog key={delivery === 'print' ? printRequest : delivery} mode={delivery} filename={copyName} page={current} pages={info.total} source={session} encrypted={info.encrypted} ocrLanguage={language}
      reader={pdf} loadFile={() => session.file} close={() => {
        setDelivery(null);
        if (delivery === 'privacy-metadata' || delivery === 'review-copy' && session.initialAction === 'review-copy') toolFinder.close();
      }}
      report={report} tableWorkbookCodec={tableWorkbookCodec}
      tableWorkspace={tableWorkspace} redactionPending={Boolean(pendingRedaction)} checkPrivacy={() => setDelivery('privacy')}
      checkDelivery={() => setDelivery('preflight')}
      protect={!actions.protection.disabled ? actions.protection.run : undefined}
      fixForm={!actions['fixed-form'].disabled ? actions['fixed-form'].run : undefined}
      reviewCopy={!actions['review-copy'].disabled ? actions['review-copy'].run : undefined} />}
  </>;
  const title = metadata.value?.title;
  const inspector = <div id={detailsId} className="pdf-page-details" onKeyDown={(event) => {
    if (event.key !== 'Escape' || expanded || !floatingPageDetails()) return;
    event.preventDefault();
    event.stopPropagation();
    closePageDetails();
  }}>
    <SideHeader icon={ScanLine} action={<IconButton className="pdf-details-close" ref={closeDetailsButton} icon={X}
      label={t('关闭', 'Close')} onClick={closePageDetails} />}>{t('本页详情', 'Page details')}</SideHeader>
    <div className="pane-scroll inspector-scroll">
      <div className="inspect-intro">
        <span className="group-label">{t('PDF 页面', 'PDF page')}</span><h2>{t('第 {page} 页', 'Page {page}', { page: pageNumberLabel })}</h2>
        {title && <p className="pdf-title">{title}</p>}
        {metadata.value?.author && <p className="muted">{metadata.value.author}</p>}
        <p className="pdf-text-status">{text.pending ? t('正在读取文字…', 'Reading text layer…') :
          text.value?.recognized ? t('已在本机识别', 'Recognized on this device') : text.value?.text ?
            t('已提取 {count} 个字符', '{count} characters extracted', { count: text.value.text.length }) :
            t('没有可选择的文字', 'No selectable text')}</p>
        <div className="inspect-actions">
          <Button icon={Copy} disabled={Boolean(actions['copy-text'].disabled)} onClick={actions['copy-text'].run}>{t('复制本页文字', 'Copy page text')}</Button>
          <Button icon={ArrowDownToLine} disabled={Boolean(actions['export-text'].disabled)} onClick={actions['export-text'].run}>{t('导出全文', 'Export text')}</Button>
        </div>
        {!info.extractAllowed && <p className="muted">{t('此 PDF 限制复制和内容提取。', 'This PDF restricts copying and content extraction.')}</p>}
        {exporting && <div className="scan-progress"><Loader value={exporting.scanned} max={exporting.total}>
          {t('已处理 {count} / {total} 页', '{count} of {total} pages', { count: exporting.scanned, total: number(exporting.total) })}</Loader>
          <IconButton icon={X} label={t('取消导出文字', 'Cancel text export')} onClick={() => exportController.current?.abort()} /></div>}
      </div>
      {info.extractAllowed && (!text.pending && !text.value?.sourceText || recognition) && <div className="inspector-group ocr-actions">
        <div className="group-label">{t('识别扫描文字', 'Text recognition')}</div>
        {recognition ? <div className="scan-progress"><RecognitionLoader ocrLoad={recognition.ocrLoad} max={1} phase={recognition.status}
          value={recognition.status === 'recognizing text' ? recognition.progress : undefined}
          progressLabel={t('识别进度', 'Recognition progress')}>
          {recognition.status === 'preparing' ? t('正在准备识别…', 'Preparing recognition…') :
            t('正在识别第 {page} 页 · {status}',
              'Page {page} · {status}',
              { page: recognition.page, status: recognition.status === 'recognizing text' ? t('正在识别文字…', 'Recognizing text…') : t('正在准备识别…', 'Preparing recognition…') })}</RecognitionLoader>
          <IconButton icon={X} label={t('取消识别', 'Cancel recognition')} onClick={() => ocrController.current?.abort()} />
        </div> : <>
          <OcrLanguage value={language} change={setLanguage} />
          <Button icon={ScanLine} onClick={recognize}>{t('识别本页文字', 'Recognize page')}</Button>
        </>}
      </div>}
      {links.value?.length > 0 && <div className="inspector-group">
        <div className="group-label"><Link2 size={14} /> {t('本页链接', 'Page links')}</div>
        <nav className="page-links" aria-label={t('本页链接', 'Page links')}>{links.value.map((link, index) => {
          const title = pageLinkTitle(link, t);
          return link.href ? <a key={index} href={link.href} target="_blank" rel="noopener noreferrer" title={link.href}>
            <span dir="auto">{title}</span><ArrowUpRight size={14} aria-hidden="true" /></a> :
            <button key={index} type="button" onClick={() => follow(link.dest)}>
              <span dir="auto">{title}</span><ChevronRight size={14} aria-hidden="true" /></button>;
        })}</nav>
      </div>}
    </div>
  </div>;
  return <><Workbench mirrored={direction === 'rtl'} sidebar={sidebar} main={main} inspector={inspector} hideBrowse={!browse} hideDetails={!details} mobile={mobile} onMobile={choosePanel}
    className={'pdf-reading-workbench' + (expanded ? ' pdf-reading-expanded' : '')} panelAction={
      <Button ref={panelExpandTrigger} icon={expanded ? Minimize2 : Maximize2} className="pdf-expand-panel"
        aria-label={expanded ? t('退出展开阅读', 'Exit expanded reading') : t('展开阅读区', 'Expand reading area')}
        aria-keyshortcuts={expanded ? 'Escape' : undefined} onClick={() => changeReadingSpace(!expanded)}>
        {expanded ? t('退出', 'Exit') : t('展开', 'Expand')}
      </Button>} /></>;
}

function ReaderThumbnailRail({ signal, ...props }) {
  const { t } = useLanguage();
  const { View, failed, retry } = useFeatureView(loadPdfThumbnails, 'PdfThumbnailRail', signal);
  if (View) return <View {...props} />;
  return <div className="pane-scroll pdf-attachments-rail">
    {failed ? <Button onClick={retry}>{t('重试缩略图', 'Retry thumbnails')}</Button> : <Loader>{t('正在读取缩略图…', 'Reading thumbnails…')}</Loader>}
  </div>;
}

function SignedLocationDialog({ pdf, target, allowCopy, back }) {
  const { t } = useLanguage();
  const [zoom, setZoom] = useState('fit');
  const location = usePdfValue(target, async () => {
    if (target.id == null) return { reviewRect: null };
    const source = await pdf.page(target.page);
    const id = target.id + 'R' + (target.generation || '');
    const annotation = (await source.getAnnotations({ intent: 'display' })).find((entry) => entry.id === id &&
      (!target.subtype || entry.subtype === target.subtype));
    return { reviewRect: annotation?.rect?.length === 4 && annotation.rect.every(Number.isFinite) ? annotation.rect : null };
  });
  return <Dialog wide title={t('当前 PDF · 第 {page} 页', 'Current PDF · Page {page}', { page: number(target.page) })}
    dismiss={back} className="signature-location-dialog">
    <div className="signature-location-toolbar">
      <Button icon={ArrowLeft} onClick={back}>{t('返回签名检查', 'Back to signature review')}</Button>
      <label className="pdf-zoom"><ZoomIn size={16} aria-hidden="true" /><select aria-label={t('定位预览缩放', 'Location preview zoom')}
        value={zoom} onChange={(event) => setZoom(event.target.value)}>
        <option value="fit">{t('适合宽度', 'Fit width')}</option>
        {pdfZoomFactors.map((value) => <option key={value} value={value}>{value}%</option>)}
      </select></label>
    </div>
    <p className="signature-location-name" dir="auto">{target.label}</p>
    {target.id != null && !location.pending && !location.value?.reviewRect && <p className="muted">
      {t('已定位到页面。当前文件中找不到可标出的原位置。', 'The page is available. The original location could not be highlighted in this PDF.')}</p>}
    <div className="signature-location-stage">
      {location.pending ? <Loader>{t('正在查找页面中的位置…', 'Finding the location on the page…')}</Loader> :
        <PdfPageCanvas pdf={pdf} page={target.page} zoom={zoom} destination={location.value} allowCopy={allowCopy} />}
    </div>
  </Dialog>;
}

function ReadingView({ current, text, term, options, focus, finding, recognize, recognizing, original, allowCopy, stageRef, frameRevision, textPosition }) {
  const { t } = useLanguage();
  const paper = useRef(null);
  useLayoutEffect(() => {
    if (!paper.current || !stageRef.current) return;
    const anchor = textPosition.current;
    if (anchor) {
      restorePdfTextPosition(stageRef.current, anchor);
      textPosition.current = null;
      return;
    }
    const selector = focus ? '[data-block="' + focus.index + '"]' : finding?.length ? '[data-active-find]' : term ? 'mark' : '';
    if (selector) paper.current.querySelector(selector)?.scrollIntoView({ block: 'nearest' });
  }, [focus, term, finding, text.value, frameRevision, stageRef, textPosition]);
  if (text.pending) return <div className="pane-loading"><Loader>{t('正在提取文字…', 'Extracting text…')}</Loader></div>;
  if (text.error) return <Empty icon={BookOpen} title={t('无法提取文字', 'Text extraction failed')}><FailureMessage failure={text.error} fallback="" /></Empty>;
  if (!text.value?.text) return <Empty icon={ScanLine} title={t('本页没有可选择的文字', 'No selectable text on this page')}
    action={allowCopy && <Button variant="primary" icon={ScanLine} disabled={recognizing} onClick={recognize}>
      {recognizing ? t('正在识别…', 'Recognizing…') : t('识别本页文字', 'Recognize page')}</Button>}>
    {allowCopy && t('可以在本机识别文字，或', 'Recognize text in this tab, or ')}
    <button className="subtle-button" type="button" onClick={original}>{t('查看原始页面', 'view the original page')}</button>{t('。', '.')}
  </Empty>;
  return <div className={'pane-scroll reading-stage' + (allowCopy ? '' : ' pdf-copy-restricted')} ref={stageRef}
    onCopy={allowCopy ? undefined : preventPdfCopy}><article className="reading-paper" ref={paper}
    aria-label={t('第 {page} 页的文字', 'Reading text page {page}', { page: current })}>
    <div className="reading-page-label">{t('第 {page} 页', 'PAGE {page}', { page: number(current) })}{text.value.recognized && t(' · 扫描识别', ' · OCR')}</div>
    {text.value.blocks.map((block, index) => {
      const range = finding?.find((part) => part.index === index);
      const marked = <Marked text={block.text} term={term} range={range}
        options={block.columnBreaks ? { ...options, columnBreaks: block.columnBreaks, searchBreaks: block.columnBreaks } : options} />;
      return block.kind === 'heading' ? <h3 key={index} data-block={index}>{marked}</h3> :
        <p className={block.kind === 'annotation' ? 'reading-annotation' : undefined} key={index} data-block={index} dir="auto">{marked}</p>;
    })}
    {text.value.truncated && <p className="muted">{t('本页文字超出提取上限。可以切换到原始页面查看全部内容。',
      'This page reached the extraction limit. Use Pages to see the full layout.')}</p>}
  </article></div>;
}

function Marked({ text, term, options, range }) {
  if (range && range.end <= text.length) return <>{text.slice(0, range.start)}<mark data-active-find>{text.slice(range.start, range.end)}</mark>{text.slice(range.end)}</>;
  if (!term) return text;
  const output = [];
  let from = 0;
  for (const { start, end } of textMatches(text, term, options)) {
    if (start < from) continue;
    output.push(text.slice(from, start), <mark key={start}>{text.slice(start, end)}</mark>);
    from = end;
    if (output.length >= 800) break;
  }
  return [...output, text.slice(from)];
}
