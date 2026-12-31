import { FailureMessage } from '../shared/FailureMessage.jsx';
import { useCallback, useContext, useEffect, useEffectEvent, useId, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import { flushSync } from 'react-dom';
import * as Y from 'yjs';
import { ArrowDownToLine, ArrowLeft, ArrowRight, Bold, BookMarked, BookOpen, Check, ChevronDown, CircleAlert, CircleHelp, ClipboardPaste, Clock3, FileArchive, FileCode2, FileSearch, FileText, FolderOpen, FolderSync, Italic, LayoutGrid, Layers3, ListChecks, ListPlus, ListTree, MessageSquare, MoreHorizontal, Pencil, Pin, Play, Plug, Plus, ScanEye, Search, Settings2, Square, SquareFunction, Table2, Upload, UserPlus, Users, WifiOff, X } from 'lucide-react';
import { webLocale } from '../app/web-locales.js';
import { Feedback } from '../app/Feedback.jsx';
import { WorkspaceAccount } from '../app/WorkspaceAccount.jsx';
import { isCompositionKey } from '../shared/keyboard.js';
import { TransferDetails } from './TransferDetails.jsx';
import { useActivityName } from '../shared/use-activity-name.js';
import { useActionTooltip } from '../shared/ActionTooltip.jsx';
import { Button, Dialog, IconButton, Loader, ResizeHandle, sizeLabel, Toast, useBlobUrl, useFocusRequest } from '../shared/ui.jsx';
import { createFeatureLoader } from '../shared/feature-module.js';
import { downloadBlob } from '../shared/io.js';
import { previewPrefix } from '../shared/text-segments.js';
import { useLanguage } from '../shared/locale.jsx';
import { publicSiteName as siteName, siteBrand } from '../shared/site-name.js';
import { EvidenceEntry } from '../evidence/EvidenceEntry.jsx';
import { useAbortAction } from '../shared/use-abort-action.js';
import { chineseTemplateFontSubsetReference } from './publicFont.js';
import { createPublicationDraft } from '../evidence/publication-draft.js';
import { loadPdfEvidence, openAssistantPdfSource } from '../pdf/evidence-source-client.js';
import { EvidenceRevisionEntry } from '../pdf/EvidenceRevisionEntry.jsx';
import { pageSelection } from '../pdf/delivery.js';
import { WorksheetEvidenceCapsule } from './WorksheetEvidenceCapsule.jsx';
import { CloudPassageEvidenceCapsule, useCloudPassageEvidence } from './CloudPassageEvidence.jsx';
import { holdCloudReviewSelection } from './reviewSelection.js';
import { useWorksheetPageEvidence } from './useWorksheetPageEvidence.js';
import { ReviewDeliveryMenu, reviewDeliveryLabel } from './ReviewDeliveryMenu.jsx';
import { AssistantReview, assistantReviewCopy, McpGuideLink } from './AssistantReview.jsx';
import { AssetDialog } from './AssetDialog.jsx';
import { NativeTableDialog } from './NativeTableDialog.jsx';
import { nativeTable, nativeTableAtPrinted, nativeTableCell } from './nativeTables.js';
import { FigureDialog, PdfFigurePreview } from './FigureDialog.jsx';
import { adjacentPng, convertFigure, epsFigure, figureCandidate, figureMime, useFigurePng } from './figureMedia.js';
import { figureMediaCopy } from './figureMediaCopy.js';
import { generatedFigure, pdfAppendixPlan } from './figures.js';
import { ColumnsDialog } from './ColumnsDialog.jsx';
import { columnFitPlan, generatedColumnLayout } from './columnLayout.js';
import { LayoutChecksDialog, LayoutFitDialog } from './LayoutReview.jsx';
import { ContentDialog } from './ContentDialog.jsx';
import { FormattedPasteDialog } from './FormattedPasteDialog.jsx';
import { WordManuscriptDialog } from './WordManuscriptDialog.jsx';
import { isWordManuscript } from './wordManuscriptFormat.js';
import { FormatTextDialog } from './FormatTextDialog.jsx';
import { FileTrialDialog } from './FileTrialDialog.jsx';
import { IndexEntryDialog, indexAuthoringMessage } from './IndexEntryDialog.jsx';
import { IndexResult } from './IndexResult.jsx';
import { indexEntryRequest, indexPreviewTarget } from './indexAuthoring.js';
import { reviewPrintedIndex } from './indexNavigation.js';
import { ManuscriptDialog } from './ManuscriptDialog.jsx';
import { DiagnosticRepairDialog } from './DiagnosticRepairDialog.jsx';
import { CompilePackageDialog } from './CompilePackageDialog.jsx';
import { ProblemReportDialog } from './ProblemReportDialog.jsx';
import { latexProblemContext, latexProblemMetadata } from './problemReport.js';
import { StructureDialog } from './StructureDialog.jsx';
import { headingInsertionContext } from './structure.js';
import { anchorSection, sectionHistoryEntry, sectionSource, sectionUndo, undoBeforeChangedSection } from './sectionNavigation.js';
import { SectionContinuation } from './SectionContinuation.jsx';
import { ProjectFileName, ProjectRail } from './ProjectRail.jsx';
import { ProjectFileActivity, useProjectFileIntake } from './ProjectFileIntake.jsx';
import { CitationLinkDialog, ReferenceDialog } from './ReferenceDialog.jsx';
import { SubmissionDialog } from './SubmissionDialog.jsx';
import { LastPdfStamp, Preview } from './Preview.jsx';
import { LatexShortcutDialog } from './LatexShortcutDialog.jsx';
import { LatexToolFinder } from './LatexToolFinder.jsx';
import { latexHelpOptions, LatexHelpSection } from './LatexHelp.jsx';
import { LatexEditorTour } from './LatexEditorTour.jsx';
import { LatexLanguageNotice } from './LatexLanguageMenu.jsx';
import { formatLatexShortcut, latexShortcutHint, latexShortcutKeys, latexShortcutLabel, latexShortcutPlatform, latexShortcutText, runLatexShortcut } from './shortcuts.js';
import { searchMathChoices } from './mathPalette.js';
import { RoomOverlapNotice, ShareDialog } from './ProjectDialogs.jsx';
import { CompileEngineSuggestion, useCompileEngineSuggestion } from './CompileEngineSuggestion.jsx';
import { applyCompileEngineSuggestion, isCompileEngineIssue } from './compileEngineAdvice.js';
import { RoomMergeReview } from './RoomMergeReview.jsx';
import { initialProjectSearch, projectSearchPhrase, SearchProject } from './SearchProject.jsx';
import { Versions } from './Versions.jsx';
import { ReviewPackageDialog } from './ReviewPackageDialog.jsx';
import { ReviewProposalDialog } from './ReviewProposalDialog.jsx';
import { CloudProposalTrial } from './CloudProposalTrial.jsx';
import { ProjectCompilationSuccess } from './ProjectCompilationSuccess.jsx';
import { SharedCompilationPreview } from './SharedCompilationPreview.jsx';
import { canLinkProjectFolder } from './FolderReviewAccess.jsx';
import { FolderChangeNotice, useFolderChangeNotice } from './FolderChangeNotice.jsx';
import { DraftSaveNotice, LocalDraftStatus } from './DraftSaveNotice.jsx';
import { ReviewRecordsDialog } from './ReviewRecordsDialog.jsx';
import { makeReviewRecord } from './reviewRecord.js';
import { captureReviewComparison, retainReviewRecords } from './reviewRecordHistory.js';
import { reviewExchange } from './reviewExchange.js';
import { buildReviewProposal, reviewDiscussionChanges, reviewProposalPlan } from './reviewProposal.js';
import { useRecoveryJournal } from './useRecoveryJournal.js';
import { useCloudEntryPainted, useCloudEntryPreview } from './useCloudEntryPreview.js';
import { useDirectEdits } from './directEdits.js';
import { DirectEditList, DirectEditPopup, directEditMarks } from './DirectEditReview.jsx';
import { RoomNotice, useRoomActivity } from './RoomActivity.jsx';
import { useReviewQueue } from './useReviewQueue.js';
import { planVersionEvidence } from './local-version-evidence.js';
import { prepareCloudDraftRestore } from './cloudDraftRestore.js';
import { restorationPlan, restoreRevision, sameRevision } from './versionRecovery.js';
import { SourceEditor, TrialSourceFontSize } from './SourceEditor.jsx';
import { ProjectSyncStatus, SourceStatusBar } from './SourceStatusBar.jsx';
import { LiveSyntaxStatus, liveSyntaxIssueLabel } from './LiveSyntaxStatus.jsx';
import { sourceCompileDuration, sourceStatusText } from './sourceStatusCopy.js';
import { compileLabels, definitionCopy } from './editor-labels.js';
import { compilePackageSourceSwitchLabel, compileRuntimeDownloadLabel } from './compileFailureLabel.js';
import { sourceImageText, SourceImageDropHint, SourceImageNotice, SourceImageRenameDialog } from './SourceImageNotice.jsx';
import { prepareSourceImages, sourceImageGraphicx, sourceImagePlan } from './sourceImageIntake.js';
import { changeSourceImageHistory, isSourceImageHistoryItem, prepareSourceImageHistory } from './sourceImageHistory.js';
import { sourceImageRenamePlan } from './sourceImageRename.js';
import { SourceZoomControls } from './SourceZoom.jsx';
import { SourceSpellingReview, SourceSpellingStatus } from './SourceSpelling.jsx';
import { spellingCorrection, vocabularyLimit, vocabularyWord } from './spelling.js';
import { addSpellingWord, useSpellingProfile } from './spellingProfile.js';
import { useSourceSpelling } from './useSourceSpelling.js';
import { Review, useLocalReviewDrafts } from './Review.jsx';
import { exportIndexArchive, exportLocalDraft, exportProject, formatProjectEncodingError, localFilePath, localFiles, projectFolderDrop, sourceZipExcludesWorkbooks } from './archive.js';
import { canReplacePrivateAsset, materializeAccountPrivateAssets, needsPrivateAsset, replaceAccountPrivateAsset, stageAccountPrivateAssets } from './accountPrivateAssets.js';
import { isPrivateAssetReference, samePrivateAssetReference } from './privateAssetReference.js';
import { accountQuotaMessage } from './accountStorageQuota.js';
import { readAccountRoomAccess } from './accountRoom.js';
import { maxRoomUpdateBytes, roomFileSizeIssue } from './accountRoomLimits.js';
import { isSavedWorksheetEvidencePath, maxSavedWorksheetEvidenceBytes } from './savedWorksheetEvidence.js';
import { AccountMcpFileVisibility, useMcpFileVisibilityOwner } from './AccountMcpFileVisibility.jsx';
import { mcpFileVisibilityKind } from './accountMcpFileVisibility.js';
import { currentPrintedText } from './printedTextRevision.js';
import { findReferences, generatedTable, generatedTableAt, formattedReplacement, formatPrintedTarget, printedInsertionLocation, inlineTextCaret, isTableAsset, literalReplacement, literalTextRange, longtableRowLimit, mappedTextLine, plainText, renderedStructureAt, sourceLines, sourcePoint, visualStyleTarget, visualTarget } from './authoring.js';
import { clipboardTable, tableClipboard, tableClipboardRange } from './clipboardTable.js';
import { readClipboard } from './clipboard.js';
import { formattedClipboard, formattedPastePlan } from './formattedPaste.js';
import { formulaBoxesAt, formulaTarget } from './mathEditing.js';
import { formulaEditIssue, formulaEditPlan, formulaParameterCorrection, matchingMacroSource, sourceFormulaTarget, sourceProseTarget } from './compose.js';
import { checkRoomDestination, connectProject, roomConnectionIssue } from './collaboration.js';
import AccountReviewDialog, { ViewerCopyReview } from './AccountReviewDialog.jsx';
import { accountProjectsEnabled, liveRoomsEnabled, readCommandRecents, rememberProject, rememberedRoom, rememberRoom, saveCommandRecents } from './library.js';
import { privateRoomDraft } from './accountLocalDrafts.js';
import { rememberPaletteItem } from './commandPalette.js';
import { referenceAtCaret } from './referenceTools.js';
import { definitionTargets } from './definitionNavigation.js';
import { formattedReferenceIssue } from './referenceFormatBuild.js';
import { ReferenceFormatReview } from './ReferenceFormatReview.jsx';
import { bibliographyEntryLocation, linkedBibliographies, reviewBibliographyLink } from './bibtexLink.js';
import { createBibliographyReader } from './bibliographyClient.js';
import { addFiles, anchorComment, anchorSourceRange, applySourceEdit, applySourcePatches, bibliographyFile, compiledPdfFile, createProjectFolder, engineNames, exportReviews, fileByteLimit, fileCommentAnchors, fileSize, newId, projectDocuments, projectFilePath, projectMaps, projectPath, reanchorFileComments, resolveSourceRange, reviewThreadLimit, sameTypesetting, sameTypesettingOptions, snapshot, sourceUndoManager, textByteLimit, textFile, texFile, undoSourceBatch, usesSiglum, validateFiles, visualOrigin, withSourceUndo } from './project.js';
import { applyProjectTreePlan, planProjectTreeOperation } from './projectTreeOperations.js';
import { fileTreeCopy } from './fileTreeCopy.js';
import { projectAccessCopy } from '../app/projectAccessCopy.js';
import { planNewProjectFile } from './newProjectFile.js';
import { sampleFiles, sampleTitle } from './sample.js';
import { parseSyncTeX, pdfFormulaPlaces, pdfLineLocation, pdfLinePlaces, pdfLocation, reviewColumnFit } from './synctex.js';
import { RetainedCompilerContext, useCompile } from './useCompile.js';
import { useRetainedPreview } from './useRetainedPreview.js';
import { CompileDiagnosticQuestion } from './CompileDiagnosticQuestion.jsx';
import { compileDiagnosticCommentRange } from './compileReportDiagnostics.js';
import { compileDiagnosticQuestion, compileDiagnosticTranslator } from './diagnosticPresentation.js';
import { useProjectCompilationSuccess } from './useProjectCompilationSuccess.js';
import { useFileTrials } from './useFileTrials.js';
import { enableOffline, prepareFiguresOffline, prepareMathOffline } from './offline.js';
import { BibliographyRecovery } from './BibliographyRecovery.jsx';
import { EditorSettings, FileForm, IssuePanel, Settings } from './WorkbenchDialogs.jsx';
import { SavedCompileSharing, SavedCompileWithdrawal } from './SavedCompileSharing.jsx';
import { BrowserCompileSettings, useBrowserCompileSettings } from './BrowserCompileSettings.jsx';
import { AutomaticCompileSettings, useAutomaticCompilation } from './AutomaticCompileSettings.jsx';
import { compileSharedSavedPreview, currentManualCompilationProof, currentSummaryCapture } from './savedCompilationPreview.js';
import { clamp, sourceZoom, stepSourceZoom, useViewPreferences } from './viewPreferences.js';
import { runWorkbenchMenuAction, WorkbenchLayoutMenus, WorkbenchMenu, useWorkbenchLayoutCopy } from './WorkbenchLayoutMenus.jsx';
import { latexCollapsedRailWidth, latexDefaultRailWidth, latexDefaultReviewWidth, latexRailCollapseThresholds, latexRailWidths, latexReviewWidths,
  workbenchCenterLayout, workbenchCollapsedWidths, workbenchFocusOrder, workbenchLayout, workbenchLayoutPresets, workbenchResizeBounds, workbenchResizeWidths,
  workbenchResponsiveRails } from './workbenchLayout.js';
import { worksheetReviewHold } from './worksheetTable.js';
import { captureWorksheetBindings, prepareWorksheetBindingEdit } from './worksheetBindings.js';

const blankIssues = [];
const compileShortcutTipKey = 'strata.latex.compile-shortcut-tip.v1';
const packageRepairUndo = Symbol('package-repair-undo');
const demoProject = { title: sampleTitle, main: 'main.tex', engine: 'pdflatex', files: sampleFiles };
const loadLatexEvidence = createFeatureLoader('LatexEvidence', ['createLatexEvidence', 'prepareLatexEvidence', 'prepareLatexFormatting',
  'listLatexBibliographyCandidates', 'prepareBibliographyCleanup', 'bibliographyTrialMatches', 'prepareLatexChart', 'prepareLatexTable',
  'prepareLatexPublication', 'prepareLatexReviewArchive', 'locateLatexReview', 'locateCloudEvidencePassage', 'latexSelectionEvidence', 'LatexEvidence'],
  () => import('./LatexEvidence.jsx'));
const loadProjectSharing = accountProjectsEnabled
  ? createFeatureLoader('ProjectSharing', ['RoomShareProjectDialog', 'LocalCloudShareDialog'], () => import('./AccountInvitationDialogs.jsx')) : null;
const loadCloudVersionHistory = createFeatureLoader('CloudVersionHistory', ['CloudVersionHistory'],
  () => import('./CloudVersionHistory.jsx'));

function CloudHistoryEntry(props) {
  const { t } = useLanguage();
  const [View, setView] = useState(null);
  const [attempt, setAttempt] = useState(0);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    const controller = new AbortController();
    loadCloudVersionHistory(controller.signal).then(({ CloudVersionHistory }) => {
      if (!controller.signal.aborted) setView(() => CloudVersionHistory);
    }, () => { if (!controller.signal.aborted) setFailed(true); });
    return () => controller.abort();
  }, [attempt]);
  return View ? <View {...props} /> : <Dialog title={t('版本历史', 'Version history')} dismiss={props.dismiss}>
    {failed ? <Button onClick={() => { setFailed(false); setAttempt(value => value + 1); }}>{t('重试', 'Retry')}</Button>
      : <Loader>{t('正在读取保存版本…', 'Loading saved versions…')}</Loader>}
  </Dialog>;
}

function ProjectSharing({ room, initialApps, doc, title, draftSlot, copySlot, localDraftId, dismiss, openCloudCopy, openAccountProjects, importedReviewData }) {
  const { t } = useLanguage();
  const [View, setView] = useState(null);
  const [attempt, setAttempt] = useState(0);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    const controller = new AbortController();
    loadProjectSharing(controller.signal).then(({ RoomShareProjectDialog, LocalCloudShareDialog }) => {
      if (!controller.signal.aborted) setView(() => room ? RoomShareProjectDialog : LocalCloudShareDialog);
    }, () => { if (!controller.signal.aborted) setFailed(true); });
    return () => controller.abort();
  }, [attempt, room]);
  return View ? <View room={room} initialApps={initialApps} doc={doc} title={title} draftSlot={draftSlot} copySlot={copySlot} localDraftId={localDraftId} dismiss={dismiss}
    openCloudCopy={openCloudCopy} openAccountProjects={openAccountProjects} importedReviewData={importedReviewData} /> :
    <Dialog title={t('分享项目', 'Share project')} dismiss={dismiss}>
      {failed ? <>
        <p role="alert">{t('未能打开项目分享。', 'Could not open project sharing.')}</p>
        <Button onClick={() => { setFailed(false); setAttempt((value) => value + 1); }}>{t('重试', 'Retry')}</Button>
      </> : <Loader>{t('正在打开项目分享…', 'Opening project sharing…')}</Loader>}
    </Dialog>;
}

function mediaStore(query) {
  return [
    (listener) => {
      const media = matchMedia(query);
      media.addEventListener('change', listener);
      return () => media.removeEventListener('change', listener);
    },
    () => matchMedia(query).matches,
    () => false,
  ];
}

const singlePane = mediaStore('(max-width: 900px)');
// Review commands can outlive a render, particularly during a worksheet selection.
const [, usesSinglePane] = singlePane;
const desktopToolbar = mediaStore('(min-width: 901px) and (pointer: fine)');
const phoneToolbar = mediaStore('(max-width: 620px)');

function caretPdfLocation(build, { path, line, column }, follow, locateFormula) {
  const source = build?.project.files[path];
  if (typeof source !== 'string' || !build.map) return null;
  const locate = follow || pdfLineLocation;
  const rows = follow || build.project.engine === 'xelatex' ? sourceLines(source) : [];
  if (follow && !rows[line - 1]?.code.trim()) return null;
  const mapped = build.map.lines.get(path);
  const formula = formulaBoxesAt(source, line, column, mapped, { includePrintedOccurrences: Boolean(locateFormula) });
  if (formula) return (locateFormula || locate)(formula);
  const exact = locate(mapped?.get(line));
  if (exact) return exact;
  if (build.project.engine === 'xelatex') {
    const deferred = plainText(rows[line - 1]?.code) && mappedTextLine(rows, line + 1) === line && locate(mapped?.get(line + 1));
    if (deferred) return deferred;
  }
  return follow ? null : pdfLocation(build.map, path, line);
}

function closestRecordedPlace(places, pick) {
  return pick?.(places) || places[0];
}

function printedCaretPlaces(build, point, locate) {
  const select = (places) => places.length ? { places, location: locate?.(places, closestRecordedPlace) || places[0] } : null;
  return caretPdfLocation(build, point, (records) => select(pdfLinePlaces(records)),
    (records) => select(pdfFormulaPlaces(records)));
}

function prepareMath(engine, signal) {
  return usesSiglum(engine) ? enableOffline().then(() => prepareMathOffline(signal)) : Promise.resolve();
}

function prepareFigures(engine, signal) {
  return usesSiglum(engine) ? enableOffline().then(() => prepareFiguresOffline(signal)) : Promise.resolve();
}

function filename(title) {
  return previewPrefix((title || 'LaTeX').replace(/[<>:"/\\|?*\u0000-\u001f]/g, '-').trim(), 100) || 'LaTeX';
}

function setDragTrackWidth(style, property, width) {
  const pixels = width + 'px';
  if (style.getPropertyValue(property) !== pixels) style.setProperty(property, pixels);
}

function pickedPdfSource(compiled, candidates, { text }) {
  const hasText = Boolean(text.trim());
  const exact = hasText && compiled.engine === 'xelatex' &&
    (visualTarget(compiled.files, candidates, text) || formulaTarget(compiled.files, candidates));
  // On bare paper, use a recorded image hit or small slop around recorded text.
  const nearby = hasText ? candidates[0] : candidates.find(({ kind, horizontal, vertical }) =>
    kind === 'figure' || kind === 'x' && horizontal <= 8 && vertical <= 3);
  return exact || nearby;
}

function useProject(doc) {
  const [model, setModel] = useState(() => snapshot(doc));
  useEffect(() => {
    const update = () => setModel(snapshot(doc));
    doc.on('update', update);
    return () => doc.off('update', update);
  }, [doc]);
  return model;
}

function useExample(enabled) {
  const [example, setExample] = useState(null);
  useEffect(() => {
    if (!enabled) return;
    const controller = new AbortController();
    const signal = controller.signal;
    Promise.all([
      fetch('./sample.pdf', { signal }).then((response) => { if (response.ok) return response.blob(); throw new Error('No sample PDF'); }),
      fetch('./sample.synctex', { signal }).then((response) => response.ok ? response.text() : ''),
    ]).then(([pdf, sync]) => {
      if (!signal.aborted) setExample({ project: demoProject, pdf, map: parseSyncTeX(sync, sampleFiles, 'main.tex'), sample: true });
    }).catch(() => {});
    return () => controller.abort();
  }, [enabled]);
  return example;
}

function BinaryFile({ path, data, onDownload, onConvert, onAppendix, loadPreview, previewRequestKey, previewProof }) {
  const { t, locale } = useLanguage();
  const [read, setRead] = useState(null);
  const [range, setRange] = useState(null);
  const [preview, setPreview] = useState(null);
  const previewRequest = useRef(null);
  useEffect(() => () => previewRequest.current?.abort(), [data, previewProof]);
  const privateFile = isPrivateAssetReference(data);
  const previewState = preview?.asset === data && preview.proof === previewProof ? preview : null;
  const previewBytes = privateFile ? previewState?.bytes : data;
  const copy = figureMediaCopy(locale);
  const previewType = figureMime(path);
  const media = useMemo(() => previewType && previewBytes instanceof Uint8Array
    ? new File([previewBytes], path, { type: previewType }) : null, [path, previewBytes, previewType]);
  const converted = useFigurePng(media);

  async function openPreview() {
    previewRequest.current?.abort();
    const request = new AbortController();
    previewRequest.current = request;
    const target = { asset: data, proof: previewProof };
    setPreview({ ...target, loading: true, received: 0 });
    try {
      const bytes = await loadPreview(path, data, request.signal, ({ value }) => {
        if (!request.signal.aborted) setPreview({ ...target, loading: true, received: value });
      });
      if (!request.signal.aborted) setPreview({ ...target, bytes });
    } catch {
      if (!request.signal.aborted) setPreview({ ...target, error: true });
    }
  }

  // Only a file-tree activation requests bytes. A room opening, a restored
  // selection or a peer's replacement must not start a background download.
  const previewSelection = useEffectEvent(() => {
    if (privateFile && previewType && loadPreview && !media && !previewState?.loading) void openPreview();
  });
  useEffect(() => {
    if (previewRequestKey) previewSelection();
  }, [previewRequestKey]);

  const pdf = media?.type === 'application/pdf' ? media : null;
  const url = useBlobUrl(pdf ? null : convertFigure(path) ? converted?.png : media);
  const total = pdf && read?.file === pdf ? read.total : 0;
  const requestedPages = range ?? (total === 1 ? '1' : '1-' + total);
  const pages = total ? pageSelection(requestedPages, total) : null;
  return <div className="latex-binary">
    {pdf ? <PdfFigurePreview file={pdf} browse onReady={setRead} /> : url ? <img src={url} alt={path} /> : <FileText size={40} strokeWidth={1.2} />}
    <div className="latex-binary-caption">
      <strong><bdi>{path}</bdi></strong>
      <span>{sizeLabel(fileSize(data), locale)}</span>
    </div>
    {previewState?.loading && <div className="latex-binary-progress">
      <label>{t('正在读取预览…', 'Loading preview…')}
        <progress value={previewState.received} max={data.bytes} />
      </label>
      <span>{sizeLabel(previewState.received, locale)} / {sizeLabel(data.bytes, locale)}</span>
    </div>}
    {previewState?.error && <p role="alert">{t('无法预览此附件。', 'Could not preview this attachment.')}</p>}
    {epsFigure(path) && <p role="status">{copy.eps}</p>}
    {media && convertFigure(path) && (!converted ? <Loader /> : converted.failed ? <p role="alert">{copy.unavailable}</p> :
      /\.(?:tiff?|gif|webp)$/iu.test(path) && <p>{copy.first}</p>)}
    <div className="latex-binary-actions">
      {onConvert && converted?.png && <Button onClick={() => onConvert(converted.png)}>{copy.convert}</Button>}
      {loadPreview && privateFile && previewType && !media && (previewState?.loading
        ? <Button onClick={() => { previewRequest.current?.abort(); setPreview(null); }}>{t('取消', 'Cancel')}</Button>
        : <Button icon={ScanEye} onClick={openPreview}>{previewState?.error ? t('重试', 'Retry') : t('读取预览', 'Load preview')}</Button>)}
      <Button icon={ArrowDownToLine} onClick={onDownload}>{t('下载文件', 'Download file')}</Button>
    </div>
    {onAppendix && total > 0 && <form className="latex-appendix-pages" onSubmit={(event) => {
      event.preventDefault();
      if (pages) onAppendix(path, pages);
    }}>
      <label>{t('页码', 'Pages')} <input dir="ltr" value={requestedPages} maxLength={512} aria-invalid={pages ? undefined : true}
        placeholder={t('页码，如 1, 3-5', 'Pages, e.g. 1, 3-5')} onChange={(event) => setRange(event.target.value)} /></label>
      <Button type="submit" disabled={!pages}>{t('作为 PDF 附录插入', 'Insert as PDF appendix')}</Button>
    </form>}
  </div>;
}

function dismissToolMenus(shell, target = null) {
  for (const menu of shell.querySelectorAll('details.latex-menu[open]')) {
    if (!menu.contains(target)) menu.open = false;
  }
}

function dismissToolMenusOnEscape(event) {
  if (event.key !== 'Escape' || event.defaultPrevented || isCompositionKey(event) ||
    event.target.closest?.('dialog[open], .latex-review-delivery[data-open]')) return;
  const menu = [...event.currentTarget.querySelectorAll('details.latex-menu[open]')].find((item) => item.getClientRects().length);
  if (!menu) return;
  event.preventDefault();
  event.stopPropagation();
  dismissToolMenus(event.currentTarget);
  menu.querySelector('summary')?.focus({ preventScroll: true });
}

export function Workbench({ session, initialRoom, accountRoom, onLeaveAccountRoom, onSignedOut, onProjects, onNewProject, onImport, onChooseProjectFile, onImportOverleaf, onImportFolder, openCopy, onJoinRoom, returned, readReturn,
  report, reportRoomRecoveryFailure, notice, guestDraftNotice, onRejoinRoom, roomRejoinNotice, onLanguage, openingProject, importActivity, accountCatalogOpen, accountRecoveryReadOnly, accountRoomResume,
  onOpenRoomAccountProjects, onOpenCloudCopy, shareDraft,
  editorTourPreference, editorTourBlocked, openEditorGuide, theme }) {
  const { language, locale, direction, t, formatNumber } = useLanguage();
  const findProjectLabel = projectSearchPhrase(locale, 'Find in project');
  const peekPdfLabel = latexShortcutText(locale, 'Peek at PDF') ?? t(...latexShortcutLabel('source-pdf-peek'));
  const actionTooltip = useActionTooltip();
  const narrow = useSyncExternalStore(...singlePane);
  const desktopPreview = useSyncExternalStore(...desktopToolbar);
  const phone = useSyncExternalStore(...phoneToolbar);
  const { doc, id } = session;
  const cloudShareCopy = useRef(null);
  // A disconnected room draft belongs to its original project. Rejoin it before sharing.
  const disconnectedProject = !accountRoom && (accountRoomResume || privateRoomDraft(session.localDraftAccess));
  const memberApps = accountRoom?.project.role === 'editor' && accountRoom.project.sharedAccess !== true;
  const canShareProject = loadProjectSharing && !disconnectedProject && (!accountRoom || accountRoom.project.role === 'owner' || memberApps);
  const project = useProject(doc);
  const bibliography = useMemo(createBibliographyReader, [doc]);
  useEffect(() => bibliography.clear, [bibliography]);
  useEffect(() => { bibliography.invalidate(project.files); }, [bibliography, project.files]);
  const { files, settings, comments } = projectMaps(doc);
  const currentExchange = reviewExchange(settings.get('reviewExchange'));
  const reviewRequest = currentExchange?.kind === 'request' ? currentExchange : null;
  // Keep reading the same source even when another editor moves it and reuses its old path.
  const [openedFile, setOpenedFile] = useState(() => {
    const path = session.toolLaunch?.path ?? project.main;
    return { path, value: files.get(path) };
  });
  function setPath(path, preview = false) {
    setOpenedFile({ path, value: files.get(path), preview });
  }
  const [selection, setSelection] = useState(() => ({ path: project.main, line: 1, column: 1 }));
  const [sourceComposing, setSourceComposing] = useState(false);
  const [focus, setFocus] = useState(null);
  const [tab, setTab] = useState('source');
  const [layoutView, setLayout] = useState('split');
  const [focusDesk, setFocusDesk] = useState(null);
  const focusDeskExit = useRef(null);
  const focusDeskLauncher = useRef(null);
  const focusDeskOpen = Boolean(focusDesk);
  const focusedDesk = !narrow && focusDeskOpen;
  const compactSourceToolbar = phone || (!narrow && !focusedDesk);
  const sourceCollapsed = !focusedDesk && layoutView === 'source-collapsed';
  const layout = focusedDesk ? 'split' : sourceCollapsed ? 'pdf' : layoutView;
  const sideRailsHidden = !narrow && (focusedDesk || layoutView === 'source' || layoutView === 'pdf');
  const layoutCopy = useWorkbenchLayoutCopy();
  const assistantCopy = assistantReviewCopy(locale);
  const [view, setView] = useViewPreferences();
  const editorZoom = sourceZoom(view);
  const requestedSourceZoom = useRef(editorZoom.percent);
  const [workbenchWidth, setWorkbenchWidth] = useState(0);
  const [railReveal, setRailReveal] = useState(null);
  const [railMotion, setRailMotion] = useState(false);
  const [paneFocus, setPaneFocus] = useState(null);
  const lastPaneFocus = useRef(null);
  const hiddenRailFocus = useRef(null);
  const previousRailLayout = useRef(null);
  const [projectRailMode, setProjectRailMode] = useState('files');
  const [reviewCollapsed, setReviewCollapsed] = useState(false);
  const [reviewStripInfo, setReviewStripInfo] = useState(null);
  const paneIds = useId();
  const [modal, setModal] = useState(() => {
    const file = session.toolLaunch?.file;
    if (!file) return null;
    const path = project.main;
    const compiled = snapshot(doc);
    // Start citations in the body of the new blank article, not before its preamble.
    const text = project.files[path];
    const from = text.indexOf('\\begin{document}\n') + '\\begin{document}\n'.length;
    return { type: 'references', file, compiled, target: { path, from, to: from, ...sourcePoint(text, from) },
      anchor: Y.createRelativePositionFromTypeIndex(files.get(path), from) };
  });
  const [editorTour, setEditorTour] = useState(null);
  const [sourceImageReceipt, setSourceImageReceipt] = useState(null);
  const [sourceImageDragCount, setSourceImageDragCount] = useState(0);
  const [sourceImageBusy, setSourceImageBusy] = useState(null);
  const sourceImageJob = useRef(null);
  const [openedCloudReview, setOpenedCloudReview] = useState(false);
  const [reviewDock, setReviewDock] = useState(null);
  const cloudCommentBlock = useRef(null);
  const heldSelection = useRef(null);
  const dockSelection = reviewDock?.anchor;
  useEffect(() => () => dockSelection?.close(), [dockSelection]);
  useEffect(() => () => heldSelection.current?.close(), [doc]);
  const [sourceReviewComments, setSourceReviewComments] = useState(null);
  const cloudReviewAvailable = accountProjectsEnabled && Boolean(accountRoom) && accountRoom.project.sharedAccess !== true;
  const reviewOpen = !sideRailsHidden && Boolean(cloudReviewAvailable && reviewDock);
  const roomConnection = accountRoom?.connection;
  const requestedLayout = { ...view, layout, narrow, reviewOpen, reviewCollapsed, sideRailsHidden };
  const automaticRails = workbenchResponsiveRails(workbenchWidth, requestedLayout);
  const reveal = automaticRails[railReveal?.pane] && railReveal.connection === roomConnection ? railReveal : null;
  const responsiveRails = reveal ? workbenchResponsiveRails(workbenchWidth, requestedLayout, reveal.pane) : automaticRails;
  const projectAutoCollapsed = responsiveRails.project;
  const reviewAutoCollapsed = responsiveRails.review;
  const projectCollapsed = !view.railOpen || projectAutoCollapsed;
  const reviewRailCollapsed = reviewCollapsed || reviewAutoCollapsed;
  const centerLayout = workbenchCenterLayout(workbenchWidth, { ...requestedLayout, reviewCollapsed: reviewRailCollapsed });
  const reviewBesideSource = centerLayout !== layout;
  const responsiveLayout = Boolean(reviewBesideSource || reveal || projectAutoCollapsed || reviewAutoCollapsed);
  const layoutInput = { ...requestedLayout, layout: centerLayout, reviewBesideSource, railCollapsed: projectCollapsed, reviewCollapsed: reviewRailCollapsed,
    rail: reveal?.pane === 'project' ? reveal.width ?? view.rail : view.rail,
    reviewWidth: reveal?.pane === 'review' ? reveal.width ?? view.reviewWidth : view.reviewWidth,
    split: focusedDesk ? focusDesk.split : view.split };
  const paneLayout = workbenchLayout(workbenchWidth || 1440, layoutInput);
  const worksheetView = useRef(null);
  worksheetView.current = {
    room: cloudReviewAvailable && accountRoom.project.role === 'owner' && !openingProject && !accountCatalogOpen ? accountRoom : null,
    returnTab: tab === 'review' ? reviewDock?.returnTab ?? 'pdf' : tab,
  };
  const [fileVisibilityOwner, checkFileVisibility] = useMcpFileVisibilityOwner(cloudReviewAvailable ? accountRoom : null);
  const currentSourceReview = cloudReviewAvailable && sourceReviewComments?.connection === accountRoom.connection ? sourceReviewComments : null;
  const cloudEntryPainted = useCloudEntryPainted(cloudReviewAvailable ? accountRoom : null);
  const reviewQueue = useReviewQueue(cloudReviewAvailable ? accountRoom : null, cloudEntryPainted);
  const activity = useRoomActivity(cloudReviewAvailable ? accountRoom : null, reviewQueue);
  const capability = reviewQueue.capability;
  const resumeThreads = Boolean(capability?.hasReviewThreads);
  const reviewMounted = openedCloudReview || resumeThreads;
  const edits = useDirectEdits({
    projectId: accountRoom?.project.id, connection: roomConnection, checkpointOwner: capability?.checkpointOwner,
    enabled: Boolean(cloudEntryPainted && capability?.directEdits && ['owner', 'editor'].includes(accountRoom?.project.role)),
    revision: accountRoom?.saver?.getState().revision,
  });
  const [editPopup, setEditPopup] = useState(null);
  const closeEdit = useCallback((restoreFocus = false) => {
    setEditPopup(null);
    if (restoreFocus === true) editor.current?.focus();
  }, []);
  const sourceComments = reviewMounted ? currentSourceReview : activity.marks;
  const sourceMarks = useMemo(() => {
    if (!edits.changes.length) return sourceComments;
    const valid = () => roomConnection?.getStatus() === 'synced' &&
      roomConnection.checkpoint.getCapability() === capability && !roomConnection.checkpoint.hasSessionChanged();
    return {
      threads: [...directEditMarks(edits.changes, t), ...(sourceComments?.threads ?? [])],
      isCurrent: valid,
      isCurrentMark: thread => thread.direct || (sourceComments?.isCurrent() && sourceComments.isCurrentMark(thread)),
    };
  }, [sourceComments, edits.changes, roomConnection, capability, t]);
  const reviewCount = activity.unread.length + reviewQueue.count + edits.changes.length;
  const reviewDescription = [
    edits.changes.length && t('AI 改稿', 'AI edits') + ' · ' + formatNumber(edits.changes.length),
    activity.unread.length && t('未读批注 · {count}', 'Unread comments · {count}', { count: formatNumber(activity.unread.length) }),
    reviewQueue.count && t('待我决定 · {count}', 'Awaiting my decision · {count}', { count: formatNumber(reviewQueue.count) }),
  ].filter(Boolean).join(' · ') || undefined;
  const [reviewLauncher, focusReviewLauncher] = useFocusRequest();
  const [reviewHeading, focusReviewHeading] = useFocusRequest();
  const [pdfNavigation, setPdfNavigation] = useState(null);
  const [toolLauncher, focusToolLauncher] = useFocusRequest();
  const [helpLauncher, focusHelpLauncher] = useFocusRequest({ preventScroll: true });
  const [toolReturnTarget, focusToolReturnTarget] = useFocusRequest({ preventScroll: true });
  const paletteRecents = useRef([]);
  const [shortcutReturnTarget, focusShortcutReturnTarget] = useFocusRequest({ preventScroll: true });
  const [packageVisit, setPackageVisit] = useState(null);
  const packageReview = modal?.type === 'compile-package' ? modal : packageVisit;
  useAbortAction(modal?.decision?.retracted, () => { closeModal(); modal.restore?.(); });
  const [searchDraft, setSearchDraft] = useState(initialProjectSearch);
  const [projectSearchField, focusProjectSearch] = useFocusRequest({ preventScroll: true });
  const [searchReturnTarget, focusSearchReturnTarget] = useFocusRequest({ preventScroll: true });
  const searchReturn = useRef(null);
  const [replacementReceipt, setReplacementReceipt] = useState(null);
  const currentReplacement = replacementReceipt?.doc === doc ? replacementReceipt : null;
  useLayoutEffect(() => {
    if (!currentReplacement) return;
    const { history, item, targets, validity } = currentReplacement;
    function retire() {
      validity.current = false;
      setReplacementReceipt(current => current === currentReplacement ? null : current);
    }
    function check() {
      if (history.undoStack.at(-1) !== item || targets.some(({ path, text }) => files.get(path) !== text)) retire();
    }
    for (const { text } of targets) text.observe(retire);
    files.observe(check);
    const events = ['stack-item-added', 'stack-item-popped', 'stack-cleared', 'stack-item-updated'];
    for (const event of events) history.on(event, check);
    check();
    if (targets.some(({ text, after }) => text.toString() !== after)) retire();
    return () => {
      for (const { text } of targets) text.unobserve(retire);
      files.unobserve(check);
      for (const event of events) history.off(event, check);
    };
  }, [currentReplacement, files]);
  const [manuscriptView, setManuscriptView] = useState('checks');
  const [spellingChoice, setSpellingChoice] = useState(null);
  const [liveSyntaxReport, setLiveSyntaxReport] = useState(null);
  const spellingPreferences = useSpellingProfile();
  const [referenceVisit, setReferenceVisit] = useState(null);
  const [definitionVisit, setDefinitionVisit] = useState(null);
  const [definitionDestination, setDefinitionDestination] = useState(null);
  const definitionWords = definitionCopy[webLocale(locale).id] ?? definitionCopy.en;
  const definitionText = (key) => definitionWords[key] ?? key;
  const [unsavedReviewRecords, setUnsavedReviewRecords] = useState([]);
  const { externalPackages } = view;
  const [includeExample] = useState(() => sameTypesetting(project, demoProject));
  const [previewMode, setPreviewMode] = useState(null);
  const [inline, setInline] = useState(null);
  const [storedHighlight, setStoredHighlight] = useState(null);
  const [refreshText, setRefreshText] = useState(null);
  const [sourceRecovery, setSourceRecovery] = useState(null);
  const [section, setSection] = useState(null);
  const [sectionPrint, setSectionPrint] = useState(null);
  const [indexVisit, setIndexVisit] = useState(null);
  const [indexPrint, setIndexPrint] = useState(null);
  const [indexView, setIndexView] = useState(null);
  const [previewFocus, setPreviewFocus] = useState(0);
  const [evidence, setEvidence] = useState(null);
  const publicationDraft = useMemo(() => createPublicationDraft(session.reviewEvidence), [doc, session.reviewEvidence]);
  const publicationNotes = useSyncExternalStore(publicationDraft.subscribe, publicationDraft.snapshot);
  const versionEvidencePlan = useCallback((draft) => planVersionEvidence(draft, doc, files, publicationDraft.snapshot()),
    [doc, files, publicationDraft]);
  const publicationControl = useRef(null);
  const [publicationFind, setPublicationFind] = useState(null);
  const [publicationButton, focusPublication] = useFocusRequest();
  const [exportMenu, focusExportMenu] = useFocusRequest();
  const [archiveProgress, setArchiveProgress] = useState(null);
  const latestArchive = useRef(null);
  useLayoutEffect(() => {
    setArchiveProgress(null);
    return () => latestArchive.current?.abort();
  }, [doc, accountRoom?.connection]);
  const [evidenceMark, setEvidenceMark] = useState(null);
  const [evidenceSide, setEvidenceSide] = useState('left');
  const evidenceControl = useRef(null);
  const evidenceBoundary = useRef(null);
  const evidenceCount = useRef(0);
  const pendingSectionView = useRef(null);
  const pendingPdfPeek = useRef(null);
  const [inspection, setInspection] = useState(null);
  const [showIssues, setShowIssues] = useState(false);
  const [diagnosticRequest, setDiagnosticRequest] = useState(null);
  const [problemReport, setProblemReport] = useState(null);
  const [room, setRoom] = useState(null);
  const [awareness, setAwareness] = useState(null);
  const [roomVersion, setRoomVersion] = useState(0);
  const [roomOverlap, setRoomOverlap] = useState(null);
  const [name, setName] = useState(initialRoom?.name || '');
  const localReviewDrafts = useLocalReviewDrafts(doc, name, session.localDraftAccess?.accountDraftOwner);
  const relay = useRef(null);
  const upload = useRef(null);
  const uploadChoice = useRef(null);
  const uploadLauncher = useRef(null);
  const replacementUpload = useRef(null);
  const replacementChoice = useRef(null);
  const assetUpload = useRef(null);
  const fileOperation = useRef(null);
  const projectList = useRef(null);
  const AccountRoomPanel = accountRoom?.Panel;
  const accountRoomDetails = useRef(null);
  const [layoutLauncher, focusLayoutLauncher] = useFocusRequest();
  const [insertMenuLauncher, focusInsertMenuLauncher] = useFocusRequest();
  const [templateLauncher, focusTemplateLauncher] = useFocusRequest();
  const [manuscriptLauncher, focusManuscriptLauncher] = useFocusRequest();
  const [diagnosticsHeading, focusDiagnostics] = useFocusRequest();
  const [projectCompilationResult, focusProjectCompilationResult] = useFocusRequest();
  const [packageLauncher, focusPackageLauncher] = useFocusRequest();
  const packageSession = useRef(0);
  const workbench = useRef(null);
  const centerPanes = useRef(null);
  const resizeLayout = useRef(null);
  const pendingResizeCommit = useRef(false);
  const railMotionTimer = useRef(null);
  const projectStripLaunch = useRef(null);
  const reviewStripLaunch = useRef(null);
  const seenAiReply = useRef(null);
  const previewPane = useRef(null);
  const followLocator = useRef(null);
  const previewPosition = useRef(null);
  const followRequest = useRef(null);
  const editor = useRef(null);
  const managers = useRef(new Map());
  const fileViews = useRef(new WeakMap());
  const lastTrialFile = useRef(null);
  const [trialLauncher, focusTrialLauncher] = useFocusRequest();
  const [sourceTrialLauncher, focusSourceTrialLauncher] = useFocusRequest();
  const [pinnedTrialLauncher, focusPinnedTrialLauncher] = useFocusRequest();
  const [fileActions, focusFileActions] = useFocusRequest();
  const [shareLauncher, focusShare] = useFocusRequest();
  const example = useExample(includeExample);
  const readDiagnosticSource = useCallback(() => !openingProject && !doc.isDestroyed ? snapshot(doc) : null, [doc, openingProject]);
  const captureWorksheetVersion = useCallback((data) => captureWorksheetBindings(doc, data.files), [doc]);
  const subscribeAttachments = useCallback((listener) => accountRoom?.connection.checkpoint.subscribe(listener) ?? (() => {}),
    [accountRoom]);
  const getAttachmentCapability = useCallback(() => accountRoom?.connection.checkpoint.getCapability(), [accountRoom]);
  const attachmentCapability = useSyncExternalStore(subscribeAttachments, getAttachmentCapability, () => undefined);
  const historyOwner = accountRoom?.project.role === 'owner' && accountRoom.project.sharedAccess !== true;
  const historyProjectId = historyOwner && attachmentCapability?.retainedDownloads === true && accountRoom.project.id;
  const historyCheckpointOwner = historyProjectId && attachmentCapability?.checkpointOwner;
  const historyOpen = modal?.type === 'cloud-version-history' && historyCheckpointOwner &&
    modal.projectId === historyProjectId && modal.checkpointOwner === historyCheckpointOwner;
  useEffect(() => {
    if (modal?.type === 'cloud-version-history' && !historyOpen) setModal(null);
  }, [historyOpen, modal?.type]);
  const privateAttachments = attachmentCapability?.privateAssets === true;
  const subscribeRoomIssue = useCallback(listener => accountRoom?.connection.subscribe(listener) ?? (() => {}), [accountRoom]);
  const roomIssue = useSyncExternalStore(subscribeRoomIssue, () => accountRoom?.connection.getIssue(), () => null);
  const cloudRestoreRoom = historyOpen && attachmentCapability.restoreSyncVersion === 1 && session.persistent && !openingProject && !accountCatalogOpen &&
    !accountRecoveryReadOnly && roomIssue !== 'project-recovery-read-only' ? accountRoom : null;
  const cloudRestoreScope = useRef(null);
  useLayoutEffect(() => {
    if (!cloudRestoreRoom) return;
    cloudRestoreScope.current = { room: cloudRestoreRoom, doc, projectId: historyProjectId, owner: historyCheckpointOwner };
    return () => { cloudRestoreScope.current = null; };
  }, [cloudRestoreRoom, doc, historyProjectId, historyCheckpointOwner, session]);
  const hasWorkbook = sourceZipExcludesWorkbooks(project.files);
  const sourceZipLabel = t('下载源码 ZIP', 'Download source ZIP');
  const sourceZipHint = hasWorkbook ? t('不含 Excel 原文件', 'Excludes original Excel files') : undefined;
  const reviewZipHint = hasWorkbook ? t('含 Excel 原文件', 'Includes original Excel files') : undefined;
  const privateSourceUnavailable = (accountRecoveryReadOnly || roomIssue === 'project-recovery-read-only') &&
    Object.values(project.files).some(isPrivateAssetReference);
  const canReplacePrivateAttachment = privateAttachments && attachmentCapability.privateAssetReplacement === true &&
    !openingProject && cloudReviewAvailable &&
    ['owner', 'editor'].includes(accountRoom.project.role) && accountRoom.connection.getStatus() === 'synced';
  const materializeAttachments = useCallback((draft, options) => materializeAccountPrivateAssets(accountRoom, draft, options),
    [accountRoom]);
  const getBibliographyCache = useCallback(() => {
    const { localDraftAccess, draft } = session;
    if (!session.persistent || !draft || doc.isDestroyed || openingProject || accountRoom || initialRoom || relay.current ||
        session.roomBase || rememberedRoom(id) || session.cloudCopyRevision || session.cloudCopyReview ||
        privateRoomDraft(localDraftAccess) || localDraftAccess?.sharedGuestRoom || localDraftAccess?.sharedLinkCopy ||
        ['opening', 'unavailable', 'deleted'].includes(draft.snapshot())) return null;
    return session.bibliographyCache;
  }, [session, doc, openingProject, accountRoom, initialRoom, id]);
  const retained = useRetainedPreview(session, project, accountRoom,
    Boolean(openingProject || accountRecoveryReadOnly || initialRoom || room || session.roomBase || rememberedRoom(id)));
  const compile = useCompile(project, externalPackages, view.autoCompile && !retained.restoring && !retained.matches,
    readDiagnosticSource, captureWorksheetVersion, {
    materializeProject: materializeAttachments,
    getBibliographyCache,
    retainPreview: retained.remember,
    startManual: () => startCompile(),
    captureSavedCompile,
    manualScope: openingProject ? null : (accountRoom?.connection ?? relay.current ?? doc),
  });
  const retainedCompiler = useContext(RetainedCompilerContext);
  const { compileHistorical } = compile;
  useLayoutEffect(() => {
    if (!retainedCompiler) return;
    retainedCompiler.workbench = compileHistorical;
    return () => {
      if (retainedCompiler.workbench === compileHistorical) retainedCompiler.workbench = null;
    };
  }, [compileHistorical, retainedCompiler]);
  const diagnosticProject = compile.collectedProject ?? compile.publishedBuild?.project;
  const detectedEngine = useCompileEngineSuggestion(project, doc, sourceComposing);
  const switchCompileEngine = openingProject || accountRecoveryReadOnly || roomIssue === 'project-recovery-read-only' ||
    accountRoom && !['owner', 'editor'].includes(accountRoom.project.role) ? undefined : (suggestion, failedProject) => {
      if (compile.foregroundBusy() || !applyCompileEngineSuggestion(doc, suggestion, failedProject)) return false;
      compileButtonRef.current?.focus({ preventScroll: true });
      void startCompile();
      return true;
    };
  const [savedCompilation, setSavedCompilation] = useState(null);
  const compilationRoom = cloudReviewAvailable && !openingProject ? accountRoom : null;
  const browserCompileSettings = useBrowserCompileSettings(compilationRoom, compile.compileLocalTrial, compile.idle);
  const summaryCandidate = savedCompilation?.room === compilationRoom && savedCompilation?.build === compile.publishedBuild
    ? savedCompilation : null;
  const retrySummary = useAutomaticCompilation(compilationRoom, doc, summaryCandidate);
  const currentCompilation = summaryCandidate?.proof.summaryOnly ? null : summaryCandidate;
  const reportableCompilation = currentCompilation?.build.result ? currentCompilation.proof : null;
  const failedCompilation = !compile.task && compile.failed && currentCompilation?.build.project === diagnosticProject &&
    sameTypesetting(diagnosticProject, project) ? currentCompilation.proof : null;
  const subscribeCompilationProof = useCallback((listener) => {
    if (!failedCompilation) return () => {};
    const { connection, saver } = compilationRoom;
    const stopSave = saver.subscribe(listener);
    const stopRoom = connection.subscribe(listener);
    const stopAdmission = connection.checkpoint.subscribe(listener);
    return () => { stopAdmission(); stopRoom(); stopSave(); };
  }, [failedCompilation, compilationRoom]);
  const hasCompilationProof = useCallback(() => {
    if (!failedCompilation) return false;
    const current = currentManualCompilationProof(compilationRoom);
    return current?.capability === failedCompilation.capability && current.revision === failedCompilation.revision &&
      current.savedDigest === failedCompilation.savedDigest && !compilationRoom.connection.checkpoint.getHistoryIssue?.();
  }, [failedCompilation, compilationRoom]);
  const commentableCompilation = useSyncExternalStore(subscribeCompilationProof, hasCompilationProof, () => false);
  const projectCompilation = useProjectCompilationSuccess(cloudEntryPainted ? compilationRoom : null, reportableCompilation);
  const projectCompilationBehindSource = projectCompilation.receipt && (narrow ? tab === 'source' : centerLayout === 'source');
  const [proposalCompile, setProposalCompile] = useState(null);
  const proposalBuildResults = useRef(new WeakMap());
  const proposalBuild = (proposalCompile?.status === 'compiled' || proposalCompile?.status === 'failed') &&
    proposalBuildResults.current.get(compile.publishedBuild) !== proposalCompile ? null : proposalCompile;
  const trials = useFileTrials(id, doc, project, compile.trialCompile, Boolean(compile.task));
  const { checkpoint, captureRoomDraft } = useRecoveryJournal(session, compile.result, versionEvidencePlan);
  const failedBuild = compile.publishedBuild?.result === null;
  const compiledPdf = compile.result?.project.main === project.main ? compile.result : null;
  const restoredPdf = !compile.result ? retained.result : null;
  const result = compiledPdf ?? restoredPdf ??
    (retained.restoring || failedBuild && !sameTypesetting(example?.project, project) ? null : example);
  const previousPdf = failedBuild ? (compiledPdf ?? restoredPdf) : retained.matches === false ? restoredPdf : null;
  useCloudEntryPreview({ room: accountRoom, doc, runVerified: compile.runVerified,
    enabled: cloudEntryPainted && !openingProject && !accountCatalogOpen && !modal && !inline && !reviewDock && !roomOverlap &&
      !view.autoCompile && !restoredPdf && !retained.restoring && !result &&
      !compile.current && !compile.task && !compile.backgroundTask && !compile.runtimeDownload });
  const activeBuild = useRef(result);
  activeBuild.current = result;
  const highlight = storedHighlight && storedHighlight.build === result ? storedHighlight.marker : null;
  function setHighlight(change) {
    setStoredHighlight((previous) => {
      if (activeBuild.current !== result) return previous;
      const current = previous && previous.build === result ? previous.marker : null;
      const marker = typeof change === 'function' ? change(current) : change;
      return marker ? (marker === current ? previous : { build: result, marker }) : null;
    });
  }
  const currentManuscriptNotes = publicationNotes.filter((note) => note.manuscript?.main === project.main);
  const manuscriptEvidenceLabel = t('稿件证据 · ', 'Manuscript evidence · ') + currentManuscriptNotes.length;
  const fresh = sameTypesetting(result?.project, project);
  const checkPrintedText = !openingProject && result && !result.partial && result !== restoredPdf &&
    sameTypesettingOptions(result.project, project);
  useEffect(() => {
    if (refreshText && (refreshText !== result || fresh)) setRefreshText(null);
  }, [refreshText, result, fresh]);
  const currentBuild = compile.current && !compile.task && compile.publishedBuild &&
    sameTypesetting(compile.publishedBuild.project, project);
  const elapsed = currentBuild && fresh && !compile.stopped && !compile.failed && compile.publishedBuild.result === result
    ? result.duration : null;
  const compileDuration = useMemo(() => sourceCompileDuration(locale, elapsed), [locale, elapsed]);
  const canLocateCloudEvidence = cloudReviewAvailable && fresh && Boolean(result?.map?.pages?.size) &&
    !openingProject && !accountCatalogOpen && !compile.task;
  const passageEvidence = useCloudPassageEvidence({ room: accountRoom, doc, build: result,
    enabled: canLocateCloudEvidence, loadEvidence: loadLatexEvidence });
  const worksheetEvidence = useWorksheetPageEvidence({ session, doc, files, room: accountRoom, build: result,
    fresh, notes: currentManuscriptNotes, loadEvidence: loadLatexEvidence });
  useEffect(() => {
    if ((previewMode === 'evidence' && (!fresh || inline)) || (previewMode === 'source' && !fresh)) setPreviewMode(null);
  }, [fresh, inline, previewMode]);
  const currentRecovery = sourceRecovery && sourceRecovery.build === result && (sourceRecovery.opened || fresh) ? sourceRecovery : null;
  const layoutInspection = fresh && inspection?.compiled === result ? inspection : null;
  const sectionTarget = useMemo(() => {
    const anchor = section?.undone ? section.entry.original : section?.entry.anchor;
    return section?.dismissed ? null : sectionSource(doc, files, anchor);
  }, [doc, files, project, section]);
  const sectionPage = fresh && sectionPrint?.build === result && sectionPrint?.target === sectionTarget ? sectionPrint : null;
  const currentIndex = indexVisit && sameTypesetting(indexVisit.project, project) ? indexVisit : null;
  const indexTarget = fresh && !compile.task && !compile.failed ? currentIndex?.printed : null;
  const indexReport = indexTarget && indexPrint?.build === result && indexPrint.target === indexTarget ? indexPrint : null;
  const currentIndexView = indexTarget && indexView?.build === result && indexView.target === indexTarget ? indexView : null;
  const staleIndexHighlight = highlight?.indexBuild && (!currentIndexView || highlight.indexBuild !== result);
  const stalePassageEvidenceHighlight = highlight?.cloudPassageEvidence && passageEvidence.placed?.marker !== highlight;
  const sourceHighlight = staleIndexHighlight || stalePassageEvidenceHighlight ? null : highlight;
  const previewHighlight = evidenceMark && evidenceMark.pdf === result?.pdf ? evidenceMark : sourceHighlight;
  const requestedPeek = modal?.type === 'pdf-peek' ? modal : null;
  const pdfPeek = requestedPeek && {
    ...requestedPeek,
    changed: requestedPeek.abandoned || !sameTypesetting(requestedPeek.project, project) || Boolean(requestedPeek.build && requestedPeek.build !== result),
  };
  const follows = view.followSource && centerLayout === 'split' && !modal && !inline && !currentRecovery && !layoutInspection;
  const fitPlan = useMemo(() => layoutInspection && columnFitPlan(result.project, result.layoutIssues, layoutInspection.issue),
    [layoutInspection, result]);
  const bibliographyRecovery = compile.current && compile.bibliographyRecovery;
  const pendingPdf = compiledPdf && !fresh && !previousPdf && !compiledPdf.sample;
  const pdfDownloadLabel = result && (!fresh || previousPdf) ? t('下载上次成功编译的 PDF', 'Download last successful PDF') : t('下载 PDF', 'Download PDF');
  const projectTitle = project.title || t('协作项目', 'Shared project');
  const collaborationLabel = liveRoomsEnabled ? t('协作', 'Share') : t('离线审阅', 'Offline review');
  const manuscriptCheckLabel = t('文稿检查', 'Check manuscript');
  const offlineRoom = room?.status === 'disconnected';
  const roomNeedsAttention = offlineRoom || Boolean(roomOverlap);
  const roomActionLabel = offlineRoom ? t('本机草稿', 'Local draft')
    : roomOverlap ? t('核对更新', 'Review update') : collaborationLabel;
  const active = files.get(openedFile.path) === openedFile.value && Object.hasOwn(project.files, openedFile.path)
    ? openedFile.path : projectFilePath(doc, openedFile.value) ??
      (Object.hasOwn(project.files, openedFile.path) ? openedFile.path : project.main);
  const file = files.get(active);
  const activeSyntax = liveSyntaxReport && liveSyntaxReport.path === active && liveSyntaxReport.text === file ? liveSyntaxReport : null;
  useLayoutEffect(() => {
    if (openedFile.path !== active || openedFile.value !== file) setOpenedFile({ path: active, value: file });
  }, [active, file, openedFile]);
  const activeEdit = editPopup && editPopup.capability === capability &&
    edits.changes.find(change => change.id === editPopup.id && change.path === active);
  const fileIntake = useProjectFileIntake(doc, accountRoom?.connection, openingProject, {
    ...(privateAttachments && { prepare(additions, options) {
      const before = snapshot(doc);
      for (const path of Object.keys(additions)) {
        if (Object.hasOwn(before.files, path)) throw new Error('This path already exists: ' + path);
      }
      validateFiles({ ...before.files, ...additions }, before.folders);
      return stageAccountPrivateAssets(accountRoom, additions, options);
    } }),
    added(first, previous) {
      if (previous === active) selected({ path: first });
      report(accountRoom?.connection.getIssue() === 'frame-too-large' ? null : t('文件已加入项目', 'Files added to the project'));
    },
    replace(replacement, file, options) {
      return replaceAccountPrivateAsset(accountRoom, doc, replacement, file, options);
    },
    replaced(changed) {
      report(changed ? t('附件已替换。', 'Attachment replaced.')
        : t('所选文件与现有附件相同。', 'The selected file matches the current attachment.'));
    },
    failed(failure) {
      const message = {
        'project-file-directory-changed': t('项目在操作期间有改动，请确认文件后重试。', 'The project changed. Check the file and try again.'),
        'private-asset-replacement-changed': t('附件已更改，请重新选择要替换的文件。', 'The attachment changed. Choose a replacement again.'),
        'private-asset-replacement-extension': t('请选择扩展名与现有附件相同的文件。', 'Choose a file with the same extension as the attachment.'),
        'private-asset-replacement-input': t('请选择不超过 32 MiB 的非空二进制文件。', 'Choose a nonempty binary file of up to 32 MiB.'),
      }[failure.code] ?? formatProjectEncodingError(failure, t) ?? failure.message;
      report(message, true);
    },
  });
  const trialTargets = useMemo(() => projectDocuments(project.files).roots.filter((path) => path !== project.main).sort(),
    [project.files, project.main]);
  const activeTrial = trialTargets.includes(active);
  const canInsertSourceImage = !modal && !openingProject && !accountCatalogOpen && Boolean(project.main) &&
    file instanceof Y.Text && texFile(active);
  const currentImageReceipt = sourceImageReceipt?.doc === doc && sourceImageReceipt.path === active ? sourceImageReceipt : null;
  useLayoutEffect(() => () => {
    sourceImageJob.current?.abort();
    sourceImageJob.current = null;
  }, [doc, active, accountRoom?.connection, canInsertSourceImage]);
  useEffect(() => {
    const clear = () => setSourceImageDragCount(0);
    window.addEventListener('dragend', clear, true);
    window.addEventListener('drop', clear, true);
    return () => {
      window.removeEventListener('dragend', clear, true);
      window.removeEventListener('drop', clear, true);
    };
  }, []);
  const evidenceFile = focus?.evidenceNavigation ? file : undefined;
  const evidenceConnection = focus?.evidenceNavigation ? accountRoom?.connection : undefined;
  const spellingEnabled = view.spelling && file instanceof Y.Text && texFile(active);
  const sourceSpelling = useSourceSpelling(spellingEnabled, active, project.files[active], spellingPreferences.profile);
  const references = useMemo(() => findReferences(project.files), [project.files]);
  const issuesForSource = compile.current ? compile.issues : blankIssues;
  const errors = issuesForSource.filter(({ severity }) => severity === 'error').length;
  const warnings = issuesForSource.filter(({ severity }) => severity === 'warning').length;
  const diagnosticTotals = t('错误 · {count}', 'Errors · {count}', { count: formatNumber(errors) }) + ' / ' +
    t('警告 · {count}', 'Warnings · {count}', { count: formatNumber(warnings) });
  const offlineRecovery = issuesForSource.find((issue) => issue.offlineRecovery)?.offlineRecovery;
  const runtimeDownload = compile.runtimeDownload;
  const currentCompileFailure = compile.current && compile.failed;
  const runtimeUnavailable = Boolean(runtimeDownload) || currentCompileFailure && issuesForSource.some((issue) => issue.runtime);
  const problem = latexProblemContext({ compiling: Boolean(compile.task), failed: currentCompileFailure, runtimeUnavailable });
  const canReportCompile = !compile.task && (currentCompileFailure || runtimeUnavailable);
  const failureLabel = compileRuntimeDownloadLabel(runtimeDownload, locale, t) ??
    (offlineRecovery ? t('可用离线版本', 'Offline version ready') : t('编译失败', 'Compile failed'));
  const currentStripInfo = reviewOpen && reviewStripInfo?.connection === accountRoom.connection &&
    reviewStripInfo.isCurrent() ? reviewStripInfo : null;
  const hadSameReviewSession = currentStripInfo && seenAiReply.current?.connection === currentStripInfo.connection &&
    seenAiReply.current?.checkpointOwner === currentStripInfo.checkpointOwner;
  const hasNewAiReply = hadSameReviewSession && currentStripInfo.lastAiReply > seenAiReply.current.lastAiReply;

  useLayoutEffect(() => {
    const observer = new ResizeObserver(([entry]) => setWorkbenchWidth(Math.floor(entry.contentRect.width)));
    observer.observe(workbench.current);
    return () => observer.disconnect();
  }, []);

  useLayoutEffect(() => {
    if (railReveal && !reveal) setRailReveal(null);
  }, [railReveal, reveal]);

  const clearDragPreview = useCallback(() => {
    const grid = workbench.current;
    if (grid) {
      grid.style.removeProperty('--latex-drag-rail');
      grid.style.removeProperty('--latex-drag-review');
      delete grid.dataset.collapsePreview;
      delete grid.dataset.paneDragging;
    }
    centerPanes.current?.style.removeProperty('--latex-drag-source');
    previewPosition.current?.setDividerDragging(false);
    editor.current?.setDividerDragging(false);
  }, []);
  useLayoutEffect(() => {
    if (!pendingResizeCommit.current || resizeLayout.current) return;
    pendingResizeCommit.current = false;
    // Keep live widths in place while React applies the new rail geometry.
    clearDragPreview();
  }, [view, focusDesk, railReveal, clearDragPreview]);

  useEffect(() => () => clearTimeout(railMotionTimer.current), []);

  useLayoutEffect(() => {
    if (!paneFocus) return;
    const id = paneFocus.pane === 'files' ? 'project' : paneFocus.pane;
    const pane = workbench.current.ownerDocument.getElementById(paneIds + '-' + id);
    const target = id === 'source' ? pane?.querySelector('.cm-content') : id === 'pdf' ? pane?.querySelector('.latex-stage') : pane;
    const preferred = paneFocus.target;
    (preferred?.getClientRects().length ? preferred : target ?? pane)?.focus({ preventScroll: true });
  }, [paneFocus, paneIds]);

  function rememberResponsiveFocus(event) {
    const element = event.target;
    const track = element.closest?.('.latex-project-track, .latex-source, .latex-preview, .latex-review-track');
    const pane = track?.id.slice(paneIds.length + 1);
    lastPaneFocus.current = pane && workbench.current?.contains(track) ? { pane, element } : null;
    if (hiddenRailFocus.current?.strip !== element) hiddenRailFocus.current = null;
  }

  useLayoutEffect(() => {
    const collapsed = { project: projectAutoCollapsed, review: reviewAutoCollapsed };
    const previous = previousRailLayout.current;
    previousRailLayout.current = { collapsed, narrow, reviewOpen };
    if (!previous) return;
    const document = workbench.current.ownerDocument;
    const origin = lastPaneFocus.current;
    const active = document.activeElement;
    const unclaimedFocus = active === document.body || active === document.documentElement;
    if (!origin || !document.hasFocus() || active !== origin.element && !unclaimedFocus) return;
    const { pane, element } = origin;
    const track = document.getElementById(paneIds + '-' + pane);
    if (pane === 'review' && previous.reviewOpen && !reviewOpen && !track) {
      hiddenRailFocus.current = null;
      if (!sideRailsHidden) setPaneFocus({ pane: layout === 'pdf' ? 'pdf' : 'source' });
      return;
    }
    if (narrow && !previous.narrow) {
      const nextTab = pane === 'project' ? 'files' : pane;
      if (nextTab !== tab) setTab(nextTab);
      if (nextTab !== tab || unclaimedFocus || !element.getClientRects().length) {
        const restore = hiddenRailFocus.current;
        setPaneFocus({ pane: nextTab, target: restore?.strip === element ? restore.element : element });
      }
      return;
    }
    if (narrow) return;
    if (pane === 'pdf' && reviewBesideSource) {
      setPaneFocus({ pane: 'source' });
      return;
    }
    if (collapsed[pane] && !previous.collapsed[pane] && !element.closest('.latex-pane-strip, .latex-resize-handle')) {
      const strip = track?.querySelector('.latex-pane-strip button:not([disabled])');
      if (!strip) return;
      hiddenRailFocus.current = { pane, element, strip };
      strip.focus({ preventScroll: true });
    } else if (!collapsed[pane] && (previous.collapsed[pane] || previous.narrow)) {
      const restore = hiddenRailFocus.current;
      hiddenRailFocus.current = null;
      if (restore?.strip === element && (active === element || unclaimedFocus) && restore.element.getClientRects().length) {
        restore.element.focus({ preventScroll: true });
      }
    }
  }, [layout, narrow, paneIds, projectAutoCollapsed, reviewAutoCollapsed, reviewBesideSource, reviewOpen, sideRailsHidden, tab]);

  function animateRailChange() {
    if (matchMedia('(prefers-reduced-motion: reduce)').matches) return;
    clearTimeout(railMotionTimer.current);
    setRailMotion(true);
    railMotionTimer.current = setTimeout(() => setRailMotion(false), 180);
  }

  function splitPreference(current, next) {
    const center = next.source + next.pdf;
    return current.splitPanes && center > 0 ? { split: next.source / center } : {};
  }

  function revealResponsiveRail(pane, width, input = requestedLayout) {
    const opened = pane === 'project' ? { ...input, railOpen: true } : { ...input, reviewOpen: true, reviewCollapsed: false };
    const needsSpace = workbenchResponsiveRails(workbenchWidth, opened)[pane];
    setRailReveal(needsSpace ? { pane, width, connection: roomConnection } : null);
    return needsSpace;
  }

  function changeSideRail(pane, collapsed, width) {
    if (width !== undefined) width = clamp(width, ...(pane === 'project' ? latexRailWidths : latexReviewWidths));
    // Reopening over the PDF must not derive a new split from its temporary 44px strip.
    const replacesPreview = pane === 'review' && workbenchCenterLayout(workbenchWidth,
      { ...requestedLayout, reviewCollapsed: false }) !== layout;
    if (!collapsed && (revealResponsiveRail(pane, width) || responsiveRails[pane] || replacesPreview)) {
      if (pane === 'project' && (!view.railOpen || width !== undefined)) {
        setView({ railOpen: true, ...(width !== undefined && { rail: width }) });
      } else if (pane === 'review') {
        setReviewCollapsed(false);
        if (width !== undefined) setView({ reviewWidth: width });
      }
      animateRailChange();
      return;
    }
    if (collapsed && railReveal?.pane === pane) setRailReveal(null);
    const current = resizeLayout.current ?? paneLayout;
    const requested = width ?? (pane === 'project' ? view.rail : view.reviewWidth);
    const next = workbenchCollapsedWidths(current, pane, collapsed, requested);
    // The project sidebar toggle leaves its recovered space available to both center panes.
    const projectToggle = pane === 'project' && collapsed === view.railOpen;
    const preferences = { ...(!projectToggle && !responsiveLayout && splitPreference(current, next)),
      ...(pane === 'project' ? { railOpen: !collapsed, ...(width !== undefined && { rail: next.project }) }
        : width !== undefined && { reviewWidth: next.review }) };
    if (Object.keys(preferences).length) setView(preferences);
    if (pane === 'review') {
      if (collapsed) seenAiReply.current = currentStripInfo;
      setReviewCollapsed(collapsed);
    }
    animateRailChange();
  }

  useLayoutEffect(() => {
    if (focusedDesk) focusDeskExit.current?.focus({ preventScroll: true });
    else if (!focusDeskOpen && focusDeskLauncher.current) {
      focusDeskLauncher.current.focus({ preventScroll: true });
      focusDeskLauncher.current = null;
    }
  }, [focusedDesk, focusDeskOpen]);

  function leaveFocusDesk(event) {
    if (event?.type === 'keydown') {
      if (event.key !== 'Escape' || event.defaultPrevented || isCompositionKey(event) || sourceComposing ||
          event.target.closest?.('dialog[open]')) return;
      event.preventDefault();
    }
    setLayout(focusDesk.layout);
    setFocusDesk(null);
  }

  function revealSideRails() {
    if (!sideRailsHidden) return false;
    focusDeskLauncher.current = null;
    setFocusDesk(null);
    setLayout('split');
    return true;
  }

  function chooseWorkbenchLayout(action, launcher) {
    if (action === 'reset') {
      resetWorkbenchLayout();
      return;
    }
    if (action === 'project') {
      projectStripLaunch.current = null;
      if (revealSideRails()) setView({ railOpen: true });
      else changeSideRail('project', !projectCollapsed);
      return;
    }
    if (action === 'source' || action === 'pdf') {
      setLayout(action);
      return;
    }
    if (action === 'focus') {
      focusDeskLauncher.current = launcher;
      setFocusDesk({ layout: layoutView, split: view.split });
      return;
    }
    if (action === 'split' && reviewBesideSource) setReviewCollapsed(true);
    const { review, ...geometry } = workbenchLayoutPresets[action];
    setRailReveal(null);
    setView(geometry);
    setLayout('split');
    if (review) {
      if (review === 'collapsed') seenAiReply.current = currentStripInfo;
      setReviewCollapsed(review === 'collapsed');
      if (cloudReviewAvailable) {
        setOpenedCloudReview(true);
        setReviewDock(current => current ?? { returnTab: tab === 'review' ? 'source' : tab });
      }
    }
    animateRailChange();
  }

  function resetWorkbenchLayout() {
    setRailReveal(null);
    setView({ rail: latexDefaultRailWidth, railOpen: true, split: 0.5, reviewWidth: latexDefaultReviewWidth });
    setReviewCollapsed(false);
    setLayout('split');
    animateRailChange();
  }

  function cyclePaneFocus(event) {
    if (event.key !== 'F6' || event.defaultPrevented || event.ctrlKey || event.metaKey || event.altKey ||
        isCompositionKey(event) || modal || event.target.closest?.('dialog[open]')) return;
    const order = workbenchFocusOrder({ layout: centerLayout, narrow, sideRailsHidden, reviewAvailable: narrow ? cloudReviewAvailable : reviewOpen });
    const controlled = event.target.closest?.('[role=separator]')?.getAttribute('aria-controls');
    const from = narrow ? order.indexOf(tab) : order.findIndex(pane => {
      const id = paneIds + '-' + (pane === 'files' ? 'project' : pane);
      return controlled === id || workbench.current.ownerDocument.getElementById(id)?.contains(event.target);
    });
    const step = event.shiftKey ? -1 : 1;
    const next = order[from < 0 ? (step > 0 ? 0 : order.length - 1) : (from + step + order.length) % order.length];
    event.preventDefault();
    if (narrow) {
      if (next === 'review' && !reviewOpen) openReview('thread');
      else setTab(next);
    }
    setPaneFocus({ pane: next });
  }

  function resizePane(pane) {
    const controls = paneIds + '-' + pane;
    const center = pane === 'source';
    const collapsed = center ? sourceCollapsed : pane === 'project' ? projectCollapsed : reviewRailCollapsed;
    const geometry = center && sourceCollapsed ? workbenchLayout(workbenchWidth || 1440, { ...layoutInput, layout: 'split' }) : paneLayout;
    const bounds = workbenchResizeBounds(geometry, pane);
    return {
      ...bounds, ...(center && sourceCollapsed && { size: 0, min: 0 }),
      controls, step: 16, largeStep: 64, className: 'latex-resize-handle',
      inverse: pane === 'review' ? direction !== 'rtl' : direction === 'rtl',
      hint: focusedDesk ? undefined : collapsed
        ? t('拖动调整宽度 · 双击复位 · Enter 展开', 'Drag to resize · Double-click to reset · Enter to expand')
        : t('拖动调整宽度 · 双击复位 · Enter 收起', 'Drag to resize · Double-click to reset · Enter to collapse'),
      valueText: collapsed ? t('已收起', 'Collapsed') : undefined,
      formatSize: size => formatNumber(size) + ' px',
      onToggle: focusedDesk ? undefined : () => {
        if (center) setLayout(sourceCollapsed ? 'split' : 'source-collapsed');
        else changeSideRail(pane, !collapsed);
      },
      onReset() {
        if (focusedDesk) setFocusDesk(current => current && { ...current, split: 0.5 });
        else if (center) { setView({ split: 0.5 }); setLayout('split'); }
        else changeSideRail(pane, false, pane === 'project' ? latexDefaultRailWidth : latexDefaultReviewWidth);
      },
      onDragChange(active) {
        const body = document.body;
        body.toggleAttribute('data-latex-pane-dragging', active || Boolean(body.querySelector('.latex-resize-handle.dragging')));
        resizeLayout.current = active ? geometry : null;
        if (active) {
          const grid = workbench.current;
          if (grid) grid.dataset.paneDragging = '';
          previewPosition.current?.setDividerDragging(true);
          editor.current?.setDividerDragging(true);
        } else if (!pendingResizeCommit.current) {
          clearDragPreview();
        }
      },
      preview(size, raw) {
        const next = workbenchResizeWidths(resizeLayout.current ?? geometry, pane, size);
        const { style, dataset } = workbench.current;
        setDragTrackWidth(style, '--latex-drag-rail', next.project);
        setDragTrackWidth(style, '--latex-drag-review', next.review);
        setDragTrackWidth(centerPanes.current.style, '--latex-drag-source', next.source);
        const hatch = !center && !collapsed && raw < latexRailCollapseThresholds[pane] ? pane : undefined;
        if (dataset.collapsePreview === hatch) return;
        if (hatch) dataset.collapsePreview = hatch;
        else delete dataset.collapsePreview;
      },
      update(size, raw) {
        if ((!center && collapsed && size <= latexCollapsedRailWidth) || (center && sourceCollapsed && size === 0)) return;
        pendingResizeCommit.current = Boolean(resizeLayout.current);
        if (!center && collapsed) {
          changeSideRail(pane, false, size);
          return;
        }
        if (!center && raw !== undefined && raw < latexRailCollapseThresholds[pane]) {
          changeSideRail(pane, true);
          return;
        }
        if (center && sourceCollapsed) setLayout('split');
        const current = resizeLayout.current ?? geometry;
        const next = workbenchResizeWidths(current, pane, size);
        if (focusedDesk) {
          setFocusDesk(state => state && { ...state, ...splitPreference(current, next) });
          return;
        }
        setView({ ...((center || !responsiveLayout) && splitPreference(current, next)),
          ...(pane === 'project' && { rail: next.project }),
          ...(pane === 'review' && { reviewWidth: next.review }),
          ...(pane === 'project' && reviewOpen && !reviewRailCollapsed && next.review < view.reviewWidth && { reviewWidth: next.review }),
        });
      },
    };
  }

  useEffect(() => {
    if (project.title && !session.catalogPending && !['deleted', 'unavailable'].includes(session.draft?.snapshot())) {
      const { localDraftAccess } = session;
      rememberProject(id, project.title, Number.isSafeInteger(localDraftAccess?.roomJoinedAt), localDraftAccess);
    }
  }, [id, project.title, session.catalogPending, session.draft, session.localDraftAccess]);
  useEffect(() => { setSpellingChoice(null); }, [active]);
  useEffect(() => {
    if (returned) {
      setModal({ type: 'review-proposal', archive: returned });
      readReturn();
    }
  }, [returned, readReturn]);
  useEffect(() => {
    if (!focus?.line) return;
    const evidence = focus.evidenceNavigation;
    const expired = evidence && (evidence.connection !== evidenceConnection || !evidence.isCurrent());
    if (!expired) {
      if (active !== focus.path || (tab !== 'source' && !focus.keepPreview)) return;
      if (!editor.current) return;
      if (!editor.current.goto(focus)) {
        if (!focus.reviewedAnchor) return;
        report(t('原批注位置不可用', 'Original comment location unavailable'), true);
      }
    }
    if (evidence || focus.reviewedAnchor) setFocus((current) => current === focus ? null : current);
  }, [active, focus, tab, awareness, evidenceFile, evidenceConnection]);

  useEffect(() => {
    if (cloudReviewAvailable) return;
    setReviewDock(null);
    setOpenedCloudReview(false);
    setTab((current) => current === 'review' ? 'source' : current);
  }, [cloudReviewAvailable]);

  function selected(data, preview = false) {
    if (!files.has(data.path)) return;
    cancelFollow();
    setPath(data.path, preview);
    setTab('source');
    setLayout((current) => current === 'pdf' ? 'source' : current);
    setFocus(data.line ? { ...data } : null);
  }

  function holdReviewSelection(range) {
    heldSelection.current?.close();
    heldSelection.current = holdCloudReviewSelection(range, files, accountRoom);
    return heldSelection.current;
  }

  function commentOnDiagnostic(range) {
    const current = hasCompilationProof() && !compile.foregroundBusy() && sameTypesetting(diagnosticProject, readDiagnosticSource());
    const anchor = current && holdCloudReviewSelection(range, files, accountRoom, failedCompilation);
    if (!anchor) {
      report(t('已保存的版本发生了变化。请重新编译后为此错误添加批注。',
        'The saved version changed. Compile it again to comment on this error.'), true);
      return;
    }
    heldSelection.current?.close();
    heldSelection.current = anchor;
    revealReviewDock({ anchor, returnTab: tab === 'review' ? reviewDock?.returnTab ?? 'source' : tab });
    if (usesSinglePane()) setTab('review');
    focusReviewHeading();
  }

  function currentSourceDiagnostic(issue, compiled) {
    return compiled === diagnosticProject && issuesForSource.includes(issue) && sameTypesetting(compiled, readDiagnosticSource());
  }

  function openSourceDiagnostic(action, issue, details, compiled) {
    if (!currentSourceDiagnostic(issue, compiled)) return;
    if (action === 'repair') {
      setModal({ type: 'diagnostic-repair', topic: details, compiled });
      return;
    }
    if (action === 'raw') {
      revealDiagnostics();
      setDiagnosticRequest({ kind: 'raw', issue, issues: issuesForSource, compiledProject: compiled, log: compile.log });
      return;
    }
    const range = commentableCompilation && !compile.foregroundBusy() && compileDiagnosticCommentRange(issue, compiled);
    if (range) {
      commentOnDiagnostic(range);
      return;
    }
    setModal({ type: 'diagnostic-question', issue, compiled,
      question: compileDiagnosticQuestion(details, compileDiagnosticTranslator(locale, t)) });
  }

  function leaveDiagnosticComment({ restoreFocus = true } = {}) {
    setReviewDock((current) => current?.anchor?.fromCompilation ? { ...current, anchor: null } : current);
    if (restoreFocus) focusReviewHeading();
  }

  function revealReviewDock(next) {
    const showedRails = revealSideRails();
    const input = showedRails ? { ...requestedLayout, layout: 'split', sideRailsHidden: false } : requestedLayout;
    setOpenedCloudReview(true);
    if (revealResponsiveRail('review', undefined, input)) setReviewCollapsed(false);
    else if (reviewOpen && reviewCollapsed && !narrow) changeSideRail('review', false);
    else setReviewCollapsed(false);
    reviewStripLaunch.current = null;
    setReviewDock(next);
  }

  function openReview(mode, threadId) {
    if (!cloudReviewAvailable) { setModal({ type: 'review' }); return; }
    const sourceVisible = narrow ? tab === 'source' : layout !== 'pdf';
    const range = sourceVisible ? editor.current?.selectionRange({ nonempty: true }) : null;
    revealReviewDock({ anchor: holdReviewSelection(range), returnTab: tab === 'review' ? reviewDock?.returnTab ?? 'source' : tab,
      modeRequest: threadId ? { mode: 'cloud', threadId } : mode === 'tasks' ? { mode: 'tasks' } : null,
      focusMcp: mode === 'mcp' ? {} : null, focusPending: mode === 'pending' ? {} : null });
    if (usesSinglePane()) setTab('review');
    if (mode !== 'thread') focusReviewHeading();
  }

  function viewRoomActivity(entry) {
    if (entry.kind === 'version') {
      if (historyCheckpointOwner) openSavedVersions(reviewLauncher.current, entry.head);
      else openSyncStatus(reviewLauncher.current);
    } else if (dockSelection?.fromCompilation || reviewDock?.worksheetSelection) {
      report(t('请先处理当前的批注草稿。', 'Finish your current comment draft first.'));
    } else if (entry.kind === 'proposal') openReview('pending');
    else openReview('thread', entry.comment.threadId);
  }

  function openReviewStrip(mode) {
    reviewStripLaunch.current = mode;
    changeSideRail('review', false);
    setReviewDock(current => current && { ...current, modeRequest: { mode } });
    setPaneFocus({ pane: 'review' });
  }

  function collapseReviewFromMode(mode) {
    const collapse = !narrow && reviewStripLaunch.current === mode;
    reviewStripLaunch.current = null;
    if (!collapse) return false;
    changeSideRail('review', true);
    setPaneFocus({ pane: 'review' });
    return true;
  }

  function sourceCommentCommand() {
    const sourceVisible = narrow ? tab === 'source' : layout !== 'pdf';
    const range = !openingProject && sourceVisible && editor.current?.selectionRange({ nonempty: true });
    if (!range || !(files.get(range.path) instanceof Y.Text)) {
      return { reason: t('先在编辑器中选择一段源码。', 'Select a source passage in the editor first.') };
    }
    if (dockSelection?.fromCompilation || reviewDock?.worksheetSelection) {
      return { reason: t('请先处理当前的批注草稿。', 'Finish your current comment draft first.') };
    }
    if (!accountRoom) {
      if (comments.size >= reviewThreadLimit) {
        return { reason: t('本机批注已达到上限。', 'This local project has reached its comment limit.') };
      }
      return { run() {
        const commentAnchor = anchorComment(doc, range.path, sourcePoint(range.source, range.from).line);
        if (!commentAnchor.anchor) return false;
        setModal({ type: 'review', commentAnchor });
        return true;
      } };
    }
    const { connection, project: roomProject } = accountRoom;
    if (cloudCommentBlock.current?.connection === connection) {
      return { reason: t('请先处理当前的批注草稿。', 'Finish your current comment draft first.') };
    }
    if (!cloudReviewAvailable || !['owner', 'editor'].includes(roomProject.role) || connection.getStatus() !== 'synced' ||
        !connection.checkpoint.getCapability() || connection.checkpoint.hasSessionChanged()) {
      return { reason: t('连接已核对的协作房间后可使用云端审阅。', 'Connect to a verified live room to use cloud review.') };
    }
    return { run() {
      const anchor = holdCloudReviewSelection(range, files, accountRoom);
      if (!anchor) return false;
      heldSelection.current?.close();
      heldSelection.current = anchor;
      revealReviewDock({ anchor, returnTab: 'source', restoreCommentSelection: editor.current?.rememberSelection(),
        newComment: { anchor, hasFocus: () => document.activeElement === reviewHeading.current } });
      if (usesSinglePane()) setTab('review');
      focusReviewHeading();
      return true;
    } };
  }

  function openSourceReviewComment(threadId, replacement, rect, nearby) {
    if (typeof threadId === 'string') {
      if (!rect || !edits.changes.some(edit => edit.id === threadId) || !sourceMarks?.isCurrent()) return false;
      setEditPopup({ id: threadId, rect, capability, nearby });
      return true;
    }
    if (!reviewMounted && activity.marks?.isCurrent() && activity.marks.threads.some(thread => thread.id === threadId)) {
      openReview('thread', threadId);
      return true;
    }
    if (!currentSourceReview?.openThread(threadId, replacement)) return false;
    openReview('thread');
    return true;
  }

  function closeReview() {
    if (reviewDock?.worksheetSelection) {
      closeWorksheetSelection();
      return;
    }
    const nextTab = tab === 'review' ? reviewDock?.returnTab ?? 'source' : tab;
    setReviewDock(null);
    setTab(nextTab);
    const sourceVisible = usesSinglePane() ? nextTab === 'source' : layout !== 'pdf';
    if (reviewDock?.restoreCommentSelection && sourceVisible) requestAnimationFrame(reviewDock.restoreCommentSelection);
    else if (nextTab === 'source' && (layout !== 'pdf' || usesSinglePane())) focusReviewLauncher();
    else focusToolLauncher();
  }

  function closeWorksheetSelection({ restoreFocus = true } = {}) {
    if (!reviewDock?.worksheetSelection) return;
    if (restoreFocus) {
      setReviewDock(null);
      setTab(reviewDock.returnTab);
      reviewDock.restoreWorksheetFocus();
    } else {
      setReviewDock(current => current?.worksheetSelection === reviewDock.worksheetSelection
        ? { ...current, worksheetSelection: null, isWorksheetSelectionCurrent: null, restoreWorksheetFocus: null } : current);
    }
  }

  function openProjectSearch(mode, launcher) {
    if (!project.main || openingProject) return;
    if (projectRailMode !== 'search' || (narrow && tab !== 'files')) {
      const origin = launcher ?? workbench.current?.ownerDocument.activeElement;
      searchReturn.current = {
        mode: projectRailMode === 'search' ? 'files' : projectRailMode,
        tab, origin,
      };
    }
    const seed = editor.current?.hasFocus() ? editor.current.selectedText() : '';
    setSearchDraft((current) => ({
      ...current, mode: mode ?? current.mode,
      query: current.query || (seed.length <= 400 ? seed : ''),
    }));
    setProjectRailMode('search');
    if (narrow) setTab('files');
    else if (revealSideRails()) setView({ railOpen: true });
    else if (projectCollapsed) changeSideRail('project', false);
    focusProjectSearch();
  }

  function closeProjectSearch(showFiles = false) {
    const previous = searchReturn.current;
    searchReturn.current = null;
    const mode = showFiles ? 'files' : previous?.mode ?? 'files';
    setProjectRailMode(mode);
    if (narrow && !showFiles && previous?.tab && previous.tab !== 'files') {
      setTab(previous.tab);
    }
    if (!narrow && !showFiles && projectStripLaunch.current === 'search') {
      changeSideRail('project', true);
    }
    projectStripLaunch.current = null;
    if (!showFiles && previous?.origin?.isConnected && previous.origin.closest?.('.latex-workbench')) {
      searchReturnTarget.current = previous.origin;
      focusSearchReturnTarget();
    } else if (narrow && !showFiles && previous?.tab === 'source') {
      focusFileActions();
    } else {
      setPaneFocus({ pane: narrow && !showFiles ? previous?.tab ?? 'files' : 'files' });
    }
  }

  function chooseProjectRailMode(mode, fromStrip = false) {
    const collapse = !narrow && !fromStrip && projectStripLaunch.current === mode;
    projectStripLaunch.current = fromStrip ? mode : null;
    if (collapse) {
      changeSideRail('project', true);
      setPaneFocus({ pane: 'files' });
      return;
    }
    if (mode === 'search') {
      openProjectSearch();
    } else {
      searchReturn.current = null;
      setProjectRailMode(mode);
      if (fromStrip) {
        changeSideRail('project', false);
        setPaneFocus({ pane: 'files' });
      }
    }
  }

  function selectCheckedSource(hit, reviewed, close = true, exactText) {
    const { path, line, column, endLine, endColumn, selectionLength } = hit;
    const text = files.get(path);
    if (!(text instanceof Y.Text) || (!close && text !== exactText) || text.toString() !== reviewed.files[path]) {
      throw new Error(close ? t('文件已更新。请从新结果中打开位置。', 'The file changed. Open a location from the updated results.')
        : projectSearchPhrase(locale, 'The file changed. Open a location from the updated results.'));
    }
    if (close) closeModal();
    else if (sourceCollapsed) setLayout('split');
    selected({ path, line, column, endLine, endColumn, selectionLength });
  }

  function applySpelling({ changes, first }, before, build) {
    if (!sameTypesetting(snapshot(doc), before)) {
      throw new Error(t('源码已更新。请核对刷新后的词语和位置。', 'The draft changed. Review the updated words and locations.'));
    }
    void applyInsertion({ changes, path: first.path, line: first.line, project: before, undoPath: first.path, build }, false, true);
  }

  function currentSourceSpelling(choice) {
    return spellingEnabled && choice?.hit && choice.draft === sourceSpelling.result?.draft && choice.hit.path === active
      && files.get(active) === file && file.toString() === choice.draft.source;
  }

  function openSourceSpelling(choice) {
    if (!currentSourceSpelling(choice)) return false;
    const { hit } = choice;
    setSpellingChoice(choice);
    selected({ ...hit, selectionLength: hit.word.length, focusEditor: false });
    return true;
  }

  function closeSourceSpelling() {
    setSpellingChoice(null);
    editor.current?.focus();
  }

  function applySourceSpelling(word) {
    if (!currentSourceSpelling(spellingChoice)) return;
    const { hit } = spellingChoice;
    const correction = spellingCorrection([hit], word);
    if (!correction) return;
    try {
      applySpelling(correction, snapshot(doc), false);
    } catch (error) {
      report(<FailureMessage failure={error} />, true);
      return;
    }
    setSpellingChoice(null);
    selected({ ...hit, selectionLength: correction.changes[hit.path][0].insert.length });
  }

  function rememberSourceSpelling() {
    if (!currentSourceSpelling(spellingChoice)) return;
    const word = vocabularyWord(spellingChoice.hit.word);
    if (!word) return;
    spellingPreferences.update((current) => addSpellingWord(current, word));
    closeSourceSpelling();
  }

  function replaceProjectMatches({ changes, first, count }, before, build, types) {
    const targets = Object.keys(changes).map(path => ({ path, text: files.get(path) }));
    if (!first || !sameTypesetting(snapshot(doc), before) ||
        targets.some(({ path, text }) => !(text instanceof Y.Text) || text !== types.get(path))) {
      throw new Error(projectSearchPhrase(locale, 'Source changed. Review the new matches and select the replacements again.'));
    }
    const history = managerFor(files.get(first.path));
    const last = history.undoStack.at(-1);
    void applyInsertion({ changes, path: first.path, line: first.line, project: before, undoPath: first.path, build });
    if (sourceCollapsed) setLayout('split');
    const item = history.undoStack.at(-1);
    setReplacementReceipt({
      doc, count, history, item: item !== last ? item : null, validity: { current: true },
      targets: targets.map(target => ({ ...target, after: target.text.toString() })),
    });
  }

  function undoProjectReplacement() {
    if (!currentReplacement) return;
    const { history, item, targets, validity } = currentReplacement;
    setReplacementReceipt(null);
    if (!validity.current || targets.some(({ path, text, after }) => files.get(path) !== text || text.toString() !== after)
        || !undoSourceBatch(history, item)) return;
    if (hasPdf && history !== manager && history !== sectionManager) void compile.run(snapshot(doc), true);
    if (narrow && tab === 'files') focusProjectSearch();
    else if (tab === 'source') editor.current?.focus();
  }

  function connect(server, displayName, resume = false) {
    relay.current?.close();
    setName(displayName);
    let remembered = false;
    let base = resume && session.roomBase?.server === server ? session.roomBase : null;
    let baseStored = Boolean(base);
    let wasOnline = false;
    function captureBase() {
      const draft = snapshot(doc);
      if (!session.persistent || !draft.main) return null;
      return { server, files: Object.fromEntries(Object.entries(draft.files).filter(([, file]) => typeof file === 'string')) };
    }
    if (resume && !base) base = captureBase();
    const client = connectProject(doc, id, server, displayName, (state) => {
      setRoom(state);
      if (state.synced && !remembered) {
        remembered = true;
        if (!rememberRoom(id, { server: state.server, name: displayName })) {
          report(t('浏览器未能保存房间连接。重开后请使用邀请链接。', 'The browser could not remember the room. Use its invitation after reopening.'), true);
        }
      }
    }, {
      resume,
      captureDraft: () => captureRoomDraft(base),
      unavailable() {
        if (!base || wasOnline) base = captureBase();
        if (!base || baseStored) return;
        baseStored = true;
        void session.saveRoomBase(base)?.catch(() => {
          if (!doc.isDestroyed) report(t('浏览器未能保存断线时的版本，重新打开后仍可手动核对。', 'The browser could not keep the version from the interruption. You can still compare drafts after reopening.'), true);
        });
      },
      caughtUp() {
        wasOnline = true;
        if (!baseStored) return;
        baseStored = false;
        void session.saveRoomBase(null)?.catch(() => {});
      },
      restored(saved) {
        base = null;
        void saved.then((entries) => {
          if (!doc.isDestroyed && entries?.[0]?.reason === 'before-room-sync') {
            const entry = entries[0];
            setRoomVersion(version => version + 1);
            if (entry.overlapFiles?.length) setRoomOverlap({ id: entry.id, files: entry.overlapFiles });
          }
        }).catch(() => {
          if (!doc.isDestroyed) reportRoomRecoveryFailure();
        });
      },
    });
    relay.current = client;
    setAwareness(client.awareness);
  }

  function disconnect() {
    const cleared = rememberRoom(id, null);
    const client = relay.current;
    relay.current = null;
    client?.close();
    setAwareness(null);
    setRoom(null);
    setRoomOverlap(null);
    void session.saveRoomBase(null)?.catch(() => {});
    if (!cleared) {
      report(t('浏览器未能清除保存的房间地址。', 'The browser could not clear the saved relay address.'), true);
    }
  }

  async function joinRoom(invitation, displayName, signal) {
    if (invitation.id !== id) {
      const joined = await onJoinRoom(invitation, displayName, signal);
      if (joined === false && !signal.aborted) closeModal();
      return joined;
    }
    if (!room?.synced) connect(invitation.server, displayName, Boolean(project.main));
    closeModal();
  }

  function resolveRoomOverlap(version) {
    if (version !== roomOverlap?.id) return;
    const client = relay.current;
    const previous = roomOverlap;
    setRoomOverlap(null);
    void session.acknowledgeRoomOverlap(version).catch((failure) => {
      if (!doc.isDestroyed && client === relay.current) {
        setRoomOverlap((current) => current ?? previous);
        report(<FailureMessage failure={failure} />, true);
      }
    });
  }

  useEffect(() => {
    const target = liveRoomsEnabled && (initialRoom ?? rememberedRoom(id));
    if (target) {
      try {
        if (initialRoom) checkRoomDestination({ id, server: target.server });
        connect(target.server, target.name, Boolean(snapshot(doc).main));
      } catch (failure) { report(roomConnectionIssue(failure, t), true); }
      if (session.persistent) void session.readRecovery().then((versions) => {
        if (doc.isDestroyed || !relay.current) return;
        const entry = versions.find(({ overlapFiles, roomOverlapReviewed }) => overlapFiles?.length && !roomOverlapReviewed);
        if (entry) setRoomOverlap((current) => current || { id: entry.id, files: entry.overlapFiles });
      }).catch(() => {});
    }
    const current = managers.current;
    return () => {
      relay.current?.close();
      pendingPdfPeek.current = null;
      for (const manager of current.values()) manager.destroy();
    };
  }, []);

  useEffect(() => {
    const recovery = accountRoom?.recovery;
    if (!recovery) return;
    let current = true;
    function showSavedRecovery() {
      const saved = recovery.getSnapshot();
      if (saved?.failed) { reportRoomRecoveryFailure(); return; }
      const entry = saved?.entry;
      if (!entry) return;
      setRoomVersion(version => version + 1);
      if (entry.overlapFiles?.length && !entry.roomOverlapReviewed) setRoomOverlap({ id: entry.id, files: entry.overlapFiles });
    }
    const unsubscribe = recovery.subscribe(showSavedRecovery);
    showSavedRecovery();
    void session.readRecovery().then(versions => {
      if (!current || doc.isDestroyed) return;
      const entry = versions.find(({ overlapFiles, roomOverlapReviewed }) => overlapFiles?.length && !roomOverlapReviewed);
      if (entry) setRoomOverlap(previous => previous ?? { id: entry.id, files: entry.overlapFiles });
    }).catch(() => {});
    return () => { current = false; unsubscribe(); };
  }, [accountRoom, session]);

  function revealDiagnostics() {
    setShowIssues(true);
    setDiagnosticRequest(null);
    setTab('source');
    setLayout((current) => current === 'pdf' || current === 'source-collapsed' ? 'source' : current);
  }

  function showFailedDiagnostics() {
    revealDiagnostics();
    if (compile.issues.length) setDiagnosticRequest({ kind: 'first', issues: compile.issues, compiledProject: diagnosticProject });
    else focusDiagnostics();
  }

  useEffect(() => {
    if (compile.failed) revealDiagnostics();
  }, [compile.failed]);
  useEffect(() => setStoredHighlight((previous) => previous?.build === result ? previous : null), [result]);
  useEffect(() => {
    if (!sectionPage || pendingSectionView.current !== section?.entry) return;
    pendingSectionView.current = null;
    if (sectionPage.location && tab === 'pdf' && layout !== 'source')
      setHighlight({ ...sectionPage.location, keepVisible: true, quiet: true });
  }, [sectionPage, section, tab, layout]);
  useEffect(() => {
    if (sourceRecovery && !currentRecovery) setSourceRecovery(null);
  }, [sourceRecovery, currentRecovery]);
  useEffect(() => { if (inspection && !layoutInspection) setInspection(null); }, [inspection, layoutInspection]);
  useEffect(() => {
    if (!follows) {
      cancelFollow();
      return;
    }
    if (!fresh || followRequest.current !== selection || selection.path !== active) return;
    const timer = setTimeout(() => {
      if (followRequest.current !== selection) return;
      followRequest.current = null;
      if (!editor.current?.hasFocus() || !previewPane.current?.clientHeight || !sameTypesetting(result.project, snapshot(doc))) return;
      const position = followLocator.current && caretPdfLocation(result, selection, followLocator.current);
      setHighlight((current) => position ? { ...position, fromCursor: true } : current?.fromCursor ? null : current);
    }, 120);
    return () => clearTimeout(timer);
  }, [follows, fresh, active, doc, result, selection]);

  function sourceSelection(position, authorMoved, authorSelected) {
    followRequest.current = authorMoved && follows && previewPane.current?.clientHeight ? position : null;
    setSelection(position);
    if (reviewDock && !reviewDock.worksheetSelection && !dockSelection?.fromCompilation && authorSelected) {
      const anchor = holdReviewSelection(editor.current?.selectionRange({ nonempty: true }));
      setReviewDock((current) => current && (current.anchor || anchor) ? { ...current, anchor } : current);
    }
  }

  function cancelFollow() {
    followRequest.current = null;
    setHighlight((current) => current?.fromCursor ? null : current);
  }

  function updateEditorPreferences(patch) {
    if (patch.followSource === false) cancelFollow();
    if (patch.spelling === false) setSpellingChoice(null);
    const resized = patch.editorZoom !== undefined && patch.editorZoom !== requestedSourceZoom.current;
    if (resized || (patch.lineHeight !== undefined && patch.lineHeight !== view.lineHeight)) {
      editor.current?.rememberZoomCaret();
    }
    if (resized) requestedSourceZoom.current = patch.editorZoom;
    setView(patch);
  }

  function stepEditorZoom(direction) {
    const next = direction === 0 ? 100 : stepSourceZoom(requestedSourceZoom.current, direction);
    if (next !== undefined) updateEditorPreferences({ editorZoom: next });
  }

  function sourceZoomCommand(direction) {
    return { run: () => stepEditorZoom(direction), reason: !editor.current?.canUseZoomShortcut() };
  }

  function captureSavedCompile(source, onSavedSuccess) {
    const proof = currentSummaryCapture(compilationRoom);
    if (!proof || doc.isDestroyed || !sameTypesetting(source, snapshot(doc))) return null;
    return build => {
      const current = currentSummaryCapture(compilationRoom);
      if (build.project === source && !doc.isDestroyed && current?.capability === proof.capability &&
          current.revision === proof.revision && current.savedDigest === proof.savedDigest && sameTypesetting(source, snapshot(doc))) {
        setSavedCompilation({ room: compilationRoom, build, proof });
        if (build.result && !proof.summaryOnly) void onSavedSuccess?.(proof);
      }
    };
  }

  async function startCompile({ freshAuxiliary } = {}) {
    if (openingProject) return;
    showPdfTab();
    return compile.runRequested(snapshot(doc), { freshAuxiliary, onSavedSuccess: projectCompilation.captureNotification() });
  }

  const importCompileStarted = useRef(false);
  useEffect(() => {
    if (!session.compileOnOpen || importCompileStarted.current || openingProject || !project.main) return;
    let canceled = false;
    queueMicrotask(() => {
      if (canceled || doc.isDestroyed) return;
      importCompileStarted.current = true;
      showPdfTab();
      const draft = snapshot(doc);
      const verified = session.toolLaunch?.verified;
      if (verified?.result && sameTypesetting(verified.project, draft)) compile.publishBuild(verified);
      else void compile.runRequested(draft);
    });
    return () => { canceled = true; };
  }, [session.compileOnOpen, openingProject, project.main, doc]);

  function previewProjectCompilation(revision, signal, onCompile, onReadProgress) {
    const receipt = projectCompilation.receipt;
    if (!compilationRoom || !receipt || receipt.revision !== revision || receipt.projectId !== compilationRoom.project.id) {
      throw Object.assign(new Error('Saved compilation preview is unavailable.'), { code: 'revision-changed' });
    }
    const { project: savedProject, connection, saver } = compilationRoom;
    const { checkpoint } = connection;
    return compileSharedSavedPreview({ project: savedProject, connection, saver, checkpoint, capability: checkpoint.getCapability(),
      compile: compile.trialCompile, onCompile, onReadProgress, expectedDigest: receipt.savedDigest }, revision, signal);
  }

  async function compileProposal({ capability, taskId, operationId, revision }) {
    if (!accountRoom || !capability?.checkpointOwner || openingProject || doc.isDestroyed || compile.foregroundBusy()) return;
    const { connection, saver } = accountRoom;
    const { checkpoint } = connection;
    if (connection.getStatus() !== 'synced' || checkpoint.hasSessionChanged() ||
        checkpoint.getCapability() !== capability || capability.revision > revision) return;
    const saved = saver.getState();
    if (saved.status !== 'saved' || saved.available === false || saved.revision !== revision) return;

    // Capture the same synchronous document generation that the room saver has confirmed.
    const source = snapshot(doc);
    const attempt = { capability, taskId, operationId, revision, status: 'compiling' };
    setProposalCompile(attempt);
    setTab('pdf');
    const build = await compile.runRequested(source);
    const status = build?.result ? 'compiled' : build ? 'failed' : 'interrupted';
    const result = { ...attempt, status, ...(status === 'failed' && { issues: build.issues }) };
    if (build) proposalBuildResults.current.set(build, result);
    setProposalCompile((current) => current === attempt ? result : current);
  }

  function showAcceptedPreview({ current, trial }) {
    if (openingProject || !current() || !compile.result && !trial ||
        compile.task || compile.backgroundTask || compile.foregroundBusy()) return;
    const source = snapshot(doc);
    if (!compile.failed && sameTypesetting(compile.result?.project, source)) return;
    const build = trial?.build;
    if (build?.result && trial.externalPackages === externalPackages && sameTypesetting(build.project, source)) {
      compile.publishBuild({ ...build, project: source, result: { ...build.result, project: source } });
    } else void compile.runVerified(source, current);
  }
  function openFileTrial(origin = 'toolbar') {
    if (openingProject) return;
    const pinned = origin === 'pinned';
    const autoStart = origin === 'source' || origin === 'file-actions';
    if (pinned ? !trials.pin : !trialTargets.length || compile.task || autoStart && !activeTrial) return;
    const initial = pinned ? trials.pin.path : activeTrial ? active : lastTrialFile.current || trials.pin?.path;
    setModal({ type: 'file-trial', initial, autoStart, origin });
  }

  function selectTrialSource(location) {
    if (!location || !(files.get(location.path) instanceof Y.Text)) return false;
    closeModal();
    selected(location);
    return true;
  }

  function chooseBibliographySource(regenerateBibliography, keepDialog = false) {
    settings.set('regenerateBibliography', regenerateBibliography);
    if (!keepDialog) setModal(null);
    showPdfTab();
    void compile.run(snapshot(doc), true, null, { freshAuxiliary: regenerateBibliography });
  }

  const compileShortcutTipShown = useRef(false);
  const compileShortcutTipWatch = useRef(null);
  useLayoutEffect(() => () => {
    compileShortcutTipWatch.current?.();
    compileShortcutTipWatch.current = null;
  }, [session.draft]);
  function showCompileShortcutTip(shortcut) {
    const draft = session.draft;
    draft?.retry();
    if (!draft || !session.persistent || compileShortcutTipShown.current || compileShortcutTipWatch.current) return;
    try {
      if (localStorage.getItem(compileShortcutTipKey)) {
        compileShortcutTipShown.current = true;
        return;
      }
    } catch { /* The tip can still appear once in this workbench. */ }

    function confirmSaved() {
      const status = draft.snapshot();
      if (status !== 'saved' && status !== 'deleted') return;
      compileShortcutTipWatch.current?.();
      compileShortcutTipWatch.current = null;
      if (status !== 'saved') return;
      compileShortcutTipShown.current = true;
      try { localStorage.setItem(compileShortcutTipKey, 'shown'); } catch { /* Storage is optional for the hint. */ }
      report(t('草稿已自动保存在此浏览器。{key} 也会编译。', 'Draft saved automatically in this browser. {key} also compiles.',
        { key: formatLatexShortcut(shortcut[latexShortcutPlatform()]) }));
    }

    compileShortcutTipWatch.current = draft.subscribe(confirmSaved);
    confirmSaved();
  }

  const onShortcut = useEffectEvent((event) => {
    runLatexShortcut(event, (id) => toolCommands(true)[id], {
      blocked: Boolean(modal || inline || document.querySelector('dialog[open]')),
    });
  });
  useEffect(() => {
    function shortcut(event) {
      onShortcut(event);
    }
    // Reserve registered chords before CodeMirror can interpret Shift+/ as source commenting.
    window.addEventListener('keydown', shortcut, true);
    return () => window.removeEventListener('keydown', shortcut, true);
  }, []);

  function jumpToPdf() {
    const { line = 1, column = 1 } = editor.current?.caretAfterSelection() ?? {};
    jumpToPdfPoint({ path: active, line, column });
  }

  function jumpToPdfPoint(target) {
    cancelFollow();
    const location = caretPdfLocation(result, target);
    if (!location) { report(t('这行附近没有可定位的排版内容。', 'No rendered content was found near this line.')); return false; }
    revealPane('pdf');
    setHighlight({ ...location });
    return true;
  }

  function showProposalPdf(target) {
    if (sameTypesetting(result?.project, snapshot(doc)) && jumpToPdfPoint(target)) setPreviewFocus((count) => count + 1);
  }

  function openPdfPeek(heading = false, fromFinder = false) {
    const blockingDialog = modal && !(fromFinder && (modal.type === 'tool-finder' || modal.type === 'help'));
    if (blockingDialog || (!heading && !texFile(active))) return false;
    const current = snapshot(doc);
    const build = sameTypesetting(result?.project, current) ? result : null;
    const caret = editor.current?.cursorPosition();
    const point = heading ? sectionTarget : caret && { ...caret, path: active };
    if (!point || (heading && (!build || !sectionPage?.location))) return false;
    const locations = heading ? { places: [sectionPage.location], location: sectionPage.location }
      : printedCaretPlaces(build, point, followLocator.current);
    const token = {};
    pendingPdfPeek.current = token;
    setModal({ type: 'pdf-peek', project: current, point, build, ...locations, token, restore: editor.current?.rememberSelection() });
    if (!build) {
      const update = (patch) => setModal((open) => open?.token === token ? { ...open, ...patch } : open);
      const wanted = () => {
        if (pendingPdfPeek.current !== token) return false;
        if (sameTypesetting(current, snapshot(doc))) return true;
        pendingPdfPeek.current = null;
        update({ abandoned: true });
        return false;
      };
      void compile.compileForPreview(current, wanted, (queued) => update({ queued })).then((outcome) => {
        if (!wanted()) return;
        const compiled = outcome?.result;
        update({ build: compiled, ...printedCaretPlaces(compiled, point, followLocator.current),
          problem: compiled ? null : outcome?.runtimeDownload ? 'runtime-unavailable' : outcome ? 'failed' : 'stopped' });
      });
    }
    return true;
  }

  function selectPdfPeek(index) {
    setModal((open) => open?.type === 'pdf-peek' && open.places?.[index] ? { ...open, location: open.places[index] } : open);
  }

  function dismissPdfPeek() {
    pendingPdfPeek.current = null;
    const restore = requestedPeek?.restore;
    // Close the native dialog before restoring the selection. A later frame
    // could steal focus from the next menu or undo a new caret movement.
    flushSync(() => setModal(null));
    if (!document.querySelector('dialog[open]')) restore?.();
  }

  function expandPdfPeek() {
    if (pdfPeek.changed || !pdfPeek.location || !sameTypesetting(pdfPeek.build.project, snapshot(doc))) return;
    pendingPdfPeek.current = null;
    setModal(null);
    revealVerifiedPdf(pdfPeek.location);
  }

  function printedTextAnchor(compiled, target) {
    const raw = compiled.files[target.path].slice(target.from, target.to);
    return anchorSourceRange(files, { ...target, raw });
  }

  function requestTextRefresh() {
    setRefreshText(result);
    return false;
  }

  function pickPdf(candidates, { provePrinted, printedFlow, locateLine, offset, ...click }, restoreFocus) {
    setHighlight(null);
    setSourceRecovery(null);
    if (activeBuild.current !== result) return;
    setRefreshText(null);
    const before = result.project;
    const current = snapshot(doc);
    const changed = !sameTypesetting(before, current);
    if (!click.anchor) {
      if (changed) return requestTextRefresh();
      const compiled = before;
      const location = pickedPdfSource(compiled, candidates, click);
      if (location) selected(location);
      else if (previewMode === 'source') offerRelatedSource([], click.point, restoreFocus);
      return;
    }
    if (inline || modal) return;
    const compiled = changed ? current : before;
    const figure = !changed && !click.quick && renderedStructureAt(compiled.files, candidates.filter(({ kind }) => kind === 'figure'), (_files, point) => generatedFigure(compiled, point));
    if (figure) {
      setModal({ type: 'figure', existing: figure, compiled, location: figure, restoreFocus });
      showPdfTab();
      revealPreviewSource(figure);
      return;
    }
    const printed = { candidates, text: click.text, point: click.point, provePrinted };
    const original = visualTarget(before.files, candidates, click.text, { printedFlow, offset }) || (!click.quick && formulaTarget(before.files, candidates));
    if (click.quick && !original) return;
    const target = changed ? currentPrintedText(before, current, original) : original;
    if (changed && !target) return requestTextRefresh();
    if (target) {
      let table = (target.kind === 'cell' && generatedTable(compiled.files, target)) || nativeTable(compiled.files, target);
      if (table?.name === 'longtable' && target.kind === 'cell') {
        table = nativeTableAtPrinted(compiled.files, printed, target) || { ...table, selection: null };
        const [row, column] = table.selection ?? [];
        const cell = table.rows[row]?.cells.find((item) => item.column === column);
        if (table.rows[row]?.part !== 'body' || !cell || target.from < cell.slotFrom || target.to > cell.slotTo) {
          if (!click.quick) openWholeTable(table, compiled, restoreFocus);
          return;
        }
      } else if (table?.native && target.kind === 'cell' && !provePrinted?.()) {
        if (!click.quick) openWholeTable({ ...table, selection: null }, compiled, restoreFocus);
        return;
      }
      const layout = table ? null : generatedColumnLayout(compiled.files, target);
      const section = headingInsertionContext(compiled, target);
      const caret = target.kind === 'formula' ? 0 : target.caret ?? inlineTextCaret(target.text, click.text, offset, locateLine);
      const location = printedInsertionLocation(compiled, target);
      const insertBlock = location && (action => {
        setInline(null);
        editPrintedSelection({ result, target, location, compiled }, action, undefined, restoreFocus);
      });
      setInline({ ...click, target, compiled, printedText: printedTextAnchor(compiled, target), table, layout, section, caret, restoreFocus, insertBlock });
      showPdfTab();
      revealPreviewSource(target);
    } else {
      const table = (!click.text.trim() && generatedTableAt(compiled.files, candidates))
        || nativeTableAtPrinted(compiled.files, printed);
      if (table) { openWholeTable(table, compiled, restoreFocus); return; }
      const layout = renderedStructureAt(compiled.files, candidates, generatedColumnLayout);
      if (layout) { openColumnLayout(layout, compiled, restoreFocus); return; }
      if (!click.text.trim()) return;
      offerRelatedSource(candidates, click.point, restoreFocus);
    }
  }

  function offerRelatedSource(candidates, { page, x, y }, restoreFocus) {
    const source = candidates.find(({ path, line }) => line > 0 && typeof result.project.files[path] === 'string');
    const marker = { page, left: x - 4, right: x + 4, top: y - 4, bottom: y + 4, pdf: result.pdf };
    setSourceRecovery({ build: result, marker, source, restoreFocus });
  }

  function openRelatedSource() {
    if (!currentRecovery?.source || !sameTypesetting(currentRecovery.build.project, snapshot(doc))) return false;
    const { path, line } = currentRecovery.source;
    selected({ path, line, column: 1 });
    setSourceRecovery({ ...currentRecovery, opened: true });
    return true;
  }

  function returnToPdfPoint() {
    if (!currentRecovery?.opened) return;
    // The return marker belongs to this PDF, even if the source has since been edited.
    setHighlight({ ...currentRecovery.marker });
    showPdfTab();
    setLayout((current) => current === 'source' ? 'pdf' : current);
    setSourceRecovery(null);
    currentRecovery.restoreFocus();
  }

  function openPrintedFormat(target, compiled) {
    setPreviewMode(null);
    const formula = sourceFormulaTarget(compiled, target);
    setModal({ type: 'source-format', target, compiled, printedText: printedTextAnchor(compiled, target), formula: formula?.anchor ? { ...formula, display: false } : null });
  }

  function formatPdf({ first, last, text, result: displayed }) {
    const target = visualStyleTarget(displayed.project.files, first, last, text, { renderedApostrophe: true });
    if (target) return editPrintedSelection({ result: displayed, target }, 'format');
    else report(t('请选中同一处可以唯一定位的正文或单元格文字。', 'Select plain text that maps to one source location, such as part of a paragraph or one cell.'));
  }

  function editPrintedSelection({ result: displayed, target, location, compiled: original = displayed.project }, action, value, restoreFocus) {
    if (modal || inline) return false;
    const compiled = snapshot(doc);
    if (activeBuild.current !== displayed) return requestTextRefresh();
    if (!sameTypesetting(original, compiled)) {
      target = currentPrintedText(original, compiled, target);
      if (!target) return requestTextRefresh();
      if (location) location = printedInsertionLocation(compiled, target);
    }
    setRefreshText(null);
    setPreviewMode(null);
    if (action === 'format') {
      openPrintedFormat(target, compiled);
      return;
    }
    if (action === 'style' || action === 'text') {
      try {
        const insert = action === 'style' ? formatPrintedTarget(target, value) : literalReplacement(target, value);
        applyCheckedSourceEdit({ target, compiled }, insert);
      } catch (failure) {
        report(<FailureMessage failure={failure} />, true);
        return false;
      }
      return;
    }
    // Insert blocks after the selected printed passage, even if the source
    // cursor is in another chapter. The dialogs still preview the change.
    if (!location) return;
    if (action === 'figure') setModal({ type: 'figure', location, compiled, restoreFocus });
    if (action === 'table') setModal({ type: 'asset', grid: [['', ''], ['', '']], location, compiled, restore: restoreFocus });
    if (action === 'formula') setModal({ type: 'content', kind: 'formula', location, compiled, startWithPatterns: true, restoreFocus });
  }

  function openSourceFormula(location = editor.current?.selectionRange()) {
    const before = snapshot(doc);
    const target = location && location.source === before.files[location.path] && sourceFormulaTarget(before, location);
    if (!target) {
      report(t('请把光标放在正文或完整公式中，也可以选中同一处正文。',
        'Place the cursor in text or inside a complete formula, or select text in one source location.'));
      return true;
    }
    setModal({ type: 'source-formula', target, compiled: before });
    return true;
  }

  function openEquationTemplates(restoreFocus = focusTemplateLauncher, patternQuery = '') {
    const compiled = snapshot(doc);
    const location = editor.current?.selectionRange();
    const target = location && location.source === compiled.files[location.path] && sourceFormulaTarget(compiled, location);
    const launch = { startWithPatterns: true, patternQuery, restoreFocus };
    setModal(target?.anchor ? { ...launch, type: 'source-formula', compiled, target, fromPreview: true }
      : { ...launch, type: 'content', kind: 'formula', location: sourceLocation() });
  }

  function openIndexEntry(project, target, restoreFocus, fromPreview = false) {
    if (!sameTypesetting(project, snapshot(doc))) {
      report(t('源码已有更新，请重新编译后选择文字。', 'The source changed. Recompile before selecting text.'));
      return;
    }
    const request = indexEntryRequest(project, target);
    if (request.error) {
      report(indexAuthoringMessage(request, t));
      return;
    }
    setPreviewMode(null);
    setModal({ type: 'index-entry', request, restoreFocus, fromPreview });
  }

  function indexPdf(selection, restoreFocus) {
    if (!selection) {
      report(t('先在 PDF 中选中文字，再添加索引。', 'Select text in the PDF, then choose Index selected PDF text.'));
      return;
    }
    const { first, last, text, result: displayed } = selection;
    const current = snapshot(doc);
    const original = indexPreviewTarget(displayed.project, first, last, text);
    const target = currentPrintedText(displayed.project, current, original);
    if (activeBuild.current !== displayed || (original && !target)) return requestTextRefresh();
    setRefreshText(null);
    openIndexEntry(current, target, restoreFocus, true);
  }

  useEffect(() => () => {
    evidenceControl.current?.abort();
    publicationControl.current?.abort();
  }, []);

  function manuscriptIsCurrent(build) {
    return !doc.isDestroyed && activeBuild.current === build && sameTypesetting(build.project, snapshot(doc));
  }

  function worksheetEvidenceForPage(page) {
    const records = worksheetEvidence.recordsForPage(page);
    const isCurrent = () => manuscriptIsCurrent(result) && worksheetEvidence.recordsForPage(page).length > 0;
    return records.length ? <WorksheetEvidenceCapsule key={page} notes={records} isCurrent={isCurrent}
      remove={async (note) => {
        if (!isCurrent() || !worksheetEvidence.recordsForPage(page).some(({ id }) => id === note.id)) return false;
        try { await worksheetEvidence.remove(note); }
        catch {
          report(t('无法移除本机保存的随稿证据。', 'The locally saved manuscript evidence could not be removed.'), true);
          return false;
        }
        publicationDraft.remove(note.id);
        if (records.length === 1) previewPane.current?.querySelector('.latex-preview-download')?.focus({ preventScroll: true });
        return true;
      }} /> : null;
  }

  function evidenceForPage(page, painted) {
    const placed = passageEvidence.placed;
    return <>
      {painted && worksheetEvidenceForPage(page)}
      {placed?.target.page === page && <CloudPassageEvidenceCapsule key={placed.selectedId} placement={placed} painted={painted} />}
    </>;
  }

  async function showCloudEvidenceInPdf(request, signal) {
    const placed = await passageEvidence.locate(request, signal);
    if (!placed || signal.aborted || !placed.job.isCurrent()) return false;
    setReviewDock(null);
    cancelFollow();
    setEvidenceMark(null);
    setHighlight(placed.marker);
    showPreviewMode(null);
    return true;
  }

  function exportManuscript(build, restore) {
    if (!build || !manuscriptIsCurrent(build)) return false;
    const savedNotes = () => publicationDraft.snapshot().filter((note) => note.manuscript?.main === build.project.main);
    const notes = savedNotes();
    const pending = publicationDraft.pending();
    if (!notes.length && !pending) return false;
    publicationControl.current?.abort();
    const controller = new AbortController();
    publicationControl.current = controller;
    function open(records) {
      if (controller.signal.aborted) return;
      if (!records.length || !manuscriptIsCurrent(build)) {
        restore();
        return;
      }
      setModal({ type: 'manuscript-evidence', build, notes: records, restore, draft: compiledPdfFile(build), signal: controller.signal });
    }
    if (pending) void pending.then(() => open(savedNotes()));
    else open(notes);
    return true;
  }

  function dismissManuscript() {
    publicationControl.current?.abort();
    setModal(null);
    modal.restore();
  }

  async function exportEvidenceZip(ready, selected, signal) {
    const { build } = modal;
    const current = snapshot(doc);
    const { prepareLatexReviewArchive } = await loadLatexEvidence(signal);
    const manuscriptEvidence = await prepareLatexReviewArchive({ build, doc, files, prepared: ready, selected }, signal);
    const archiveName = filename(current.title) + '.evidence.review.zip';
    const comments = exportReviews(doc);
    const complete = await materializeAttachments(current, { signal });
    const blob = await exportProject(complete, comments, null, { manuscriptEvidence });
    signal.throwIfAborted();
    return { blob, name: archiveName };
  }

  function findManuscriptWording(term, restore) {
    if (!manuscriptIsCurrent(modal.build)) return;
    setPublicationFind({ build: modal.build, term, restore, tab, layout });
    showPdfTab();
    setLayout((current) => current === 'source' ? 'pdf' : current);
  }

  function closeManuscriptFind(select) {
    setPublicationFind(null);
    if (!select || !manuscriptIsCurrent(publicationFind.build)) {
      if (select) report(t('源码版本已改变。请先编译当前稿件。', 'The source changed. Compile the current manuscript first.'), true);
      setTab(publicationFind.tab);
      setLayout(publicationFind.layout);
      publicationFind.restore();
      return false;
    }
    publicationControl.current?.abort();
    setModal(null);
    return true;
  }

  async function resumeManuscriptReview(ready, note, signal) {
    const { build } = modal;
    const { locateLatexReview } = await loadLatexEvidence(signal);
    const picked = await locateLatexReview(build, ready, note, signal);
    signal.throwIfAborted();
    if (!manuscriptIsCurrent(build)) throw new Error(t('源码版本已改变。', 'The source version changed.'));
    setModal(null);
    publicationControl.current?.abort();
    showPdfTab();
    setLayout((current) => current === 'source' ? 'pdf' : current);
    askPrintedEvidence(picked, () => setPreviewFocus((count) => count + 1), true);
    setEvidenceMark({ page: picked.page, pdf: build.pdf, nativeRects: note.target.rectangles, keepVisible: true });
  }

  function askPrintedEvidence(picked, focusStage, keyboard = false) {
    if (!picked) {
      report(t('请先在编译的 PDF 中选中文字。', 'Select text in the compiled PDF first.'));
      return;
    }
    evidenceControl.current?.abort();
    const control = new AbortController();
    evidenceControl.current = control;
    const compiled = picked.result.project;
    const worksheetRoom = worksheetView.current.room;
    const hasWorksheet = worksheetRoom && Object.entries(compiled.files).some(([path, file]) =>
      file instanceof Uint8Array && file.byteLength > 0 && file.byteLength <= maxSavedWorksheetEvidenceBytes && isSavedWorksheetEvidencePath(path));
    const bibliographyFiles = [...linkedBibliographies(compiled)];
    const anchor = picked.evidence;
    const editSelection = Boolean(anchor && !picked.linkedNumber);
    const origin = previewPosition.current?.remember();
    const id = ++evidenceCount.current;
    const assetBase = new URL('../', document.baseURI).href;
    let local;
    let openedSource = false;
    const currentProof = () => manuscriptIsCurrent(picked.result);
    const canRecheck = ({ preview: { summary } }) => !doc.isDestroyed && files.get(summary.path) instanceof Y.Text &&
      (!summary.bibliographyEntries || currentProof());
    async function adapter(signal) {
      const module = await loadLatexEvidence(signal);
      local ??= module.createLatexEvidence(picked, { documentId: doc.guid, lifetime: control.signal, readPrintedIndex: reviewPrintedIndex });
      return module;
    }
    function openWorksheet(target, file, restore) {
      const { path, from, to, original: quote } = target;
      const { connection, saver } = worksheetRoom;
      const checkpoint = connection.checkpoint;
      const capability = checkpoint.getCapability();
      const revision = saver.getState().revision;
      const current = () => {
        const saved = saver.getState();
        return Number.isSafeInteger(revision) && revision > 0 && worksheetView.current.room === worksheetRoom &&
          !control.signal.aborted && capability?.checkpointOwner &&
          connection.getStatus() === 'synced' && checkpoint.getCapability() === capability && !checkpoint.hasSessionChanged() &&
          saved.status === 'saved' && saved.available !== false && saved.revision === revision && capability.revision <= revision &&
          currentProof() && !doc.store.pendingStructs && !doc.store.pendingDs &&
          file instanceof Y.Text && files.get(path) === file && file.toString().slice(from, to) === quote;
      };
      if (!current()) return t('无法核对此选区。请保存并编译当前稿件，再重新选择。',
        'This selection could not be verified. Save and compile the current manuscript, then select the passage again.');
      revealReviewDock({ worksheetSelection: { path, from, to, quote }, isWorksheetSelectionCurrent: current, restoreWorksheetFocus: restore,
        returnTab: worksheetView.current.returnTab });
      if (usesSinglePane()) setTab('review');
      focusReviewHeading();
      return '';
    }
    function highlightFinding(target, { focus = true, signal } = {}) {
      if (signal?.aborted || !currentProof()) return false;
      if (!Number.isInteger(target.page) || target.page < 1 || target.page > picked.total) return false;
      setEvidenceSide('left');
      showPdfTab();
      setLayout((current) => current === 'source' ? 'pdf' : current);
      const match = target.page === picked.page && target.quote && anchor
        ? (target.quote === anchor.quote ? anchor : anchor.fragment(target.quote)) : null;
      if (match?.restore()) {
        setEvidenceMark(null);
        if (focus) {
          focusStage();
          requestAnimationFrame(() => {
            if (!signal?.aborted && currentProof()) match.restore();
          });
        }
      } else {
        if (target.quote && !target.rectangles?.length) return false;
        window.getSelection()?.removeAllRanges();
        setEvidenceMark({ page: target.page, pdf: picked.result.pdf, nativeRects: target.rectangles ?? [], keepVisible: true });
        if (focus) focusStage();
      }
      return true;
    }
    setEvidenceMark(null);
    setEvidenceSide('left');
    setEvidence({
      id, kind: 'latex', keyboard, signal: control.signal, name: compiled.title, manuscriptMain: compiled.main, quote: anchor?.quote, whole: picked.whole,
      label: t('编译 PDF 第 {page} 页', 'Compiled PDF page {page}', { page: picked.page }),
      current: currentProof,
      workspaceActions() {
        const hasNotes = publicationDraft.snapshot().some((note) => note.manuscript?.main === compiled.main);
        let reason;
        if (compile.foregroundBusy()) reason = t('等待当前编译结束。', 'Wait for the current compile to finish.');
        else if (!currentProof()) reason = t('重新编译并选中当前稿件中的位置。', 'Compile again and select a passage in the current manuscript.');
        else if (!hasNotes) reason = t('在当前编译稿记录一条证据。', 'Record evidence on the current compiled manuscript.');
        return [{
          id: 'latex.tool.evidence-review-zip', format: 'latex', kind: 'workbench-tool',
          label: 'Review ZIP with evidence', labelZh: '带证据的审阅 ZIP', aliases: ['editable review ZIP evidence', '随稿证据审阅 ZIP'],
          description: [layoutCopy.menus.file, reviewDeliveryLabel(locale), t('带证据的审阅 ZIP…', 'Review ZIP with evidence…'),
            t('下载带证据的审阅 ZIP', 'Download review ZIP with evidence')].join(direction === 'rtl' ? ' ‹ ' : ' › '),
          state: reason ? 'unavailable' : 'workbench-only',
          ...(reason && { reason }),
        }];
      },
      publicationDraft,
      async attachPublication(note, { citedRegion = false } = {}) {
        if (!local || !currentProof()) return false;
        const captured = citedRegion ? await local.publicationFromRegion(note, files, control.signal)
          : await local.publicationNote(note, files, control.signal);
        if (!currentProof()) return false;
        const entry = publicationDraft.attach(captured);
        try { await worksheetEvidence.remember(entry, control.signal); }
        catch { report(t('此证据仍可在当前标签页使用，但未能保存到此设备。',
          'This evidence is available in this tab. It could not be saved on this device.'), true); }
        return true;
      },
      async removePublication(id) {
        if (!currentProof()) return;
        const saved = publicationDraft.snapshot().find((note) => note.id === id);
        if (!saved || saved.manuscript?.main !== compiled.main) return;
        if (saved.manuscript.imported) {
          try { await session.removeReviewEvidence(id); }
          catch { report(t('无法移除本机保存的随稿证据。', 'The locally saved manuscript evidence could not be removed.'), true); return; }
        }
        if (saved.evidence.source?.kind === 'workbook') {
          try { await worksheetEvidence.remove(saved); }
          catch { report(t('无法移除本机保存的随稿证据。', 'The locally saved manuscript evidence could not be removed.'), true); return; }
        }
        if (!doc.isDestroyed) publicationDraft.remove(id);
      },
      openPublication: (restore) => exportManuscript(picked.result, restore),
      ...(bibliographyFiles.length > 0 && { bibliographyAudit: {
        files: bibliographyFiles,
        async list(offset, signal) {
          const module = await adapter(signal);
          return module.listLatexBibliographyCandidates(compiled, offset);
        },
      } }),
      boundary: evidenceBoundary,
      openAssistantPdfSource: (file, signal) => openAssistantPdfSource(file, signal, assetBase),
      locateFinding(target, { kind, value }) {
        if (kind !== 'quote' || !anchor) return null;
        const match = value === anchor.quote ? anchor : anchor.fragment(value);
        return match && { ...target, quote: match.quote, rectangles: match.rectangles, bounds: match.bounds };
      },
      highlight: highlightFinding,
      async read(signal) {
        const module = await adapter(signal);
        const result = await local.read(signal);
        const worksheetFile = hasWorksheet && result.source && files.get(result.source.path);
        const carriedNotes = currentProof() ? await module.latexSelectionEvidence({
          build: picked.result, doc, files, pdf: result.pdf, notes: publicationDraft.snapshot(), scope: result.proof.target,
        }, signal) : [];
        return { module, result, worksheetFile, carriedNotes: currentProof() ? carriedNotes : [] };
      },
      batch: {
        total: picked.total,
        async readPage(page, signal) {
          await adapter(signal);
          return local.readPage(page, signal);
        },
        async openPage(page, signal, options) {
          const [, { PdfEvidenceExcerpt: View }] = await Promise.all([adapter(signal), loadPdfEvidence(signal)]);
          const { proof: source, pdf } = await local.openPage(page, signal, options);
          return { View, source, pdf, assetBase };
        },
        render({ View, source, pdf }) {
          return <View key={source.target.page} source={source} pdf={pdf} assetBase={assetBase} signal={control.signal} show={highlightFinding} />;
        },
      },
      ...(editSelection && { manuscript: {
        selectionId: id, quote: anchor.quote, assetBase, current: currentProof,
        async prepare({ restore, ...options }) {
          if (!currentProof()) throw new Error(t('源码版本已改变。', 'The source version changed.'));
          const module = await adapter(control.signal);
          const reviewer = name || t('本机评审', 'Local reviewer');
          const reviewed = await module.prepareLatexChart(compiled, local.source, { ...options, assetBase }, reviewer, control.signal);
          control.signal.throwIfAborted();
          if (!currentProof()) throw new Error(t('源码版本已改变。', 'The source version changed.'));
          setModal({ type: 'review-proposal', base: reviewed.base, archive: reviewed.archive, atomic: true, restore });
        },
      } }),
      ...((editSelection || bibliographyFiles.length > 0) && { assistantEdit: {
        canRecheck,
        previewTypes({ result }) {
          const target = result.source;
          if (!editSelection || !target || target.kind === 'table') return [];
          return target.style ? ['replace-text', 'format-text'] : ['replace-text'];
        },
        async prepare(target, change, signal, _selection, author) {
          const module = await adapter(signal);
          if (!currentProof()) throw new Error(t('源码版本已改变。', 'The source version changed.'));
          const clients = { codex: 'Codex', 'claude-code': 'Claude Code' };
          const clientName = clients[author.client] ?? author.client;
          const reviewer = t('本机助手 · {clientname}', 'Local assistant · {clientname}', { clientname: clientName });
          const cleanup = change.type === 'remove-unused-citation' || change.type === 'remove-unused-citations';
          const reviewed = cleanup ? await module.prepareBibliographyCleanup(compiled, change, reviewer) : change.type === 'format-text' ?
            await module.prepareLatexFormatting(compiled, local.source, change.style, reviewer) :
            await module.prepareLatexEvidence(compiled, local.source, change.text, reviewer);
          const current = snapshot(doc);
          const comparison = buildReviewProposal(reviewed.base, reviewed.archive, current, []);
          if (!currentProof() || comparison.rows.some(({ conflict }) => conflict)) throw new Error(t('需要重新定位选区。', 'Locate the selection again.'));
          const decisions = new Map(comparison.rows.map(({ id }) => [id, { mode: 'accept' }]));
          const plan = reviewProposalPlan(current, reviewed.archive, comparison, decisions);
          const trial = await compile.trialCompile(plan.draft, signal);
          signal.throwIfAborted();
          if (!trial?.result) throw new Error(t('修改未能通过试编译。', 'The source change did not pass trial compilation.'));
          if (cleanup && !await module.bibliographyTrialMatches(picked.result, trial.result, signal)) {
            throw new Error(t('移除后版面、书目或链接目标发生变化。请人工核对。', 'Removal changed the printed document, bibliography, or link destinations. Review it manually.'));
          }
          const location = cleanup ? reviewed : local.source;
          return { summary: { format: 'latex', path: location.path, line: location.line, revision: target.revision,
            before: cleanup ? change.type === 'remove-unused-citation' ? change.key :
              t('{count} 条书目条目', '{count} bibliography entries', { count: reviewed.removals.length }) :
              change.type === 'format-text' ? local.source.original : anchor.quote,
            after: cleanup ? t('移除未引用的条目', 'Remove unused bibliography entries') : reviewed.after ?? change.text,
            ...(cleanup && { bibliographyEntries: reviewed.removals }),
            changeType: change.type, reviewer },
          localArtifact: { ...reviewed, trialProof: { trial, baseline: picked.result },
            ...(cleanup && { bibliographyCurrent: currentProof,
              guard: (plan) => currentProof() && sameTypesetting(trial.result.project, plan.draft) }) } };
        },
        open(proposal, restore) {
          if (!canRecheck(proposal)) throw new Error(t('请重新定位这处修改。', 'Locate the target again.'));
          const { path, reviewer } = proposal.preview.summary;
          setModal({ type: 'review-proposal', ...proposal.preview.localArtifact, atomic: true, restore, decision: proposal.decision,
            assistant: { path, reviewer } });
        },
      } }),
      render({ module, result, worksheetFile }, recordRecognition) {
        const View = module.LatexEvidence;
        const worksheet = worksheetView.current.room === worksheetRoom && worksheetFile instanceof Y.Text && result.source?.original?.length > 0 &&
          result.source.original.length <= 2_048 && result.source.original.isWellFormed();
        return <View result={result} signal={control.signal} assetBase={assetBase} recordRecognition={recordRecognition} pageReview={!anchor}
          openWorksheet={worksheet ? restore => openWorksheet(result.source, worksheetFile, restore) : undefined} openSource={(target) => {
          const content = snapshot(doc).files[target.path];
          if (content !== compiled.files[target.path] ||
              (target === result.navigationSource || target.kind === 'index-marker' || target.kind === 'citation') && !currentProof()) {
            return t('源码版本已变化。请重新定位后打开。', 'The source changed. Locate it again before opening.');
          }
          const first = sourcePoint(content, target.from);
          const last = sourcePoint(content, target.to);
          openedSource = true;
          setEvidenceSide('right');
          selected({ path: target.path, ...first, endLine: last.line, endColumn: last.column });
          return '';
        }} editTable={(target, restore) => {
          if (snapshot(doc).files[target.path] !== compiled.files[target.path]) {
            return t('源码版本已变化。请重新定位后打开。', 'The source changed. Locate it again before opening.');
          }
          setModal({ type: 'asset', existing: target, compiled, location: target, restore,
            review: async (snippet) => {
              const reviewed = await module.prepareLatexTable(compiled, target, snippet, name || t('本机评审', 'Local reviewer'));
              control.signal.throwIfAborted();
              setModal({ type: 'review-proposal', ...reviewed, restore });
            },
          });
          return '';
        }} previewChange={async (target, replacement, restore) => {
          const reviewed = await module.prepareLatexEvidence(compiled, target, replacement, name || t('本机评审', 'Local reviewer'));
          control.signal.throwIfAborted();
          setModal({ type: 'review-proposal', base: reviewed.base, archive: reviewed.archive, restore });
        }} />;
      },
      restore() {
        if (openedSource) { showPdfTab(); setLayout(layout); }
        origin?.restore();
        if (picked.restoreLink) requestAnimationFrame(picked.restoreLink);
        else focusStage();
        if (anchor) requestAnimationFrame(anchor.restore);
      },
    });
  }

  function closePrintedEvidence() {
    evidenceControl.current?.abort();
    setEvidence(null);
    setEvidenceMark(null);
    evidence?.restore();
  }

  function applyIndexEntry(change) {
    try {
      void applyInsertion(change, modal.fromPreview);
      const after = snapshot(doc);
      const source = after.files[change.path];
      const { from, to, marker } = change.origin;
      const end = sourcePoint(source, to);
      setIndexVisit({ project: after, printed: change.printed,
        origin: { path: change.path, ...sourcePoint(source, from), endLine: end.line, endColumn: end.column },
        marker: { path: change.path, ...sourcePoint(source, marker), selectionLength: change.entry.length },
        restoreSource: modal.fromPreview ? null : modal.restoreFocus });
      setIndexPrint(null);
      setIndexView(null);
      closeModal();
      if (modal.fromPreview) modal.restoreFocus();
      return null;
    } catch (failure) { return failure.message; }
  }

  function viewIndexEntry(location) {
    if (!indexReport?.locations.includes(location) || !sameTypesetting(currentIndex.project, snapshot(doc))) return;
    const back = currentIndexView?.back || { tab, layout, preview: previewPosition.current?.remember() };
    setIndexView({ build: result, target: indexTarget, back });
    revealVerifiedPdf(location, result, back);
  }

  function returnFromIndex() {
    if (!currentIndexView || !sameTypesetting(currentIndex.project, snapshot(doc))) return;
    const { back } = currentIndexView;
    setIndexView(null);
    setHighlight(null);
    back.preview?.restore();
    if (back.tab === 'pdf') {
      const original = caretPdfLocation(result, currentIndex.origin, followLocator.current);
      if (original && original.page !== back.preview?.page) revealVerifiedPdf(original);
      else { showPdfTab(); setPreviewFocus((count) => count + 1); }
      revealPreviewSource(currentIndex.origin);
    } else {
      selected(currentIndex.origin);
      if (currentIndex.restoreSource) requestAnimationFrame(currentIndex.restoreSource);
    }
    setLayout(back.layout);
  }

  function dismissIndexResult() {
    setIndexView(null);
    setIndexVisit(null);
    if (tab === 'pdf') setPreviewFocus((count) => count + 1);
    else requestAnimationFrame(() => editor.current?.focus());
  }

  function revealPreviewSource(target) {
    setPath(target.path);
    setFocus({ ...target, keepPreview: true });
  }

  function applyCheckedSourceEdit({ target, compiled, printedText }, insert, origin = 'preview', verified) {
    const current = snapshot(doc);
    // A peer may have edited the source while the text editor was open.
    if (printedText && !sameTypesetting(compiled, current)) {
      target = currentPrintedText(compiled, current, target);
      const anchor = resolveSourceRange(doc, files, printedText);
      if (!target || anchor?.from !== target.from || anchor.to !== target.to) {
        requestTextRefresh();
        throw Object.assign(new Error(t('源码已变化，请先重新编译。', 'The source changed. Recompile before applying this edit.')),
          { code: 'printed-text-changed' });
      }
      compiled = current;
    }
    if (!sameTypesetting(compiled, current)) throw new Error(origin === 'manuscript'
      ? t('源码已变化，请重新查看检查结果。', 'The source changed. Review the refreshed check before editing.')
      : origin === 'reference' ? t('源码已变化，请重新选择引用位置。', 'The source changed. Reopen the reference picker at the current position.')
        : t('源码已变化，请先重新编译。', 'The source changed. Recompile before applying this edit.'));
    const before = compiled.files[target.path];
    if (insert === before.slice(target.from, target.to)) return;
    validateFiles({ ...current.files, [target.path]: before.slice(0, target.from) + insert + before.slice(target.to) });
    const undo = managerFor(files.get(target.path));
    undo?.stopCapturing();
    applySourceEdit(doc, target.path, before, [{ from: target.from, to: target.to, insert }]);
    undo?.stopCapturing();
    revealPreviewSource(target);
    const after = snapshot(doc);
    if (sameTypesetting(verified?.project, after)) compile.publishBuild(verified);
    else void compile.run(after, true);
  }

  function openFormulaTools(draft) {
    setModal({ type: 'formula-tools', existing: inline.target, initial: draft, compiled: inline.compiled,
      target: sourceFormulaTarget(inline.compiled, inline.target), restoreFocus: inline.restoreFocus,
      startWithPatterns: draft.startWithPatterns });
    setInline(null);
  }

  function openPreviewSection() {
    if (!inline?.section) return;
    setModal({ type: 'structure', context: inline.section, compiled: inline.compiled, restoreFocus: inline.restoreFocus });
    setInline(null);
  }

  function applySection(change) {
    if (!change.heading) return applyInsertion(change);
    const context = modal.context;
    const owner = context?.target.path || Object.keys(change.changes)[0];
    const undo = managerFor(files.get(owner));
    const previous = undo?.undoStack.at(-1);
    const prior = context?.heading;
    const original = prior && anchorSection(files, {
      ...prior, raw: change.project.files[prior.path].slice(prior.from, prior.to),
    });
    const building = applyInsertion({ ...change, undoPath: owner }, false, true);
    const anchor = anchorSection(files, change.heading);
    const added = undo?.undoStack.at(-1);
    const entry = { anchor, original, owner, linkedSource: change.additions[change.heading.path] };
    if (anchor && added && added !== previous) {
      added.meta.set(sectionUndo, entry);
      setSection({ entry });
      pendingSectionView.current = context ? entry : null;
    }
    const point = sectionSource(doc, files, anchor)?.body ?? { path: change.path, line: change.line };
    if (context) {
      const location = owner === point.path ? point : { path: owner, line: context.target.line + 2 };
      revealPreviewSource(location);
      showPdfTab();
    } else selected(point);
    return building;
  }

  function writeSectionBody() {
    const point = sectionSource(doc, files, section?.entry.anchor)?.body;
    if (point && !section?.undone) selected(point);
  }

  function showSectionInPdf() {
    if (!sectionPage?.location || !sameTypesetting(result.project, snapshot(doc))) return;
    const current = sectionSource(doc, files, section.undone ? section.entry.original : section.entry.anchor);
    if (!current || current.from !== sectionTarget.from) return;
    revealVerifiedPdf(sectionPage.location);
  }

  function revealVerifiedPdf(location, indexBuild, indexVisit) {
    cancelFollow();
    setInspection(null);
    setSourceRecovery(null);
    setInline(null);
    showPdfTab();
    setLayout((current) => current === 'source' ? 'pdf' : current);
    setHighlight({ ...location, keepVisible: !indexBuild, quiet: !indexBuild, indexBuild, indexVisit });
    setPreviewFocus((count) => count + 1);
  }

  function dismissSection() {
    setSection((current) => current && { ...current, dismissed: true });
    if (tab === 'source' && layout !== 'pdf') editor.current?.focus();
    else if (tab === 'files') projectList.current?.focus();
    else setPreviewFocus((count) => count + 1);
  }

  function applyInline(value, format) {
    try {
      if (inline.target.kind === 'formula') {
        const plan = formulaEditPlan(inline.compiled, inline.target, value);
        applyInsertion({ ...plan, project: inline.compiled, undoPath: plan.path }, true);
      } else {
        const { target, table } = inline;
        const cell = table?.native && table.rows[table.selection[0]].cells.find(({ from, to }) => from === target.from && to === target.to);
        const run = cell ? { ...target, kind: cell.kind, tableCell: true } : target;
        applyCheckedSourceEdit(inline, format
          ? formattedReplacement(run, value, format.style, format.start, format.end)
          : literalReplacement(run, value));
      }
      return null;
    } catch (failure) {
      if (failure.code === 'printed-text-changed') return { message: failure.message, changed: true };
      return formulaEditIssue(failure, t, value);
    }
  }

  function applyVisualFormat(style) {
    try { applyCheckedSourceEdit(modal, formatPrintedTarget(modal.target, style)); }
    catch (failure) { report(<FailureMessage failure={failure} />, true); }
    closeModal();
  }

  function openWholeTable(table, compiled, restoreFocus, intake) {
    if (!table) return;
    if (table.native) setModal({ type: 'native-table', existing: table, compiled, restoreFocus, intake,
      bindings: captureWorksheetBindings(doc, compiled.files) });
    else setModal({ type: 'asset', existing: table, compiled, location: table, restore: restoreFocus });
    setInline(null);
    const [row, column] = table.selection ?? [];
    const cell = table.name === 'longtable' && table.rows[row]?.cells.find((item) => item.column === column);
    revealPreviewSource(cell ? { path: table.path, ...sourcePoint(compiled.files[table.path], cell.from) } : table);
  }

  function openSourceTable() {
    const caret = editor.current?.caretAfterSelection();
    const compiled = snapshot(doc);
    const position = caret && { ...caret, path: active };
    const table = position && (generatedTable(compiled.files, position) || nativeTable(compiled.files, position));
    if (table) openWholeTable(table, compiled, editor.current?.rememberSelection());
    else report(t('请将光标放在受支持的 LaTeX 表格内。', 'Place the cursor inside a supported LaTeX table.'), true);
  }

  function applyNativeTable(plan, verified) {
    applyInsertion({ ...plan, project: plan.current, verified }, true);
    closeModal();
  }

  function insertColumnLayout(event, rows) {
    closeMenu(event);
    insertColumns(rows);
  }

  function insertColumns(rows, restoreFocus = focusLayoutLauncher) {
    setModal({ type: 'columns', rows, location: sourceLocation(), restoreFocus });
  }

  function openColumnLayout(layout, compiled, restoreFocus) {
    if (!layout) return;
    setModal({ type: 'columns', existing: layout, compiled, restoreFocus });
    setInline(null);
    revealPreviewSource(layout);
  }

  function focusLayoutPage(issue, page) {
    const mark = issue.marks.find((item) => item.page === page);
    if (!mark) return;
    const focusBox = mark.regions[0] || mark.frame;
    setHighlight({
      left: Math.min(mark.frame.left, focusBox.left), right: Math.max(mark.frame.right, focusBox.right),
      top: focusBox.top, bottom: Math.max(focusBox.top + 2, Math.min(focusBox.top + 20, focusBox.bottom)),
      page, quiet: true,
    });
  }

  function selectLayoutIssue(issue, inspect = false) {
    const { box } = issue;
    const compiled = modal.compiled.project;
    if (!sameTypesetting(compiled, snapshot(doc)) || result !== modal.compiled) {
      closeModal();
      modal.focusStage();
      report(t('排版已更新，请查看最新检查结果。', 'The layout changed. Open the updated layout checks.'));
      return;
    }
    const layout = generatedColumnLayout(compiled.files, box.anchor);
    if (!layout) return;
    if (inspect) {
      setInspection({ compiled: modal.compiled, issue, layout });
      setInline(null);
      revealPreviewSource(box.anchor);
      focusLayoutPage(issue, box.page);
      closeModal();
      modal.focusReview();
      return;
    }
    setHighlight({ ...box.bounds, page: box.page, bottom: Math.min(box.bounds.top + 20, Math.max(box.bounds.bottom, box.bounds.top + 2)) });
    openColumnLayout(layout, compiled, modal.focusStage);
  }

  async function reviewLayoutAction(action, restoreFocus, focusStage) {
    if (action === 'close') {
      setInspection(null);
      setHighlight(null);
      return;
    }
    if (!layoutInspection || compile.task) return;
    if (action === 'edit') {
      openColumnLayout(layoutInspection.layout, result.project, restoreFocus);
      return;
    }
    if (!fitPlan || !sameTypesetting(result.project, snapshot(doc))) return;
    try { validateFiles(fitPlan.project.files); }
    catch (failure) { report(<FailureMessage failure={failure} />, true); return; }

    const id = Symbol('layout-trial');
    setModal({ type: 'layout-fit', id, plan: fitPlan, original: result, pending: true, restoreFocus, focusStage });
    const build = await compile.trialCompile(fitPlan.project);
    const review = reviewColumnFit(result, build?.result, fitPlan);
    setModal((current) => current?.id === id ? { ...current, pending: false, build, review } : current);
  }

  function dismissLayoutFit() {
    if (modal.pending && compile.task?.trial) compile.stop();
    closeModal();
    if (layoutInspection) modal.restoreFocus();
    else modal.focusStage();
  }

  function applyLayoutFit() {
    if (!modal.review?.fits || !modal.build?.result || compile.task || result !== modal.original) return;
    try {
      applyCheckedSourceEdit({ target: modal.plan.target, compiled: modal.original.project }, modal.plan.insert, 'preview', modal.build);
      closeModal();
      modal.focusStage();
    } catch (failure) { report(<FailureMessage failure={failure} />, true); }
  }

  function repairManuscript(issue, checked) {
    try {
      applyCheckedSourceEdit({ target: issue, compiled: checked }, issue.replace, 'manuscript');
      return null;
    } catch (failure) { return failure.message; }
  }

  function reviewPackageRepair(plan, launcher) {
    if (!compile.current || compile.foregroundBusy() || !sameTypesetting(project, snapshot(doc))) return;
    packageLauncher.current = launcher;
    setPackageVisit(null);
    setModal({ type: 'compile-package', id: ++packageSession.current, first: plan, externalPackages, previous: compile.result,
      before: { project, result: null, issues: compile.issues, log: compile.log, logTruncated: compile.logTruncated,
        logTruncatedAtEnd: compile.logTruncatedAtEnd, bibliographyLog: compile.bibliographyLog, recovery: compile.bibliographyRecovery },
    });
  }

  function packageTrialCurrent() {
    return !doc.isDestroyed && modal.externalPackages === externalPackages && sameTypesetting(modal.before.project, snapshot(doc));
  }

  function tryPackageRepair(candidate, signal) {
    if (packageTrialCurrent()) return compile.trialCompile(candidate, signal);
  }

  function applyPackageRepair(plan, build) {
    try {
      if (!packageTrialCurrent() || compile.foregroundBusy() || !build.result || !sameTypesetting(build.project, plan.draft)) {
        throw new Error(t('试编稿已过时，请用当前稿件重新试编。', 'The trial is out of date. Try the repair on the current draft.'));
      }
      const undo = managerFor(files.get(plan.path));
      const previous = undo?.undoStack.at(-1);
      applyInsertion({ path: plan.path, line: plan.line, focus: { path: plan.path, line: plan.line, column: plan.column },
        project: modal.before.project, changes: { [plan.path]: [plan.patch] }, verified: build });
      const added = undo?.undoStack.at(-1);
      if (added && added !== previous) added.meta.set(packageRepairUndo, {
        before: modal.before, after: build, previous: modal.previous, externalPackages,
      });
      closeModal();
      return null;
    } catch (failure) { return failure.message; }
  }

  function visitPackageSource(location) {
    if (!packageTrialCurrent()) return t('稿件已更新。请重新编译以打开当前源码行。', 'The draft changed. Recompile to open the current source line.');
    try {
      selectCheckedSource(location, modal.before.project);
      setPackageVisit(modal);
      return null;
    } catch (failure) { return failure.message; }
  }

  function returnToPackageRepair() {
    setModal(packageVisit);
    setPackageVisit(null);
  }

  function dismissPackageRepair() {
    const returnToLauncher = packageTrialCurrent() && compile.current && packageLauncher.current?.isConnected;
    if (compile.task?.trial) compile.stop();
    closeModal();
    if (returnToLauncher) focusPackageLauncher();
    else focusDiagnostics();
  }

  function refreshPackageRepair() {
    closeModal();
    revealDiagnostics();
    focusDiagnostics();
    void compile.run(snapshot(doc), true);
  }

  function repairDiagnostic(fix) {
    const { compiled } = modal;
    try {
      if (!sameTypesetting(compiled, snapshot(doc)) || compiled.files[fix.path]?.slice(fix.from, fix.to) !== fix.expected) {
        throw new Error(t('修复目标已变化，请重新编译。', 'The repair target changed. Recompile to refresh the diagnostics.'));
      }
      applyInsertion({ path: fix.path, line: fix.line, changes: { [fix.path]: [fix] }, project: compiled });
      closeModal();
      return null;
    } catch (failure) { return failure.message; }
  }

  function importNeededBibliography(path, text) {
    const { compiled } = modal;
    try {
      const current = snapshot(doc);
      if (!sameTypesetting(compiled, current) || Object.hasOwn(current.files, path)) {
        throw new Error(t('项目已变化，请重新编译后查看所需文件。', 'The project changed. Recompile to find the required file.'));
      }
      const plan = restorationPlan({ ...current, files: { ...current.files, [path]: text } }, current, [{ path }]);
      if (!restoreRevision(doc, plan, managerFor(files.get(current.main)))) throw new Error('The project changed before the bibliography was added.');
      closeModal();
      selected({ path: current.main });
      void compile.run(snapshot(doc), true);
      return null;
    } catch (failure) { return failure.message; }
  }

  function currentDefinitionRequest(request) {
    return request && !doc.isDestroyed && !openingProject &&
      files.get(request.path) === request.text && request.text.toString() === request.source;
  }

  function definitionChoices(request, before) {
    return definitionTargets(before, request.path, request.token).map((target) => ({
      ...target, text: files.get(target.path),
    })).filter(({ text }) => text instanceof Y.Text);
  }

  function definitionChoiceLabel(target, targets) {
    const location = target.path + ':' + formatNumber(target.line);
    return targets.some(other => other !== target && other.path === target.path && other.line === target.line)
      ? location + ':' + formatNumber(target.column) : location;
  }

  function definitionActionCurrent(request, before, target) {
    if (currentDefinitionRequest(request) && files.get(target.path) === target.text &&
        sameTypesetting(before, snapshot(doc))) return true;
    report(definitionText('The definition changed. Open it again from the source.'), true);
    return false;
  }

  function openSourceDefinition(request, before, target) {
    if (!definitionActionCurrent(request, before, target)) return false;
    setDefinitionVisit(request.origin);
    setDefinitionDestination(null);
    if (sourceCollapsed) setLayout('split');
    const { path, line, column, selectionLength } = target;
    selected({ path, line, column, selectionLength });
    return true;
  }

  function visitSourceDefinition(request) {
    if (modal || !currentDefinitionRequest(request) || project.files[request.path] !== request.source) return false;
    const before = project;
    const targets = definitionChoices(request, before);
    if (targets.length === 1) return openSourceDefinition(request, before, targets[0]);
    if (!targets.length || !sameTypesetting(before, snapshot(doc))) return false;
    setModal({ type: 'definition-choices', request, before, targets });
    return true;
  }

  function returnToDefinitionOrigin() {
    const origin = definitionVisit;
    if (!origin) return;
    const point = referenceReturnPoint(origin.path, origin.anchor);
    setDefinitionVisit(null);
    setDefinitionDestination(null);
    if (!point) {
      report(definitionText('The original source position is no longer available.'), true);
      projectList.current?.focus({ preventScroll: true });
      return;
    }
    const raw = files.get(origin.path).toString().slice(0, point.from);
    const normalized = raw.replace(/\r\n?/g, '\n');
    if (sourceCollapsed) setLayout('split');
    selected({ path: origin.path, ...sourcePoint(normalized, normalized.length), definitionViewport: origin });
  }

  function verifiedDefinitionReference(before, build, key, target) {
    const proof = build?.references;
    if (!proof?.complete || !sameTypesetting(build.project, before) || proof.duplicateKeys?.includes(key) ||
        /Label\(s\) may have changed|Rerun to get cross-references right/i.test(build.log ?? '')) return null;
    const matching = proof.rows.filter(row => row.name === key);
    if (matching.length !== 1) return null;
    const [row] = matching;
    return !row.duplicate && !row.origin && row.path === target.path &&
      (row.line === target.line || row.line === target.definitionLine) ? row : null;
  }

  async function previewSourceDefinition(request, signal) {
    if (modal || !currentDefinitionRequest(request) || project.files[request.path] !== request.source) return null;
    const before = project;
    const { token } = request;
    const targets = definitionChoices(request, before);
    const title = token.name;
    if (!targets.length) return { title, message: definitionText('No local definition found.'), details: [], targets: [] };
    const details = [];
    const add = (label, value) => { if (value) details.push({ label, value }); };
    const build = activeBuild.current;
    let destination, page;
    if (targets.length === 1) {
      const [target] = targets;
      add(definitionText(token.kind === 'input' ? 'Included file' : 'Source'), target.path + ':' + formatNumber(target.line));
      if (token.kind === 'reference') {
        const row = verifiedDefinitionReference(before, build, token.name, target);
        add(definitionText('Reference definition'), row?.title || target.title);
        add(definitionText('Number'), row?.number);
        destination = row?.anchor;
        if (!destination && row) {
          const places = pdfLinePlaces(build.map?.lines?.get(target.path)?.get(row.line));
          const pages = new Set(places.map(place => place.page));
          if (pages.size === 1) [page] = pages;
        }
      } else if (token.kind === 'citation') {
        const { details: entries } = await bibliography.forFiles(before.files).read();
        signal.throwIfAborted();
        const entry = entries.get(target.path)?.get(token.name);
        add(definitionText('Citation entry'), entry?.title);
        add(definitionText('Author'), entry?.author);
        add(definitionText('Year'), entry?.year);
        if (!build?.sample && sameTypesetting(build?.project, before)) destination = 'cite.' + token.name;
      }
      if (destination) {
        try { page = await previewPosition.current?.definitionPage(build, destination, signal); }
        catch { signal.throwIfAborted(); }
      }
      signal.throwIfAborted();
      if (page) details.push({ value: t('实际第 {page} 页', 'Physical page {page}', { page: formatNumber(page) }) });
    }
    if (!currentDefinitionRequest(request)) return null;
    return {
      title, details,
      targets: targets.slice(0, 20).map(target => ({
        label: targets.length === 1 ? definitionText('Jump to definition') : definitionChoiceLabel(target, targets),
        action: () => openSourceDefinition(request, before, target),
      })),
      showPdf: page && function showDefinitionPdf() {
        if (activeBuild.current !== build) {
          report(definitionText('The definition changed. Open it again from the source.'), true);
          return false;
        }
        if (!definitionActionCurrent(request, before, targets[0])) return false;
        cancelFollow();
        setHighlight(null);
        setDefinitionVisit(request.origin);
        setDefinitionDestination({ page, build });
        revealPane('pdf');
        setPreviewFocus(count => count + 1);
        return true;
      },
    };
  }

  function openReferences() {
    const point = editor.current?.caretAfterSelection();
    const source = files.get(active);
    if (point && source instanceof Y.Text) {
      setReferenceVisit(null);
      setModal({ type: 'references', target: { ...point, path: active },
        anchor: Y.createRelativePositionFromTypeIndex(source, point.from), compiled: snapshot(doc) });
    }
  }

  function reviewCitationLink({ path, text, slot, position, name, library, data, project: compiled, editorSource }) {
    if (modal || files.get(path) !== text || compiled.files[path] !== editorSource) return;
    const { from, to } = slot;
    const target = { path, ...sourcePoint(editorSource, from) };
    const registration = slot.closed ? reviewBibliographyLink(compiled, [library], { path, from: slot.commandFrom }) : {};
    setReferenceVisit(null);
    setModal({ type: 'citation-link', target, text, compiled, ...registration, closed: slot.closed,
      anchor: Y.createRelativePositionFromTypeIndex(text, position), citationOffset: position - slot.commandFrom, signature: slot.signature,
      patch: { from, to, insert: name + slot.join }, entry: { name, library, data, location: bibliographyEntryLocation(compiled, library, name) } });
  }

  function visitReferenceSource(location, resume) {
    if (!location) return;
    const current = files.get(location.path);
    const reviewed = modal.type === 'citation-link' ? modal.compiled : project;
    if (!(current instanceof Y.Text) || current.toString() !== reviewed.files[location.path]) {
      report(t('源码已变化，请重新选择要核对的定义。', 'The source changed. Choose the definition again.'), true);
      return;
    }
    const { type, target, anchor, citationOffset, signature } = modal;
    setReferenceVisit({ type, path: target.path, anchor, citationOffset, signature, resume });
    closeModal();
    selected({ line: 1, ...location, selectionLength: location.length });
  }

  function referenceReturnPoint(path, anchor) {
    const source = files.get(path);
    const location = Y.createAbsolutePositionFromRelativePosition(anchor, doc);
    if (!(source instanceof Y.Text) || location?.type !== source) return null;
    const offset = location.index;
    return { path, from: offset, to: offset, ...sourcePoint(source.toString(), offset) };
  }

  function returnToReference() {
    const { type, path, anchor, resume, signature, citationOffset } = referenceVisit;
    const point = referenceReturnPoint(path, anchor);
    setReferenceVisit(null);
    if (!point) {
      report(t('引用位置已不可用，请在源码中重新选择。', 'The citation location is unavailable. Choose it again in the source.'), true);
      projectList.current?.focus();
      return;
    }
    if (type === 'references') {
      selected({ ...point, focusEditor: false });
      setModal({ type, target: point, anchor, compiled: snapshot(doc), resume });
    } else {
      const start = point.from - citationOffset;
      const completeCitation = start >= 0 && files.get(path).toString().startsWith(signature, start);
      selected({ ...point, completeCitation });
    }
  }

  function dismissReferencePicker() {
    const point = modal.resume && referenceReturnPoint(modal.target.path, modal.anchor);
    closeModal();
    if (point) selected(point);
  }

  function applyCitationLink(regenerateBibliography) {
    const { target, text, compiled, link, patch, entry } = modal;
    if (files.get(target.path) !== text || !sameTypesetting(compiled, snapshot(doc))) {
      throw new Error(t('项目已更改。请返回源码重新选择引文。', 'The project changed. Choose the citation again in source.'));
    }
    const source = compiled.files[target.path];
    const changes = {};
    if (source.slice(patch.from, patch.to) !== patch.insert) changes[target.path] = [patch];
    if (link) (changes[link.path] ??= []).push(link);
    if (Object.keys(changes).length) {
      applyInsertion({ path: target.path, line: target.line, changes, project: compiled, undoPath: target.path,
        regenerateBibliography, build: Boolean(link) }, false, true);
    }
    const offset = patch.from + entry.name.length + (link?.path === target.path && link.to <= patch.from
      ? link.insert.length - (link.to - link.from) : 0);
    closeModal();
    selected({ path: target.path, ...sourcePoint(text.toString(), offset) });
  }

  function importReferenceLibrary({ path, before, addition, append, groups, project: reviewed }) {
    const current = snapshot(doc);
    if (!sameTypesetting(reviewed, current)) {
      throw new Error(t('项目已变化，请重新核对项目。', 'The project changed. Refresh the project comparison.'));
    }
    const sourcePath = modal.target.path;
    const source = files.get(sourcePath);
    const position = Y.createAbsolutePositionFromRelativePosition(modal.anchor, doc);
    if (!(source instanceof Y.Text) || position?.type !== source) {
      throw new Error(t('引用位置已不可用，请返回源码重新选择位置。', 'The citation location is unavailable. Choose it again in the source.'));
    }
    const point = { path: sourcePath, from: position.index, to: position.index, ...sourcePoint(current.files[sourcePath], position.index) };
    const choices = groups ? groups.map((group) => ({ path, group }))
      : [append ? { path, group: { from: before.length, to: before.length, current: '', saved: addition } } : { path }];
    const saved = groups ? current : { ...current, files: { ...current.files, [path]: before + addition } };
    if (choices.length && !restoreRevision(doc, restorationPlan(saved, current, choices), managerFor(source))) {
      throw new Error(t('项目已变化，请重新核对项目。', 'The project changed. Refresh the project comparison.'));
    }
    const next = snapshot(doc);
    setModal({ ...modal, target: point, compiled: next });
    return next;
  }

  function confirmReferenceTargets(plan) {
    let candidate = snapshot(doc);
    let point = active === modal.target.path ? editor.current?.caretAfterSelection() : null;
    if (!point || typeof candidate.files[modal.target.path] !== 'string') {
      throw new Error(t('引用插入位置已不可用，请重新选择源码位置。', 'The insertion location is no longer available. Choose it again in the source.'));
    }
    let pending;
    if (plan) {
      const anchor = Y.createRelativePositionFromTypeIndex(files.get(active), point.from);
      pending = applyInsertion({ ...plan, undoPath: active }, false, true);
      candidate = snapshot(doc);
      const position = Y.createAbsolutePositionFromRelativePosition(anchor, doc);
      const offset = position?.type === files.get(active) ? position.index : point.from;
      point = { from: offset, to: offset, ...sourcePoint(candidate.files[active], offset) };
    }
    setModal({ ...modal, target: { ...point, path: active }, compiled: candidate,
      anchor: Y.createRelativePositionFromTypeIndex(files.get(active), point.from) });
    return pending || compile.run(candidate, true);
  }

  function insertReference(command, link, regenerateBibliography) {
    const { target, compiled } = modal;
    const source = compiled.files[target.path];
    const insertion = referenceAtCaret(source, target.from, command);
    let line = target.line;
    if (link || regenerateBibliography) {
      const changes = { [target.path]: [{ from: target.from, to: target.to, insert: insertion }] };
      if (link) {
        (changes[link.path] ??= []).push({ from: link.from, to: link.to, insert: link.insert });
        if (link.path === target.path && link.to <= target.from) {
          line += link.insert.split('\n').length - source.slice(link.from, link.to).split('\n').length;
        }
      }
      applyInsertion({ path: target.path, line, changes, project: compiled, regenerateBibliography });
    } else applyCheckedSourceEdit(modal, insertion, 'reference');
    closeModal();
    setFocus({ ...target, line, column: target.column + insertion.length });
  }

  async function checkReferenceFormat(plan, signal, baselineIssues) {
    const trial = await compile.trialCompile(plan.draft, signal);
    const problem = formattedReferenceIssue(plan, trial, baselineIssues);
    return { problem, verified: problem ? null : trial };
  }

  function applyReferenceFormat(plan, verified) {
    applyInsertion({ ...plan, project: plan.current, verified });
    closeModal();
  }

  function sourceLocation() {
    return selection?.path === active && texFile(active) ? selection : undefined;
  }

  function insertSectionAtSource() {
    setModal({ type: 'structure', location: sourceLocation() });
  }

  function openTableIntake() {
    setModal({ type: 'asset', location: sourceLocation() });
  }

  function openFigurePicker(restoreFocus = focusLayoutLauncher) {
    setModal({ type: 'figure', location: sourceLocation(), compiled: snapshot(doc), restoreFocus });
  }

  function showPdfTab() {
    if (reviewBesideSource) setReviewCollapsed(true);
    setTab('pdf');
  }

  function revealPane(pane) {
    if (pane === 'pdf') showPdfTab();
    else setTab(pane);
    setLayout((current) => current === 'split' ? current : pane);
  }

  function selectPreviewMode(mode, toggle = false) {
    setSourceRecovery(null);
    setPreviewMode((current) => toggle && current === mode ? null : mode);
  }

  function showPreviewMode(mode) {
    revealPane('pdf');
    selectPreviewMode(mode);
    setPreviewFocus((count) => count + 1);
  }

  function showPdfNavigation(mode) {
    revealPane('pdf');
    setPdfNavigation(mode);
  }

  function openFormattedSource() {
    const compiled = snapshot(doc);
    const location = editor.current?.selectionRange();
    if (!sourceProseTarget(compiled, location)) {
      report(t('请在正文中选择粘贴位置。', 'Choose a paste location in the manuscript text.'));
      return;
    }
    setModal({ type: 'formatted-paste', location, compiled, restoreFocus: editor.current?.rememberSelection() });
  }

  function pasteFormattedSource(event, location) {
    if (modal || !project.main) return false;
    try {
      const clipboard = readClipboard(event.clipboardData);
      const content = formattedClipboard(clipboard);
      if (!content) return false;
      const compiled = snapshot(doc);
      if (location.source !== compiled.files[location.path]) return false;
      const plan = formattedPastePlan(compiled, location, content);
      if (!plan) return false;
      setModal({ type: 'formatted-paste', plan, location, compiled, clipboard, restoreFocus: editor.current?.rememberSelection() });
      return true;
    } catch (failure) {
      report(<FailureMessage failure={failure} />, true);
      return true;
    }
  }

  function reviewPrintedPaste(content, location, compiled, restoreFocus, clipboard) {
    const current = snapshot(doc);
    if (location && !sameTypesetting(compiled, current)) {
      location = currentPrintedText(compiled, current, location);
      if (!location) return requestTextRefresh();
      compiled = current;
    }
    const plan = location && formattedPastePlan(compiled, location, content);
    if (!plan) {
      report(t('请在最新 PDF 中选中一处可定位的正文，或在源码中粘贴。', 'Select text that maps to one location in the current PDF, or paste in the source editor.'));
      return;
    }
    setPreviewMode(null);
    setInline(null);
    setModal({ type: 'formatted-paste', plan, location, compiled, restoreFocus, clipboard, fromPreview: true });
  }

  function pasteOnPreview(event, selection, restoreFocus) {
    if (!project.main || modal) return;
    try {
      const data = readClipboard(event.clipboardData);
      const content = formattedClipboard(data);
      if (content) {
        event.preventDefault();
        const compiled = selection?.result.project;
        const target = compiled && visualStyleTarget(compiled.files, selection.first, selection.last, selection.text, { renderedApostrophe: true });
        reviewPrintedPaste(content, target, compiled, restoreFocus, data);
        return;
      }
      const rows = clipboardTable(data, false, { rowLimit: longtableRowLimit, breakText: '\n' });
      if (!rows) return;
      event.preventDefault();
      let location = selection?.first[0];
      if (selection) {
        const current = snapshot(doc);
        const compiled = selection.result.project;
        if (!sameTypesetting(compiled, current)) {
          const original = visualStyleTarget(compiled.files, selection.first, selection.last, selection.text, { renderedApostrophe: true });
          location = currentPrintedText(compiled, current, original);
          if (!location) return requestTextRefresh();
        }
      }
      setModal({ type: 'asset', clipboard: rows, location: location || sourceLocation() });
    } catch (failure) {
      event.preventDefault();
      report(<FailureMessage failure={failure} />, true);
    }
  }

  function pasteInlineContent(event, { start, end }) {
    if (modal || !inline) return;
    if (inline.target.kind === 'cell') {
      pasteInlineTable(event);
      return;
    }
    const { restoreFocus } = inline;
    try {
      const clipboard = readClipboard(event.clipboardData);
      const content = formattedClipboard(clipboard);
      if (!content) return;
      const compiled = snapshot(doc);
      // For a caret paste there is no selected text to match. Use the entire
      // inline target and its live room anchor, then calculate the subrange.
      const target = currentPrintedText(inline.compiled, compiled, inline.target);
      if (!target || resolveSourceRange(doc, files, inline.printedText)?.from !== target.from) return;
      const raw = compiled.files[target.path].slice(target.from, target.to);
      const range = literalTextRange(raw, target.text, start, end);
      const selection = range && { path: target.path, kind: target.kind, from: target.from + range.from, to: target.from + range.to };
      if (!selection) return;
      event.preventDefault();
      reviewPrintedPaste(content, selection, compiled, restoreFocus, clipboard);
    } catch (failure) {
      event.preventDefault();
      report(<FailureMessage failure={failure} />, true);
    }
  }

  function pasteInlineTable(event) {
    if (modal || !inline?.table) return;
    const { compiled, target, restoreFocus, point } = inline;
    const table = nativeTableCell(compiled.files, target);
    if (!table) return;
    try {
      const values = tableClipboardRange(tableClipboard(event.clipboardData));
      if (!values) return;
      event.preventDefault();
      if (!sameTypesetting(compiled, snapshot(doc))) {
        report(t('请重新编译，再粘贴到当前表格。', 'Compile again before pasting into the current table.'), true);
        return;
      }
      openWholeTable({ ...table, printedPage: point?.page }, compiled, restoreFocus, { values });
    } catch (failure) {
      event.preventDefault();
      report(<FailureMessage failure={failure} />, true);
    }
  }

  function openWordManuscript(file, fromPreview = false, preferredPath = active, restoreFocus) {
    if (inline) {
      report(t('请先完成或取消当前编辑，再导入 Word 稿件。', 'Finish or cancel the current edit before importing Word.'), true);
      return;
    }
    setModal({ type: 'word-manuscript', file, compiled: snapshot(doc), preferredPath, fromPreview,
      restoreFocus: restoreFocus ?? editor.current?.rememberSelection() });
  }

  function receivePreviewFiles(input, location, restoreFocus) {
    if (modal) return;
    const file = input.length === 1 ? input[0] : null;
    const compiled = location?.build === result ? result?.project : null;
    if (file && isWordManuscript(file.name)) {
      const path = compiled && sameTypesetting(compiled, snapshot(doc)) ? location.candidates[0]?.path : undefined;
      openWordManuscript(file, true, path, restoreFocus);
      return;
    }
    if (file && isTableAsset(file.name) && compiled && sameTypesetting(compiled, snapshot(doc))) {
      const target = visualTarget(compiled.files, location.candidates, location.text);
      const table = nativeTableAtPrinted(compiled.files, location, target);
      if (table) {
        if (inline) {
          report(t('请先完成或取消当前编辑，再拖入工作簿。', 'Finish or cancel the current edit before dropping the workbook.'), true);
          return;
        }
        openWholeTable(table, compiled, restoreFocus, { file });
        return;
      }
    }
    receiveFiles(input, location?.candidates[0], true);
  }

  function attachmentTransferNotice(issue) {
    return issue.kind === 'file' ? t('“{name}”超出实时协作的传输大小上限。离开协作房间后可将它加入本机稿。',
      '{name} exceeds the live room transfer limit. Leave the live room to add it to your local draft.',
      { name: issue.path }) : t('所选附件合计超出实时协作的传输上限。请选择更少的附件，或离开协作房间后将整批加入本机稿。',
      'The selected attachments together exceed the live room transfer limit. Choose fewer attachments, or leave the live room to add them to your local draft.');
  }

  function pickProjectFiles(event, directory = '') {
    if (openingProject) return;
    uploadChoice.current = { doc, connection: accountRoom?.connection, directory };
    uploadLauncher.current = event.currentTarget;
    upload.current?.click();
  }

  function acceptPickedFiles(event) {
    const choice = uploadChoice.current;
    uploadChoice.current = null;
    const input = Array.from(event.currentTarget.files ?? []);
    event.currentTarget.value = '';
    if (choice && (choice.doc !== doc || choice.connection !== accountRoom?.connection)) return;
    receiveFiles(input, undefined, false, choice?.directory);
  }

  function canReplaceAttachment(path) {
    return canReplacePrivateAttachment && canReplacePrivateAsset(attachmentCapability, path, files.get(path));
  }

  function pickPrivateReplacement(path) {
    const reference = files.get(path);
    if (!canReplaceAttachment(path) || !replacementUpload.current) return;
    const { connection } = accountRoom;
    replacementChoice.current = { doc, connection, proof: connection.checkpoint.getCapability(), path, reference };
    uploadLauncher.current = document.activeElement;
    replacementUpload.current.accept = /\.[A-Za-z0-9]{1,12}$/u.exec(path)?.[0] ?? '';
    replacementUpload.current.click();
  }

  function acceptPrivateReplacement(event) {
    const choice = replacementChoice.current;
    replacementChoice.current = null;
    const file = event.currentTarget.files?.[0];
    event.currentTarget.value = '';
    if (!file || !choice || choice.doc !== doc || choice.connection !== accountRoom?.connection) return;
    fileIntake.enqueueReplacement(file, choice);
  }

  function receiveFiles(input, location, insert, directory = '') {
    if (!input.length || openingProject) return;
    if (accountRoom) {
      // Inline attachments selected together become one Yjs update.
      const attachments = input.flatMap((file) => {
        const path = localFilePath(file, directory);
        const storedPrivately = privateAttachments && !insert && needsPrivateAsset(path, file.size);
        return file.size <= fileByteLimit && !textFile(path) && !storedPrivately ? [[path, file.size]] : [];
      });
      const issue = roomFileSizeIssue(attachments);
      if (issue) {
        report(attachmentTransferNotice(issue), true);
        return;
      }
    }
    if (input.length === 1 && insert && (figureCandidate(input[0].name) || isTableAsset(input[0].name))) {
      if (project.main) setModal({ type: figureCandidate(input[0].name) ? 'figure' : 'asset', file: input[0], location, compiled: snapshot(doc) });
      return;
    }
    fileIntake.enqueue(input, directory, active);
  }

  function sourceImageFailure(failure) {
    if (failure.message?.startsWith('Project file is too large: ') || failure.code === 'source-image-file-limit') {
      const name = failure.path ?? failure.message.slice('Project file is too large: '.length);
      return sourceImageText(locale, 'sourceImageFileLimit', {
        name, size: sizeLabel(textFile(name) ? textByteLimit : fileByteLimit, locale, { exact: true }),
      });
    }
    return formatProjectEncodingError(failure, t) ??
      (failure.code === 'source-image-unsupported' ?
        sourceImageText(locale, 'sourceImageUnsupported') : sourceImageText(locale, 'sourceImageInsertFailed'));
  }

  async function insertSourceImages(input, target, clipboard = false) {
    if (!canInsertSourceImage) return;
    if (!target) {
      report(sourceImageText(locale, 'sourceImageSelectTex'), true);
      return;
    }
    sourceImageJob.current?.abort();
    const job = new AbortController();
    const date = new Date();
    sourceImageJob.current = job;
    setSourceImageBusy(job);
    setSourceImageReceipt(null);
    const { signal } = job;
    try {
      const { images, other } = await prepareSourceImages(input, { signal });
      const otherFiles = await localFiles(other, { signal });
      signal.throwIfAborted();
      if (!target.isCurrent() || file !== files.get(target.path)) {
        report(sourceImageText(locale, 'sourceImageTargetChanged'), true);
        return;
      }
      const before = snapshot(doc);
      const plan = sourceImagePlan(before, images, target, { clipboard, date, otherFiles });
      const added = Object.keys(plan.files);
      const patch = plan.changes[plan.path]?.[0] ?? { from: target.to, to: target.to, insert: '' };
      const { item } = applyInsertion({
        additions: plan.files, changes: plan.changes, project: before, path: plan.path, undoPath: plan.path, build: false,
        imageHistory: { patch, assets: { add: added, remove: [] } },
      }, false, true);
      const asset = plan.assets.length === 1 ? plan.assets[0] : null;
      const companions = new Set(plan.assets.flatMap(asset => asset.members.filter(name => name !== asset.path)));
      setSourceImageReceipt({
        doc, path: plan.path, main: plan.main, item, paths: added.filter(name => !companions.has(name)),
        asset, source: file, inserted: Boolean(plan.assets.length),
        ...imageRenameProof(plan.path, asset),
      });
      if (plan.assets.length) selected({ path: plan.path, line: plan.line, column: plan.column });
    } catch (failure) {
      if (!signal.aborted) report(failure.code === 'source-image-room-overflow' ? failure.message : sourceImageFailure(failure), true);
    } finally {
      if (sourceImageJob.current === job) sourceImageJob.current = null;
      setSourceImageBusy(current => current === job ? null : current);
    }
  }

  function dropIntoSource(event) {
    const dropped = Array.from(event.dataTransfer.files);
    if (!canInsertSourceImage || !dropped.length) return;
    event.preventDefault();
    event.stopPropagation();
    setSourceImageDragCount(0);
    const target = editor.current?.imageTarget({ x: event.clientX, y: event.clientY });
    void insertSourceImages(dropped, target);
  }

  function imageRenameProof(path, asset) {
    if (!asset) return {};
    return {
      argument: anchorSourceRange(files, { path, from: asset.argument.from, raw: asset.relative }),
      baseline: Object.fromEntries(asset.members.map(name => [name, files.get(name)])),
    };
  }

  function sourceImageConflict() {
    return sourceImageText(locale, 'sourceImageHistoryConflict');
  }

  function undoImageReceipt() {
    if (!currentImageReceipt?.item || !changeImageHistory(manager, 'undo', { item: currentImageReceipt.item })) return;
    setSourceImageReceipt(null);
    editor.current?.focus();
  }

  function renameSourceImage(name) {
    const receipt = modal.receipt;
    const here = receipt === currentImageReceipt && receipt.source === files.get(receipt.path) &&
      receipt.asset.members.every(name => files.get(name) === receipt.baseline[name]) &&
      resolveSourceRange(doc, files, receipt.argument);
    if (!here) return sourceImageConflict();
    try {
      const before = snapshot(doc);
      const plan = sourceImageRenamePlan({ ...before, main: receipt.main }, receipt.path, receipt.asset, receipt.baseline, here, name);
      if (!plan) return;
      const { item } = applyInsertion({
        additions: plan.additions, removals: plan.removals, changes: { [receipt.path]: [plan.patch] },
        project: before, path: receipt.path, undoPath: receipt.path, build: false,
        imageHistory: { patch: plan.patch, assets: { add: Object.keys(plan.additions), remove: plan.removals } },
      }, false, true);
      setSourceImageReceipt({
        ...receipt, item, asset: plan.asset, paths: receipt.paths.map(path => path === receipt.asset.path ? plan.asset.path : path),
        ...imageRenameProof(receipt.path, plan.asset),
      });
    } catch (failure) {
      if (failure.code === 'source-image-rename-taken') return sourceImageText(locale, 'sourceImageRenameTaken');
      if (failure.code === 'source-image-rename-invalid') return sourceImageText(locale, 'sourceImageRenameInvalid');
      if (failure.code === 'source-image-room-overflow') return failure.message;
      return sourceImageConflict();
    }
  }

  function addSourceImageGraphicx() {
    if (!currentImageReceipt?.inserted) return;
    const before = snapshot(doc);
    const { path, patch } = sourceImageGraphicx({ ...before, main: currentImageReceipt.main });
    if (!patch) return;
    const restore = editor.current?.rememberSelection();
    try {
      applyInsertion({ changes: { [path]: [patch] }, project: before, path, undoPath: active, build: false }, false, true);
      restore?.();
    } catch (failure) {
      report(sourceImageFailure(failure), true);
    }
  }

  function imageRoomEditFits(edit) {
    if (!accountRoom) return true;
    const trial = new Y.Doc({ gc: false });
    try {
      Y.applyUpdate(trial, Y.encodeStateAsUpdate(doc));
      const state = Y.encodeStateVector(trial);
      trial.transact(() => edit(trial));
      return Y.encodeStateAsUpdate(trial, state).byteLength <= maxRoomUpdateBytes &&
        Y.encodeStateAsUpdate(trial).byteLength <= maxRoomUpdateBytes;
    } finally { trial.destroy(); }
  }

  function writeInsertionFiles(target, before, { additions, removals, changes }) {
    const targetFiles = projectMaps(target).files;
    for (const name of removals) targetFiles.delete(name);
    if (Object.keys(additions).length) addFiles(target, additions);
    for (const [name, patches] of Object.entries(changes)) applySourceEdit(target, name, before[name], patches);
  }

  function changeImageHistory(undo, method, options) {
    let overflow = false;
    const changed = changeSourceImageHistory(undo, method, {
      ...options,
      allow: ({ path, patch, additions, removals }) => {
        overflow = !imageRoomEditFits(trial => {
          const source = projectMaps(trial).files.get(path).toString();
          writeInsertionFiles(trial, { [path]: source }, { additions, removals, changes: { [path]: [patch] } });
        });
        return !overflow;
      },
    });
    if (changed === false) report(overflow ? attachmentTransferNotice({ kind: 'combined' }) : sourceImageConflict(), true);
    return changed;
  }

  function insertionSnapshot({ additions = {}, removals = [], changes, project: before }) {
    const current = snapshot(doc);
    if (!sameTypesetting(current, before)) throw new Error(t('准备插入时源码发生变化，请重新打开插入工具。', 'The source changed while preparing the insertion. Open the insertion tool again.'));
    if (accountRoom) {
      const issue = roomFileSizeIssue(Object.entries(additions).flatMap(([path, data]) =>
        data instanceof Uint8Array ? [[path, data.byteLength]] : []));
      if (issue) throw Object.assign(new Error(attachmentTransferNotice(issue)), { code: 'source-image-room-overflow' });
    }
    const remaining = { ...current.files };
    for (const path of removals) delete remaining[path];
    const after = applySourcePatches({ ...remaining, ...additions }, changes);
    validateFiles(after, current.folders);
    return { ...current, files: after };
  }

  async function trialFormulaInsertion(change, signal, parameters) {
    const candidate = insertionSnapshot(change);
    const trial = await compile.trialCompile(candidate, signal);
    signal.throwIfAborted();
    if (!trial) throw new Error(t('请在当前编译完成后再试。', 'Retry after the current compilation finishes.'));
    const problem = trial.issues.find(({ severity }) => severity === 'error');
    if (trial.result && !problem) return trial;
    const notice = t('公式试编译未通过。', 'The formula trial did not compile.');
    const location = problem?.path && [problem.path, problem.line].filter(Boolean).join(':');
    const command = problem?.commandLocation?.command;
    const parameter = formulaParameterCorrection(change, candidate, parameters, problem);
    const definition = matchingMacroSource(candidate, problem);
    throw new Error([notice, location, problem?.message].filter(Boolean).join(' '),
      { cause: { command, parameter, excerpt: problem?.compileExcerpt, definition } });
  }

  function applyInsertion({
    additions = {}, removals = [], changes, path: destination, line, focus: sourceFocus, project: before, regenerateBibliography, undoPath, build = true, verified,
    sourceLineMoves, worksheetBinding, imageHistory, importSettings,
  }, keepPreview = false, keepDialog = false) {
    const after = { ...insertionSnapshot({ additions, removals, changes, project: before }), ...importSettings };
    const binding = worksheetBinding && prepareWorksheetBindingEdit(doc, worksheetBinding, before.files, after.files);
    if (worksheetBinding && !binding) {
      throw new Error(t('项目已变化。请重新打开表格后再编辑。', 'The project changed. Reopen the table to edit the current source.'));
    }
    const paths = Object.keys(changes);
    if (verified && !sameTypesetting(verified.project, after)) {
      throw new Error(t('预览与这次改动不再一致，请重新预览。', 'The preview no longer matches this insertion. Review it again.'));
    }
    const anchors = sourceLineMoves ? fileCommentAnchors(doc, new Set([sourceLineMoves.path]))
      .filter(({ line }) => sourceLineMoves.lines.has(line))
      .map((anchor) => ({ ...anchor, sourceLine: anchor.line, line: sourceLineMoves.lines.get(anchor.line) })) : [];
    const lost = anchors.find(({ line }) => line === null);
    if (lost) throw new Error(worksheetReviewHold(t, sourceLineMoves, lost.sourceLine));
    const owner = undoPath || (Object.hasOwn(changes, destination) ? destination : paths[0]);
    const history = managerFor(files.get(owner));
    const types = paths.map((name) => files.get(name)).filter((text) => text instanceof Y.Text);
    if (undoPath && (Object.keys(additions).length || removals.length)) types.push(files);
    if (regenerateBibliography || importSettings) types.push(settings);
    if (anchors.length) types.push(comments);
    if (binding) types.push(binding.map);
    const writeFiles = target => writeInsertionFiles(target, before.files, { additions, removals, changes });
    if (imageHistory && !imageRoomEditFits(writeFiles)) {
      throw Object.assign(new Error(attachmentTransferNotice({ kind: 'combined' })), { code: 'source-image-room-overflow' });
    }
    const capture = imageHistory && prepareSourceImageHistory(history, files, owner, imageHistory.patch, imageHistory.assets);
    withSourceUndo(history, types, (origin) => doc.transact(() => {
      writeFiles(doc);
      if (anchors.length) reanchorFileComments(doc, anchors);
      if (regenerateBibliography) settings.set('regenerateBibliography', true);
      if (importSettings) {
        settings.set('engine', importSettings.engine);
        if (importSettings.publicFont) settings.set('publicFont', importSettings.publicFont);
      }
      binding?.apply();
    }, origin), Boolean(undoPath));
    if (capture) return capture.record() ?? { item: null };
    if (!keepDialog) {
      const point = sourceFocus ?? { path: destination, line };
      if (keepPreview) {
        revealPreviewSource(point);
        showPdfTab();
      } else selected(point);
    }
    if (verified) compile.publishBuild(verified);
    else if (build) return compile.run(snapshot(doc), true, null, { freshAuxiliary: regenerateBibliography });
  }

  async function recordBeforeFileChange(reason, path, before) {
    if (fileOperation.current) return null;
    const token = {};
    fileOperation.current = token;
    let saved = true;
    try { await checkpoint(reason, path, before); }
    catch { saved = false; }
    if (fileOperation.current !== token || doc.isDestroyed) return null;
    fileOperation.current = null;
    if (!sameRevision(before, snapshot(doc))) {
      throw new Error(t('项目在操作期间有改动，请确认文件后重试。', 'The project changed. Check the file and try again.'));
    }
    return { saved };
  }

  async function applyTreeOperation(operation) {
    const before = snapshot(doc);
    const plan = planProjectTreeOperation(before, operation);
    const newPaths = Object.keys(plan.files).filter(path => !Object.hasOwn(before.files, path));
    if (accountRoom && newPaths.length) {
      if (newPaths.some(path => isPrivateAssetReference(plan.files[path]))) {
        throw new Error(t('私有附件当前绑定原有路径。请先下载，再上传到新位置。',
          'Private attachments are tied to their current path. Download and upload them to the new location.'));
      }
      const issue = roomFileSizeIssue(newPaths.map(path => [path, fileSize(plan.files[path])]));
      if (issue) throw new Error(attachmentTransferNotice(issue));
    }
    const beforeFolders = before.folders ?? [];
    const nextFolders = new Set(plan.folders);
    if (!newPaths.length && !plan.removed.length && !plan.moved.length &&
        beforeFolders.length === nextFolders.size && beforeFolders.every(path => nextFolders.has(path))) return plan;
    const destinations = new Map(plan.moved.map(({ from, to }) => [from, to]));
    const reason = operation.kind === 'delete' ? 'before-delete' : operation.kind === 'copy' ? 'before-copy' : 'before-rename';
    const recovery = await recordBeforeFileChange(reason, operation.entry.path, before);
    if (!recovery) return null;
    if (accountRoom && newPaths.length) {
      const trial = new Y.Doc();
      try {
        Y.applyUpdate(trial, Y.encodeStateAsUpdate(doc));
        const state = Y.encodeStateVector(trial);
        applyProjectTreePlan(trial, before, plan);
        if (Y.encodeStateAsUpdate(trial, state).byteLength > maxRoomUpdateBytes ||
            Y.encodeStateAsUpdate(trial).byteLength > maxRoomUpdateBytes) {
          throw new Error(attachmentTransferNotice({ kind: 'combined' }));
        }
      } finally { trial.destroy(); }
    }
    applyProjectTreePlan(doc, before, plan);
    const movedActive = destinations.get(active);
    if (movedActive) selected({ path: movedActive });
    if (!recovery.saved) {
      report(t('更改已完成，但浏览器未能保存恢复点。', 'Changes applied. The browser could not save a recovery point.'), true);
    } else if (operation.kind === 'delete' && session.persistent) {
      report(t('已删除，可在本机版本中找回。', 'Deleted. You can recover the contents from Local versions.'));
    }
    return plan;
  }

  async function runTreeOperation(operation, onError = message => report(message, true)) {
    try { return await applyTreeOperation(operation); }
    catch (failure) { onError(failure.message); return null; }
  }

  async function changeFile(name, options) {
    try {
      const folder = modal.type.endsWith('folder');
      const rename = modal.type.startsWith('rename');
      const newFile = !folder && !rename ? planNewProjectFile(snapshot(doc), name, options) : null;
      const dest = newFile?.path ?? projectPath(name);
      if (rename) {
        const entry = { path: modal.path, kind: folder ? 'folder' : 'file' };
        if (!await applyTreeOperation({ kind: 'rename', entry, destination: dest })) return;
      } else if (folder) {
        createProjectFolder(doc, dest);
      } else {
        addFiles(doc, { [dest]: newFile.content });
      }
      const reveal = modal.reveal;
      closeModal();
      if (!folder) selected({ path: dest, line: newFile?.line });
      reveal?.(dest);
    } catch (failure) {
      if (failure.code === 'new-file-duplicate' || modal.type === 'rename' && failure.code === 'project-tree-collision') {
        return t('已存在同名文件。', 'That filename already exists.');
      }
      if (failure.code === 'project-path-portable') return projectAccessCopy(locale).path;
      if (failure.code === 'new-file-reserved') return t('此文件名保留给审阅元数据。', 'This filename is reserved for review metadata.');
      if (failure.code === 'new-file-dotfile') return t('文件名不能以点开头。', 'Start the filename with a character other than a dot.');
      if (failure.code === 'new-file-type') return t('请使用受支持的文本扩展名，例如 .tex、.bib 或 .txt。', 'Use a supported text extension such as .tex, .bib or .txt.');
      return failure.message;
    }
  }

  async function deleteTreeEntry() {
    const { path, entry = { path, kind: 'file' }, reveal } = modal;
    if (!await runTreeOperation({ kind: 'delete', entry })) return;
    closeModal();
    reveal?.(path.slice(0, Math.max(0, path.lastIndexOf('/'))));
  }

  async function prepareDraftRestore({ version, recheck, signal }) {
    const unavailable = () => Object.assign(new Error('saved-version-restore-unavailable'), { code: 'saved-version-restore-unavailable' });
    const scope = cloudRestoreScope.current;
    if (!scope || scope.doc !== doc || scope.room !== accountRoom || scope.owner !== historyCheckpointOwner) throw unavailable();
    const { connection, saver } = scope.room;
    const roomCheckpoint = connection.checkpoint;
    const capability = roomCheckpoint.getCapability();
    if (!capability?.roomEpoch || !capability.historyId || capability.checkpointOwner !== scope.owner ||
        capability.retainedDownloads !== true) throw unavailable();

    function readCurrent() {
      if (cloudRestoreScope.current !== scope || connection.getStatus() !== 'synced' ||
          roomCheckpoint.getCapability() !== capability || roomCheckpoint.canStartSave?.() !== true ||
          roomCheckpoint.hasSessionChanged() || roomCheckpoint.getHistoryIssue?.()) return null;
      const state = saver.getState();
      if (state.available === false || ['saving', 'retry', 'historical', 'closed', 'session-changed', 'revision-changed',
        'project-recovery-read-only'].includes(state.status)) return null;
      const revision = state.revision ?? capability.revision;
      return revision >= capability.revision ? revision : null;
    }

    const prepared = await prepareCloudDraftRestore(doc, { readCurrent, signal,
      synchronize: signal => roomCheckpoint.syncBeforeRestore(signal),
      async recheck(signal) {
        try {
          const [access, retained] = await Promise.all([readAccountRoomAccess(scope.projectId, scope.owner, signal), recheck(signal)]);
          return access === true && version.revision <= retained?.headRevision ? retained : null;
        } catch {
          signal.throwIfAborted();
          return null;
        }
      },
      async checkpoint(current, signal) {
        signal.throwIfAborted();
        const recovery = await checkpoint('before-restore', undefined, current);
        return recovery?.some(entry => entry.reason === 'before-restore' && sameRevision(entry, current));
      },
      apply: (plan, signal, canApply) => applyProjectPlan(plan, signal, undefined, undefined, canApply),
    });
    if (!prepared) throw unavailable();
    return { current: prepared.current,
      async restore(plan, signal) {
        try { return await prepared.restore(plan, signal); }
        catch (error) {
          if (error.code === 'saved-version-restore-recovery-point') {
            throw new Error(t('浏览器无法保存恢复点。', 'The browser could not save a recovery point.'));
          }
          if (error.code === 'saved-version-restore-worksheet') {
            throw new Error(t('请取消选择涉及关联工作表表格的更改。', 'Deselect changes that touch a linked worksheet table.'));
          }
          throw error;
        }
      },
    };
  }

  async function applyProjectPlan(plan, signal, review, committed, canRestoreCloudDraft) {
    const verified = review?.trial?.trial;
    const folder = review?.folder;
    const returnedReview = review && !folder;
    async function currentFolder() {
      const link = await session.readFolderLink();
      if ((link?.id ?? null) !== folder.expectedLinkId) {
        throw Object.assign(new Error('This folder connection changed in another tab.'), { code: 'folder-link-changed' });
      }
      return folder.baselineId === session.folderBaselineId();
    }
    if (!sameRevision(plan.current, snapshot(doc))) return false;
    if (plan.changes.some(({ path, value }) => isPrivateAssetReference(value) &&
        !samePrivateAssetReference(plan.current.files[path], value))) {
      throw new Error(t('此版本的私有附件无法通过本机版本恢复。可以取消选择该附件，继续恢复其他文件。',
        'This private attachment cannot be restored from a device version. Deselect it to restore the other files.'));
    }
    if (folder && !await currentFolder()) return false;
    let backedUp = true;
    if (!canRestoreCloudDraft && (plan.changes.length || Object.keys(plan.settings).length || plan.reviewActions?.length)) {
      try {
        await checkpoint(folder ? 'before-folder' : returnedReview ? 'before-review' : 'before-restore', undefined, plan.current);
      }
      catch { backedUp = false; }
    }
    signal.throwIfAborted();
    if (doc.isDestroyed) return false;
    if (!sameRevision(plan.current, snapshot(doc)) || folder && !await currentFolder()) return false;
    const baseline = folder?.next ? await session.saveFolderBaseline(folder.next) : null;
    const folderStillCurrent = !folder || await currentFolder();
    signal.throwIfAborted();
    if (doc.isDestroyed || !folderStillCurrent) return false;
    const stable = new Set(Object.keys(plan.files).filter((path) => typeof plan.files[path] === 'string'
      && files.get(path) instanceof Y.Text));
    const preferred = plan.changes.find(({ path }) => stable.has(path))?.path;
    const owner = preferred || (stable.has(active) ? active : stable.has(plan.main) ? plan.main : stable.values().next().value);
    let actions = plan.reviewActions ?? [];
    if (review?.assistant) {
      const { path, reviewer } = review.assistant;
      const position = plan.changes.find((entry) => entry.path === path)?.groups?.[0]?.newLine;
      if (!position || !verified?.result) return false;
      const body = t('试编译通过后由 {approvedby} 采纳。', 'Approved by {approvedby} after a successful trial compile.', { approvedby: review.approvedBy });
      actions = [...actions, { kind: 'thread', thread: newId(), position,
        note: { path, author: reviewer, body, resolved: true, replies: [] } }];
    }
    const extra = baseline ? session.folderBaselineChange(baseline)
      : actions.length ? reviewDiscussionChanges(doc, actions) : undefined;
    if (actions.length && !extra) return false;
    // The history flow already kept a recovery point and rechecked the signed source and room.
    if (canRestoreCloudDraft && !canRestoreCloudDraft()) return false;
    if (!restoreRevision(doc, plan, managerFor(files.get(owner)), extra)) return false;
    committed?.();
    const applied = snapshot(doc);
    const published = verified?.result && sameRevision(verified.project, applied) ? verified : null;
    if (published) {
      compile.publishBuild({ ...published, project: applied, result: { ...published.result, project: applied } });
    } else if (result && !sameTypesetting(plan.current, applied)) void compile.run(applied, true);
    let recordNotice = '';
    let recorded = true;
    if (returnedReview) {
      try {
        const entry = await makeReviewRecord({ plan: { ...plan, reviewActions: actions }, applied, published, context: review,
          discussions: actions.length ? exportReviews(doc, true) : [] });
        const comparison = captureReviewComparison(plan.current, applied);
        try {
          try { await session.saveReviewRecord(entry, comparison); }
          catch (failure) {
            if (!comparison) throw failure;
            await session.saveReviewRecord({ ...entry, comparisonUnavailable: true });
          }
          recordNotice = t(' 可在导出菜单查看审阅记录。', ' The review record is available in Export.');
        } catch {
          setUnsavedReviewRecords((previous) => retainReviewRecords(previous, { ...entry, comparison }, comparison));
          recordNotice = t(' 审阅记录仅在此窗口可用。', ' The review record is available in this window until it closes.');
          recorded = false;
        }
      } catch {
        recordNotice = t(' 未能生成审阅记录。', ' The browser could not create the review record.');
        recorded = false;
      }
    }
    if (doc.isDestroyed || signal.aborted) return true;
    closeModal();
    const focusPath = owner || plan.main;
    selected({ path: focusPath, line: plan.changes.find(({ path }) => path === focusPath)?.groups[0]?.newLine || 1 });
    const message = folder ? plan.chosen.length ? t('已应用选中的目录变更。', 'Selected folder changes applied.')
      : folder.next ? t('已记住本次目录核对。', 'Folder review saved.') : t('已保留当前稿。', 'Current draft kept.')
      : returnedReview ? t('已采纳选中的审阅修改。', 'Selected review changes applied.')
      : t('已恢复选中的内容。', 'Selected changes restored.');
    report(message + recordNotice + (backedUp ? '' : ' ' + t('浏览器无法保存恢复点。', 'The browser could not save a recovery point.')),
      !backedUp || !recorded, folder ? 'folder-review' : undefined);
    return true;
  }

  async function downloadArchive(prepare, fileName) {
    latestArchive.current?.abort();
    const controller = new AbortController();
    latestArchive.current = controller;
    const { signal } = controller;
    const update = (progress) => { if (!signal.aborted && !doc.isDestroyed) setArchiveProgress(progress && { ...progress, fileName }); };
    update({ phase: 'prepare' });
    try { await prepare(update, signal); }
    catch (failure) {
      if (!signal.aborted) report(failure.code === 'private-room-required'
        ? t('请打开在线项目以访问其中的私有附件。', 'Open the online project to access its private attachments.')
        : failure.message, true);
    }
    finally {
      if (latestArchive.current === controller) latestArchive.current = null;
      update(null);
    }
  }

  function cancelArchive() {
    latestArchive.current?.abort();
    setArchiveProgress(null);
  }

  async function loadAttachmentPreview(path, reference, signal, onProgress) {
    if (project.files[path] !== reference || files.get(path) !== reference) throw new Error('The preview changed.');
    const complete = await materializeAttachments(project, { signal, paths: new Set([path]), onProgress });
    if (files.get(path) !== reference) throw new Error('The preview changed.');
    return complete.files[path];
  }

  function download(kind, shown) {
    if (kind === 'source' && privateSourceUnavailable) return;
    const current = snapshot(doc);
    if (kind === 'pdf') {
      const pdf = shown?.pdf ?? result?.pdf;
      if (!pdf) return;
      const title = shown && shown.pdf !== result?.pdf ? shown.title :
        sameTypesetting(result?.project, current) ? current.title : result?.project.title;
      downloadBlob(pdf, filename(title || current.title) + '.pdf');
    } else if (kind === 'bibliography') {
      if (result?.bibliography && sameTypesetting(result.project, current)) {
        const name = bibliographyFile(result.project.main).split('/').at(-1);
        downloadBlob(new Blob([result.bibliography], { type: 'text/plain;charset=utf-8' }), name);
      }
    } else if (kind === 'indexes') {
      if (result?.indexes && sameTypesetting(result.project, current)) {
        void downloadArchive(async (onProgress, signal) => {
          const zip = await exportIndexArchive(result.indexes, onProgress, signal);
          signal.throwIfAborted();
          if (!sameTypesetting(result.project, snapshot(doc))) {
            report(t('源文件已更改。请重新编译后再下载索引。', 'The source changed. Compile it again to download the indexes.'), true);
            return;
          }
          downloadBlob(zip, filename(current.title) + '.indexes.zip');
        });
      }
    } else if (kind === 'file') {
      const content = current.files[active];
      const name = active.split('/').at(-1);
      if (isPrivateAssetReference(content)) {
        void downloadArchive(async (onProgress, signal) => {
          const complete = await materializeAttachments(current, { signal, paths: new Set([active]), onProgress });
          signal.throwIfAborted();
          downloadBlob(new Blob([complete.files[active]]), name);
        }, name);
      } else if (content !== undefined) downloadBlob(new Blob([content]), name);
    } else if (kind === 'local-draft') {
      const comments = exportReviews(doc);
      void downloadArchive(async (onProgress, signal) => {
        const zip = await exportLocalDraft(current, comments, { onProgress, signal });
        signal.throwIfAborted();
        downloadBlob(zip, filename(current.title) + '.local-files.zip');
      });
    } else {
      const comments = kind === 'review' ? exportReviews(doc) : null;
      void downloadArchive(async (onProgress, signal) => {
        const complete = await materializeAttachments(current, { signal });
        const zip = await exportProject(complete, comments, null, { onProgress, signal });
        signal.throwIfAborted();
        downloadBlob(zip, filename(current.title) + (kind === 'review' ? '.review.zip' : '.zip'));
      });
    }
  }

  function downloadSubmission(zip, revision) {
    const current = snapshot(doc);
    if (!sameTypesetting(revision, current)) {
      throw new Error(t('打包时稿件有改动。请重新编译后下载。', 'The source changed during export. Compile it again before downloading.'));
    }
    downloadBlob(zip, filename(current.title) + '.submission.zip');
    setModal(null);
  }

  function managerFor(text) {
    if (!(text instanceof Y.Text)) return undefined;
    if (!managers.current.has(text)) managers.current.set(text, sourceUndoManager(text));
    return managers.current.get(text);
  }

  const closeMenu = (event) => { event.currentTarget.closest('details').open = false; };
  const closeModal = () => { fileOperation.current = null; setModal(null); };
  function openSavedVersions(launcher, notice) {
    if (!historyOwner) return;
    if (!historyCheckpointOwner) {
      openStatusDialog('cloud-history-unavailable', launcher);
      return;
    }
    openStatusDialog('cloud-version-history', launcher, {
      projectId: historyProjectId, checkpointOwner: historyCheckpointOwner,
      noticeVersion: notice && { revision: notice.revision, digest: notice.digest },
    });
  }

  function openCloudVersionHistory(event) {
    const summary = event.currentTarget.closest('details').querySelector('summary');
    closeMenu(event);
    openSavedVersions(summary);
  }

  function openStatusDialog(type, launcher, details = {}) {
    launcher?.focus({ preventScroll: true });
    setModal({ ...details, type, statusLauncher: launcher });
  }

  function closeStatusDialog() {
    const launcher = modal?.statusLauncher;
    closeModal();
    if (launcher) requestAnimationFrame(() => {
      // Closing a native dialog can restore focus synchronously. A later
      // frame must not take it back from the user's next keyboard action.
      if (launcher.isConnected && document.activeElement === document.body && !document.querySelector('dialog[open]')) {
        launcher.focus({ preventScroll: true });
      }
    });
  }

  function openSyncStatus(launcher) {
    if (accountRoom) accountRoomDetails.current?.(launcher);
    else openStatusDialog(room ? 'share' : 'local-save-status', launcher);
  }

  function openHeaderSaveStatus(launcher, useVersions) {
    if (useVersions && projectAvailable) {
      if (!accountRoom && !room && session.persistent && session.draft?.snapshot() === 'saved') {
        openStatusDialog('versions', launcher);
        return;
      }
    }
    openSyncStatus(launcher);
  }

  function openProblemReport(event) {
    const launcher = event.currentTarget;
    launcher.focus({ preventScroll: true });
    const failedBuild = canReportCompile && !runtimeUnavailable && !openingProject ? compile.publishedBuild : null;
    setProblemReport({ launcher, metadata: latexProblemMetadata(problem, navigator.userAgent),
      readLog: failedBuild?.log ? () => failedBuild.log : undefined });
  }

  function openHelp({ currentTarget }) {
    currentTarget.focus({ preventScroll: true });
    const recent = readCommandRecents(id) ?? paletteRecents.current;
    setModal({ type: 'help', recent });
  }

  function openHelpSection(type, launcher) {
    launcher.focus({ preventScroll: true });
    setModal({ type, recent: modal.recent, returnToHelp: true });
  }

  function returnToHelp() {
    setModal({ type: 'help', recent: modal.recent });
  }

  function closeHelp() {
    closeModal();
    focusHelpLauncher();
  }

  function chooseHelpLanguage(language) {
    closeHelp();
    onLanguage?.(language);
  }

  function focusAfterLanguageNotice() {
    if (focusedDesk) focusDeskExit.current?.focus({ preventScroll: true });
    else if (helpLauncher.current?.disabled) previewPane.current?.focus({ preventScroll: true });
    else focusHelpLauncher();
  }

  const tourScope = editorTourPreference?.scope;
  const tourBlocked = !editorTourPreference || !project.main || editorTourBlocked ||
    Boolean(modal || inline || pdfNavigation || problemReport || evidence ||
      (!editorTour?.manual && (reviewDock || accountRoom || disconnectedProject)));
  const tourSessionChanged = Boolean(editorTour?.scope && editorTour.scope !== tourScope);
  const offerEditorTour = useEffectEvent(() => {
    if (editorTourPreference?.recordShown(tourScope)) setEditorTour({ scope: tourScope });
  });
  useEffect(() => {
    if (editorTour) {
      if (tourBlocked || tourSessionChanged) setEditorTour(null);
    } else if (!tourBlocked && editorTourPreference?.offer) {
      offerEditorTour();
    }
  }, [editorTour, tourBlocked, tourSessionChanged, editorTourPreference?.offer]);

  function replayEditorTour() {
    editorTourPreference.recordShown(tourScope);
    setEditorTour({ scope: tourScope, recent: modal.recent, manual: true });
    closeModal();
  }

  function closeEditorTour(completed) {
    if (completed) editorTourPreference.complete(editorTour.scope ?? tourScope);
    setEditorTour(null);
    if (editorTour.manual) {
      setModal({ type: 'help-start', recent: editorTour.recent, returnToHelp: true });
    } else if (document.activeElement?.closest('[data-latex-editor-tour]')) {
      focusHelpLauncher();
    }
  }

  function openKeyboardShortcuts(target) {
    shortcutReturnTarget.current = target;
    setModal({ type: 'keyboard-shortcuts' });
  }

  function closeKeyboardShortcuts() {
    if (modal.returnToHelp) {
      returnToHelp();
    } else {
      closeModal();
      focusShortcutReturnTarget();
    }
  }

  function closeProblemReport() {
    setProblemReport(null);
    if (!problemReport.launcher.isConnected) focusDiagnostics();
  }
  function openToolFinder(launcher = workbench.current?.ownerDocument.activeElement) {
    const recent = readCommandRecents(id) ?? paletteRecents.current;
    setModal({ type: 'tool-finder', launcher, recent });
  }

  function closeToolFinder() {
    if (modal.returnToHelp) { returnToHelp(); return; }
    toolReturnTarget.current = modal.launcher?.isConnected ? modal.launcher : toolLauncher.current;
    closeModal();
    focusToolReturnTarget();
  }

  function runPaletteItem(item) {
    if (item.kind === 'command') {
      const command = toolCommands()[item.id];
      if (!command || command.reason) return;
      // The native finder makes source controls inert until the dialog is removed.
      if (command.focusesSource) flushSync(closeModal);
      else closeModal();
      if (command.run(item.query) === false) return;
    } else {
      if (openingProject || !files.has(item.path)) return;
      const current = files.get(item.path);
      if (item.kind !== 'file' &&
          (!(current instanceof Y.Text) || current.toString() !== project.files[item.path])) return;
      closeModal();
      if (sourceCollapsed) setLayout('split');
      if (current instanceof Y.Text) {
        selected({ path: item.path, line: item.line ?? 1, column: item.column ?? 1 });
      } else {
        selected({ path: item.path });
        setPaneFocus({ pane: 'source' });
      }
    }
    const recent = rememberPaletteItem(readCommandRecents(id) ?? modal.recent, item);
    paletteRecents.current = recent;
    saveCommandRecents(id, recent);
  }

  function toolCommands(forShortcut = false) {
    const noProject = openingProject
      ? t('本机项目正在打开。', 'The local project is opening.')
      : !project.main && t('先打开或新建一个项目。', 'Open or create a project first.');
    const noSource = noProject || (!(activeText && texFile(active)) &&
      t('先在项目栏选择一个 .tex 文件。', 'Choose a .tex file in the project panel first.'));
    const noPdf = !result && t('先编译项目生成 PDF。', 'Compile the project to make a PDF first.');
    const noMapping = noPdf || (!fresh
      ? t('请重编译当前稿件。', 'Recompile the current draft first.')
      : !result?.map?.pages?.size && t('此编译结果没有源码定位信息。', 'This build has no source mapping.'));
    return {
      compile: { run: startCompile, reason: noProject || !forShortcut && Boolean(compile.task) && t('编译正在进行。', 'A compile is running.'),
        runShortcut: (shortcut) => {
          if (shortcut.id === 'save-compile') showCompileShortcutTip(shortcut);
          void compile.requestManual();
        } },
      'tool-finder': { run: () => openToolFinder(), reason: Boolean(pdfNavigation) },
      'keyboard-shortcuts': { run: () => openKeyboardShortcuts(toolLauncher.current),
        runShortcut: () => openKeyboardShortcuts(document.activeElement) },
      get 'source-zoom-in'() { return sourceZoomCommand(1); },
      get 'source-zoom-out'() { return sourceZoomCommand(-1); },
      get 'source-zoom-reset'() { return sourceZoomCommand(0); },
      'open-project': { run: onProjects },
      'open-project-file': { run: onChooseProjectFile },
      overleaf: { run: onImportOverleaf },
      'insert-asset': { run: () => assetUpload.current?.click(), reason: noProject },
      'go-to-line': { run: () => editor.current?.goToLine(), reason: noSource || !sourceShown, focusesSource: true },
      'source-find': { run: () => editor.current?.search(), reason: noProject || !activeText || !sourceShown, focusesSource: true },
      'source-pdf-peek': { run: () => openPdfPeek(false, !forShortcut), reason: noSource || !sourceShown, displayLabel: peekPdfLabel },
      'jump-to-pdf': { run: jumpToPdf, reason: noProject || !fresh || !activeText || !sourceShown },
      undo: { run: () => changeHistory('undo'), reason: !history.undo },
      redo: { run: () => changeHistory('redo'), reason: !history.redo },
      equations: { run: (query) => openEquationTemplates(focusToolLauncher, query && searchMathChoices(query).length ? query : ''), reason: noProject },
      references: { run: () => { revealPane('source'); openReferences(); }, reason: noSource },
      table: { run: openTableIntake, reason: noProject },
      'edit-pdf': { run: () => showPreviewMode('edit'), reason: checkPrintedText && result.map?.pages?.size ? false : noMapping },
      'download-pdf': { run: () => download('pdf'), reason: noPdf, displayLabel: pdfDownloadLabel,
        description: result && !fresh && t('当前源码有尚未编译的更改。', 'The current draft has uncompiled changes.') },
      'download-source': { run: () => download('source'), reason: noProject ||
        privateSourceUnavailable && accountQuotaMessage('project-recovery-read-only', t) },
      'new-project': { run: onNewProject },
      versions: { run: () => setModal({ type: 'versions' }),
        reason: noProject || !session.persistent && t('先保存本机副本。', 'Save a local copy first.') },
      'find-project': { run: () => openProjectSearch('find', modal?.launcher), reason: noProject },
      'replace-project': { run: () => openProjectSearch('replace', modal?.launcher), reason: noProject },
      section: { run: insertSectionAtSource, reason: noProject },
      figure: { run: () => openFigurePicker(focusToolLauncher), reason: noProject },
      word: { run: () => openWordManuscript(undefined, false, active, focusToolLauncher), reason: noProject },
      layout: { run: () => insertColumns(1, focusToolLauncher), reason: noProject },
      preview: { run: () => revealPane('pdf') },
      source: { run: () => revealPane('source') },
      'find-pdf': { run: () => showPdfNavigation('search'), reason: noPdf },
      bookmarks: { run: () => showPdfNavigation('outline'), reason: noPdf },
      locate: { run: () => showPreviewMode('source'), reason: noMapping },
      log: { run: revealDiagnostics, reason: !result && !compile.failed && !compile.task &&
        t('编译后这里会显示日志。', 'Compile once to see the log.') },
      check: { run: () => {
        revealPane('source');
        openStatusDialog('manuscript', compactSourceToolbar ? toolLauncher.current : manuscriptLauncher.current);
      }, reason: noProject },
      collaboration: accountProjectsEnabled ? { run: () => {
        if (canShareProject && !openingProject && project.main && !memberApps) setModal({ type: 'project-sharing' });
        else onOpenRoomAccountProjects();
      } } : undefined,
      share: { run: () => setModal({ type: 'share' }), reason: !room && noProject },
      review: { run: openReview, reason: !accountRoom && !comments.size && noProject },
      get 'add-comment'() { return sourceCommentCommand(); },
      'assistant-review': { displayLabel: assistantCopy.review, run: () => setModal({ type: 'assistant-review' }) },
      mcp: cloudReviewAvailable ? { run: () => openReview('mcp') } : undefined,
      submission: { run: () => setModal({ type: 'submission' }), reason: noProject },
      'compiler-settings': { run: () => setModal({ type: 'settings' }) },
      'editor-settings': { run: () => setModal({ type: 'editor-settings' }) },
    };
  }
  const treeLabels = fileTreeCopy(locale);
  const reviewFolder = project.main && ('webkitdirectory' in HTMLInputElement.prototype || session.persistent && canLinkProjectFolder())
    ? () => setModal({ type: 'folder-review' }) : undefined;
  const folderNotice = useFolderChangeNotice(session, !!reviewFolder && session.persistent && canLinkProjectFolder(), modal?.type === 'folder-review');
  const staleFolderConfirmation = folderNotice && folderNotice.kind !== 'changes' && notice?.source === 'folder-review' && !notice.error;
  useEffect(() => {
    if (staleFolderConfirmation) report('');
  }, [staleFolderConfirmation, report]);
  const activeText = file instanceof Y.Text;
  const visibilityKind = mcpFileVisibilityKind(active);
  const canSetFileVisibility = visibilityKind === 'text' ? activeText : Boolean(visibilityKind) && file instanceof Uint8Array;
  const manager = managerFor(file);
  const sectionManager = section && managerFor(files.get(section.entry.owner));
  const hasPdf = !!result;
  useEffect(() => {
    const owners = [...new Set([manager, sectionManager].filter(Boolean))];
    function changed({ stackItem, type }, undo) {
      const entry = stackItem.meta.get(sectionUndo);
      if (entry) {
        const inverse = type === 'undo' ? undo.redoStack : undo.undoStack;
        inverse.at(-1)?.meta.set(sectionUndo, entry);
        if (entry === section?.entry) {
          setSection({ ...section, undone: type === 'undo' });
          if (tab === 'pdf' && !section.dismissed) pendingSectionView.current = entry;
        }
        if (entry.linkedSource !== undefined && active === entry.anchor.path && type === 'undo') setPath(entry.owner);
      }
      const repair = stackItem.meta.get(packageRepairUndo);
      if (repair) {
        const inverse = type === 'undo' ? undo.redoStack : undo.undoStack;
        inverse.at(-1)?.meta.set(packageRepairUndo, repair);
        const build = type === 'undo' ? repair.before : repair.after;
        if (repair.externalPackages === externalPackages && sameTypesetting(build.project, snapshot(doc))) {
          compile.stop();
          compile.publishBuild(build, repair.previous);
          return;
        }
      }
      if (isSourceImageHistoryItem(stackItem)) {
        setSourceImageReceipt(receipt => receipt?.item === stackItem ? null : receipt);
      } else if (hasPdf) void compile.run(snapshot(doc), true);
    }
    for (const undo of owners) undo.on('stack-item-popped', changed);
    return () => { for (const undo of owners) undo.off('stack-item-popped', changed); };
  }, [manager, sectionManager, active, section, tab, hasPdf, doc, externalPackages, compile.run, compile.stop, compile.publishBuild]);

  function historyFor(method) {
    if (method === 'undo' ? manager?.canUndo() : manager?.canRedo()) return manager;
    if (section && active === section.entry.anchor.path && sectionHistoryEntry(sectionManager, method) === section.entry)
      return sectionManager;
    return manager;
  }

  function ordinaryHistory(undo, method, sourceKey = false) {
    if (method === 'undo') {
      const guarded = undoBeforeChangedSection(files, undo);
      if (guarded === false) report(t('这个章节文件已有改动。请先打开文件核对内容，再撤销整个章节。',
        'This section file contains changes. Open it to review the text before undoing the whole section.'), true);
      if (guarded !== null) return true;
    }
    if (sourceKey && undo === manager) return false;
    undo?.stopCapturing();
    undo?.[method]();
    return true;
  }

  function changeHistory(method, fromSource = false) {
    const undo = historyFor(method);
    const guarded = changeImageHistory(undo, method, { ordinary: () => ordinaryHistory(undo, method) });
    if (guarded === null) return ordinaryHistory(undo, method, fromSource);
    return true;
  }

  const history = {
    undo: historyFor('undo')?.canUndo(), redo: historyFor('redo')?.canRedo(),
    change: changeHistory,
  };
  const stageTask = compile.task || compile.backgroundTask;
  const detail = stageTask?.detail;
  const compileCopy = compileLabels(locale);
  const compileProgress = { phase: stageTask?.phase, value: stageTask?.value, max: stageTask?.max };
  const templateFontBytes = stageTask?.stage === 'font-assets' && detail?.name?.startsWith(chineseTemplateFontSubsetReference) && detail.max;
  const packageName = useActivityName(stageTask?.stage === 'packages' && !detail?.catalogIndex && !detail?.switchingSource
    ? (typeof detail === 'string' ? detail : detail?.name) ?? '' : '');
  const stage = stageTask?.stage === 'attachments' ? compileCopy.preparingAttachments
    : stageTask?.stage === 'font-assets' ? (templateFontBytes
    ? compileCopy.templateFontAssets.replace('{size}', sizeLabel(templateFontBytes, locale)) : compileCopy.fontAssets)
    : stageTask?.diagnostics ? t('正在收集错误…', 'Collecting errors…')
    : stageTask?.stage === 'runtime-download' || (stageTask?.stage === 'packages' && detail?.catalogIndex)
      ? t('正在下载编译器运行时…', 'Downloading compiler runtime…')
    : stageTask?.stage === 'preview' ? t('正在准备 PDF 预览…', 'Preparing PDF preview…')
    : stageTask?.stage === 'packages' && detail?.switchingSource ? compilePackageSourceSwitchLabel(locale)
    : stageTask?.stage === 'packages' ? t('正在加载 TeX 包 {name}…', 'Loading TeX package {name}…', {
      name: packageName === detail?.name && stageTask.max
        ? packageName + ' (' + sizeLabel(stageTask.max, locale) + ')' : packageName,
    })
    : stageTask?.stage === 'companion' ? t('正在编译关联文档 ', 'Compiling companion document ') + stageTask.detail
    : stageTask?.stage === 'bibliography-assets' || stageTask?.stage === 'bibliography-preparing' ? compileCopy.bibliographyPreparing
      : stageTask?.stage === 'bibliography' ? t('正在本机生成参考文献…', 'Building the bibliography on this device…')
        : stageTask?.stage === 'index' ? t('正在本机生成索引和术语表…', 'Building indexes and glossaries on this device…')
          : stageTask?.stage === 'load' || stageTask?.stage === 'init' ? t('加载本机编译器…', 'Loading local compiler…')
            : t('正在本机排版…', 'Typesetting on this device…');
  const sourceShown = narrow ? tab === 'source' : layout !== 'pdf';
  const previewShown = narrow ? tab === 'pdf' : centerLayout !== 'source';
  const sourceCompileActive = sourceShown && Boolean(compile.task && !compile.task.trial && !compile.task.diagnostics);
  const reportedPass = stageTask?.pass;
  const compileStage = reportedPass ? compileCopy.compiling + ' · ' +
    compileCopy.enginePass.replace('{pass}', formatNumber(reportedPass)) : stage;
  const stoppedMessage = compile.stopped && (result && !result.sample ? compileCopy.stoppedWithPdf : compileCopy.stopped);
  const stoppedInSource = sourceShown && (narrow || centerLayout === 'source');
  const floatingCompileStatus = compile.task && !sourceCompileActive && (!compile.task.trial || !modal);
  const compileButtonRef = useRef(null);
  const sourceStopRef = useRef(null);
  const sourceStopFocused = useRef(false);
  useLayoutEffect(() => {
    if (sourceCompileActive && document.activeElement === compileButtonRef.current) {
      sourceStopRef.current?.focus({ preventScroll: true });
    } else if (!sourceCompileActive && sourceStopFocused.current) {
      sourceStopFocused.current = false;
      compileButtonRef.current?.focus({ preventScroll: true });
    }
  }, [sourceCompileActive]);

  const { menus: menuNames } = layoutCopy;
  const projectAvailable = Boolean(project.main) && !openingProject;
  const sourceAvailable = projectAvailable && sourceShown && Boolean(activeText);
  const syncStatus = { localDraft: session.draft, persistent: session.persistent, relay: room, overlap: roomOverlap,
    signed: accountRoom, open: openSyncStatus };

  const selectedLayout = layoutView === 'split'
    ? ['writing', 'proofreading'].find(key => {
      const preset = workbenchLayoutPresets[key];
      return view.split === preset.split && view.railOpen === preset.railOpen && view.rail === (preset.rail ?? view.rail) &&
        view.reviewWidth === (preset.reviewWidth ?? view.reviewWidth) && reviewCollapsed === (preset.review === 'collapsed');
    }) ?? 'split' : layoutView;

  const insertionBesidePreview = narrow ? tab === 'pdf' : layout === 'pdf';
  const sourceZoomControl = activeText && <SourceZoomControls percent={editorZoom.percent}
    change={(percent) => updateEditorPreferences({ editorZoom: percent })} />;
  const insertionActions = <>
      <Button icon={Upload} className="latex-asset-button" aria-label={t('插入素材', 'Insert asset')}
        tooltip={t('插入素材', 'Insert asset')} disabled={!project.main}
        onClick={() => assetUpload.current?.click()}><span>{t('插入素材', 'Insert asset')}</span></Button>
      <Button icon={ClipboardPaste} className="latex-paste-button" disabled={!project.main}
        aria-label={t('粘贴表格', 'Paste table')} tooltip={t('粘贴表格', 'Paste table')}
        onClick={openTableIntake}><span>{t('粘贴表格', 'Paste table')}</span></Button>
      <Button ref={templateLauncher} icon={SquareFunction} className="latex-equation-button" disabled={!project.main}
        aria-label={t('公式模板', 'Equation templates')} tooltip={t('公式模板', 'Equation templates')}
        onClick={() => openEquationTemplates()}><span>{t('公式', 'Math')}</span></Button>
      <details className="latex-menu latex-insert-layout" name="latex-workbench-menu">
        <summary ref={layoutLauncher} className="icon-button" aria-label={t('插入内容', 'Insert content')}
          {...actionTooltip(t('插入内容', 'Insert content'))}>
          <LayoutGrid size={16} aria-hidden="true" /><span aria-hidden="true">{t('插入', 'Insert')}</span>
        </summary>
        <div className="latex-menu-pop">
          <button type="button" disabled={!project.main} onClick={(event) => {
            closeMenu(event);
            openFigurePicker();
          }}>{t('插入图片', 'Insert image')}</button>
          <button type="button" disabled={!project.main} onClick={(event) => {
            closeMenu(event);
            openWordManuscript(undefined, false, active, focusLayoutLauncher);
          }}>{t('导入 Word 稿件', 'Import Word manuscript')}</button>
          <button type="button" disabled={!project.main} onClick={(event) => {
            closeMenu(event);
            setModal({ type: 'asset', grid: [['', ''], ['', '']], location: sourceLocation() });
          }}>{t('插入 2 × 2 表格', 'Insert 2 × 2 table')}</button>
          <button type="button" disabled={!project.main} onClick={(event) => insertColumnLayout(event, 1)}>
            {t('插入两栏内容', 'Insert two columns')}</button>
          <button type="button" disabled={!project.main} onClick={(event) => insertColumnLayout(event, 2)}>
            {t('插入 2 × 2 内容布局', 'Insert 2 × 2 content layout')}</button>
          <button type="button" disabled={!project.main} onClick={(event) => {
            closeMenu(event);
            setModal({ type: 'content', kind: 'text', location: sourceLocation() });
          }}>{t('插入正文', 'Insert text')}</button>
          <button type="button" disabled={!project.main} onClick={(event) => {
            closeMenu(event);
            setModal({ type: 'content', kind: 'formula', location: sourceLocation() });
          }}>{t('插入公式', 'Insert formula')}</button>
        </div>
      </details>
  </>;

  return <>
  <div className="latex-shell" data-tab={tab} data-layout={centerLayout} data-rail={!projectCollapsed}
    data-focus-layout={focusedDesk || undefined} data-source-collapsed={sourceCollapsed || undefined}
    onFocusCapture={rememberResponsiveFocus}
    onKeyDown={focusedDesk ? leaveFocusDesk : undefined}
    onPointerDownCapture={(event) => {
      if (!workbench.current?.contains(event.target)) lastPaneFocus.current = null;
      pendingSectionView.current = null;
      dismissToolMenus(event.currentTarget, event.target);
    }}
    onKeyDownCapture={(event) => {
      pendingSectionView.current = null;
      dismissToolMenusOnEscape(event);
      cyclePaneFocus(event);
    }}
    onWheelCapture={() => { pendingSectionView.current = null; }}
    onDragOver={(event) => { if (event.dataTransfer.types.includes('Files')) event.preventDefault(); }}
    onDropCapture={(event) => {
      if (modal || event.target.closest?.('dialog[open]')) return;
      const folder = projectFolderDrop(event.dataTransfer);
      if (!folder) return;
      event.preventDefault();
      event.stopPropagation();
      void onImportFolder(folder);
    }}
    onDrop={(event) => {
      event.preventDefault();
      if (modal || !project.main || event.target.closest?.('dialog[open]')) return;
      const input = Array.from(event.dataTransfer.files);
      if (input.length === 1 && /\.zip$/i.test(input[0].name)) void onImport(input[0], { inspectZip: true });
      else if (input.length === 1 && isWordManuscript(input[0].name)) openWordManuscript(input[0]);
      else if (input.length) receiveFiles(input, undefined, false);
    }}>
    {focusedDesk && <div className="latex-focus-layout-bar">
      <Button ref={focusDeskExit} icon={X} onClick={leaveFocusDesk} aria-keyshortcuts="Escape">{layoutCopy.exit}<kbd aria-hidden="true">Esc</kbd></Button>
    </div>}
    <input ref={assetUpload} type="file" accept=".png,.jpg,.jpeg,.pdf,.xlsx,.csv,.tsv" className="sr-only" tabIndex={-1}
      aria-label={t('选择要插入的素材', 'Choose an asset to insert')} onChange={(event) => {
        receiveFiles(Array.from(event.currentTarget.files || []), selection?.path === active ? selection : undefined, true);
        event.currentTarget.value = '';
      }} />
    <header className="latex-topbar" data-trial-targets={trialTargets.length > 0} data-room-attention={roomNeedsAttention}>
      <a className="latex-home" href={'../?lang=' + webLocale(locale).id} aria-label={siteBrand} title={t('返回', 'Back') + ' · ' + siteName}>
        <span className="latex-brand"><Layers3 size={19} strokeWidth={1.85} aria-hidden="true" /></span><span>{siteBrand}</span>
      </a>
      <span className="latex-product">LaTeX</span>
      <Button icon={Plus} className="latex-new-project" aria-haspopup="dialog" aria-label={t('新建项目', 'New project')}
        tooltip={t('新建项目', 'New project')} onClick={onNewProject}>
        <span>{t('新建项目', 'New project')}</span>
      </Button>
      <button type="button" ref={projectList} className="latex-project-title" onClick={({ currentTarget }) => { currentTarget.focus({ preventScroll: true }); onProjects(); }} title={projectTitle}
        aria-label={t('打开项目列表', 'Open project list')} aria-description={projectTitle}>
        <FolderOpen size={16} /><span>{projectTitle}</span><ChevronDown size={14} />
      </button>
      <div className="latex-top-actions">
        {definitionVisit && <Button icon={ArrowLeft} className="latex-definition-back"
          aria-label={t('返回', 'Back')} onClick={returnToDefinitionOrigin}><span>{t('返回', 'Back')}</span></Button>}
        <nav className="latex-workbench-menus" aria-label={t('工作台菜单', 'Workbench menus')}>
          <WorkbenchMenu category="file" label={menuNames.file} icon={FileText} tooltip={actionTooltip} className="latex-export-menu" triggerRef={exportMenu}>
            <button type="button" onClick={event => runWorkbenchMenuAction(event, onNewProject)}>
              <ListPlus size={16} />{t('新建项目', 'New project')}</button>
            <button type="button" onClick={event => runWorkbenchMenuAction(event, onChooseProjectFile)}>
              <FolderOpen size={16} />{t('打开 ZIP / .tex', 'Open ZIP / .tex')}</button>
            <button type="button" aria-haspopup="dialog" onClick={event => runWorkbenchMenuAction(event, onImportOverleaf)}>
              <FileArchive size={16} />{t('从 Overleaf 导入', 'Import from Overleaf')}</button>
            <button type="button" aria-haspopup="dialog" disabled={!projectAvailable} onClick={event => runWorkbenchMenuAction(event, () =>
              openWordManuscript(undefined, false, active, focusExportMenu))}>
              <FileText size={16} />{t('导入 Word 稿件', 'Import Word manuscript')}</button>
            {reviewFolder && <button type="button" aria-label={treeLabels.compareLocalFolder} aria-description={treeLabels.compareLocalFolderHelp}
              aria-haspopup="dialog" onClick={event => runWorkbenchMenuAction(event, reviewFolder)}>
              <FolderSync size={16} /><span className="latex-folder-compare">{treeLabels.compareLocalFolder}
                <small>{treeLabels.compareLocalFolderHelp}</small></span></button>}
            <button type="button" disabled={!project.main || !session.persistent} onClick={event =>
              runWorkbenchMenuAction(event, () => setModal({ type: 'versions' }))}>
              <Clock3 size={16} />{t('本机版本', 'Local versions')}</button>
            <hr />
            <button type="button" disabled={!result} onClick={(event) => { runWorkbenchMenuAction(event, () => download('pdf')); }}><FileText size={16} />{pdfDownloadLabel}</button>
            {fresh && result?.bibliography && <button type="button" onClick={(event) => { closeMenu(event); download('bibliography'); }}>
              <BookOpen size={16} />{t('下载生成的 .bbl', 'Download generated .bbl')}</button>}
            {fresh && result?.indexes && <button type="button" onClick={(event) => { closeMenu(event); download('indexes'); }}>
              <FileArchive size={16} />{t('下载索引和术语表 ZIP', 'Download indexes and glossaries ZIP')}</button>}
            {!privateSourceUnavailable && <button type="button" disabled={!project.main} aria-label={sourceZipLabel} aria-description={sourceZipHint}
              onClick={event => runWorkbenchMenuAction(event, () => download('source'))}>
              <FileArchive size={16} />{sourceZipHint
                ? <span className="latex-menu-caption">{sourceZipLabel}<small>{sourceZipHint}</small></span> : sourceZipLabel}
            </button>}
            {historyOwner && <button type="button" aria-haspopup="dialog" onClick={openCloudVersionHistory}>
              <Clock3 size={16} aria-hidden="true" />{t('版本历史', 'Version history')}</button>}
            <ReviewDeliveryMenu available={Boolean(project.main)} reviewRequest={reviewRequest} archiveHint={reviewZipHint}
              download={() => download('review')} open={setModal} evidenceReady={fresh && !compile.task}
              evidence={currentManuscriptNotes.length ? () => exportManuscript(result, focusExportMenu) : null} />
          </WorkbenchMenu>
          <WorkbenchMenu category="edit" label={menuNames.edit} icon={Pencil} tooltip={actionTooltip}>
            <button type="button" disabled={!history.undo} onClick={event =>
              runWorkbenchMenuAction(event, () => changeHistory('undo'))}>{t('撤销', 'Undo')}</button>
            <button type="button" disabled={!history.redo} onClick={event =>
              runWorkbenchMenuAction(event, () => changeHistory('redo'))}>{t('重做', 'Redo')}</button>
            <hr />
            <button type="button" onClick={event => runWorkbenchMenuAction(event, () => setModal({ type: 'editor-settings' }))}>
              {t('编辑器设置', 'Editor settings')}</button>
            <button type="button" disabled={!projectAvailable} onClick={event =>
              runWorkbenchMenuAction(event, launcher => openProjectSearch('find', launcher))}>
              {findProjectLabel}</button>
            <button type="button" disabled={!projectAvailable} onClick={event =>
              runWorkbenchMenuAction(event, launcher => openProjectSearch('replace', launcher))}>
              {t('在项目中替换', 'Replace in project')}</button>
            <button type="button" disabled={!sourceAvailable} aria-keyshortcuts={latexShortcutKeys('source-find').join(' ')}
              onClick={event => runWorkbenchMenuAction(event, () => editor.current?.search())}>{t('查找或替换', 'Find or replace')}</button>
            <button type="button" disabled={!sourceAvailable} aria-keyshortcuts={latexShortcutKeys('go-to-line')[0]}
              onClick={event => runWorkbenchMenuAction(event, () => editor.current?.goToLine())}>
              {t(...latexShortcutLabel('go-to-line'))}</button>
          </WorkbenchMenu>
          <WorkbenchLayoutMenus selected={selectedLayout} projectOpen={!projectCollapsed && !sideRailsHidden}
            choose={chooseWorkbenchLayout} tooltip={actionTooltip} theme={theme}>
            <button type="button" disabled={!sourceAvailable || !texFile(active)}
              aria-keyshortcuts={latexShortcutKeys('source-pdf-peek').join(' ')}
              onClick={event => runWorkbenchMenuAction(event, () => openPdfPeek())}>{peekPdfLabel}</button>
            <button type="button" disabled={!sourceAvailable || !fresh}
              onClick={event => runWorkbenchMenuAction(event, jumpToPdf)}>{t('定位到 PDF', 'Jump to PDF')}</button>
          </WorkbenchLayoutMenus>
          <WorkbenchMenu category="insert" label={menuNames.insert} icon={ListPlus} tooltip={actionTooltip} triggerRef={insertMenuLauncher}>
            <button type="button" disabled={!projectAvailable} onClick={event =>
              runWorkbenchMenuAction(event, insertSectionAtSource)}>{t('插入章节', 'Insert section')}</button>
            <button type="button" disabled={!projectAvailable} onClick={event =>
              runWorkbenchMenuAction(event, () => assetUpload.current?.click())}>{t('插入素材', 'Insert asset')}</button>
            <button type="button" disabled={!projectAvailable} onClick={event =>
              runWorkbenchMenuAction(event, openTableIntake)}>{t('粘贴表格', 'Paste table')}</button>
            <button type="button" disabled={!projectAvailable} onClick={event =>
              runWorkbenchMenuAction(event, () => openEquationTemplates(focusInsertMenuLauncher))}>{t('公式模板', 'Equation templates')}</button>
            <button type="button" disabled={!sourceAvailable || !texFile(active)}
              onClick={event => runWorkbenchMenuAction(event, openReferences)}>{t('插入引用', 'Insert reference')}</button>
            <button type="button" disabled={!projectAvailable} onClick={event =>
              runWorkbenchMenuAction(event, () => openFigurePicker(focusInsertMenuLauncher))}>{t('插入图片', 'Insert image')}</button>
            <button type="button" disabled={!projectAvailable} onClick={event => runWorkbenchMenuAction(event, () =>
              openWordManuscript(undefined, false, active, focusInsertMenuLauncher))}>{t('导入 Word 稿件', 'Import Word manuscript')}</button>
            <button type="button" disabled={!projectAvailable} onClick={event => runWorkbenchMenuAction(event, () =>
              setModal({ type: 'asset', grid: [['', ''], ['', '']], location: sourceLocation() }))}>{t('插入 2 × 2 表格', 'Insert 2 × 2 table')}</button>
            <button type="button" disabled={!projectAvailable} onClick={event =>
              runWorkbenchMenuAction(event, () => insertColumns(1, focusInsertMenuLauncher))}>{t('插入两栏内容', 'Insert two columns')}</button>
            <button type="button" disabled={!projectAvailable} onClick={event =>
              runWorkbenchMenuAction(event, () => insertColumns(2, focusInsertMenuLauncher))}>{t('插入 2 × 2 内容布局', 'Insert 2 × 2 content layout')}</button>
            <button type="button" disabled={!projectAvailable} onClick={event => runWorkbenchMenuAction(event, () =>
              setModal({ type: 'content', kind: 'text', location: sourceLocation() }))}>{t('插入正文', 'Insert text')}</button>
            <button type="button" disabled={!projectAvailable} onClick={event => runWorkbenchMenuAction(event, () =>
              setModal({ type: 'content', kind: 'formula', location: sourceLocation() }))}>{t('插入公式', 'Insert formula')}</button>
          </WorkbenchMenu>
          <WorkbenchMenu category="review" label={menuNames.review} icon={MessageSquare} tooltip={actionTooltip}
            description={reviewDescription} badge={reviewCount > 0 &&
              <b data-room-unread="" aria-hidden="true">{formatNumber(reviewCount)}</b>}
            triggerRef={compactSourceToolbar ? reviewLauncher : undefined}>
            <button type="button" disabled={!accountRoom && !activeText && comments.size === 0}
              aria-keyshortcuts={latexShortcutKeys('review').join(' ')}
              onClick={event => runWorkbenchMenuAction(event, () => openReview(undefined, activity.unread.at(-1)?.threadId))}>{t(...latexShortcutLabel('review'))}</button>
            <button type="button" disabled={!projectAvailable} onClick={event => runWorkbenchMenuAction(event, (launcher) => {
              revealPane('source');
              openStatusDialog('manuscript', launcher);
            })}>{manuscriptCheckLabel}</button>
            <hr />
            <button type="button" aria-haspopup="dialog" onClick={event => runWorkbenchMenuAction(event, () => setModal({ type: 'assistant-review' }))}>
              <Plug size={16} aria-hidden="true" />{assistantCopy.review}</button>
            <McpGuideLink onClick={closeMenu} />
            {reviewQueue.count > 0 && <button type="button" onClick={event => runWorkbenchMenuAction(event, () => openReview('pending'))}>
              {t('待我决定 · {count}', 'Awaiting my decision · {count}', { count: formatNumber(reviewQueue.count) })}</button>}
          </WorkbenchMenu>
          <Button ref={helpLauncher} icon={CircleHelp} className="latex-help-trigger latex-workbench-help"
            aria-label={menuNames.help} tooltip={menuNames.help} aria-haspopup="dialog" disabled={Boolean(inline || pdfNavigation)}
            onClick={openHelp}><span>{menuNames.help}</span></Button>
        </nav>
        <Button ref={toolLauncher} icon={Search} className="latex-tool-trigger" aria-label={t(...latexShortcutLabel('tool-finder'))}
          tooltip={latexShortcutHint('tool-finder', t)}
          aria-haspopup="dialog" aria-keyshortcuts={latexShortcutKeys('tool-finder').join(' ')} disabled={Boolean(inline || pdfNavigation)}
          onClick={({ currentTarget }) => openToolFinder(currentTarget)}>
          <span>{t('工具', 'Tools')}</span>
        </Button>
        {!accountRoom && (!accountProjectsEnabled || roomNeedsAttention) && <Button ref={shareLauncher} icon={offlineRoom ? WifiOff : roomOverlap ? CircleAlert : Users}
          aria-label={roomNeedsAttention ? collaborationLabel + ' · ' + roomActionLabel : collaborationLabel}
          tooltip={offlineRoom ? t('中继暂不可达，正在编辑本机草稿', 'Relay unavailable. Editing the local draft.')
            : roomOverlap ? t('核对与离线修改重叠的房间更新', 'Review overlap with edits made offline') :
              liveRoomsEnabled ? collaborationLabel : t('发出审阅 ZIP', 'Send a review ZIP') + ' · ' + t('收回审阅修改', 'Review returned changes')}
          aria-description={offlineRoom ? t('正在编辑本机草稿', 'Editing the local draft.')
            : roomOverlap ? t('有房间更新待核对', 'Room changes to review') : undefined}
          onClick={({ currentTarget }) => { currentTarget.focus({ preventScroll: true }); setModal({ type: 'share' }); }} disabled={!project.main && !room}
          className={roomNeedsAttention ? 'room-reconnecting' : room?.synced ? 'room-connected' : ''}>
          <span>{roomActionLabel}{!roomNeedsAttention && !liveRoomsEnabled && ' · ZIP'}</span>
          {!roomNeedsAttention && room?.peers.length > 0 && <small>{room.peers.length}</small>}
        </Button>}
        <WorkspaceAccount enabled={accountProjectsEnabled} preserveTab
          onProjects={onOpenRoomAccountProjects} onSignedOut={onSignedOut} />
      </div>
      <div className="latex-pane-controls">
        <nav className="latex-mobile-tabs" aria-label={t('工作台面板', 'Workbench panels')}>
          {[
            ['files', ListTree, t('项目', 'Project')], ['source', FileCode2, t('源码', 'Source')], ['pdf', FileText, t('预览', 'Preview')],
            ...(cloudReviewAvailable ? [['review', MessageSquare, t('审阅', 'Review')]] : []),
          ].map(([key, Icon, label]) =>
            <button type="button" key={key} aria-pressed={tab === key} data-editor-tour-tab={key}
              onClick={key === 'review' && !reviewDock ? openReview : () => setTab(key)}>
              <Icon size={16} /><span>{label}</span></button>)}
        </nav>
        <div className="latex-run-action">
          {!narrow && projectAvailable && <ProjectSyncStatus {...syncStatus} header open={openHeaderSaveStatus}
            versionsAvailable={!accountRoom && !room && session.persistent} />}
          <Button ref={compileButtonRef} icon={compile.task && !sourceCompileActive ? Square : Play}
            variant={compile.task ? '' : 'primary'} data-editor-tour-anchor="compile"
            tooltip={compile.task ? (sourceCompileActive ? undefined : t('停止', 'Stop'))
              : { label: t('编译', 'Compile'), ...latexShortcutHint('compile', t) }}
            disabled={!compile.task && (openingProject || !project.main)} aria-disabled={sourceCompileActive || undefined}
            onClick={sourceCompileActive ? undefined : compile.task ? compile.stopRequested : startCompile}
            aria-keyshortcuts={compile.task ? undefined : latexShortcutKeys('compile').join(' ')}
            onKeyDown={(event) => {
              // A held Enter must not activate the action that replaces the one just used.
              if (isCompositionKey(event)) return;
              if (event.key === 'Enter' && event.repeat) event.preventDefault();
            }}>
            {compile.task && !sourceCompileActive ? t('停止', 'Stop')
              : openingProject ? t('打开中…', 'Opening…') : t('编译', 'Compile')}
          </Button>
          {trialTargets.length > 0 && <IconButton ref={trialLauncher} className="latex-trial-trigger" icon={ChevronDown}
            label={t('试编译其他文件', 'Trial compile another file')} aria-haspopup="dialog"
            disabled={openingProject || Boolean(compile.task)} onClick={() => openFileTrial()} />}
          {loadProjectSharing && disconnectedProject && <Button icon={FolderOpen} className="latex-cloud-share-trigger"
            disabled={openingProject} aria-haspopup="dialog" onClick={onOpenRoomAccountProjects}
            aria-label={t('在线项目', 'Online projects')} tooltip={t('在线项目', 'Online projects')}>
            <span>{t('在线项目', 'Online projects')}</span>
          </Button>}
          {canShareProject && <Button icon={memberApps ? Plug : UserPlus} className="latex-cloud-share-trigger"
            variant="primary" disabled={openingProject || !project.main}
            aria-haspopup="dialog" onClick={() => setModal({ type: 'project-sharing' })}
            tooltip={memberApps ? 'MCP' : t('分享项目', 'Share project')}
            aria-label={memberApps ? 'MCP' : t('分享项目', 'Share project')}><span>{memberApps ? 'MCP' : t('分享', 'Share')}</span></Button>}
        </div>
      </div>
      {floatingCompileStatus && <div className="latex-compile-progress" data-source-compile-progress="">
        <Loader {...compileProgress}>{compileStage}</Loader>
        <TransferDetails progress={stageTask} />
        {compile.manualQueued && <span data-compile-queued="" role="status">{compileCopy.pending}</span>}
      </div>}
    </header>
    {(!showIssues || !compile.current || !compile.failed || !compile.issues.some(isCompileEngineIssue)) &&
      <CompileEngineSuggestion suggestion={detectedEngine} onSwitch={switchCompileEngine} disabled={Boolean(compile.task)} />}
    <LatexLanguageNotice floating restoreFocus={focusAfterLanguageNotice} />
    {roomRejoinNotice}
    {guestDraftNotice && <div className="latex-guest-draft">
      <span role="status">{guestDraftNotice}</span>
      <button type="button" className="latex-link-button" onClick={onOpenRoomAccountProjects}>{t('在线项目', 'Online projects')}</button>
      <button type="button" className="latex-link-button" onClick={onNewProject}>{t('新建项目', 'New project')}</button>
    </div>}
    <div className="latex-operation-status">
      {importActivity}
      {retrySummary && <div className="latex-inline-actions">
        <span role="status">{t('未能共享编译摘要。', 'Could not share the compile summary.')}</span>
        <Button type="button" onClick={retrySummary}>{t('重试', 'Retry')}</Button>
      </div>}
      {archiveProgress && <>
        <Loader {...archiveProgress}>{archiveProgress.fileName
          ? t('下载文件', 'Download file') + ' · ' + archiveProgress.fileName
          : archiveProgress.phase === 'font-assets' ? compileCopy.fontAssets : t('正在打包项目…', 'Preparing project ZIP…')}</Loader>
        <TransferDetails progress={archiveProgress} />
        <Button onClick={cancelArchive}>{t('取消', 'Cancel')}</Button>
      </>}
    </div>
    {session.cloudCopyRevision && <div className="latex-cloud-copy-origin">
      <span>{t('基于云端版本 {revision}', 'Based on cloud version {revision}', { revision: formatNumber(session.cloudCopyRevision) })}</span>
      {!accountRoom && session.cloudCopyReview && <ViewerCopyReview origin={session.cloudCopyReview} openProjects={onOpenRoomAccountProjects} />}
    </div>}
    {accountRoom && <AccountRoomPanel room={accountRoom} detailsRef={accountRoomDetails}
      headerStatus={!narrow && projectAvailable && !focusedDesk}
      openVersions={historyOwner ? openSavedVersions : undefined}
      projectFiles={project.files} accountCatalogOpen={accountCatalogOpen} openAccountProjects={onOpenRoomAccountProjects}
      localDraft={session.draft} persistent={session.persistent}
      downloadSource={project.main && !privateSourceUnavailable ? () => download('source') : undefined} leave={() => {
      onLeaveAccountRoom();
      projectList.current?.focus({ preventScroll: true });
    }} />}
    <RoomMergeReview doc={doc} room={accountRoom} rejoin={onRejoinRoom} selectSource={selectCheckedSource}
      compare={id => setModal({ type: 'versions', recovery: true, compare: id })}
      disabled={Boolean(openingProject || accountCatalogOpen || modal)} />
    {accountRoom && roomOverlap && <RoomOverlapNotice overlap={roomOverlap}
      reviewOverlap={() => setModal({ type: 'versions', recovery: true, compare: roomOverlap.id })}
      keepCurrent={() => resolveRoomOverlap(roomOverlap.id)} />}
    {(activeTrial || trials.pin) && <div className="latex-trial-shortcuts">
      {activeTrial && <Button ref={sourceTrialLauncher} icon={Play} aria-haspopup="dialog" disabled={Boolean(compile.task)}
        onClick={() => openFileTrial('source')}>{t('试编译此文件', 'Trial compile this file')}</Button>}
      {trials.pin && <Button ref={pinnedTrialLauncher} icon={Pin} aria-haspopup="dialog"
        aria-label={t('我的试稿 ', 'My trial ') + trials.pin.path} onClick={() => openFileTrial('pinned')}>
        <span>{t('我的试稿', 'My trial')}</span><bdi title={trials.pin.path}>{trials.pin.path}</bdi>
      </Button>}
    </div>}
    {currentIndex && <IndexResult entry={currentIndex.printed}
      waiting={Boolean(compile.task || indexTarget && !indexReport)} failed={compile.failed && compile.current}
      locations={indexReport?.locations} shown={Boolean(currentIndexView)} visit={viewIndexEntry} returnToText={returnFromIndex}
      showSource={() => selected(currentIndex.marker)} dismiss={dismissIndexResult} />}
    {!currentIndex && sectionTarget && <SectionContinuation heading={sectionTarget} undone={section.undone} validating={fresh && !sectionPage}
      busy={Boolean(compile.task)} failed={compile.failed && compile.current} location={sectionPage?.location} current={fresh}
      onWrite={writeSectionBody}
      onShow={showSectionInPdf} onPeek={tab === 'source' && layout !== 'pdf' ? () => openPdfPeek(true) : undefined}
      onDismiss={dismissSection} />}
    <FolderChangeNotice notice={folderNotice} review={reviewFolder} focusFallback={projectList} />
    <DraftSaveNotice draft={session.draft} persistent={session.persistent} download={download} project={project} />
    {!compile.task && offlineRecovery && <aside className="latex-review-mode" aria-label={t('离线编译', 'Offline compilation')}>
      <strong>{t('新版编译器尚未就绪', 'Compiler update incomplete')}</strong>
      <a className="button" href={offlineRecovery}>{t('打开离线版本', 'Open offline version')}</a>
    </aside>}
    {bibliographyRecovery && <BibliographyRecovery issue={bibliographyRecovery} rebuild={() => chooseBibliographySource(true)} />}
    {reviewRequest && <aside className="latex-review-mode" aria-label={t('离线审阅副本', 'Offline review copy')}>
      <span><strong>{t('审阅副本', 'Review copy')}</strong><small>{t('完成修改后，把还稿 ZIP 发给作者。', 'Send the return ZIP to the author when ready.')}</small></span>
      <Button icon={FileArchive} onClick={() => setModal({ type: 'review-package', mode: 'return' })}>
        {t('下载还稿 ZIP', 'Download return ZIP')}</Button>
    </aside>}
    <main ref={workbench} className="latex-workbench" data-cloud-review={reviewOpen ? 'open' : undefined}
      data-side-rails-hidden={sideRailsHidden || undefined} data-rail-motion={railMotion || undefined}
      aria-keyshortcuts={[...latexShortcutKeys('next-pane'), ...latexShortcutKeys('previous-pane')].join(' ')}
      style={{ '--latex-rail': paneLayout.project + 'px', '--latex-review-width': paneLayout.review + 'px' }}>
      <div className="latex-project-track" id={paneIds + '-project'} tabIndex={-1} hidden={sideRailsHidden} role="region" aria-label={t('项目', 'Project')}>
        <div className="latex-pane-strip" role="group" aria-label={t('项目', 'Project')}>
          <IconButton icon={FileText} label={t('文件', 'Files')} onClick={() => chooseProjectRailMode('files', true)} />
          <IconButton icon={ListTree} label={t('大纲', 'Outline')} onClick={() => chooseProjectRailMode('outline', true)} />
          <IconButton icon={Search} label={findProjectLabel} disabled={!project.main}
            tooltip={latexShortcutHint('find-project', t)}
            onClick={() => chooseProjectRailMode('search', true)} />
        </div>
      <aside className="latex-rail">
        <input ref={upload} type="file" multiple className="sr-only" tabIndex={-1} aria-label={t('选择项目素材', 'Choose project files')}
          onChange={acceptPickedFiles} onCancelCapture={() => { uploadChoice.current = null; }} />
        <input ref={replacementUpload} type="file" className="sr-only" tabIndex={-1} aria-label={t('选择替换附件', 'Choose replacement attachment')}
          onChange={acceptPrivateReplacement} onCancelCapture={() => { replacementChoice.current = null; }} />
        <ProjectRail key={session.id} project={project} active={active} select={point => selected(point, true)} persistent={session.persistent} draft={session.draft}
          mode={projectRailMode} onMode={mode => chooseProjectRailMode(mode)}
          search={<SearchProject project={project} projectFiles={files} draft={searchDraft} setDraft={setSearchDraft}
            startingField={projectSearchField} select={(hit, before, text) => selectCheckedSource(hit, before, false, text)}
            apply={replaceProjectMatches} dismiss={closeProjectSearch} />}
          onUpload={pickProjectFiles}
          canReplaceAttachment={canReplaceAttachment} onReplaceAttachment={pickPrivateReplacement}
          onDropFiles={(input, directory) => receiveFiles(Array.from(input), undefined, false, directory)}
          fileActivity={<ProjectFileActivity intake={fileIntake}
            onReturnFocus={() => uploadLauncher.current?.isConnected
              ? uploadLauncher.current.focus({ preventScroll: true })
              : upload.current?.closest('.latex-rail')?.querySelector('.latex-file-tree-toolbar button')?.focus({ preventScroll: true })} />}
          onNewFile={(parent, reveal) => setModal({ type: 'new-file', parent, reveal })}
          onNewFolder={(parent, reveal) => setModal({ type: 'new-folder', parent, reveal })}
          onRename={(entry, reveal) => setModal({ type: entry.kind === 'folder' ? 'rename-folder' : 'rename', path: entry.path, reveal })}
          onRemove={(entry, reveal) => setModal({ type: 'delete', path: entry.path, entry, reveal })}
          onTreeOperation={runTreeOperation} />
      </aside>
        <ResizeHandle label={t('调整项目栏宽度', 'Resize project rail')} {...resizePane('project')} />
      </div>
      <div ref={centerPanes} className="latex-panes" style={{ '--latex-source-width': workbenchWidth ? paneLayout.source + 'px' : '50%' }}>
      <section className={compactSourceToolbar ? 'latex-source latex-source-compact' : 'latex-source'} id={paneIds + '-source'} tabIndex={-1} aria-label={t('源码编辑器', 'Source editor')}
        style={{ '--latex-font-size': editorZoom.pixels + 'px', '--latex-source-line-height': view.lineHeight }}
        onDragOver={event => {
          if (!canInsertSourceImage || !event.dataTransfer.types.includes('Files')) return;
          event.preventDefault();
          event.dataTransfer.dropEffect = 'copy';
          setSourceImageDragCount(Array.from(event.dataTransfer.items).filter(item => item.kind === 'file').length || -1);
        }}
        onDragLeave={event => {
          if (!(event.relatedTarget instanceof Node) || !event.currentTarget.contains(event.relatedTarget)) setSourceImageDragCount(0);
        }}
        onDropCapture={dropIntoSource}>
        {canInsertSourceImage && sourceImageDragCount !== 0 && <SourceImageDropHint count={sourceImageDragCount} />}
        {!compactSourceToolbar && <div className="latex-pane-title">
          <div className="latex-source-heading">
            <FileCode2 size={17} /><strong>{t('源代码', 'Source')}</strong>
          </div>
          <div className="latex-inline-actions">
            {sourceZoomControl}
            <Button icon={ListPlus} className="latex-section-button" aria-label={t('插入章节', 'Insert section')}
              tooltip={t('插入章节', 'Insert section')} disabled={!project.main}
              onClick={insertSectionAtSource}><span>{t('插入章节', 'Insert section')}</span></Button>
            <IconButton icon={Settings2} label={t('编辑器设置', 'Editor settings')} onClick={() => setModal({ type: 'editor-settings' })} />
            <IconButton icon={Search} label={t('查找或替换', 'Find or replace')} tooltip={latexShortcutHint('source-find', t)}
              disabled={!activeText} onClick={() => editor.current?.search()} />
            {!narrow && <IconButton icon={FileSearch} label={t('跨文件查找或替换', 'Find or replace in project')}
              tooltip={latexShortcutHint(['find-project', 'replace-project'], t)}
              aria-keyshortcuts={[...latexShortcutKeys('find-project'), ...latexShortcutKeys('replace-project')].join(' ')} disabled={!project.main}
              onClick={(event) => openProjectSearch(undefined, event.currentTarget)} />}
            {activeText && <details className="latex-menu latex-source-edit-menu" name="latex-workbench-menu">
              <summary className="button" aria-label={t('编辑', 'Edit')} {...actionTooltip(t('编辑', 'Edit'))}>
                <MoreHorizontal className="latex-source-edit-icon" size={17} aria-hidden="true" />
                <span>{t('编辑', 'Edit')}</span><ChevronDown size={13} aria-hidden="true" />
              </summary>
              <div className="latex-menu-pop">
                <button type="button" aria-keyshortcuts={latexShortcutKeys('go-to-line')[0]} onClick={(event) => {
                  if (editor.current?.goToLine()) closeMenu(event);
                }}>
                  {t(...latexShortcutLabel('go-to-line'))}
                  <small aria-hidden="true"><kbd dir="ltr">{formatLatexShortcut(latexShortcutKeys('go-to-line')[0])}</kbd></small>
                </button>
              </div>
            </details>}
            <IconButton ref={reviewLauncher} icon={MessageSquare} label={t(...latexShortcutLabel('review'))}
              tooltip={latexShortcutHint('review', t)}
              aria-keyshortcuts={latexShortcutKeys('review').join(' ')}
              aria-expanded={cloudReviewAvailable ? Boolean(reviewDock) : undefined}
              disabled={!accountRoom && !activeText && comments.size === 0} onClick={openReview} />
            {reviewCount > 0 && <Button className="latex-review-count"
              aria-label={reviewDescription}
              onClick={() => activity.unread.length ? openReview('thread', activity.unread.at(-1).threadId) : openReview('pending')}>
              {formatNumber(reviewCount)}</Button>}
            <IconButton icon={ScanEye} className="latex-source-peek" label={peekPdfLabel}
              tooltip={latexShortcutHint('source-pdf-peek', t)}
              aria-keyshortcuts={latexShortcutKeys('source-pdf-peek').join(' ')} disabled={!activeText || !texFile(active)}
              onClick={() => openPdfPeek()} />
            <IconButton icon={ArrowRight} label={t('定位到 PDF', 'Jump to PDF')} disabled={!fresh || !activeText} onClick={jumpToPdf} />
          </div>
        </div>}
        {sourceCompileActive && <div className="latex-compile-progress latex-source-compile-progress" data-source-compile-progress="">
          <Loader {...compileProgress}>{compileStage}</Loader>
          <TransferDetails progress={stageTask} />
          {compile.manualQueued && <span data-compile-queued="" role="status">{compileCopy.pending}</span>}
          <Button ref={sourceStopRef} icon={Square} className="latex-source-compile-stop"
            tooltip={t('停止', 'Stop')} onClick={compile.stopRequested}
            onFocus={() => { sourceStopFocused.current = true; }}
            onBlur={(event) => { if (event.currentTarget.isConnected) sourceStopFocused.current = false; }}
            onKeyDown={(event) => {
              if (isCompositionKey(event)) return;
              if (event.key === 'Enter' && event.repeat) event.preventDefault();
            }}>
            {t('停止', 'Stop')}
          </Button>
        </div>}
        <div className="latex-editbar">
          <div className="latex-file-tab" title={active}><FileCode2 size={14} /><ProjectFileName path={active || '—'} /></div>
          <div className="latex-inline-actions">
            {compactSourceToolbar && sourceZoomControl}
            <IconButton icon={Bold} label={t('加粗所选内容', 'Bold selection')} tooltip={latexShortcutHint('source-bold', t)}
              disabled={!activeText || !texFile(active)} onClick={() => editor.current?.format('textbf')} />
            <IconButton icon={Italic} label={t('强调所选内容', 'Emphasize selection')} tooltip={latexShortcutHint('source-emphasis', t)}
              disabled={!activeText || !texFile(active)} onClick={() => editor.current?.format('emph')} />
            {!compactSourceToolbar && <Button ref={manuscriptLauncher} icon={ListChecks} className="latex-manuscript-trigger"
              tooltip={manuscriptCheckLabel} aria-label={manuscriptCheckLabel} disabled={!project.main} onClick={() => setModal({ type: 'manuscript' })}>
              <span>{manuscriptCheckLabel}</span></Button>}
            <Button icon={BookOpen} className="latex-manuscript-trigger" aria-label={t('插入引用', 'Insert reference')}
              tooltip={{ scope: treeLabels.referenceTip }} disabled={!activeText || !texFile(active)} onClick={openReferences}>
              <span>{t('插入引用', 'Insert reference')}</span></Button>
            <details className="latex-menu latex-file-actions" name="latex-workbench-menu">
              <summary ref={fileActions} className="icon-button" aria-label={t('文件操作', 'File actions')}
                {...actionTooltip(t('文件操作', 'File actions'))}
                onClick={event => { if (canSetFileVisibility && !event.currentTarget.closest('details').open) checkFileVisibility(); }}><MoreHorizontal size={16} /></summary>
              <div className="latex-menu-pop">
                {historyOwner && <button type="button" aria-haspopup="dialog" onClick={openCloudVersionHistory}>
                  <Clock3 size={16} aria-hidden="true" />{t('版本历史', 'Version history')}</button>}
                {narrow && <button type="button" disabled={!project.main}
                  aria-keyshortcuts={[...latexShortcutKeys('find-project'), ...latexShortcutKeys('replace-project')].join(' ')}
                  onClick={(event) => {
                    closeMenu(event);
                    openProjectSearch(undefined, fileActions.current);
                  }}><FileSearch size={16} aria-hidden="true" />{t('跨文件查找或替换', 'Find or replace in project')}</button>}
                {activeTrial && <button type="button" disabled={Boolean(compile.task)} onClick={(event) => {
                  closeMenu(event);
                  openFileTrial('file-actions');
                }}><Play size={16} aria-hidden="true" />{t('试编译此文件', 'Trial compile this file')}</button>}
                <button type="button" disabled={!activeText || !/\.tex$/i.test(active)}
                  aria-keyshortcuts={latexShortcutKeys('source-formula').join(' ')} onClick={(event) => {
                  closeMenu(event);
                  editor.current?.focus();
                  openSourceFormula();
                }}>
                  <SquareFunction size={16} aria-hidden="true" />{t('编辑或插入公式', 'Edit or insert formula')}</button>
                <button type="button" disabled={!activeText || !texFile(active)} onClick={(event) => {
                  closeMenu(event);
                  openFormattedSource();
                }}><ClipboardPaste size={16} aria-hidden="true" />{t('粘贴带格式正文', 'Paste formatted text')}</button>
                <button type="button" disabled={!project.main} onClick={(event) => {
                  closeMenu(event);
                  openWordManuscript();
                }}><FileText size={16} aria-hidden="true" />{t('导入 Word 稿件', 'Import Word manuscript')}</button>
                <button type="button" disabled={!activeText || !texFile(active)} onClick={(event) => {
                  closeMenu(event);
                  openSourceTable();
                }}><Table2 size={16} aria-hidden="true" />{t('编辑光标处的表格', 'Edit table at cursor')}</button>
                <button type="button" disabled={!activeText || !/\.tex$/i.test(active)} onClick={(event) => {
                  const restore = editor.current?.rememberSelection();
                  closeMenu(event);
                  openIndexEntry(snapshot(doc), editor.current?.selectionRange(), restore);
                }}>
                  <BookMarked size={16} aria-hidden="true" />{t('为所选文字添加索引', 'Index selected text')}</button>
                <button type="button" disabled={!active} onClick={(event) => { closeMenu(event); setModal({ type: 'rename', path: active }); }}>{t('重命名', 'Rename')}</button>
                {fileVisibilityOwner && canSetFileVisibility &&
                  <button type="button" aria-haspopup="dialog" onClick={event => {
                    closeMenu(event);
                    setModal({ type: 'mcp-file-visibility', projectId: accountRoom.project.id, path: active });
                  }}>{t('AI 文件访问', 'AI file access')}</button>}
                <button type="button" disabled={!active || !texFile(active) || active === project.main} onClick={(event) => { closeMenu(event); settings.set('main', active); }}>{t('设为主文件', 'Set as main document')}</button>
                <button type="button" disabled={!active} onClick={(event) => { closeMenu(event); download('file'); }}>{t('下载文件', 'Download file')}</button>
                <button type="button" disabled={!active || project.main === active} onClick={(event) => { closeMenu(event); setModal({ type: 'delete', path: active }); }}>{t('删除文件', 'Delete file')}</button>
              </div>
            </details>
          </div>
        </div>
        {!compactSourceToolbar && !insertionBesidePreview && <div className="latex-source-insert latex-inline-actions">{insertionActions}</div>}
        {currentRecovery?.opened && <div className="latex-source-return">
          <Button icon={ArrowLeft} onClick={returnToPdfPoint}>
            {fresh ? t('返回 PDF 第 {page} 页', 'Back to PDF page {page}', { page: currentRecovery.marker.page })
              : t('查看上次 PDF 第 {page} 页', 'View previous PDF page {page}', { page: currentRecovery.marker.page })}
          </Button>
        </div>}
        {referenceVisit && <div className="latex-source-return latex-reference-return">
          <Button icon={ArrowLeft} onClick={returnToReference}>{referenceVisit.type === 'references'
            ? t('返回引用选择', 'Back to reference picker') : t('返回引文输入', 'Back to citation')}</Button>
          <IconButton icon={X} label={t('关闭引文返回入口', 'Dismiss citation return')} onClick={() => {
            setReferenceVisit(null);
            editor.current?.focus();
          }} />
        </div>}
        {packageVisit && <div className="latex-source-return latex-reference-return">
          <Button icon={ArrowLeft} onClick={returnToPackageRepair}>{t('返回宏包试编', 'Back to package trial')}</Button>
          <IconButton icon={X} label={t('关闭宏包试编', 'Dismiss package trial')} onClick={() => {
            setPackageVisit(null);
            editor.current?.focus();
          }} />
        </div>}
        {activeText ? <SourceEditor ref={editor} path={active} projectId={session.id} text={file} awareness={accountRoom?.connection.cursors ?? awareness} undo={manager} diagnostics={issuesForSource}
          diagnosticProject={diagnosticProject} onDiagnosticAction={openSourceDiagnostic}
          fontSize={editorZoom.pixels} lineHeight={view.lineHeight} darkMode={theme.dark}
          autoCompleteSource={view.autoCompleteSource} autoCloseSourceBrackets={view.autoCloseSourceBrackets}
          liveSyntaxEnabled={view.liveSyntax && !openingProject} onLiveSyntax={setLiveSyntaxReport}
          liveSyntaxLabel={issue => liveSyntaxIssueLabel(issue, t)}
          wheelZoomEnabled={view.sourceWheelZoom} onZoomStep={stepEditorZoom}
          references={references} referenceBuild={result} bibliography={bibliography} wrap={view.wrap} memory={fileViews.current} onSelection={sourceSelection}
          reviewComments={sourceMarks} onOpenReviewComment={openSourceReviewComment}
          onPeek={openPdfPeek} onCitationLink={reviewCitationLink} onDefinition={visitSourceDefinition} onDefinitionPreview={previewSourceDefinition} definitionScope={project.files}
          definitionLabels={{ open: definitionText('Jump to definition'), pdf: t('在 PDF 中显示', 'Show on PDF'),
            preview: definitionText('Definition preview') }} spelling={sourceSpelling.result} onSpelling={openSourceSpelling}
          onFormula={openSourceFormula} onFormattedPaste={pasteFormattedSource} onHistory={(method) => changeHistory(method, true)}
          onCompositionState={setSourceComposing}
          onImagePaste={canInsertSourceImage ? (image, target) => { void insertSourceImages([image], target, true); return true; } : undefined} />
          : active ? <BinaryFile key={active} path={active} data={project.files[active]} onDownload={() => download('file')}
            onConvert={project.main && !openingProject ? (png) => {
              const { name, directory } = adjacentPng(active, project);
              receiveFiles([new File([png], name, { type: 'image/png' })], null, false, directory);
            } : undefined}
            loadPreview={privateAttachments ? loadAttachmentPreview : undefined}
            previewProof={attachmentCapability}
            previewRequestKey={openedFile.preview && openedFile.value === file ? openedFile : null}
            onAppendix={project.main && project.engine === 'pdflatex' && !compile.task ? (asset, pages) => {
              try {
                const before = snapshot(doc);
                applyInsertion({ ...pdfAppendixPlan(before, asset, pages), project: before });
              } catch (error) { report(<FailureMessage failure={error} />, true); }
            } : undefined} />
            : <div className="latex-binary"><Loader>{t('等待项目文件…', 'Waiting for project files…')}</Loader></div>}
        {spellingEnabled && spellingChoice?.draft.path === active &&
          <SourceSpellingReview choice={spellingChoice} result={sourceSpelling.result}
            change={(index) => openSourceSpelling({ draft: spellingChoice.draft, hit: sourceSpelling.result.hits[index] })}
            apply={applySourceSpelling} keep={rememberSourceSpelling}
            canRemember={spellingPreferences.profile.words.length < vocabularyLimit}
            edit={() => {
              if (!currentSourceSpelling(spellingChoice)) return;
              setSpellingChoice(null);
              selected({ ...spellingChoice.hit, selectionLength: spellingChoice.hit.word.length });
            }}
            review={() => {
              setSpellingChoice(null);
              setManuscriptView('spelling');
              setModal({ type: 'manuscript', spellingFromSource: true });
            }} dismiss={closeSourceSpelling} />}
        {view.liveSyntax && !openingProject && activeText && texFile(active) &&
          <LiveSyntaxStatus key={session.id + '/' + active}
            report={activeSyntax}
            onSelect={issue => {
              if (!activeSyntax?.isCurrent()) return false;
              selected({ path: active, line: issue.line, column: issue.column, selectionLength: issue.to - issue.from });
              return true;
            }} />}
        {projectCompilationBehindSource && !showIssues && <div className="latex-compilation-source-notice" role="status">
          <Button onClick={() => { revealPane('pdf'); focusProjectCompilationResult(); }}>
            {t('已报告保存的第 {revision} 版在浏览器中编译成功。',
              'Successful browser compilation reported for saved version {revision}.', { revision: formatNumber(projectCompilation.receipt.revision) })}
          </Button>
        </div>}
        {showIssues && <IssuePanel liveSyntax={activeSyntax} switchEngine={switchCompileEngine} issues={compile.issues} log={compile.log} logTruncated={compile.logTruncated}
          logTruncatedAtEnd={compile.logTruncatedAtEnd} bibliographyLog={compile.bibliographyLog}
          compiledProject={diagnosticProject} diagnosticRequest={diagnosticRequest} englishDiagnostics
          diagnosticSourceCurrent={diagnosticProject ? sameTypesetting(diagnosticProject, project) : undefined}
          openProjectCompilation={projectCompilationBehindSource ? () => { revealPane('pdf'); focusProjectCompilationResult(); } : undefined}
          commentOnDiagnostic={commentableCompilation ? commentOnDiagnostic : undefined}
          project={compile.current && (!compile.task || compile.task.diagnostics || modal?.type === 'compile-package') ? project : null}
          shareCompilation={cloudReviewAvailable && !openingProject && !compile.task && compile.failed && compile.publishedBuild &&
            <SavedCompileSharing room={accountRoom} doc={doc} project={project}
              compiledProject={diagnosticProject} issues={compile.issues} />}
          withdrawCompilation={cloudReviewAvailable && !openingProject && !compile.task && accountRoom.project.role === 'owner' &&
            compile.publishedBuild?.result && sameTypesetting(compile.publishedBuild.project, project) &&
            <SavedCompileWithdrawal room={accountRoom} doc={doc} compiledProject={compile.publishedBuild.project} />}
          collectErrors={openingProject ? null : compile.diagnosticsAction}
          onReport={canReportCompile && !openingProject ? openProblemReport : undefined}
          select={(location) => {
            if (compile.collectedProject && !sameTypesetting(compile.collectedProject, readDiagnosticSource())) {
              report(t('文件已更新。请从新结果中打开位置。', 'The file changed. Open a location from the updated results.'), true);
              return;
            }
            selected(location);
          }} dismiss={() => { setShowIssues(false); setDiagnosticRequest(null); }}
          headingRef={diagnosticsHeading} repair={(topic) => setModal({ type: 'diagnostic-repair', topic, compiled: project })}
          repairPackage={compile.task?.diagnostics ? undefined : reviewPackageRepair} recover={compile.failed && session.persistent ? () => setModal({ type: 'versions', latestBuild: true }) : undefined} />}
        {(sourceImageBusy && !sourceImageBusy.signal.aborted || currentImageReceipt) && <SourceImageNotice
          paths={currentImageReceipt?.paths} inserted={currentImageReceipt?.inserted} busy={Boolean(sourceImageBusy && !sourceImageBusy.signal.aborted)}
          graphicx={Boolean(currentImageReceipt?.inserted && sourceImageGraphicx({ ...project, main: currentImageReceipt.main }).patch)}
          onGraphicx={addSourceImageGraphicx}
          onUndo={currentImageReceipt?.item && manager?.undoStack.at(-1) === currentImageReceipt.item ? undoImageReceipt : undefined}
          onRename={currentImageReceipt?.argument && resolveSourceRange(doc, files, currentImageReceipt.argument)
            ? () => setModal({ type: 'rename-source-image', receipt: currentImageReceipt }) : undefined}
          onDismiss={() => { setSourceImageReceipt(null); editor.current?.focus(); }} />}
        {editorTour && !tourBlocked && !tourSessionChanged && <LatexEditorTour rootRef={workbench}
          interactiveStart={editorTour.manual} dismiss={() => closeEditorTour(false)} complete={() => closeEditorTour(true)} />}
        <SourceStatusBar project={project} identity={doc} composing={sourceComposing}
          countEnabled={!openingProject && (narrow ? tab === 'source' : layout !== 'pdf')}
          position={selection?.path === active && activeText ? selection : null}
          onPosition={() => editor.current?.goToLine()}
          onCounts={launcher => {
            setManuscriptView('checks');
            openStatusDialog('manuscript', launcher);
          }}
          sync={syncStatus}
          duration={compileDuration} onCompiler={launcher => openStatusDialog('settings', launcher)}
          auto={view.autoCompile} onAuto={autoCompile => setView({ autoCompile })}
          diagnostics={<button type="button" className="latex-link-button latex-diagnostics-count" data-status-item="diagnostics"
            data-has-errors={errors > 0 || undefined} aria-expanded={showIssues}
            data-error-count={issuesForSource.length || currentBuild ? formatNumber(errors) : undefined}
            data-warning-count={issuesForSource.length || currentBuild ? formatNumber(warnings) : undefined}
            {...actionTooltip(issuesForSource.length || currentBuild ? diagnosticTotals : t('日志', 'Logs'))}
            aria-label={issuesForSource.length ? diagnosticTotals : t('日志', 'Logs')}
            aria-description={!issuesForSource.length && currentBuild ? diagnosticTotals : undefined}
            onClick={() => {
              if (!issuesForSource.length) {
                setShowIssues(value => !value);
                setDiagnosticRequest(null);
                return;
              }
              revealDiagnostics();
              setDiagnosticRequest({ kind: 'first', issues: issuesForSource, compiledProject: diagnosticProject });
            }}>
            <span className="latex-status-full-label">{issuesForSource.length || currentBuild ? diagnosticTotals : t('日志', 'Logs')}</span>
            <CircleAlert className="latex-status-compact-label" size={17} aria-hidden="true" />
          </button>}>
          {stoppedInSource && stoppedMessage && <span className="latex-source-compile-stopped" data-compile-stopped="" role="status">
            {stoppedMessage}
          </span>}
          {spellingEnabled && <SourceSpellingStatus state={sourceSpelling} show={() => openSourceSpelling(editor.current?.spellingAtCaret())} />}
        </SourceStatusBar>
      </section>
      <div className="latex-split">
        <ResizeHandle label={t('调整源码与 PDF 宽度', 'Resize source and PDF')} {...resizePane('source')} />
        <div className="latex-split-sync">
          <IconButton icon={ArrowRight} label={t('在 PDF 中显示', 'Show in PDF')}
            disabled={!fresh || !activeText} onClick={jumpToPdf} />
          <IconButton icon={ArrowLeft} label={t('点选 PDF，在源码中显示', 'Select in PDF to show in source')}
            aria-pressed={previewMode === 'source'} disabled={!fresh || !result?.map?.pages.size}
            onClick={() => previewMode === 'source' ? selectPreviewMode('source', true) : showPreviewMode('source')} />
        </div>
      </div>
      <section ref={previewPane} className="latex-preview" id={paneIds + '-pdf'} tabIndex={-1} hidden={!previewShown} aria-label={t('PDF 预览', 'PDF preview')}
        onPointerDownCapture={cancelFollow} onWheelCapture={cancelFollow} onKeyDownCapture={cancelFollow}>
        <div className="latex-pane-title" hidden={desktopPreview} data-editor-tour-anchor={desktopPreview ? undefined : 'preview'}>
          <div><FileText size={17} /><strong>{t('PDF 预览', 'PDF preview')}</strong></div>
          <div className="latex-inline-actions">
            {!compactSourceToolbar && insertionBesidePreview && insertionActions}
            <IconButton icon={Settings2} label={t('编译设置', 'Compiler settings')} aria-haspopup="dialog"
              onClick={({ currentTarget }) => openStatusDialog('settings', currentTarget)} />
          </div>
        </div>
        {compilationRoom && <ProjectCompilationSuccess {...projectCompilation} compile={previewProjectCompilation}
          groupRef={projectCompilationResult}
          stage={stageTask ? stage : undefined} progress={stageTask ? compileProgress : undefined} />}
        <Preview desktopToolbar={desktopPreview} phone={phone} paneVisible={previewShown} result={result ?? compile.partial} readingProject={session.persistent ? id : null} busy={Boolean(compile.task && !compile.task.diagnostics)} stage={stage} fresh={fresh} mapping={previewMode} evidenceBoundary={evidenceBoundary}
          checkPrintedText={checkPrintedText} refreshText={Boolean(refreshText && refreshText === result && !fresh && !inline)}
          dismissRefresh={() => setRefreshText(null)}
          animatingRails={railMotion}
          previousPdf={previousPdf} restoredMatches={retained.matches} onViewDiagnostics={compile.issues.length ? showFailedDiagnostics : undefined}
          onCompile={project.main && !openingProject ? startCompile : undefined}
          onCompilerSettings={launcher => openStatusDialog('settings', launcher)}
          pageEvidence={!openingProject && !accountCatalogOpen ? evidenceForPage : undefined}
          publicationAction={currentManuscriptNotes.length > 0 && <Button ref={publicationButton} icon={BookOpen}
            className="latex-manuscript-evidence" aria-label={manuscriptEvidenceLabel} title={manuscriptEvidenceLabel}
            disabled={!fresh || Boolean(compile.task)} onClick={() => exportManuscript(result, focusPublication)}>
            <span>{t('证据', 'Evidence')} · {currentManuscriptNotes.length}</span>
          </Button>}
          highlight={previewHighlight} followLocator={followLocator} previewPosition={previewPosition} definitionDestination={definitionDestination}
          sectionTarget={sectionTarget} onSectionPrint={setSectionPrint} indexTarget={indexTarget} onIndexPrint={setIndexPrint}
          focusRequest={previewFocus} navigation={pdfNavigation} setNavigation={setPdfNavigation}
          publicationFind={modal?.type === 'manuscript-evidence' && publicationFind}
          onPublicationFind={closeManuscriptFind}
          pdfPeek={pdfPeek} onDismissPeek={dismissPdfPeek} onExpandPeek={expandPdfPeek} onSelectPeek={selectPdfPeek}
          onMode={(mode) => selectPreviewMode(mode, true)} onPick={pickPdf} onDrop={receivePreviewFiles}
          sourceRecovery={currentRecovery?.opened ? null : currentRecovery} onOpenSource={openRelatedSource} onDismissSource={() => setSourceRecovery(null)}
          inline={inline} onInlineApply={applyInline} onInlineDismiss={() => setInline(null)} onInlineFormula={openFormulaTools} onInlineSection={openPreviewSection}
          onInlineTable={() => openWholeTable(inline?.table, inline?.compiled, inline?.restoreFocus)}
          onInlinePaste={pasteInlineContent}
          onInlineLayout={() => openColumnLayout(inline?.layout, inline?.compiled, inline?.restoreFocus)} history={history}
          inspection={layoutInspection} fitPlan={fitPlan} onLayoutAction={reviewLayoutAction}
          onLayoutPage={(page) => focusLayoutPage(layoutInspection.issue, page)}
          onLayoutChecks={(restoreFocus, focusStage, focusReview) => setModal({
            type: 'layout-checks', compiled: result, restoreFocus, focusStage, focusReview,
          })}
          onFormat={formatPdf} onSelectionAction={modal ? undefined : editPrintedSelection} onIndex={indexPdf} onEvidence={askPrintedEvidence} onPaste={pasteOnPreview}
          downloadLabel={pdfDownloadLabel} onDownload={(shown) => download('pdf', shown)} />
        <footer className="latex-preview-footer">
          <span className={errors || runtimeDownload ? 'error-text' : ''} role="status">
            {compile.task ? null : stoppedMessage ? <span data-compile-stopped="">{stoppedMessage}</span>
              : errors || runtimeDownload ? <><CircleAlert size={14} />{failureLabel}</>
              : fresh ? <><Check size={14} />{result.sample ? t('示例预览', 'Sample preview') :
                t('编译完成', 'Compiled') + (compileDuration ? ' · ' + compileDuration : '')}</>
                : result?.restored ? null : result ? t('源码有更新', 'Source changed') : t('等待编译', 'Ready to compile')}
          </span>
          {pendingPdf && <span className="latex-preview-stamp" title={pdfDownloadLabel}>
            <span className="latex-preview-pending">
              <Clock3 size={14} aria-hidden="true" /><b aria-hidden="true">PDF</b>
              <LastPdfStamp completedAt={compiledPdf.completedAt} />
            </span>
          </span>}
          {!previousPdf && !compile.task && compile.current && compile.issues.length > 0 && <button type="button" className="latex-link-button"
            onClick={() => { revealDiagnostics(); focusDiagnostics(); }}>{t('查看诊断', 'View diagnostics')}</button>}
          <button type="button" className="latex-follow-toggle" aria-label={t('PDF 跟随源码光标', 'PDF follows source cursor')}
            title={t('PDF 跟随源码光标', 'PDF follows source cursor')} aria-pressed={view.followSource}
            onClick={() => updateEditorPreferences({ followSource: !view.followSource })}>{t('跟随光标', 'Follow cursor')}</button>
          <span>{engineNames[project.engine]}</span>
        </footer>
      </section>
      </div>
      {cloudReviewAvailable && reviewMounted && <div className="latex-review-track" id={paneIds + '-review'} hidden={!reviewOpen}
        tabIndex={-1} data-collapsed={reviewRailCollapsed || undefined} role="region" aria-label={t('审阅', 'Review')}>
        <div className="latex-pane-strip" role="group" aria-label={t('审阅', 'Review')}>
          <Button icon={MessageSquare} aria-label={t('云端审阅', 'Cloud review')} title={t('云端审阅', 'Cloud review')}
            aria-description={currentStripInfo?.unresolved ? t('未解决批注：{count}', '{count} unresolved comments', { count: formatNumber(currentStripInfo.unresolved) }) : undefined}
            onClick={() => openReviewStrip('cloud')}>
            {currentStripInfo?.unresolved > 0 && <span className="latex-strip-badge" aria-hidden="true">{formatNumber(currentStripInfo.unresolved)}</span>}
          </Button>
          <Button icon={Users} aria-label={t('AI 任务', 'AI tasks')} title={t('AI 任务', 'AI tasks')}
            aria-description={hasNewAiReply ? t('新的 AI 回复', 'New AI reply') : undefined}
            disabled={Boolean(dockSelection?.fromCompilation)} onClick={() => openReviewStrip('tasks')}>
            {hasNewAiReply && <span className="latex-strip-dot" aria-hidden="true" />}
          </Button>
        </div>
        {reviewOpen && <ResizeHandle label={t('调整审阅栏宽度', 'Resize review panel')} {...resizePane('review')} />}
        <AccountReviewDialog active={reviewOpen && (narrow || !reviewCollapsed)} preload={resumeThreads}
          directEditList={<DirectEditList feed={edits} doc={doc} select={selected} />}
          heading={reviewHeading} room={accountRoom} doc={doc} reviewPath={active} reviewFiles={project.files}
          showPreview={reviewBesideSource && result?.pdf ? () => {
            showPdfTab();
            setPreviewFocus(count => count + 1);
          } : undefined}
          reviewSelection={dockSelection?.fromCompilation || active === dockSelection?.path ? dockSelection : null}
          newComment={reviewDock?.newComment} cloudCommentBlock={cloudCommentBlock}
          leaveDiagnosticComment={leaveDiagnosticComment} selection={selection} author={name}
          onSourceReviewComments={setSourceReviewComments}
          onRoomFeed={activity.acceptFeed} releaseRoomFeed={activity.releaseFeed}
          readingDiscussion={reviewOpen && (narrow ? tab === 'review' : !reviewRailCollapsed)}
          onReviewStripInfo={setReviewStripInfo} modeRequest={reviewDock?.modeRequest} onReselectStripMode={collapseReviewFromMode}
          worksheetSelection={reviewDock?.worksheetSelection} isWorksheetSelectionCurrent={reviewDock?.isWorksheetSelectionCurrent}
          onWorksheetSelectionClose={closeWorksheetSelection}
          localEvidence={publicationNotes} focusMcp={reviewDock?.focusMcp} focusPending={reviewDock?.focusPending} reviewQueue={reviewQueue}
          openEvidencePreview={() => { setReviewDock(null); showPreviewMode(null); }}
          showCloudEvidenceInPdf={canLocateCloudEvidence ? showCloudEvidenceInPdf : undefined}
          select={selected} dismiss={closeReview} showProposalPdf={fresh && result?.map?.pages?.size ? showProposalPdf : undefined}
          trialCompiler={openingProject ? undefined : { View: CloudProposalTrial, SharedPreview: SharedCompilationPreview,
            compile: compile.trialCompile, currentBuild: compile.result,
            externalPackages, showAcceptedPreview,
            busy: Boolean(stageTask), stage, progress: compileProgress }}
          compileProposal={compileProposal} compileBusy={Boolean(compile.task) || openingProject} proposalBuild={proposalBuild} />
      </div>}
    </main>
    {activeEdit && <DirectEditPopup key={activeEdit.id} rect={editPopup.rect} change={activeEdit} doc={doc} feed={edits}
      nearby={editPopup.nearby} choose={id => setEditPopup({ ...editPopup, id })} close={closeEdit} />}
    {currentReplacement && <div className="latex-search-receipt">
      <span role="status">{webLocale(locale).id === 'en' && currentReplacement.count === 1 ? 'Replaced 1 match'
        : projectSearchPhrase(locale, 'Replaced {count} matches', { count: formatNumber(currentReplacement.count) })}</span>
      {currentReplacement.item && <Button onClick={undoProjectReplacement}>{projectSearchPhrase(locale, 'Undo replacement')}</Button>}
    </div>}
    <TrialSourceFontSize.Provider value={editorZoom.pixels}>
    {modal?.type === 'definition-choices' && <Dialog title={definitionText('Choose a definition')} dismiss={closeModal}>
      <div className="latex-definition-choices">
        {modal.targets.map((target) => <Button key={target.path + ':' + target.line + ':' + target.column}
          onClick={() => { if (openSourceDefinition(modal.request, modal.before, target)) closeModal(); }}>
          {definitionChoiceLabel(target, modal.targets)}
        </Button>)}
      </div>
    </Dialog>}
    {(modal?.type === 'help' || modal?.returnToHelp || editorTour?.manual) && <LatexToolFinder
      commands={toolCommands()} files={openingProject ? undefined : project.files} active={activeText ? active : project.main}
      recent={modal?.recent ?? editorTour?.recent} dismiss={closeHelp} run={runPaletteItem} shown={modal?.type === 'help' && !problemReport}
      help={latexHelpOptions({ t, locale, open: openHelpSection, openEditorGuide, report: openProblemReport, onLanguage: chooseHelpLanguage })} />}
    {modal?.type === 'tool-finder' && <LatexToolFinder commands={toolCommands()} files={openingProject ? undefined : project.files}
      active={activeText ? active : project.main} recent={modal.recent} dismiss={closeToolFinder} run={runPaletteItem} />}
    {modal?.type === 'manuscript-evidence' && <EvidenceRevisionEntry revision={false} draft={modal.draft} signal={modal.signal}
      current={() => manuscriptIsCurrent(modal.build)} dismiss={dismissManuscript}
      reviewZip={exportEvidenceZip} locateNote={resumeManuscriptReview} findNote={findManuscriptWording}
      prepare={async (file, signal) => {
        const { prepareLatexPublication } = await loadLatexEvidence(signal);
        return prepareLatexPublication({ build: modal.build, file, doc, files, notes: modal.notes }, signal);
      }} />}
    {modal?.type === 'source-format' && <FormatTextDialog target={modal.target} project={modal.compiled} dismiss={closeModal} apply={applyVisualFormat}
      formula={modal.formula && (() => setModal({ type: 'source-formula', target: modal.formula, compiled: modal.compiled, fromPreview: true }))} />}
    {modal?.type === 'index-entry' && <IndexEntryDialog request={modal.request} stale={!sameTypesetting(modal.request.project, project)}
      apply={applyIndexEntry} dismiss={() => {
      closeModal();
      if (modal.restoreFocus) requestAnimationFrame(modal.restoreFocus);
    }} />}
    {modal?.type === 'asset' && <AssetDialog file={modal.file} clipboard={modal.clipboard} grid={modal.grid} existing={modal.existing}
      location={modal.location} project={project} dismiss={() => { closeModal(); modal.restore?.(); }} submit={(change) => applyInsertion(change, true)}
      opened={modal.compiled} review={modal.review} compile={compile.trialCompile} busy={Boolean(compile.task)}
      amend={(snippet) => applyCheckedSourceEdit({ target: modal.existing, compiled: modal.compiled }, snippet)} report={report} />}
    {modal?.type === 'native-table' && <NativeTableDialog table={modal.existing} initialIntake={modal.intake} original={modal.compiled} project={project} bindings={modal.bindings}
      reviewLines={fileCommentAnchors(doc, new Set([modal.existing.path])).map(({ line }) => line)}
      compile={compile.trialCompile} busy={Boolean(compile.task)} apply={applyNativeTable}
      dismiss={() => { closeModal(); if (modal.restoreFocus) requestAnimationFrame(modal.restoreFocus); }} />}
    {modal?.type === 'figure' && <FigureDialog project={modal.compiled} prepare={prepareFigures} file={modal.file} location={modal.location} existing={modal.existing}
      previewPreferences={view.figurePreview} rememberPreview={(figurePreview) => setView({ figurePreview })}
      submit={(change) => applyInsertion(change, true)} dismiss={() => { closeModal(); modal.restoreFocus?.(); }} />}
    {modal?.type === 'references' && <ReferenceDialog initialFile={modal.file} project={project} bibliography={bibliography} target={modal.target} build={compile.result}
      compile={confirmReferenceTargets} compiling={Boolean(compile.task)} dismiss={dismissReferencePicker} resume={modal.resume}
      checkFormat={checkReferenceFormat} applyFormat={applyReferenceFormat} FormatReview={ReferenceFormatReview}
      staleTarget={!sameTypesetting(modal.compiled, project)}
      visit={visitReferenceSource} select={(entry) => { closeModal(); selected(entry); }} insert={insertReference} importLibrary={importReferenceLibrary} />}
    {modal?.type === 'citation-link' && <CitationLinkDialog citation={modal}
      stale={files.get(modal.target.path) !== modal.text || !sameTypesetting(modal.compiled, project)}
      dismiss={closeModal} apply={applyCitationLink} visit={visitReferenceSource} />}
    {modal?.type === 'submission' && <SubmissionDialog project={project} engine={engineNames[project.engine]} build={compile.result}
      materializeProject={materializeAttachments}
      task={compile.task} stage={stage} compileProgress={compileProgress} failed={compile.current && compile.failed} recovery={bibliographyRecovery}
      compile={startCompile} rebuild={() => chooseBibliographySource(true, true)}
      review={() => { closeModal(); revealDiagnostics(); }} complete={downloadSubmission} dismiss={closeModal} />}
    {modal?.type === 'diagnostic-question' && <CompileDiagnosticQuestion question={modal.question}
      current={modal.compiled === diagnosticProject && compile.current && issuesForSource.includes(modal.issue)}
      isCurrent={() => currentSourceDiagnostic(modal.issue, modal.compiled)}
      dismiss={() => { closeModal(); window.requestAnimationFrame(() => editor.current?.focus()); }} />}
    {modal?.type === 'diagnostic-repair' && <DiagnosticRepairDialog topic={modal.topic} project={modal.compiled}
      select={(location) => {
        try { selectCheckedSource(location, modal.compiled); return null; }
        catch (failure) { return failure.message; }
      }} repair={repairDiagnostic}
      importDatabase={importNeededBibliography} dismiss={closeModal} />}
    {packageReview && <CompilePackageDialog key={packageReview.id} project={packageReview.before.project} first={packageReview.first}
      visible={modal?.type === 'compile-package'}
      stale={packageReview.externalPackages !== externalPackages || !sameTypesetting(packageReview.before.project, project)}
      compile={tryPackageRepair} busy={Boolean(compile.task)} stage={stage} compileProgress={compileProgress} apply={applyPackageRepair}
      dismiss={dismissPackageRepair} refresh={refreshPackageRepair} openSource={visitPackageSource} />}
    {modal?.type === 'manuscript' && <ManuscriptDialog project={project} activeFile={active}
      preferences={spellingPreferences} live={view.spelling} setLive={(spelling) => updateEditorPreferences({ spelling })}
      checkImmediately={modal.spellingFromSource}
      view={manuscriptView} setView={setManuscriptView} repair={repairManuscript} visit={selectCheckedSource} apply={applySpelling}
      dismiss={(location) => {
        const target = location && files.has(location.path) ? location :
          modal.spellingFromSource && selection?.path === active ? selection : null;
        if (target) {
          closeModal();
          selected(target);
        } else {
          closeStatusDialog();
          if (!modal.statusLauncher) (compactSourceToolbar ? focusReviewLauncher : focusManuscriptLauncher)();
        }
      }} select={(issue) => { closeModal(); selected(issue); }} />}
    {modal?.type === 'formula-tools' && <ContentDialog kind="formula" project={modal.compiled} prepareMath={prepareMath}
      existing={modal.existing} initial={modal.initial} sourceTarget={modal.target} startWithPatterns={modal.startWithPatterns}
      insert={(change) => applyInsertion(change, true)} trialFormula={trialFormulaInsertion}
      dismiss={() => { closeModal(); modal.restoreFocus?.(); }} />}
    {modal?.type === 'source-formula' && <ContentDialog kind="formula" project={modal.compiled} prepareMath={prepareMath}
      existing={modal.target.existing} sourceTarget={modal.target} startWithPatterns={modal.startWithPatterns} patternQuery={modal.patternQuery}
      trialFormula={trialFormulaInsertion}
      dismiss={() => { closeModal(); modal.restoreFocus?.(); }}
      insert={(change) => applyInsertion({ ...change, undoPath: change.path }, Boolean(modal.fromPreview))} />}
    {modal?.type === 'content' && <ContentDialog kind={modal.kind} location={modal.location} project={modal.compiled ?? project} prepareMath={prepareMath}
      startWithPatterns={modal.startWithPatterns} patternQuery={modal.patternQuery} insert={(change) => applyInsertion(change, true)} trialFormula={trialFormulaInsertion}
      dismiss={() => { closeModal(); modal.restoreFocus?.(); }} />}
    {modal?.type === 'layout-fit' && <LayoutFitDialog plan={modal.plan} pending={modal.pending} stage={stage} compileProgress={compileProgress}
      current={fresh && result === modal.original} original={modal.original} build={modal.build} review={modal.review}
      dismiss={dismissLayoutFit} apply={applyLayoutFit} />}
    {modal?.type === 'layout-checks' && <LayoutChecksDialog issues={modal.compiled.layoutIssues}
      inspect={(issue) => selectLayoutIssue(issue, true)} open={selectLayoutIssue}
      dismiss={() => {
        closeModal();
        if (fresh && !compile.task && result === modal.compiled) modal.restoreFocus(); else modal.focusStage();
      }} />}
    {modal?.type === 'columns' && <ColumnsDialog project={project} location={modal.location} existing={modal.existing} initialRows={modal.rows}
      submit={(change) => applyInsertion(change, true)}
      amend={(snippet) => applyCheckedSourceEdit({ target: modal.existing, compiled: modal.compiled }, snippet)}
      dismiss={() => { closeModal(); modal.restoreFocus?.(); }} />}
    {modal?.type === 'structure' && <StructureDialog project={modal.compiled ?? project} location={modal.location} context={modal.context}
      stale={modal.compiled && !sameTypesetting(modal.compiled, project)}
      submit={applySection} select={selected}
      dismiss={() => { closeModal(); modal.restoreFocus?.(); }} />}
    {['new-file', 'new-folder', 'rename', 'rename-folder'].includes(modal?.type) && <FileForm key={modal.path ?? modal.type} modal={modal} dismiss={closeModal} apply={changeFile} />}
    {modal?.type === 'mcp-file-visibility' && accountRoom?.project.id === modal.projectId &&
      <AccountMcpFileVisibility key={modal.projectId} projectId={modal.projectId} checkpointOwner={fileVisibilityOwner} path={modal.path}
        dismiss={() => { closeModal(); focusFileActions(); }} />}
    {modal?.type === 'review' && <Review doc={doc} drafts={localReviewDrafts} selection={selection} commentAnchor={modal.commentAnchor}
      author={name} select={selected} dismiss={closeModal} />}
    {modal?.type === 'assistant-review' && <AssistantReview dismiss={closeModal}
      openProjects={accountProjectsEnabled && !openingProject && (!canShareProject || disconnectedProject)
        ? () => { closeModal(); onOpenRoomAccountProjects(); } : undefined}
      createCopy={!accountRoom && canShareProject && !openingProject && project.main ? () => setModal({ type: 'project-sharing' }) : undefined}
      manageApps={accountRoom && canShareProject && !openingProject ? () => setModal({ type: 'project-sharing', initialApps: true }) : undefined}
      reviewTasks={cloudReviewAvailable ? () => { closeModal(); openReview('tasks'); } : undefined} />}
    {canShareProject && modal?.type === 'project-sharing' &&
      <ProjectSharing key={accountRoom?.project.id ?? id} room={accountRoom} initialApps={modal.initialApps} doc={doc} title={projectTitle} draftSlot={shareDraft}
        copySlot={cloudShareCopy} localDraftId={session.persistent ? id : undefined}
        dismiss={closeModal} openCloudCopy={onOpenCloudCopy} openAccountProjects={onOpenRoomAccountProjects}
        importedReviewData={Boolean(publicationNotes.length || session.reviewEvidenceUnavailable || publicationDraft.pending())} />}
    {modal?.type === 'share' && <ShareDialog session={session} room={room} displayName={name} dismiss={closeStatusDialog} launcherLabel={collaborationLabel}
      connect={connect} disconnect={disconnect} join={joinRoom} report={report} canReview={Boolean(project.main)} reviewCopy={Boolean(reviewRequest)}
      openVersions={() => setModal({ type: 'versions', recovery: true })}
      overlap={roomOverlap} reviewOverlap={() => setModal({ type: 'versions', recovery: true, compare: roomOverlap.id })}
      keepCurrent={() => resolveRoomOverlap(roomOverlap.id)}
      openEvidence={currentManuscriptNotes.length ? () => exportManuscript(result, focusShare) : null} evidenceReady={fresh}
      openReview={(mode) => setModal(mode === 'incoming' ? { type: 'review-proposal' } : { type: 'review-package', mode })} />}
    {modal?.type === 'review-package' && <ReviewPackageDialog mode={modal.mode} session={session} request={reviewRequest}
      filename={filename} name={name} dismiss={closeModal} report={report} materializeProject={materializeAttachments} />}
    {modal?.type === 'word-manuscript' && <WordManuscriptDialog initial={modal.file} preferredPath={modal.preferredPath}
      opened={modal.compiled} project={project} compile={compile.trialCompile} baselineLog={fresh ? compile.log : undefined} busy={Boolean(compile.task)}
      apply={(plan, verified) => {
        applyInsertion({ ...plan, project: plan.current, verified }, modal.fromPreview);
        closeModal();
        if (modal.fromPreview) modal.restoreFocus?.();
      }}
      dismiss={() => { closeModal(); if (modal.restoreFocus) requestAnimationFrame(modal.restoreFocus); }} />}
    {modal?.type === 'formatted-paste' && <FormattedPasteDialog initial={modal.plan} initialClipboard={modal.clipboard}
      location={modal.location}
      opened={modal.compiled} project={project} compile={compile.trialCompile} busy={Boolean(compile.task)}
      apply={(plan, verified) => {
        applyInsertion({ ...plan, project: plan.current, verified }, modal.fromPreview);
        closeModal();
        if (modal.fromPreview) modal.restoreFocus?.();
      }}
      dismiss={() => { closeModal(); if (modal.restoreFocus) requestAnimationFrame(modal.restoreFocus); }} />}
    {['review-proposal', 'folder-review'].includes(modal?.type) && <ReviewProposalDialog key={modal.type}
      folder={modal.type === 'folder-review'} session={session} initial={modal.archive} baseSnapshot={modal.base} atomic={modal.atomic}
      bibliographyCurrent={modal.bibliographyCurrent}
      trialProof={modal.trialProof} focusPrintedChange={Boolean(modal.assistant)}
      dismiss={() => { closeModal(); modal.restore?.(); }}
      apply={modal.decision ? async (plan, signal, review) => {
        if (modal.guard && !modal.guard(plan)) throw new Error(t('书目核对所用的稿件已经变化。请重新检查。',
          'The manuscript changed after the bibliography review. Start a new bibliography audit.'));
        const complete = modal.decision.begin();
        if (!complete) return false;
        const approvedBy = name.trim() || t('本机作者', 'Local author');
        try {
          return await applyProjectPlan(plan, signal, { ...review, assistant: modal.assistant, approvedBy },
            () => complete(true, approvedBy));
        } finally { complete(false); }
      } : applyProjectPlan}
      currentBuild={result?.sample ? null : result} trialCompile={compile.trialCompile}
      compileTask={compile.task} compileStage={stage} compileProgress={compileProgress}
      openCopy={(data) => { closeModal(); openCopy({ ...data, title: data.title + t(' · 审阅副本', ' · Reviewed copy') }); }} />}
    {modal?.type === 'review-records' && <ReviewRecordsDialog session={session} project={project}
      unsaved={unsavedReviewRecords} renameUnsaved={(id, name) => setUnsavedReviewRecords((entries) =>
        entries.map((entry) => entry.id === id ? { ...entry, name } : entry))} dismiss={closeModal} />}
    {modal?.type === 'rename-source-image' && <SourceImageRenameDialog name={modal.receipt.asset.path.split('/').at(-1)}
      save={renameSourceImage} dismiss={() => { closeModal(); editor.current?.focus(); }} />}
    {modal?.type === 'delete' && <Dialog title={modal.entry?.kind === 'folder'
      ? fileTreeCopy(locale).deleteFolderQuestion : t('删除文件？', 'Delete this file?')} dismiss={closeModal}>
      <p><bdi>{modal.path}</bdi></p>
      {modal.entry?.kind === 'folder' && <p>{fileTreeCopy(locale).folderDeleteWarning}</p>}
      <div className="dialog-actions"><Button onClick={closeModal}>{t('取消', 'Cancel')}</Button><Button variant="danger"
        onClick={() => void deleteTreeEntry()}>{modal.entry?.kind === 'folder' ? fileTreeCopy(locale).deleteFolder : t('删除文件', 'Delete file')}</Button></div>
    </Dialog>}
    {modal?.type === 'editor-settings' && <EditorSettings view={view} update={updateEditorPreferences}
      spelling={spellingPreferences} dismiss={closeModal} theme={theme} />}
    {modal?.type === 'file-trial' && <FileTrialDialog project={project} targets={trialTargets} initial={modal.initial} autoStart={modal.autoStart}
      readProject={() => snapshot(doc)} trials={trials} start={(draft) => {
        lastTrialFile.current = draft.main;
        return trials.start(draft);
      }} busy={Boolean(compile.task)} stage={stage} compileProgress={compileProgress} filename={filename}
      dismiss={() => {
        closeModal();
        if (modal.origin === 'file-actions') focusFileActions();
        else if (modal.origin === 'source' && activeTrial) focusSourceTrialLauncher();
        else if (modal.origin === 'pinned' && trials.pin) focusPinnedTrialLauncher();
        else if (trialTargets.length) focusTrialLauncher();
        else projectList.current?.focus();
      }}
      select={selectTrialSource} pick={(compiled, candidates, click) => selectTrialSource(pickedPdfSource(compiled, candidates, click))} />}
    {modal?.type === 'local-save-status' && <Dialog title={sourceStatusText(locale, 'localSaveDetails')} dismiss={closeStatusDialog}>
      <LocalDraftStatus draft={session.draft} persistent={session.persistent} />
      <DraftSaveNotice draft={session.draft} persistent={session.persistent} download={download} project={project} />
      <div className="dialog-actions">
        {session.persistent && project.main && <Button onClick={() => setModal({ type: 'versions', statusLauncher: modal.statusLauncher })}>
          {t('本机版本', 'Local versions')}
        </Button>}
        <Button onClick={closeStatusDialog}>{t('完成', 'Done')}</Button>
      </div>
    </Dialog>}
    {modal?.type === 'settings' && <Settings project={project} settings={settings} auto={view.autoCompile} packages={externalPackages}
      setAuto={(autoCompile) => setView({ autoCompile })}
      setPackages={(externalPackages) => setView({ externalPackages })} chooseBibliography={chooseBibliographySource}
      rebuild={compile.task || openingProject || !project.main ? null : () => { closeModal(); void startCompile({ freshAuxiliary: true }); }}
      dismiss={closeStatusDialog}>
      <BrowserCompileSettings controls={browserCompileSettings} />
      <AutomaticCompileSettings room={compilationRoom} />
    </Settings>}
    {modal?.type === 'versions' && <Versions session={session} dismiss={closeStatusDialog} latestBuild={modal.latestBuild} planEvidence={versionEvidencePlan}
      recovery={modal.recovery} roomVersion={roomVersion} room={room ?? accountRoom} initialComparison={modal.compare}
      resolved={resolveRoomOverlap}
      materializeProject={materializeAttachments} restore={applyProjectPlan}
      openCopy={(data) => { closeModal(); openCopy(data); }} />}
    {modal?.type === 'cloud-history-unavailable' && <Dialog title={t('版本历史', 'Version history')} dismiss={closeStatusDialog}>
      <p>{t('此项目当前无法查看云端版本历史。你仍可打开保存在此浏览器中的本机版本。',
        'Cloud version history is unavailable for this project. You can still open local versions saved in this browser.')}</p>
      {session.persistent && project.main && <Button onClick={() => setModal({ type: 'versions', statusLauncher: modal.statusLauncher })}>
        {t('本机版本', 'Local versions')}
      </Button>}
    </Dialog>}
    {historyOpen && <CloudHistoryEntry projectId={historyProjectId} projectTitle={projectTitle} noticeVersion={modal.noticeVersion}
      checkpointOwner={historyCheckpointOwner} compileSavedVersion={compile.compileHistorical} dismiss={closeStatusDialog}
      prepareDraftRestore={cloudRestoreRoom ? prepareDraftRestore : undefined} />}
    {modal?.type.startsWith('help-') && <LatexHelpSection view={modal.type} dismiss={returnToHelp}
      onStartTour={editorTourPreference && project.main && modal.type === 'help-start' ? replayEditorTour : undefined} />}
    {modal?.type === 'keyboard-shortcuts' && <LatexShortcutDialog dismiss={closeKeyboardShortcuts} />}
    {problemReport && <ProblemReportDialog metadata={problemReport.metadata} readLog={problemReport.readLog}
      dismiss={closeProblemReport} />}
    {evidence && <EvidenceEntry request={evidence} signal={evidence.signal} dismiss={closePrintedEvidence} dockSide={evidenceSide}
      active={!reviewDock?.worksheetSelection} />}
    </TrialSourceFontSize.Provider>
    {cloudReviewAvailable && <RoomNotice panes={paneLayout} notice={notice || modal ? null : activity.notice} dismiss={activity.dismiss}
      view={viewRoomActivity} doc={doc} activePath={active} />}
    <Toast notice={staleFolderConfirmation ? null : notice} onClose={() => report('')} />
  </div>
  {/* Keep rating controls outside the editor's focus, keyboard and file-drop handlers. */}
  {(import.meta.env.DEV || window.location.hostname === 'fellowera.com') &&
    <Feedback locale={webLocale(locale).id} tool="latex-editor" inviteOnly
      hidden={Boolean(modal || focusedDesk || inline || editorTour || openingProject || accountCatalogOpen || problemReport)} />}
  </>;
}
