import { isCompositionKey } from '../../shared/keyboard.js';
import { FailureMessage } from '../../shared/FailureMessage.jsx';
import { useCallback, useEffect, useEffectEvent, useId, useImperativeHandle, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { ArrowDownToLine, ArrowLeft, ArrowRightLeft, ArrowUpRight, BadgeCheck, Bookmark, BookOpen, CalendarPlus, ChevronDown, Copy, CopyCheck, Crop, Droplets, Eraser, FileCheck2, FileJson, FileKey2, FilePlus2, FileSpreadsheet, FileText, GitCompareArrows, Highlighter, Image, ImagePlus, Layers, Link2, ListOrdered, LockKeyhole, MessageSquare, Minimize2, Minus,
  MessagesSquare, MousePointer2, PanelLeft, PanelRight, Paperclip, Pencil, PenLine, Printer, Redo2, Replace, RotateCcw, RotateCw, Rows3, Save, ScanLine, ScanSearch, Scissors, Search, Share2, Shield, ShieldCheck, Signature, Square, SquarePen, Table2, Tag, Trash2, Undo2 } from 'lucide-react';
import { annotationKey, pageTransform, pdfRectOf } from '@embedpdf/engine';
import { pageBoxOf } from '@embedpdf/engine-core/public';
import { createWorkerClient } from '../../data/client.js';
import { copyText, downloadBlob, saveCopy, writeBlobToFile } from '../../shared/io.js';
import { useLanguage } from '../../shared/locale.jsx';
import { Button, Dialog, DownloadCopyNotice, IconButton, Loader, number, scrollItemIntoView, sizeLabel, useFocusRequest } from '../../shared/ui.jsx';
import { usePdfRequest, usePdfValue } from '../usePdfValue.js';
import { DeliveryDialog } from '../DeliveryDialog.jsx';
import { ConfirmPdfDownload, PdfFileNotices } from '../PdfFileNotices.jsx';
import { pdfCopyName, pdfPickerName } from '../pdf-file-name.js';
import { PdfWordDialog } from '../PdfWordDialog.jsx';
import { PreflightDialog } from '../PreflightDialog.jsx';
import { DocumentPropertiesDialog } from '../DocumentPropertiesDialog.jsx';
import { StraightenPdfDialog } from '../StraightenPdfDialog.jsx';
import { SpreadSplitEntry } from '../SpreadSplitEntry.jsx';
import { RunningLabelsDialog } from '../RunningLabelsDialog.jsx';
import { PageLabelsDialog } from '../PageLabelsDialog.jsx';
import { pageLabelAt } from '../pdf-page-labels.js';
import { PageImageExportEntry } from '../PageImageExportEntry.jsx';
import { PageSizeEntry } from '../PageSizeEntry.jsx';
import { PageCropEntry } from '../PageCropEntry.jsx';
import { BookletEntry } from '../BookletEntry.jsx';
import { WatermarkEntry } from '../WatermarkEntry.jsx';
import { PdfAttachmentsEntry } from '../PdfAttachmentsEntry.jsx';
import { PdfContentsEntry } from '../PdfContentsEntry.jsx';
import { EvidenceRevisionEntry } from '../EvidenceRevisionEntry.jsx';
import { HeadingBookmarksEntry } from './HeadingBookmarksEntry.jsx';
import { BookmarkTransferEntry } from './BookmarkTransferEntry.jsx';
import { headingBookmarkPlan } from '../heading-bookmarks.js';
import { bookmarksTargetingDeletedPages, editBookmarks, sourceBookmarkOperations } from '../bookmarks.js';
import { addDocumentAttachments, loadNativeAttachments, runAttachmentObjectTask } from '../attachment-client.js';
import { FormDataDialog } from '../FormDataDialog.jsx';
import { ReviewExchangeEntry } from '../ReviewExchangeEntry.jsx';
import { FormResponsesEntry } from '../FormResponsesEntry.jsx';
import { makeFormDataPlan } from '../form-data-plan.js';
import { nativeResponseData } from '../form-responses.js';
import { BatchNumberingEntry } from '../BatchNumberingEntry.jsx';
import { BatchFillEntry } from '../BatchFillEntry.jsx';
import { RevisionDialog } from '../RevisionDialog.jsx';
import { PdfToolButton, PdfToolFinder, usePdfToolFinder } from '../PdfToolFinder.jsx';
import { editorToolPermissions, encryptedPdfToolRequirements, encryptedPdfToolRestriction, pageCropTitle,
  pageImageExportTitle, pageSizeTitle, pdfLinkEditTitle, pdfToolRestriction, pdfToolsThatRewrite, signedEditMessage,
  cleanupTitle, mergePdfTitle, pdfPasswordTitle, pdfReviewTools, removePasswordTitle, signedEditRestriction, watermarkTitle } from '../tool-catalog.js';
import { getCertificateTargets, verifySignedSave } from '../signed-edits.js';
import { readPageInsertionRelations, readPageSplitBookmarks, runPageTagJob } from '../tagged-pages-client.js';
import { pdfCopyByteLimit } from '../pdf-copy-worker.js';
import { runLinkGeometry } from '../link-geometry-client.js';
import { runPrintedWebLinks } from '../printed-web-links-client.js';
import { runPdfTask } from '../pdf-task-client.js';
import { pagePng, startPdf } from '../engine.js';
import { canChangePdfLink, isPdfLink, linksTargetingDeletedPages, projectPdfLinks, textLinkAreas } from '../pdf-links.js';
import { BookmarkPanel } from './BookmarkPanel.jsx';
import { Canvas, CanvasControls, canvasZoomSteps, droppedImagePlacement, markIcons } from './Canvas.jsx';
import { CertificateSigningDialog, CertificateSigningPanel } from './CertificateSigning.jsx';
import { ExistingTableEntry } from './ExistingTableEntry.jsx';
import { AnnotationTextField, MarkList, PageCommands, PageRail, RevisionCopyAction, ShapeAppearanceDialog, ShapeFields, TextAppearanceFields, watermarkMarkup } from './Panels.jsx';
import { calloutPlacement, shapePath } from './shape-geometry.js';
import { ShapeStamps } from './ShapeStamps.jsx';
import { FormAppearanceDialog } from './FormAppearanceDialog.jsx';
import { FormDetection } from './FormDetection.jsx';
import { FormChoiceDialog } from './FormChoiceDialog.jsx';
import { FormTextDialog } from './FormTextDialog.jsx';
import { FormCopyDialog } from './FormCopyDialog.jsx';
import { FormCalculationDialog } from './FormCalculationDialog.jsx';
import { FormDatePickerDialog } from './FormDateControls.jsx';
import { FormFieldFormatDialog } from './FormFieldFormatDialog.jsx';
import { FormLayoutDialog } from './FormLayoutDialog.jsx';
import { FormTabOrderDialog } from './FormTabOrderDialog.jsx';
import { emptyField, formDraft, FormDesigner, formWidgetsByPage } from './FormDesigner.jsx';
import { FormPanel, formFieldLocations, useFormFilling } from './FormFill.jsx';
import { FormResetDialog } from './FormResetDialog.jsx';
import { FormResetButtonDialog } from './FormResetButtonDialog.jsx';
import { canStyleFormWidget } from './form-appearance.js';
import { isFormToggle } from './form-copy.js';
import { dateRuleForField, formDateIssues, formDateLabel, formDatePicker, formDateRule, localCalendarDate } from '../form-date.js';
import { confirmedFormRemovalOps, formsTargetingDeletedPages, mayRemovePageFormPlacements } from './form-page-removal.js';
import { formResetAction, formResetMatches, formResetReview, formResetScope, resetActionsForFieldDeletion, resetActionsForFieldRename,
  sameRadioResetTarget } from './form-reset.js';
import { formNumberRange, formNumberRule } from './form-number.js';
import { calculateFormDrafts, calculateFormValues, formCalculationError, formCalculationRule, formCalculations } from './form-calculations.js';
import { canDesignFormCalculation, formCalculationDeletionBlocker, formCalculationRenameOperations, verifyFormCalculationDesign } from './form-calculation-design.js';
import { formTextLimit, reviewFormText, textFieldUsesFilePicker } from './form-text.js';
import { canDesignFieldFormat, fieldAppearanceText, fieldKey, fieldLabel, fieldValue, filledScreenOnlyFieldCount, formValueDraft,
  screenOnlyFormFields, valueEquals, verifyFormFieldFormat } from './form-values.js';
import { unsupportedPdfGlyphs } from '../pdf-script-fonts.js';
import { canFitFreeText, FreeTextFitError, isSharedFreeTextAppearanceError } from './free-text.js';
import { canCopyMark, copyMark, pasteMark } from './annotation-clipboard.js';
import { annotationDraftKey, checkpointAnnotationDrafts, restoreAnnotationDrafts } from './annotation-draft-recovery.js';
import { LinkEditorDialog } from './LinkEditorDialog.jsx';
import { LinkPanel } from './LinkPanel.jsx';
import { PageImagePanel, pageImageIssue } from './PageImagePanel.jsx';
import { runPageImages } from './page-image-client.js';
import { PageExtractDialog, pageDeliveryErrorMessage, pageDeliveryNotice } from './PageExtractDialog.jsx';
import { PageOrganizer } from './PageOrganizer.jsx';
import { paragraphLines, selectParagraph } from './paragraph-selection.js';
import { extractWorkingPages, pageExtractName, pageSplitName, verifyProtectedExtractionSource } from './page-extract.js';
import { PageSizeLimitError } from './page-split.js';
import { copyProtectedSelectedPages, copySelectedPagesWithRelations, insertBlankPage, insertSelectedPages, insertSelectedPagesWithTags, pageInsertPosition,
  replaceSelectedPages, unboundPageInsertionCalculations } from './page-import.js';
import { blankPageSize, deletesOpeningPage, rotationOps } from './page-tools.js';
import { photoInputBytes } from './photo-input.js';
import { PhotoDialog } from './PhotoDialog.jsx';
import { linkDialogDescription } from './dialog-description.js';
import { needsFontPreview, renderPageImage, useEditPreview } from './preview.js';
import { RedactionExport } from './RedactionExport.jsx';
import { RedactionPanel } from './RedactionPanel.jsx';
import { prepareRedaction, redactionZones } from './redaction.js';
import { BatchReplaceDialog } from './BatchReplaceDialog.jsx';
import { remainingTextDrafts, ReplacePanel } from './ReplacePanel.jsx';
import { ReplacementDialog } from './ReplacementDialog.jsx';
import { cleanScriptSpacing } from '../script-spacing.js';
import { EditFindBar } from './text-search.jsx';
import { prepareReplacementPreview } from './replacement-preview.js';
import { replacementLines } from './replacement.js';
import { evidenceRelocation, evidenceReplacementChoice } from './evidence-replacement.js';
import { ReviewPanel, useReviewSession } from './ReviewPanel.jsx';
import { canMoveAnnotation, isReviewNote, linkedAnnotationLocked, noteIconRect, protectedAnnotationDeletes, reviewColor, reviewLabel } from './review.js';
import { changedReviewProposal, decideReviewProposal, postReviewProposal, reviewProposalChoice } from './review-proposals.js';
import { scanForm } from './scan-form.js';
import { SignatureDialog } from './SignatureDialog.jsx';
import { TableDialog } from './TableDialog.jsx';
import { cancellable, formPlacement, pageKey, preservePdfSource, reversePdfChanges, sameLayout, samePage, startEditor, uprightBox, uprightRotation } from './session.js';
import { editHistoryLimit } from './form-history-budget.js';
import './editor.css';
import './redaction.css';

export { signedEditPolicy } from '../signed-edits.js';

const noAnnotations = Object.freeze([]);
const initialText = { value: '', size: 18, color: '#000000', family: 'helvetica', align: 'left', watermark: false };
const initialPen = { strokes: [], color: '#145a91', width: 2.5 };
const initialShape = { color: '#258656', type: 'square', width: 2, transparent: true, fillColor: '#ffffff' };
const structureLimit = 64 * 1024 * 1024;
const revisionName = (name) => name.replace(/(?:\.revisions)?\.pdf$/i, '') + '.revisions.pdf';
const usesFormTextAlignment = ({ textAlign }) => textAlign === 'right' || textAlign === 'center';
async function prepareFreeTextAppearance(bytes, ref, signal, maxBytes, options) {
  const { prepareSharedFreeTextAppearance } = await import('./free-text-appearance.js');
  return prepareSharedFreeTextAppearance(bytes, ref, signal, maxBytes, options);
}

const canRepairFilledAlignment = ({ kind, multiline, comb, password, value }) =>
  kind === 'text' && !multiline && !comb && !password && typeof value === 'string' &&
  value.length > 0 && value.length <= 512 && !/[^\x20-\x7e]/u.test(value);

export { ReplacementDialog, evidenceRelocation, prepareReplacementPreview };

export async function openPdfEditor(source, signal, evidence, onProgress, prepareHybrid = false, recoveredDrafts, runtime) {
  const inputFile = source.file;
  if (evidence && evidence.file !== inputFile) throw new Error(evidenceRelocation);
  const editor = await startEditor(inputFile, { password: source.password, signal, onProgress, prepareHybrid, runtime });
  try {
    const layout = await cancellable(editor.document.pages.list(), signal);
    const compatiblePreview = await needsFontPreview(editor.document, signal);
    const evidenceChoice = evidence && await evidenceReplacementChoice(
      editor.document, layout.pages, evidence.target, evidence.change, signal,
    );
    const annotationDrafts = recoveredDrafts && await restoreAnnotationDrafts(recoveredDrafts, editor.document, layout.pages, signal);
    signal.throwIfAborted();
    return { editor, layout, signal, compatiblePreview, evidenceChoice, inputFile, recoveredDrafts: annotationDrafts };
  } catch (error) {
    void editor.close();
    throw error;
  }
}

function samePageGeometry(before, after) {
  return samePage(before.ref, after?.ref) &&
    before.rotation === after.rotation && before.userUnit === after.userUnit &&
    before.size.width === after.size.width && before.size.height === after.size.height &&
    ['left', 'bottom', 'right', 'top'].every((edge) => before.pdfCropBox[edge] === after.pdfCropBox[edge]);
}

function sameRedactionPage(before, after) {
  return before.index === after?.index && samePageGeometry(before, after);
}

function verifiedRotationResult(result, direct = false) {
  const { meta, items, layout } = result ?? {};
  if (!meta?.undoable || !meta.opId || meta.affectedPages?.length !== 0) return false;
  if (items) return items.length > 0 && items.every(({ type }) => type === 'pages.rotate');
  return direct && Boolean(layout?.pages?.length);
}

function cropRotationForPage(page, rotation) {
  if (page.ref.kind !== 'objectNumber') return undefined;
  return { page: page.index + 1, objectNumber: page.ref.objectNumber, before: page.rotation, after: rotation };
}

const toolShortcuts = { v: 'select', t: 'text', h: 'highlight-text', p: 'ink', r: 'shape' };

export default function Editor({ editor, layout, signal, compatiblePreview, inputFile, source, info: sourceInfo, initialPage, initialContinuous = true, initialTool, initialAction, initialReplacement, initialRedactionDraft, entryPaint, toolSearch, updateToolSearch,
  exactActionTerms, findSignal, shortcutsRef, pdfStatus, indicators, onPhotos, onCombine, verifyOriginal, signedEdit, onDirty, onReadCopy, report, exit, tableWorkbookCodec, tableWorkspace, onReplacementApplied, completeInitialProposal,
  onSaveEvidenceLayout, onPrepareEvidenceRevision, onRecoveryView, onRecoveryPending, onRecoveryCopy, canRecoverEdits, recoveredDrafts }) {
  const { t, locale, formatNumber } = useLanguage();
  const allowedTools = editorToolPermissions(sourceInfo, signedEdit);
  const encryptedRequirements = signedEdit ? null : encryptedPdfToolRequirements(sourceInfo, allowedTools);
  const canReviewProposal = allowedTools.review && allowedTools.replace && !signedEdit && !source.password;
  const canEditAttachments = !signedEdit && sourceInfo.editAllowed;
  const canPinAttachments = !signedEdit && sourceInfo.annotateAllowed;
  const canEditAttachmentDetails = canEditAttachments && !sourceInfo.encrypted;
  const info = signedEdit ? { ...sourceInfo, editAllowed: false, assembleAllowed: false, annotateAllowed: allowedTools.review } : sourceInfo;
  const [doc, setDoc] = useState(editor.document);
  const canPlaceDate = allowedTools.design && !info.encrypted && doc.security.allows('doc.forms.script');
  const sourceDocument = useRef(doc);
  const dateRulesByDocument = useRef(new WeakMap());
  const readingStructure = useRef(null);
  const layerPresence = useRef(null);
  const protectedInsertions = useRef(new Set());
  const namedNavigation = useRef(null);
  const [initialAnnotation] = useState(() => {
    if (initialTool || initialAction || !recoveredDrafts?.size) return null;
    const entries = [...recoveredDrafts.values()];
    return entries.find(({ page }) => page?.index === initialPage - 1) ?? entries.find(({ page }) => page) ?? null;
  });
  const [pages, setPages] = useState(layout.pages);
  const [ref, setRef] = useState(() => initialAnnotation?.page.ref ?? layout.pages[Math.min(layout.pages.length - 1, initialPage - 1)].ref);
  const [revision, setRevision] = useState(0);
  const [annotationDrafts, setAnnotationDrafts] = useState(() => recoveredDrafts ?? new Map());
  const [frameTransition, setFrameTransition] = useState(null);
  const base = useRef(Symbol('PDF input')).current;
  // The workspace may be dirty only because the reader carries an unapplied mark queue.
  const sourceDraft = initialRedactionDraft?.file === inputFile && inputFile === source.file ? initialRedactionDraft : null;
  const [history, setHistory] = useState(() => ({ cursor: base, saved: (sourceDraft?.nativeDirty ?? info.dirty) ? null : base,
    undo: [], redo: [], contentRewritten: false }));
  // Keep the full session's eligibility even when an edit replaces the redo stack.
  const rotationOnlyHistory = useRef(true);
  const [busy, setBusy] = useState('');
  const [recoverableEditPending, setRecoverableEditPending] = useState(false);
  const [offerRecovery, setOfferRecovery] = useState(false);
  const [fileSaveProgress, setFileSaveProgress] = useState(null);
  const [verifyingRevision, setVerifyingRevision] = useState(false);
  const [redactionMarks, setRedactionMarks] = useState(() => {
    if (!allowedTools.redaction || !sourceDraft) return [];
    return sourceDraft.pages.every((page) => sameRedactionPage(page, layout.pages[page.index])) ? sourceDraft.marks : [];
  });
  const [menu, setMenu] = useState(initialTool ?? (initialAnnotation ? 'object' : !initialAction && redactionMarks.length ? 'redaction' : null));
  const [mode, setMode] = useState(initialTool === 'forms' ? 'forms' : 'select');
  const [selected, setSelected] = useState(() => initialAnnotation ? annotationKey(initialAnnotation.note.ref) : null);
  // A date or watermark temporarily uses the same placement controls as Add text.
  const [pageText, setPageText] = useState(initialText);
  const [placementError, setPlacementError] = useState(null);
  const [textPreset, setTextPreset] = useState(null);
  const text = textPreset ?? pageText;
  const missingText = useMemo(() => unsupportedPdfGlyphs(text.value).slice(0, 8).join(' '), [text.value]);
  const textIssueId = useId();
  const placementNotice = useRef(null);
  const placementFailure = placementError?.text === text ? placementError.message : null;
  const textIssue = placementFailure ?? (missingText &&
    t('当前 PDF 字体无法显示「{characters}」。', 'The PDF font cannot draw “{characters}”.', { characters: missingText }));
  useLayoutEffect(() => {
    const notice = placementNotice.current;
    if (notice) scrollItemIntoView(notice.closest('.edit-inspector'), notice);
  }, [placementError, menu]);
  const setText = textPreset ? setTextPreset : setPageText;
  const [textDraft, focusTextDraft] = useFocusRequest({ preventScroll: true });
  const [pen, setPen] = useState(initialPen);
  const [shape, setShape] = useState(initialShape);
  const [highlight, setHighlight] = useState('#ffd059');
  const [asset, setAsset] = useState(null);
  // Visual signatures belong to this editor instance only, never the document recovery data.
  const [sessionSignatures, setSessionSignatures] = useState([]);
  const nextSignature = useRef(0);
  const [dialog, setDialog] = useState(null);
  const [certificateTarget, setCertificateTarget] = useState(null);
  const [imageScanAttempt, setImageScanAttempt] = useState(0);
  const [imageScanProgress, setImageScanProgress] = useState(null);
  const [imageReplaceTrigger, focusImageReplacement] = useFocusRequest();
  const [imageError, setImageError] = useState('');
  const [tableError, setTableError] = useState('');
  const [pageError, setPageError] = useState('');
  const [pageNotice, setPageNotice] = useState('');
  const [selectedExtraction, setSelectedExtraction] = useState(null);
  const [formError, setFormError] = useState('');
  const [linkError, setLinkError] = useState('');
  const [printedLinkRequest, setPrintedLinkRequest] = useState(null);
  const [printedLinkFocus, setPrintedLinkFocus] = useState(null);
  const printedLinkSequence = useRef(0);
  const [fieldInput, setFieldInput] = useState(emptyField);
  const [placingField, setPlacingField] = useState(null);
  const [detection, setDetection] = useState(null);
  const [detectionSelection, setDetectionSelection] = useState(null);
  const [markStyle, setMarkStyle] = useState({ kind: 'highlight', request: 0 });
  const [reviewError, setReviewError] = useState('');
  const [reviewNoteDraft, setReviewNoteDraft] = useState(null);
  const keepNoteButton = useRef(null);
  const [reviewNoteInput, focusReviewNote] = useFocusRequest();
  const [textSelection, setTextSelection] = useState(null);
  const [reveal, setReveal] = useState(null);
  const [overlay, setOverlay] = useState(null);
  const [redactionFocus, setRedactionFocus] = useState(null);
  const [zoom, setZoom] = useState(1);
  const [canvasScale, setCanvasScale] = useState(null);
  const [fit, setFit] = useState('width');
  const [continuous, setContinuous] = useState(initialContinuous);
  const [pan, setPan] = useState(false);
  const [mobilePages, setMobilePages] = useState(false);
  const pageListId = useId();
  const formPrintNoteId = useId();
  const deliveryDescriptionId = useId();
  const [pageListToggle, focusPageListToggle] = useFocusRequest();
  const [pageListClose, focusPageListClose] = useFocusRequest();
  const [toolsOpen, setToolsOpen] = useState(false);
  const [toolsToggle, focusToolsToggle] = useFocusRequest();
  const placementButton = useRef(null);
  const cancelPlacementButton = useRef(null);
  const enteredPlacement = useRef(null);
  const toolbar = useRef(null);
  const canvasView = useRef(null);
  const canvasZoom = useRef(null);
  const markClipboard = useRef(null);
  const [markFocus, setMarkFocus] = useState(null);
  const deletedMark = useRef(null);
  const stampFrame = useRef(null);
  const stampTools = useRef(null);
  const stampReturn = useRef(null);
  const lock = useRef(false);
  const recoveryController = useRef(null);
  const recoveryCopy = useRef(null);
  const recoveryDraftSeen = useRef(false);
  const [recoveryAttempt, setRecoveryAttempt] = useState(0);
  const signedSnapshot = useRef(null);
  const choiceLabelFields = useRef(new Set());
  const createdRtlText = useRef(new Map());
  const filledAlignedText = useRef(new Map());
  const detectionRequest = useRef(null);
  const nextArea = useRef(redactionMarks.length ? initialRedactionDraft?.nextArea ?? 0 : 0);
  const [formDataTrigger, focusFormData] = useFocusRequest();
  const [fixedFormTrigger, focusFixedForm] = useFocusRequest();
  const [returningToFormTool, setReturningToFormTool] = useState(null);
  const [formResetTrigger, focusFormReset] = useFocusRequest();
  const returningToFormReset = useRef(null);
  const [choiceTrigger, focusChoices] = useFocusRequest();
  const returningToChoices = useRef(false);
  const [textSettingsTrigger, focusTextSettings] = useFocusRequest();
  const returningToTextSettings = useRef(false);
  const [appearanceTrigger, focusAppearance] = useFocusRequest();
  const returningToAppearance = useRef(false);
  const [copyFieldTrigger, focusCopyField] = useFocusRequest();
  const returningToCopyField = useRef(false);
  const [arrangeFieldsTrigger, focusArrangeFields] = useFocusRequest();
  const returningToArrangeFields = useRef(false);
  const [tabOrderTrigger, focusTabOrder] = useFocusRequest();
  const returningToTabOrder = useRef(false);
  const [calculationTrigger, focusCalculation] = useFocusRequest();
  const returningToCalculation = useRef(false);
  const [numberFormatTrigger, focusNumberFormat] = useFocusRequest();
  const returningToNumberFormat = useRef(false);
  const [addResetTrigger, focusAddReset] = useFocusRequest();
  const [editResetTrigger, focusEditReset] = useFocusRequest();
  const returningToResetButton = useRef(null);
  const [reviewExchangeTrigger, focusReviewExchange] = useFocusRequest();
  const [batchReplaceTrigger, focusBatchReplace] = useFocusRequest();
  const [findOpen, setFindOpen] = useState(false);
  const [findOptions, setFindOptions] = useState({});
  const [findQuery, setFindQuery] = useState({ text: '' });
  const [findInput, focusFindInput] = useFocusRequest();
  const [findTrigger, focusFindTrigger] = useFocusRequest();
  const [replaceFindInput, focusReplaceFind] = useFocusRequest();
  const previewForSave = useRef(null);
  const [replacementSession, setReplacementSession] = useState({ id: 0 });
  const [hasReplacementDraft, setHasReplacementDraft] = useState(false);
  const saveAfterReplacement = useRef(null);
  const [readTrigger, focusRead] = useFocusRequest();
  const keepMarksButton = useRef(null);
  const [downloadTrigger, focusDownload] = useFocusRequest();
  const [linkEditTrigger, focusLinkEdit] = useFocusRequest();
  const [linkHint, focusLinkHint] = useFocusRequest();
  const [printedLinkTrigger, focusPrintedLinkTrigger] = useFocusRequest();
  const page = pages.find((item) => samePage(item.ref, ref)) ?? pages[0];
  const reviewNotePage = reviewNoteDraft?.document === doc
    ? pages.find((target) => samePageGeometry(reviewNoteDraft.page, target)) : null;
  const reviewNoteHere = samePage(reviewNotePage?.ref, page.ref);
  const notePlacementBlocked = mode === 'review-note' && Boolean(reviewNoteDraft) && !reviewNoteHere;
  const hasReviewNoteDraft = Boolean(reviewNoteDraft?.text);
  const [alternate, setAlternate] = useState(compatiblePreview);
  const saveMode = signedEdit ? 'incremental' : 'rewrite';
  const pendingEdits = history.cursor !== history.saved;
  const [requestedCursor, setRequestedCursor] = useState(null);
  const [attachmentsChanged, setAttachmentsChanged] = useState(false);
  const liveAttachments = usePdfRequest(attachmentsChanged && history.cursor !== base ? history.cursor : null, signal,
    (scope) => loadNativeAttachments(doc, pages, scope), inputFile);
  const fileIndicators = liveAttachments.value && !liveAttachments.value.issues.length ?
    { ...indicators, attachments: liveAttachments.value.rows.length } : indicators;
  const restrictionId = useId();
  const printRestriction = !info.printAllowed ? t('此 PDF 限制打印。', 'This PDF restricts printing.') : undefined;
  const downloadName = (cursor) => pdfCopyName(info.name, info.modified || cursor !== base, source.repairOriginal);
  const copyName = downloadName(history.cursor);
  const notes = usePdfValue(doc.id + ':' + pageKey(page.ref) + ':' + revision, () => doc.page(page.ref).annotations.list());
  const uprightStamps = useMemo(() => page.rotation % 360 ? notes.value?.annotations.filter(
    (note) => note.subtype === 'stamp' && note.noRotate && note.ref.kind === 'objectNumber') : undefined, [notes.value, page.rotation]);
  const findLayers = usePdfValue(findOpen ? source.pdf : null, async () => {
    const config = await source.pdf.optionalContent();
    return config.getOrder()?.length ? config : undefined;
  });
  const previewRequest = useEditPreview(alternate || uprightStamps?.length || findLayers.value ? source : null, doc, revision, saveMode);
  const [shownLayer, setShownLayer] = useState(null);
  const layerView = findOpen && shownLayer?.pdf === previewRequest.pdf ? shownLayer?.config : null;
  const layerReader = useMemo(() => layerView && { ...previewRequest.pdf, layerView }, [previewRequest.pdf, layerView]);
  const preview = alternate ? previewRequest : { ready: true };
  const canvasPreview = layerReader ? { ready: true, pdf: layerReader } : !alternate && page.rotation % 360 && notes.pending ? { ready: false } :
    previewRequest.error ? preview : previewRequest;
  const linkGeometry = usePdfRequest(menu === 'links' && allowedTools.links && !sourceInfo.encrypted ? doc.id : null, signal, async (request) => {
    const file = await currentSourceFile(request);
    const { keys } = await runLinkGeometry('inspect', { file }, request);
    return new Set(keys);
  });
  const printedLinkScope = menu === 'links' && allowedTools.links && sourceInfo.extractAllowed &&
      !sourceInfo.encrypted && !redactionMarks.length ? [doc.id, pageKey(page.ref), revision].join(':') : null;
  const printedLinkKey = printedLinkScope && printedLinkRequest?.scope === printedLinkScope ?
    printedLinkScope + ':' + printedLinkRequest.sequence : null;
  const printedLinks = usePdfRequest(printedLinkKey, signal, async (request) => {
    const file = await currentSourceFile(request);
    const result = await runPrintedWebLinks({ file, page: page.index + 1, allowCopy: sourceInfo.extractAllowed }, request);
    if (result.status !== 'ready') return result;
    const addresses = result.candidates.map((candidate) => ({
      ...candidate, rect: pageBoxOf(candidate.pdfRect, page.pdfCropBox),
    }));
    return { status: 'ready', addresses };
  });
  const printedLinkOutline = printedLinkKey && printedLinkFocus?.key === printedLinkKey ? printedLinkFocus.rect : null;
  // Pending values still need the current revision's widget geometry outside Forms.
  const [formDrafts, setFormDrafts] = useState(() => new Map());
  const hasDraftValues = formDrafts.size > 0;
  const needsForm = hasDraftValues || ['forms', 'design'].includes(menu) || ['form-data', 'form-reset'].includes(dialog?.type);
  const form = usePdfRequest(needsForm ? doc.id + ':' + revision : null,
    signal, readFormFields, doc.id);
  const certificateInventory = usePdfValue(menu === 'certificate-sign' ? doc.id + ':certificates:' + revision : null,
    () => getCertificateTargets(doc, signal));
  const paragraphMode = mode === 'replace-paragraph';
  const quickReview = allowedTools.review && !redactionMarks.length && mode === 'select' && (!menu || menu === 'object');
  const textLayout = usePdfValue(quickReview || ['review-text', 'replace-text', 'replace-paragraph', 'link-text'].includes(mode) ? doc.id + ':' + pageKey(page.ref) + ':' + revision : null,
    () => doc.page(page.ref).text.layout());
  const visibleParagraphLines = useMemo(() => paragraphMode ? paragraphLines(page, textLayout.value) : [], [paragraphMode, page, textLayout.value]);
  const paragraph = useMemo(() => selectParagraph(visibleParagraphLines, textSelection), [visibleParagraphLines, textSelection]);
  const annotations = notes.value?.annotations ?? noAnnotations;
  const allowedFields = useMemo(() => signedEdit && new Set(signedEdit.editableFields), [signedEdit]);
  const allowedCalculations = useMemo(() => signedEdit && new Set(signedEdit.calculatedFields ?? []), [signedEdit]);
  const formSnapshot = useMemo(() => allowedFields && form.value ? {
    ...form.value, fields: form.value.fields.map((field) => allowedFields.has(field.ref.objectNumber) || field.readOnly || field.kind === 'pushbutton' ? field :
      { ...field, readOnly: true, signatureLocked: true }),
  } : form.value, [form.value, allowedFields]);
  const calculations = useMemo(() => formCalculations(formSnapshot, allowedCalculations), [formSnapshot, allowedCalculations]);
  const formWidgets = useMemo(() => formWidgetsByPage(formSnapshot), [formSnapshot]);
  const formLocations = useMemo(() => formFieldLocations(formSnapshot?.fields ?? [], pages), [formSnapshot, pages]);
  const styling = dialog?.type === 'form-appearance' ? dialog : null;
  const appearanceFonts = usePdfValue(styling, () => doc.fonts.list());
  const textSettings = dialog?.type === 'form-text-settings' ? dialog : null;
  const textFieldLayout = usePdfRequest(textSettings, signal, (request) => readTextFieldLayout(textSettings, request));
  async function readTextFieldLayout({ pageNumber, objectNumber }, request) {
    const reader = history.cursor === base ? source.pdf : preview.pdf;
    if (!pageNumber || !objectNumber) return null;
    if (reader) return textFieldUsesFilePicker(reader, pageNumber, objectNumber, request);
    const file = await currentSourceFile(request);
    request.throwIfAborted();
    const copy = startPdf(file, request, (submit, retry) => {
      if (retry || !source.password) copy.close();
      else submit(source.password);
    });
    try {
      await copy.info;
      return await textFieldUsesFilePicker(copy, pageNumber, objectNumber, request);
    }
    finally { copy.close(); }
  }
  const fill = useFormFilling(formWidgets, pages, pick, Boolean(busy || form.pending), initialTool === 'forms' ? 'page' : 'list',
    allowedTools['form-reset'] ? (button) => openFormReset(false, button) : null, calculations, formDrafts, setFormDrafts);
  const resetButton = ['form-reset', 'form-reset-button'].includes(dialog?.type) ? dialog.button : null;
  const resetTargets = useMemo(() => resetButton && formSnapshot ? formResetScope(resetButton.reset, formSnapshot.fields) : null,
    [resetButton, formSnapshot]);
  const resetGroups = usePdfRequest(resetTargets?.missing.length ? doc.id + ':' + revision + ':' + resetButton.key : null, signal, async (request) => {
    const { readResetFieldGroups } = await import('./form-reset-structure.js');
    return readResetFieldGroups(await currentSourceFile(request), resetTargets.missing, request);
  });
  const resetScope = useMemo(() => resetTargets?.missing.length && resetGroups.value ?
    formResetScope(resetButton.reset, formSnapshot.fields, resetGroups.value) : resetTargets,
  [formSnapshot, resetButton, resetGroups.value, resetTargets]);
  const resetRows = useMemo(() => dialog?.type === 'form-reset' ?
    formResetReview(formSnapshot?.fields ?? [], fill.drafts, resetScope?.keys) : [], [dialog, formSnapshot, fill.drafts, resetScope]);
  const resetError = resetGroups.error || resetScope?.invalid ?
    t('无法确认此按钮指定的字段。请从「恢复默认值」选择字段。', 'The fields specified by this button could not be verified. Use Restore defaults to choose fields.') : form.error;
  useEffect(() => {
    if (!returningToFormTool) return;
    if (dialog || menu !== 'forms') {
      setReturningToFormTool(null);
      return;
    }
    if (busy || form.pending) return;
    setReturningToFormTool(null);
    if (document.activeElement === document.body) {
      if (returningToFormTool === 'fixed-form') focusFixedForm();
      else focusFormData();
    }
  }, [returningToFormTool, dialog, menu, busy, form.pending, focusFormData, focusFixedForm]);
  useEffect(() => {
    if (dialog || busy || form.pending) return;
    if (returningToChoices.current) {
      returningToChoices.current = false;
      focusChoices();
    }
    if (returningToTextSettings.current) {
      returningToTextSettings.current = false;
      focusTextSettings();
    }
    if (returningToAppearance.current) {
      returningToAppearance.current = false;
      focusAppearance();
    }
    if (returningToCopyField.current) {
      returningToCopyField.current = false;
      focusCopyField();
    }
    if (returningToArrangeFields.current) {
      returningToArrangeFields.current = false;
      focusArrangeFields();
    }
    if (returningToTabOrder.current) {
      returningToTabOrder.current = false;
      focusTabOrder();
    }
    if (returningToCalculation.current) {
      returningToCalculation.current = false;
      focusCalculation();
    }
    if (returningToNumberFormat.current) {
      returningToNumberFormat.current = false;
      focusNumberFormat();
    }
    if (returningToResetButton.current) {
      if (returningToResetButton.current === 'edit') focusEditReset();
      else focusAddReset();
      returningToResetButton.current = null;
    }
    const target = returningToFormReset.current;
    if (target) {
      returningToFormReset.current = null;
      if (target === true) focusFormReset();
      else fill.visit(target);
    }
  }, [dialog, busy, form.pending, focusChoices, focusTextSettings, focusAppearance, focusCopyField, focusArrangeFields, focusTabOrder,
    focusCalculation, focusNumberFormat, focusAddReset, focusEditReset, focusFormReset, fill.visit]);
  const widgets = menu === 'design' ? formWidgets.get(pageKey(page.ref)) ?? [] : [];
  const canvasItems = menu === 'design' ? widgets : menu === 'review' || signedEdit ? annotations.filter(isReviewNote) :
    menu === 'links' ? annotations.filter(isPdfLink) : annotations;
  const item = canvasItems.find((entry) => annotationKey(entry.ref) === selected);
  const annotationOwner = item?.subtype === 'free-text' && samePage(item.ref.page, page.ref) ? annotationDraftKey(doc, item) : null;
  const noteDeletionBlocked = useMemo(() => item && (menu === 'marks' || menu === 'object') &&
    protectedAnnotationDeletes(annotations).has(annotationKey(item.ref)), [item, menu, annotations]);
  const canStyleShape = !signedEdit && info.annotateAllowed && item && canMoveAnnotation(item) &&
    (['square', 'circle', 'polygon', 'polyline'].includes(item.subtype) ||
      item.subtype === 'line' && item.linePoints && !item.rotation ||
      item.subtype === 'free-text' && item.intent === 'free-text-callout') &&
    item.strokeWidth > 0 && /^#[a-f0-9]{6}$/i.test(item.color) &&
    !item.measure && (!item.intent || ['polygon-cloud', 'free-text-callout'].includes(item.intent)) && !item.leader && !item.captionEnabled && !item.borderEffect &&
    (!item.lineEndings?.start || item.lineEndings.start === 'none') &&
    (!item.lineEndings?.end || ['none', 'open-arrow'].includes(item.lineEndings.end));
  const stampPositionLocked = item?.subtype === 'stamp' && !canMoveAnnotation(item);
  useLayoutEffect(() => {
    const request = deletedMark.current;
    if (!request || busy || notes.pending) return;
    deletedMark.current = null;
    if (request.menu !== menu || !samePage(request.page, page.ref) || selected || mode !== 'select') return;
    // Deletion can remove dependent notes too. Choose from the refreshed page, not stale object numbers.
    const blocked = protectedAnnotationDeletes(annotations);
    const available = (note) => !note.reply && !note.noView && !note.hidden && !['link', 'popup', 'widget'].includes(note.subtype) &&
      note.rect.width > 0 && note.rect.height > 0 && canMoveAnnotation(note) && !blocked.has(annotationKey(note.ref)) &&
      (menu !== 'marks' || note.subtype === 'stamp' || watermarkMarkup(note));
    const next = annotations.find((note, index) => index >= request.index && available(note)) ?? annotations.findLast(available);
    const key = next ? annotationKey(next.ref) : null;
    setSelected(key);
    setMarkFocus({ key });
    if (next) setReveal({ ...next.rect });
  }, [busy, notes.pending, annotations, menu, mode, page, selected]);
  useLayoutEffect(() => {
    const request = stampReturn.current;
    if (!request || busy || notes.pending) return;
    stampReturn.current = null;
    // The inspector buttons unmount while the revised annotation list loads.
    if (selected === request.selected && document.activeElement === document.body) {
      stampTools.current?.querySelector('button[value="' + request.action + '"]')?.focus({ preventScroll: true });
    }
  }, [busy, notes.pending, selected, item]);
  const editingImages = mode === 'page-images';
  const editingTables = mode === 'page-tables' && allowedTools['page-tables'];
  const imagePage = doc.id + ':' + revision + ':' + page.index;
  const imageScan = editingImages ? imagePage + ':' + imageScanAttempt : null;
  const imageRead = usePdfRequest(imageScan, signal, async (request) => {
    const file = history.cursor === base ? source.file : await workingBlob(history.cursor, request);
    const result = await runPageImages({ file, pageSize: page.size, pageIndex: page.index,
      original: file === source.file ? undefined : source.file }, request, (progress) => {
      if (!request.aborted) setImageScanProgress({ key: imageScan, ...progress });
    });
    return { file, result };
  });
  const imageItems = imageRead.value?.result.images ?? [];
  const retryImageScan = imageRead.error && !['limit', 'signed', 'encrypted', 'inline', 'content', 'page'].includes(imageRead.error);
  const activeImage = imageItems.find((image) => image.id === selected);
  const tableRead = usePdfRequest(editingTables ? imagePage : null, signal, async (request) => {
    const file = await currentSourceFile(request);
    return runPageTables(file, undefined, request);
  });
  const tableItems = tableRead.value?.tables ?? [];
  const activeTable = tableItems.find((item) => item.id === selected);
  const pageSuggestions = detection?.phase === 'review' ? detection.suggestions.filter((entry) => entry.page === page.index + 1) : [];
  const hasRedactionDraft = redactionMarks.length > 0;
  const printForm = menu === 'forms' && info.printAllowed && !form.pending && !hasRedactionDraft &&
    !signedEdit && !info.encrypted && !source.password ? formSnapshot : null;
  const printFields = useMemo(() => screenOnlyFormFields(printForm, pages), [printForm, pages]);
  const screenOnlyCount = useMemo(() => filledScreenOnlyFieldCount(printForm, printFields, fill.drafts, fill.preview),
    [printForm, printFields, fill.drafts, fill.preview]);
  const marked = redactionMarks.some(({ id }) => id === redactionFocus?.id);
  const pageRedactions = menu === 'redaction' ? [
    ...redactionMarks.filter((mark) => mark.page === page.index),
    ...(!marked && redactionFocus?.page === page.index ? [{ ...redactionFocus, candidate: true }] : []),
  ].flatMap((mark) => redactionZones(mark, page).map((zone, index) => ({
    ...zone, id: mark.id + ':' + index, active: mark.id === redactionFocus?.id, candidate: mark.candidate,
  }))) : [];
  const nextTurn = (current, delta) => (current + delta + 360) % 360;

  const drafting = pen.strokes.length > 0;
  const canSaveToFile = globalThis.isSecureContext && typeof globalThis.showSaveFilePicker === 'function' &&
    !signedEdit && !info.encrypted && !source.password && !onSaveEvidenceLayout && !onPrepareEvidenceRevision && !redactionMarks.length;
  const lastEdit = history.undo.at(-1);
  const canDownloadRevision = !signedEdit && !info.encrypted && !source.password &&
    !onSaveEvidenceLayout && !onPrepareEvidenceRevision && !drafting && !hasDraftValues && !redactionMarks.length &&
    lastEdit?.after === history.cursor;
  const canDownloadNativeRevision = canDownloadRevision && doc === sourceDocument.current;
  const canDownloadRotationRevision = canDownloadNativeRevision && info.assembleAllowed && lastEdit.rotationsOnly &&
    pages.some(({ rotation }, index) => rotation !== layout.pages[index]?.rotation);
  const canDownloadTextRevision = canDownloadNativeRevision && allowedTools.text && !history.contentRewritten &&
    lastEdit.textAdditions && !annotationDrafts.size;
  const canDownloadNoteRevision = canDownloadNativeRevision && allowedTools.review && !history.contentRewritten && lastEdit.stickyNote;
  const canDownloadLinkRevision = canDownloadNativeRevision && allowedTools.links && sourceInfo.extractAllowed &&
    !history.contentRewritten && lastEdit.linkPlan;
  const canDownloadCropRevision = canDownloadRevision && allowedTools['page-crop'] && lastEdit.cropRevision?.document === doc;
  const cropRevisionSource = history.cursor === base || canDownloadRotationRevision && lastEdit.cropRotation
    ? { cursor: history.cursor, original: history.cursor === base } : undefined;
  const revisionVerificationLabel = t('正在核对 PDF 修订版…', 'Verifying the PDF revision…');
  const photoPlacement = mode === 'image' ? asset?.placementKey : null;
  const bindPhotoPlacement = useCallback((button) => {
    placementButton.current = button;
    if (!button || signal.aborted) return;
    if (enteredPlacement.current === photoPlacement && document.activeElement !== document.body) return;
    // Transfer focus at mount. A later frame could override the user's next Tab.
    enteredPlacement.current = photoPlacement;
    button.focus();
  }, [photoPlacement, signal]);
  const showingWorkbook = tableWorkspace?.visible;
  const canFind = allowedTools['find-text'] && !showingWorkbook && !busy && !drafting && !photoPlacement && !mobilePages && !hasRedactionDraft;
  useEffect(() => {
    if (findOpen && !canFind) {
      setFindOpen(false);
      setShownLayer(null);
      setReveal((previous) => previous?.findSegments ? null : previous);
    }
  }, [findOpen, canFind]);
  function openFind() {
    setToolsOpen(false);
    setFindOpen(true);
    focusFindInput();
    findInput.current?.select();
  }
  // The workspace consumes Ctrl+K before editor key handlers and signals the active document.
  const previousFind = useRef(findSignal);
  const handleFindRequest = useEffectEvent(() => { if (canFind) openFind(); });
  useEffect(() => {
    if (findSignal === previousFind.current) return;
    previousFind.current = findSignal;
    handleFindRequest();
  }, [findSignal]);
  function closeFind() {
    setFindOpen(false);
    setShownLayer(null);
    setReveal((previous) => previous?.findSegments ? null : previous);
    focusFindTrigger();
  }
  const toolFinder = usePdfToolFinder(!showingWorkbook && !busy && !drafting && !dialog);
  const initialActionOpened = useRef(false);
  const initialReplacementApplied = useRef(false);
  const [headingTrigger, focusHeadingTrigger] = useFocusRequest();
  const [printedTrigger, focusPrintedTrigger] = useFocusRequest();
  const [transferTrigger, focusTransferTrigger] = useFocusRequest();
  const [outlineAttempt, setOutlineAttempt] = useState(0);
  const bookmarkOutline = usePdfValue(menu === 'bookmarks' ? [doc.id, revision, outlineAttempt].join(':') : null,
    () => doc.outline.get(), doc.id);
  const review = useReviewSession(doc, revision, pages, menu === 'review');
  const hasReviewDraft = review.pending.length > 0;
  const hasUnplacedText = Boolean(pageText.value.trim());
  const hasAnnotationDraft = annotationDrafts.size > 0;
  const annotationInput = useRef(null);
  const resumeAnnotation = useRef(null);
  useLayoutEffect(() => {
    if (!resumeAnnotation.current || dialog) return;
    // The destination page may still be loading its annotations.
    if (menu === 'object' && notes.pending) return;
    if (menu === 'object' && annotationOwner === resumeAnnotation.current) annotationInput.current?.focus();
    resumeAnnotation.current = null;
  }, [annotationOwner, dialog, menu, notes.pending]);
  const detachedAnnotationDrafts = [...annotationDrafts].filter(([key, entry]) =>
    entry.document !== doc || !pages.some(({ ref }) => samePage(entry.page.ref, ref)) ||
    (samePage(entry.page.ref, page.ref) && notes.value && !annotations.some((note) =>
      note.subtype === 'free-text' && annotationDraftKey(doc, note) === key)));
  const annotationDetached = hasAnnotationDraft && detachedAnnotationDrafts.length === annotationDrafts.size;
  const detachedAnnotationMessage = t('当前 PDF 版本中已找不到原标注。', 'The original annotation is unavailable in this PDF version.');
  const [wideLayout, setWideLayout] = useState(() => matchMedia('(min-width: 1440px)').matches);
  const [showPanel, setShowPanel] = useState();
  const [panelToggle, focusPanelToggle] = useFocusRequest();
  const panelId = useId();
  useEffect(() => {
    const query = matchMedia('(min-width: 1440px)');
    const sync = () => setWideLayout(query.matches);
    query.addEventListener('change', sync);
    return () => query.removeEventListener('change', sync);
  }, []);
  const panelLabel = allowedTools.review ? t('批注与标记', 'Comments and markup') : t('页面', 'Pages');
  const canShowPanel = !menu && !hasReplacementDraft && !detachedAnnotationDrafts.length && (allowedTools.review || allowedTools.pages);
  const showSuggestions = canShowPanel && (showPanel ?? wideLayout);
  const hasInspector = Boolean(menu || hasReplacementDraft || detachedAnnotationDrafts.length);
  const pendingDraft = drafting || hasReviewDraft || hasDraftValues || hasRedactionDraft || hasReviewNoteDraft || hasReplacementDraft;
  const otherDraft = pendingDraft || hasUnplacedText;
  const recoveryIncomplete = otherDraft || hasAnnotationDraft;
  const recoveryAnnotations = useMemo(() => checkpointAnnotationDrafts(annotationDrafts, doc), [annotationDrafts, doc]);
  useLayoutEffect(() => {
    onDirty(pendingEdits || pendingDraft || hasAnnotationDraft, pages.length, { annotationDraft: hasAnnotationDraft, annotationDetached });
  }, [pendingEdits, pendingDraft, hasAnnotationDraft, annotationDetached, pages.length]);
  // Protect typed text on close and reload without marking the PDF modified before placement succeeds.
  const guardDraft = source.onEditorDraftChange;
  useLayoutEffect(() => {
    if (!guardDraft || !recoverableEditPending && !hasUnplacedText) return;
    guardDraft(true);
    return () => guardDraft(false);
  }, [recoverableEditPending, hasUnplacedText, guardDraft]);
  const recoveryPage = page.index + 1;
  const publishRecoveryView = useEffectEvent(() => onRecoveryView?.({ page: recoveryPage }));
  useEffect(() => { publishRecoveryView(); }, [recoveryPage]);
  const publishRecoveryDraft = useEffectEvent(() => onRecoveryPending?.({ annotationDrafts: recoveryAnnotations.items }));
  useLayoutEffect(() => {
    const changedAnnotations = annotationDrafts !== recoveredDrafts && (annotationDrafts.size || recoveredDrafts?.size);
    if (!changedAnnotations && !otherDraft && !recoveryDraftSeen.current) return;
    recoveryDraftSeen.current = true;
    publishRecoveryDraft();
  }, [otherDraft, annotationDrafts, recoveredDrafts]);
  const recoveryAllowed = Boolean(onRecoveryCopy && !info.encrypted && !source.password && source.file.size <= pdfCopyByteLimit &&
    (history.cursor === base || canRecoverEdits && !signedEdit));
  const recoveryReady = !alternate || previewRequest.ready || Boolean(previewRequest.error) || history.cursor === base;
  const publishRecoveryCopy = useEffectEvent((file, dirty, incomplete, annotationDrafts, signal) =>
    onRecoveryCopy?.(file, { page: recoveryPage, dirty, incomplete, annotationDrafts, signal }));
  const checkpointRecovery = useEffectEvent(async (scope) => {
    const cursor = history.cursor;
    let copy = recoveryCopy.current;
    if (copy?.doc !== doc || copy.revision !== revision || copy.cursor !== cursor) {
      recoveryCopy.current = null;
      const file = cursor === base ? source.file : new File([
        await workingBlob(cursor, scope, { previewBlob: previewRequest.blob, byteLimit: pdfCopyByteLimit }),
      ], info.name, { type: 'application/pdf' });
      scope.throwIfAborted();
      if (editor.document !== doc || !file.size || file.size > pdfCopyByteLimit) return;
      recoveryCopy.current = copy = { doc, revision, cursor, file };
    }
    const incomplete = otherDraft || !recoveryAnnotations.complete;
    scope.throwIfAborted();
    await publishRecoveryCopy(copy.file, pendingEdits, incomplete, recoveryAnnotations.items, scope);
  });
  useEffect(() => {
    if (!recoveryAllowed || !recoveryReady || !revision && !recoveryDraftSeen.current || busy || lock.current) return;
    const controller = new AbortController();
    recoveryController.current = controller;
    const scope = AbortSignal.any([signal, controller.signal]);
    void checkpointRecovery(scope).catch(() => {
      // A failed background write leaves the editor's unsaved-changes protection in place.
    }).finally(() => {
      if (recoveryController.current === controller) recoveryController.current = null;
    });
    return () => controller.abort();
  }, [doc, revision, history.cursor, pendingEdits, busy, signal, recoveryAllowed, recoveryReady, otherDraft, recoveryAnnotations, recoveryAttempt]);
  useEffect(() => {
    if (!toolsOpen || showingWorkbook) return;
    const closeTools = () => setToolsOpen(false);
    function dismiss(event) {
      if (!toolbar.current?.contains(event.target)) closeTools();
    }
    window.addEventListener('pointerdown', dismiss);
    window.addEventListener('resize', closeTools);
    return () => {
      window.removeEventListener('pointerdown', dismiss);
      window.removeEventListener('resize', closeTools);
    };
  }, [toolsOpen, showingWorkbook]);
  useImperativeHandle(shortcutsRef, () => showingWorkbook ? null : () => {
    const labels = { v: t('选择', 'Select'), t: t('加文字', 'Add text'), h: t('荧光标记', 'Highlight text'),
      p: t('画笔', 'Pen'), r: t('矩形', 'Rectangle') };
    const marks = !signedEdit && info.annotateAllowed && allowedTools.select;
    return [
      [t('视图', 'View'), [
        [t('放大 PDF', 'Zoom in'), 'Ctrl / ⌘ + +'], [t('缩小 PDF', 'Zoom out'), 'Ctrl / ⌘ + −'],
        [t('页面缩放', 'Page zoom') + ' · 100%', 'Ctrl / ⌘ + 0'],
        [t('上一页', 'Previous page'), 'Page Up'], [t('下一页', 'Next page'), 'Page Down'],
      ]],
      [t('PDF 工具', 'PDF tools'), [
        ...Object.entries(toolShortcuts).filter(([, id]) => allowedTools[id]).map(([key]) => [labels[key], key.toUpperCase()]),
        [t('下载 PDF', 'Download PDF'), 'Ctrl / ⌘ + S'],
        ...(info.printAllowed ? [[t('打印 PDF', 'Print PDF'), 'Ctrl / ⌘ + P']] : []),
      ]],
      [t('页面上的标注', 'Page annotations'), marks ? [
        ...(info.extractAllowed ? [[t('复制', 'Copy'), 'Ctrl / ⌘ + C'], [t('剪切', 'Cut'), 'Ctrl / ⌘ + X'],
          [t('粘贴', 'Paste'), 'Ctrl / ⌘ + V'], [t('创建副本', 'Duplicate'), 'Ctrl / ⌘ + D']] : []),
        [t('删除选中的标注', 'Delete selected annotation'), 'Delete / Backspace'],
      ] : []],
    ];
  });
  const downloadShortcut = useEffectEvent(() => { void download(); });
  const printShortcut = useEffectEvent(() => { void deliver('print'); });
  const zoomShortcut = useEffectEvent((event) => {
    const larger = event.key === '+' || event.key === '=';
    if (!larger && (event.shiftKey || !['-', '0'].includes(event.key))) return false;
    // The zoom buttons and shortcuts share fit-mode rounding and the paper centre.
    const steps = canvasZoomSteps(fit, zoom, canvasScale);
    const factor = event.key === '0' ? 1 : larger ? steps.larger : steps.smaller;
    event.preventDefault();
    if (factor) changeZoom('actual', factor);
    return true;
  });
  useEffect(() => {
    if (showingWorkbook) return;
    function key(event) {
      if (event.defaultPrevented || isCompositionKey(event) || window.document.querySelector('dialog[open]')) return;
      if (event.key === 'Escape' && toolsOpen) {
        event.preventDefault();
        setToolsOpen(false);
        focusToolsToggle();
        return;
      }
      const command = (event.ctrlKey || event.metaKey) && !event.altKey;
      const letter = event.key.toLowerCase();
      if (command && !event.shiftKey && (letter === 'f' || letter === 'k' && findSignal === undefined) && canFind) {
        event.preventDefault();
        if (!event.repeat) openFind();
        return;
      }
      if (command && !event.shiftKey && letter === 's') { event.preventDefault(); if (!event.repeat) downloadShortcut(); return; }
      if (command && !event.shiftKey && letter === 'p') {
        event.preventDefault(); if (!event.repeat && info.printAllowed && !drafting && !busy) printShortcut(); return;
      }
      if (event.target.isContentEditable || event.target.closest?.('input, textarea, select, [contenteditable=true]')) return;
      const canvasActive = !busy && !drafting && !toolsOpen && !mobilePages && !photoPlacement &&
        (event.target === document.body || event.target.closest?.('.pdf-editor'));
      if (canvasActive && command && zoomShortcut(event)) return;
      if (canvasActive && !command && !event.altKey && !event.shiftKey && !event.repeat && !redactionMarks.length) {
        if ((event.key === 'PageUp' || event.key === 'PageDown') && !event.target.closest?.('.edit-inspector, .edit-pages')) {
          event.preventDefault();
          const target = pages[page.index + (event.key === 'PageUp' ? -1 : 1)];
          if (target) pick(target);
          return;
        }
        const shortcut = toolShortcuts[letter];
        if (shortcut && allowedTools[shortcut]) {
          event.preventDefault();
          if (letter === 'h') openMark('highlight');
          else if (letter === 't') addPageText();
          else if (letter === 'v') chooseMode('select', 'object');
          else if (letter === 'r') drawShape('square');
          else chooseMode('ink');
          return;
        }
      }
      if (selectionShortcut(event) || annotationShortcut(event)) return;
      if (event.key === 'Escape' && photoPlacement) {
        event.preventDefault();
        if (!busy) cancelImagePlacement();
        return;
      }
      if (event.key === 'Escape' && mode === 'forms' && (signedEdit || !info.annotateAllowed)) return;
      if (event.key === 'Escape' && menu === 'links' && mode !== 'link-select') { chooseLinkMode('link-select'); return; }
      if (event.key === 'Escape' && mode !== 'select' && !drafting) {
        const panel = ['certificate-sign', 'review', 'redaction'].includes(menu) ? menu :
          mode === 'form-place' ? 'design' : signedEdit ? null : 'object';
        chooseMode('select', panel);
        return;
      }
      if (command && (letter === 'z' || letter === 'y')) {
        event.preventDefault();
        if (drafting) {
          if (letter === 'z' && !event.shiftKey) setPen((prior) => ({ ...prior, strokes: prior.strokes.slice(0, -1) }));
          return;
        }
        void stepHistory(letter === 'y' || event.shiftKey ? 'redo' : 'undo');
      }
    }
    window.addEventListener('keydown', key);
    return () => window.removeEventListener('keydown', key);
  }, [history, mode, menu, doc, page, drafting, busy, fill.drafts, info.printAllowed, info.annotateAllowed, redactionMarks, showingWorkbook,
    toolsOpen, focusToolsToggle, photoPlacement, mobilePages, canFind, findSignal, focusFindInput, textSelection]);

  async function run(task, label = t('正在应用修改…', 'Applying changes…'), onFailure, nativeEdit = false) {
    if (lock.current || signal.aborted) return;
    // A native edit publishes a new revision and clears this revision's redaction marks.
    if (nativeEdit && hasRedactionDraft) { reviewRedaction(); return; }
    lock.current = true;
    const interruptedRecovery = recoveryController.current;
    interruptedRecovery?.abort();
    setBusy(label);
    // Only edits can offer a reload. Save and export have separate ownership of their output.
    const canOfferReload = nativeEdit && recoveryAllowed && canRecoverEdits && Boolean(source.reloadRecoveryCopy);
    if (canOfferReload) setRecoverableEditPending(true);
    const recoveryTimer = canOfferReload ? setTimeout(() => {
      if (!signal.aborted) setOfferRecovery(true);
    }, 8_000) : undefined;
    try { return await task(); }
    catch (error) {
      if (!signal.aborted && error.name !== 'AbortError') {
        let message = error.message;
        if (error instanceof FreeTextFitError) message = error.issue === 'glyphs' ?
          [error.field, t('当前 PDF 字体无法显示「{characters}」。', 'The PDF font cannot draw “{characters}”.', { characters: error.detail })].filter(Boolean).join(' — ') :
          t('这一页放不下整段文字。请加宽文本框或减小字号。', 'The full text will not fit on this page. Widen the box or reduce the font size.');
        else if (isSharedFreeTextAppearanceError(error)) message = error.workingCopyLimit ?
          t('编辑此文本框需要不超过 {limit} MiB 的工作副本。已输入的文字仍保留在草稿中。',
            'To edit this text box, the working copy must be {limit} MiB or smaller. Any typed text is kept in your draft.',
            { limit: formatNumber(error.workingCopyLimit / (1024 * 1024)) }) :
          t('无法安全更新此文本框。已输入的文字仍保留在草稿中。',
            'The text box could not be updated safely. Any typed text is kept in your draft.');
        if (onFailure) onFailure(message);
        else report(message === error.message ? <FailureMessage failure={error} /> : message, true);
      }
    }
    finally {
      clearTimeout(recoveryTimer);
      lock.current = false;
      if (!signal.aborted) {
        setBusy('');
        if (canOfferReload) {
          setRecoverableEditPending(false);
          setOfferRecovery(false);
        }
        if (interruptedRecovery) setRecoveryAttempt((previous) => previous + 1);
      }
    }
  }
  const guarded = (job) => cancellable(job, signal);
  async function matchingAnnotationDrafts(previous, next, nextPages, resizedNote, entries = annotationDrafts) {
    const reads = new Map();
    const retained = [];
    for (const [key, entry] of entries) {
      if (entry.document !== previous) continue;
      const resizeSource = resizedNote?.before;
      const wasResized = resizeSource && samePage(resizeSource.ref.page, entry.note.ref.page) &&
        annotationKey(resizeSource.ref) === annotationKey(entry.note.ref) && resizeSource.nm === entry.note.nm;
      if (!wasResized && entry.note.ref.kind !== 'objectNumber') continue;
      const expectedRef = wasResized ? resizedNote.after.ref : entry.note.ref;
      const target = nextPages.find((page) => samePageGeometry(entry.page, page));
      if (!target) continue;
      const pageId = pageKey(target.ref);
      if (!reads.has(pageId)) reads.set(pageId, await guarded(next.page(target.ref).annotations.list()).catch(() => null));
      signal.throwIfAborted();
      const owners = reads.get(pageId)?.annotations.filter(({ ref }) =>
        samePage(ref.page, expectedRef.page) && annotationKey(ref) === annotationKey(expectedRef));
      if (owners?.length !== 1) continue;
      const note = owners[0];
      const expected = wasResized ? { ...entry.note, ref: expectedRef, appearanceBinding: note.appearanceBinding,
        rect: note.rect, box: note.box, modifiedAt: note.modifiedAt } : entry.note;
      if (JSON.stringify(note) === JSON.stringify(expected)) retained.push({ key, entry, target, note });
    }
    return retained;
  }
  async function refresh(result, index = page.index, focus, { keepFrame = false, reviewNoteDocument = keepFrame ? doc : null,
    resizedNote, appliedAnnotation, preservePageText = false, confirmedEdit } = {}) {
    signal.throwIfAborted();
    const next = editor.document;
    if (result?.annotation?.subtype === 'free-text' && result.annotation.ref.kind === 'objectNumber' &&
        /[\p{Script=Arabic}\p{Script=Hebrew}]/u.test(result.annotation.contents)) {
      createdRtlText.current.set(result.annotation.ref.objectNumber, result.annotation.contents);
    }
    const appliedInPlace = appliedAnnotation && next === doc && !result?.rewrite &&
      result?.annotation?.subtype === 'free-text' && annotationDraftKey(doc, result.annotation) === appliedAnnotation;
    onRecoveryPending?.(appliedInPlace ? {
      annotationDrafts: checkpointAnnotationDrafts(annotationDrafts, doc, appliedAnnotation).items,
      startPdfDraftFallback: true,
    } : undefined);
    const list = result?.layout?.pages ? result.layout : await guarded(next.pages.list());
    const stable = next === doc || focus ? list.pages.find((entry) => samePage(entry.ref, focus ?? page.ref)) : undefined;
    if (reviewNoteDocument && next !== reviewNoteDocument) {
      if (reviewNoteDocument === doc && hasReviewDraft && sameLayout({ pages }, list)) {
        await review.retainReplies(next, (entries) => matchingAnnotationDrafts(doc, next, list.pages, null, entries));
      }
      const retained = await matchingAnnotationDrafts(reviewNoteDocument, next, list.pages, resizedNote);
      if (retained.length) setAnnotationDrafts((current) => {
        const drafts = new Map(current);
        for (const { key, entry, target, note } of retained) {
          const owner = annotationDraftKey(next, note);
          if (current.get(key) !== entry || drafts.has(owner)) continue;
          drafts.delete(key);
          drafts.set(owner, { ...entry, document: next, page: target, note });
        }
        return drafts;
      });
      setReviewNoteDraft((draft) => {
        if (draft?.document !== reviewNoteDocument) return draft;
        const target = list.pages.find((entry) => samePageGeometry(draft.page, entry));
        return target ? { ...draft, document: next, page: target } : draft;
      });
    }
    // Resolve parked ranges before publishing the new document and its revision together.
    if (!preservePageText || !sameLayout({ pages }, list)) {
      const drafts = confirmedEdit && await remainingTextDrafts(confirmedEdit, next, sameLayout({ pages }, list) ? list.pages : null, signal);
      setReplacementSession((prior) => ({ id: prior.id + 1, drafts }));
    }
    setFrameTransition(keepFrame && next !== doc ? { before: doc, after: next, revision: revision + 1 } : null);
    setDoc(next);
    setPages(list.pages);
    setRef((stable ?? list.pages[Math.min(index, list.pages.length - 1)]).ref);
    setRedactionMarks([]);
    setRedactionFocus(null);
    setRevision((value) => value + 1);
    return list.pages;
  }
  function recordEdit(result, { fieldKeys, resetDrafts, appliedDrafts, formRewrite, pageHistory, pageLayout = false, pageRotation = false, preservesPageRefs = false,
    keepReviewNote, keepFrame, preservePageText, resizedNote, stampPlacement, contentRewrite = false, addStickyNote = false, linkPlan, cropReview, cropRotation } = {}) {
    const { meta, rewrite, operations, annotation } = result ?? {};
    const after = result ? Symbol('PDF edit') : history.cursor;
    void editor.discardRewrites(history.redo.map((entry) => entry.rewrite).filter(Boolean));
    setHistory((past) => {
      const expired = past.undo.findLastIndex((entry) => entry.rewrite && !editor.hasRewrite(entry.rewrite));
      const retained = past.undo.slice(expired + 1).slice(1 - editHistoryLimit);
      const change = rewrite ? { rewrite, formRewrite, preservesPageRefs, keepReviewNote, keepFrame, resizedNote } : operations?.length ? { operations } : meta?.undoable && meta.opId ? { id: meta.opId } :
        !result && resetDrafts?.size ? { draftsOnly: true } : null;
      const prior = past.undo.at(-1);
      const layoutOnly = !rewrite && (pageLayout || !result) && (past.cursor === base || prior?.layoutOnly);
      const rotationsOnly = !rewrite && pageRotation && (past.cursor === base || prior?.rotationsOnly);
      const contentRewritten = contentRewrite || past.contentRewritten;
      const firstEdit = past.cursor === base && !contentRewritten;
      const stickyNote = addStickyNote && change?.id && firstEdit &&
        annotation?.subtype === 'text' && annotation.ref.kind === 'objectNumber' ?
        { ref: annotation.ref, contents: annotation.contents, rect: annotation.rect, draft: addStickyNote } : undefined;
      const textAdditions = change?.id && result?.freeTextPlacement && !contentRewritten &&
        (firstEdit || prior?.textAdditions) && annotation?.ref.kind === 'objectNumber' ?
        [...(firstEdit ? [] : prior.textAdditions), result.freeTextPlacement] : undefined;
      const appendedLinks = change?.id && firstEdit ? linkPlan : undefined;
      const firstRotation = change?.id && firstEdit ? cropRotation : undefined;
      const previousRotation = prior?.after === past.cursor ? prior.cropRotation : undefined;
      const rotation = cropReview && previousRotation?.page === cropReview.change.page ? previousRotation : undefined;
      const appendedCrop = rewrite && cropReview?.cursor === past.cursor && !contentRewritten && (firstEdit || rotation)
        ? { change: cropReview.change, document: cropReview.document, rotation } : undefined;
      return { ...past, cursor: after, redo: [], contentRewritten,
        undo: change ? [...retained, { ...change, before: past.cursor, after, fieldKeys, resetDrafts, appliedDrafts, pageHistory, layoutOnly, rotationsOnly,
          preservePageText, stickyNote, textAdditions, stampPlacement, linkPlan: appendedLinks, cropRotation: firstRotation, cropRevision: appendedCrop,
          beforeContentRewrite: past.contentRewritten, afterContentRewrite: contentRewritten }] : [] };
    });
    return after;
  }
  function derivedEntries(plan, entries) {
    const calculated = calculateFormValues(plan, entries);
    const problem = calculated.review.find(({ issue }) => issue);
    if (problem) throw new Error(formCalculationError(problem, t));
    return calculated.entries;
  }
  function checkedFormValues(entries, plan) {
    if (allowedFields && entries.some(({ ref }) => !allowedFields.has(ref.objectNumber))) {
      throw new Error(t('签名锁定了此字段。', 'This field is locked by a signature.'));
    }
    const derived = derivedEntries(plan, entries);
    return { values: [...entries, ...derived], hasDerivedValues: Boolean(derived.length) };
  }
  async function prepareFormSnapshot(bytes, refs, signal, maxBytes, indexedLists) {
    const { prepareSharedFormAppearances } = await import('./form-shared-appearance.js');
    return prepareSharedFormAppearances(bytes, refs, signal, maxBytes, indexedLists);
  }
  async function commitFormEntries(used, entries, imported = false, plan = calculations, reportWarning) {
    if (!entries.length) return null;
    const { values, hasDerivedValues } = checkedFormValues(entries, plan);
    const formatsAppearance = values.some(({ numberAppearance }) => numberAppearance);
    rotationOnlyHistory.current = false;
    if (!formatsAppearance && !(signedEdit && hasDerivedValues)) {
      const encrypted = info.encrypted && doc.security.state.encryption.state === 'encrypted';
      const canSnapshot = !signedEdit && !onSaveEvidenceLayout && !onPrepareEvidenceRevision &&
        (encrypted || !info.encrypted && !source.password && info.editAllowed);
      const indexedLists = new Set(values.filter(({ value }) => value.selectedIndices !== undefined).map(({ ref }) => ref.objectNumber));
      const snapshot = canSnapshot && await editor.setFormValuesWithSnapshot(values, (...args) => prepareFormSnapshot(...args, indexedLists),
        history.redo.map((entry) => entry.rewrite).filter(Boolean));
      if (snapshot) return finishFormChange(used, values, snapshot, true, { reportWarning });
      return finishFormChange(used, values, await editor.setFormValues(values), imported || hasDerivedValues, { reportWarning });
    }
    const mode = info.encrypted ? 'incremental' : saveMode;
    // Native undo restores the field value but can retain the latest appearance stream.
    const result = await editor.withWorkingCopy(async (copy, priorSize) => {
      const mutation = await editor.setFormValues(values, copy, { allowColor: !signedEdit });
      const bytes = await guarded(copy.download({ mode }));
      if (signedEdit && !await verifySignedSave(editor, source.file, bytes, signedEdit, signal)) {
        throw new Error(t('签名不允许写入这些表单值。', 'The signature does not permit these form changes.'));
      }
      const adoption = await editor.replace(bytes, { undoable: true, priorSize, expectedPages: pages.length });
      return { ...adoption, meta: mutation.meta };
    }, signal, mode);
    return finishFormChange(used, values, result, true, { reportWarning });
  }
  function warnFormFonts(result, reportWarning) {
    if (result?.meta?.missingCharacters?.length) {
      reportWarning(t('部分字符在当前 PDF 字体中无法显示。', 'The PDF font could not draw every character.'), true);
    }
  }
  async function finishFormChange(used, entries, result, scoped, { resetDrafts, reportWarning = report } = {}) {
    for (const entry of entries) if (entry.choiceLabel) choiceLabelFields.current.add(fieldKey(entry));
    if (!signedEdit && !info.encrypted) for (const item of result?.items ?? []) {
      if (item.type !== 'forms.setValue' || !canRepairFilledAlignment(item.field)) continue;
      const { name, value } = item.field;
      const widgets = item.widgets.filter(usesFormTextAlignment);
      if (!widgets.length) continue;
      const key = fieldKey(item.field);
      const previous = filledAlignedText.current.get(key);
      const tracked = previous?.name === name ? previous : { name, widgets: new Map() };
      for (const { ref } of widgets) {
        const widget = annotationKey(ref);
        const values = tracked.widgets.get(widget) ?? new Set();
        values.add(value);
        tracked.widgets.set(widget, values);
      }
      filledAlignedText.current.set(key, tracked);
    }
    const formRewrite = Boolean(result?.rewrite);
    const after = recordEdit(result, { fieldKeys: scoped ? used : undefined, resetDrafts, formRewrite });
    fill.clear(used);
    if (result) await refresh(result, undefined, undefined, { keepFrame: true, preservePageText: true });
    warnFormFonts(result, reportWarning);
    const change = formRewrite ? { rewrite: result.rewrite, formRewrite } : { id: result?.meta?.opId };
    return { ...change, before: history.cursor, after,
      beforeContentRewrite: history.contentRewritten, afterContentRewrite: history.contentRewritten };
  }
  async function readDateRules() {
    const reader = doc === sourceDocument.current ? source.pdf : preview.ready ? preview.pdf : null;
    if (reader) return reader.formDateRules();
    const file = await currentSourceFile(signal);
    signal.throwIfAborted();
    const local = startPdf(file, signal, (submit, retry) => {
      if (retry || !source.password) local.close();
      else submit(source.password);
    });
    try {
      await local.info;
      return await local.formDateRules();
    } finally { local.close(); }
  }
  async function readFormFields(operationSignal) {
    const snapshot = await cancellable(doc.forms.list(), operationSignal);
    if (!snapshot.fields.some(({ kind }) => kind === 'text')) return snapshot;
    let pending = dateRulesByDocument.current.get(doc);
    if (!pending) {
      pending = readDateRules().catch(() => {
        dateRulesByDocument.current.delete(doc);
        signal.throwIfAborted();
        return null;
      });
      dateRulesByDocument.current.set(doc, pending);
    }
    const rules = await pending;
    operationSignal.throwIfAborted();
    if (!rules?.size) return snapshot;
    return { ...snapshot, fields: snapshot.fields.map((field) => {
      const dateRule = dateRuleForField(field, rules);
      return dateRule ? { ...field, dateRule } : field;
    }) };
  }
  async function pendingFormEntries(keys, operationSignal) {
    const used = keys.filter((key) => fill.drafts.has(key));
    if (!used.length) return null;
    const snapshot = formSnapshot && !form.pending ? formSnapshot : await readFormFields(operationSignal);
    const fields = new Map(snapshot.fields.map((field) => [fieldKey(field), field]));
    const entries = used.map((key) => {
      const draft = fill.drafts.get(key);
      const field = fields.get(key);
      if (field?.kind !== 'text' && !(field?.kind === 'combobox' && field.edit)) return draft;
      const { issue, value } = reviewFormText(draft.display, field, true);
      if (issue) {
        const name = fieldLabel(field);
        if (formDateIssues[issue]) {
          const format = formDateLabel(formDateRule(field));
          const [zh, en] = issue === 'date' ? ['日期', 'date'] : issue === 'time' ? ['时间', 'time'] : ['日期和时间', 'date and time'];
          throw new Error(t('请在「{name}」中输入有效{type}，格式为 {format}。', 'Enter a valid {type} for “{name}” in {format} format.', { name, format, type: t(zh, en) }));
        }
        if (issue === 'number') throw new Error(t('请在「{name}」中输入有效的数字。', 'Enter a valid number for “{name}”.', { name }));
        if (issue === 'range') {
          const range = formNumberRange(formNumberRule(field), t);
          throw new Error(t('请调整「{name}」的值。{range}。', 'Adjust the value for “{name}”. {range}.', { name, range }));
        }
        throw new Error(issue === 'lines'
          ? t('「{name}」的答案里有换行。请改成单行后再保存。', 'The answer for “{name}” contains a line break. Use one line before saving.', { name })
          : t('「{name}」的答案超过 {limit} 个字符。请缩短后再保存。',
            'The answer for “{name}” exceeds {limit} characters. Shorten it before saving.',
            { name, limit: number(formTextLimit(field)) }));
      }
      return field.kind === 'text' ? formValueDraft(field, value) : draft;
    });
    const plan = snapshot === formSnapshot ? calculations : formCalculations(snapshot, allowedCalculations);
    return { used, entries, plan };
  }
  async function commitValues(keys = [...fill.drafts.keys()], reportWarning) {
    const pending = await pendingFormEntries(keys, signal);
    if (!pending) return null;
    return commitFormEntries(pending.used, pending.entries, false, pending.plan, reportWarning);
  }
  function openFormDatePicker(field, returnFocus) {
    const picker = formDatePicker(field);
    if (!picker || !allowedTools.forms || form.pending || lock.current || calculations?.targets.has(fieldKey(field))) return;
    setDialog({ type: 'form-date-picker', doc, revision, field, picker, value: fill.value(field), returnFocus });
  }
  function closeFormDatePicker() {
    setDialog(null);
    dialog.returnFocus();
  }
  function applyFormDatePicker(value) {
    if (dialog.doc === doc && dialog.revision === revision && !form.pending && !lock.current) {
      const answer = reviewFormText(value, dialog.field, true);
      if (!answer.issue) fill.change(dialog.field, answer.value);
    }
    closeFormDatePicker();
  }
  function openFormData(fromPanel = false) {
    if (hasRedactionDraft) { reviewRedaction(); return; }
    if (allowedTools['form-data']) setDialog({ type: 'form-data', fromPanel });
  }
  function closeFormData() {
    if (dialog.fromPanel) setReturningToFormTool('form-data');
    setDialog(null);
    if (!dialog.fromPanel) toolFinder.close();
  }
  function openFormReset(fromPanel = false, button = null) {
    if (hasRedactionDraft) { reviewRedaction(); return; }
    if (!allowedTools['form-reset']) return;
    if (!button) chooseMode('forms');
    setDialog({ type: 'form-reset', fromPanel, button });
  }
  function closeFormReset() {
    setDialog(null);
    if (dialog.fromPanel || dialog.button) returningToFormReset.current = dialog.button ?? true;
    else toolFinder.close();
  }
  function applyFormReset(picked, onFailure) {
    if (!allowedTools['form-reset'] || form.pending || !formSnapshot || resetScope?.missing.length || resetError) return;
    return run(async () => {
      const reviewed = new Map(picked.map((row) => [row.key, row.radioTarget]));
      const used = [...reviewed.keys()];
      if (resetScope?.keys && used.some((key) => !resetScope.keys.has(key))) return;
      const current = formResetReview(formSnapshot.fields, fill.drafts, new Set(used));
      if (current.length !== used.length || current.some((row) => row.issue || !sameRadioResetTarget(reviewed.get(row.key), row.radioTarget))) {
        throw new Error(t('请重新核对当前字段值。', 'Review the current field values again.'));
      }
      const previous = new Map(used.filter((key) => fill.drafts.has(key)).map((key) => [key, fill.drafts.get(key)]));
      const entries = current.filter(({ writes }) => writes).map(({ field, after, radioTarget }) =>
        ({ ...formValueDraft(field, after), radioTarget }));
      const derived = derivedEntries(calculations, entries);
      const result = entries.length ? await editor.withWorkingCopy(async (copy, priorSize) => {
        const mutation = await editor.resetFormValues(entries, copy, { allowColor: !signedEdit, calculated: derived });
        const applied = mutation.items.find(({ type }) => type === 'forms.reset')?.fields ?? [];
        const changed = mutation.items.filter(({ type }) => type === 'forms.setValue').map(({ field }) => field);
        const fields = new Map([...applied, ...changed].map((field) => [fieldKey(field), field]));
        if (applied.length !== entries.length || [...entries, ...derived].some((entry) =>
          !formResetMatches(fields.get(fieldKey(entry)), entry.display, entry.radioTarget))) {
          throw new Error(t('无法确认 PDF 已恢复这些默认值。', 'The restored PDF defaults could not be verified.'));
        }
        let bytes = await guarded(copy.download({ mode: saveMode }));
        if (signedEdit && !await verifySignedSave(editor, source.file, bytes, signedEdit, signal)) {
          throw new Error(t('签名不允许重置这些字段。', 'The signature does not permit resetting those fields.'));
        }
        if (!signedEdit && !info.encrypted) {
          const labels = [...entries, ...derived].filter(({ choiceLabel }) => choiceLabel).map((entry) => fields.get(fieldKey(entry)));
          const resetText = [...fields.values()].filter(canRepairFilledAlignment);
          const aligned = resetText.length && new Set(formSnapshot.widgets.filter(usesFormTextAlignment).map(({ ref }) => annotationKey(ref)));
          const textFields = resetText.flatMap((field) => {
            const widgets = field.widgets.filter(({ ref }) => aligned.has(annotationKey(ref)));
            return widgets.length ? [{ ...field, widgets }] : [];
          });
          if (labels.length || textFields.length) {
            const { repairFormChoiceLabels } = await import('./form-choice-appearance.js');
            bytes = await repairFormChoiceLabels(bytes, labels, { signal, textFields });
          }
        }
        const adoption = await editor.replace(bytes, { undoable: true, priorSize, expectedPages: pages.length });
        return { ...adoption, meta: mutation.meta };
      }, signal, saveMode) : null;
      await finishFormChange(used, [], result, true, { resetDrafts: previous });
      closeFormReset();
      report(t('已重置 {count} 个字段，可以撤销。', 'Reset {count} fields. Undo is available.', { count: used.length }, 'Reset {count} field. Undo is available.'));
    }, undefined, onFailure);
  }
  function openReviewExchange(fromPanel = false) {
    if (hasRedactionDraft) { reviewRedaction(); return; }
    if (allowedTools['review-exchange']) setDialog({ type: 'review-exchange', fromPanel });
  }
  function closeReviewExchange() {
    setDialog(null);
    if (dialog.fromPanel) focusReviewExchange();
    else toolFinder.close();
  }
  function applyReviewExchange(task, onFailure) {
    if (!allowedTools.review) return;
    const verify = signedEdit ? async () => {
      const bytes = await guarded(doc.download({ mode: 'incremental' }));
      if (!await verifySignedSave(editor, source.file, bytes, signedEdit, signal)) {
        throw new Error(t('签名不允许这些批注更改。', 'The signature does not permit these comment changes.'));
      }
    } : undefined;
    return write(() => task(verify), { keepFormDrafts: true, onFailure, done(result) {
      closeReviewExchange();
      report(t('已添加 {count} 条批注。', 'Added {count} comments.', { count: result.count }));
    } });
  }
  function openAttachments(mode = 'list') {
    if (hasRedactionDraft) { reviewRedaction(); return; }
    if (mode === 'add' ? allowedTools['attachment-add'] : allowedTools.attachments) setDialog({ type: 'attachments', mode });
  }
  function closeAttachments() {
    setDialog(null);
    toolFinder.close();
  }
  function currentSourceFile(operationSignal) {
    return history.cursor === base ? source.file : workingBlob(history.cursor, operationSignal);
  }
  function changeAttachments(ops, onFailure) {
    const allowed = ops.every(({ type }) => type.startsWith('annotations.') ? canPinAttachments : canEditAttachments);
    if (!allowed || !ops.length) return;
    const keys = !info.encrypted && ops.filter(({ type }) => type === 'attachments.delete').map(({ ref }) => ref.key);
    return write(async (current) => {
      if (!info.encrypted && ops.every(({ type }) => type === 'attachments.create')) {
        return addDocumentAttachments(editor, ops, pages.length, signal);
      }
      if (!keys?.length) return guarded(current.apply({ ops }));
      const { attachments } = await guarded(current.attachments.list());
      const removing = new Set(keys);
      if (removing.size !== attachments.length || !attachments.every(({ ref }) => removing.has(ref.key))) {
        return guarded(current.apply({ ops }));
      }

      // PDFium can empty a branched name tree but cannot add to it or restore its last branch.
      const snapshot = await guarded(current.download({ mode: 'rewrite', snapshotByteLimit: pdfCopyByteLimit }));
      if (!snapshot.byteLength || snapshot.byteLength > pdfCopyByteLimit) return guarded(current.apply({ ops }));
      const file = new Blob([snapshot], { type: 'application/pdf' });
      const { bytes: withoutIndex } = await runAttachmentObjectTask('remove-nested-embedded-files', { file, target: keys }, signal);
      if (!withoutIndex) return guarded(current.apply({ ops }));

      const pins = ops.filter(({ type }) => type !== 'attachments.delete');
      const bytes = pins.length ? await editor.withDocument(withoutIndex, async (copy) => {
        await guarded(copy.apply({ ops: pins }));
        return guarded(copy.download({ mode: 'rewrite' }));
      }) : withoutIndex;
      return editor.replace(bytes, { undoable: true, priorSize: snapshot.byteLength, expectedPages: pages.length,
        prepare: async (next, layout) => {
          const { attachments } = await guarded(next.attachments.list());
          if (attachments.length) throw new Error(t('无法确认 PDF 已移除所选附件条目。', 'Could not verify removal of the selected PDF attachment entries.'));
          return layout;
        },
      });
    }, { keepFormDrafts: true, onFailure, done: () => setAttachmentsChanged(true) });
  }
  function editAttachmentDetails(target, changes, onFailure) {
    if (!canEditAttachmentDetails || target.kind === 'pin' && !canPinAttachments) return;
    return write(async () => {
      const file = await currentSourceFile(signal);
      const { bytes } = await runAttachmentObjectTask('metadata', { file, target, changes }, signal);
      return editor.replace(bytes, { undoable: true, priorSize: file.size, expectedPages: pages.length });
    }, { keepFormDrafts: true, onFailure });
  }
  function openFormResponses() {
    if (!allowedTools['form-responses']) return;
    if (hasRedactionDraft) { reviewRedaction(); return; }
    setDialog({ type: 'form-responses' });
  }
  async function readCurrentFormResponse(request) {
    const drafts = fill.drafts;
    const snapshot = drafts.size ? await readFormFields(request) : await cancellable(doc.forms.list(), request);
    const calculation = drafts.size ? calculateFormDrafts(formCalculations(snapshot, allowedCalculations), drafts) : undefined;
    return nativeResponseData(snapshot.fields, { maxText: tableWorkbookCodec.maxText, drafts, calculation });
  }
  function openBatchFill() {
    if (!allowedTools['batch-fill']) return;
    if (hasRedactionDraft) { reviewRedaction(); return; }
    setDialog({ type: 'batch-fill' });
  }
  async function batchFillTemplate(operationSignal) {
    const file = history.cursor === base ? source.file : await workingBlob(history.cursor, operationSignal);
    const pending = [];
    if (fill.drafts.size) {
      const { fields } = await cancellable(doc.forms.list(), operationSignal);
      for (const field of fields) {
        const draft = fill.drafts.get(fieldKey(field));
        if (draft) {
          const indices = draft.value.selectedIndices;
          pending.push(indices ? [field.name, draft.display, indices] : [field.name, draft.display]);
        }
      }
    }
    return { file, password: source.password, pending };
  }
  function applyFormData(picked, onFailure) {
    if (!allowedTools.forms || form.pending || !formSnapshot) return;
    return run(async () => {
      const values = picked.map(({ name, incoming }) => [name, incoming]);
      const rows = makeFormDataPlan(formSnapshot.fields, values, fill.drafts);
      const committed = makeFormDataPlan(formSnapshot.fields, values, new Map());
      if (rows.some(({ entry }) => !entry) || committed.some(({ status, entry }) => status !== 'same' && !entry)) {
        throw new Error(t('请重新核对当前字段值。', 'Review the current field values again.'));
      }
      const keys = rows.map(({ key }) => key);
      const writes = committed.filter(({ entry }) => entry);
      if (writes.length) await commitFormEntries(keys, writes.map(({ entry }) => entry), true);
      else fill.clear(keys);
      closeFormData();
      report(t('已应用表单数据。', 'Form data applied.'));
    }, undefined, onFailure);
  }
  function saveValues(keys) {
    setFormError('');
    return run(() => commitValues(keys), undefined, setFormError, true);
  }
  function write(task, details = {}) {
    return run(async () => {
      if (details.beforeCommit) await details.beforeCommit(editor.document);
      if (!details.keepFormDrafts) await commitValues();
      const current = editor.document;
      let result, verifiedRotation;
      try {
        result = await task(current);
      } finally {
        verifiedRotation = details.pageRotation === true && verifiedRotationResult(result, details.directPageRotation);
        rotationOnlyHistory.current &&= verifiedRotation;
      }
      if (!result) return;
      const changedPage = result.insertedPages?.[0] ?? result.replacedPages?.[0];
      const pageHistory = details.pageHistory && {
        ref: changedPage?.ref ?? changedPage ?? details.pageHistory.ref,
        index: details.pageHistory.index,
      };
      const resizedNote = details.resizedNote && result.annotation && { before: details.resizedNote, after: result.annotation };
      const onSource = current === sourceDocument.current;
      const cropRotation = onSource && verifiedRotation ? details.cropRotation : undefined;
      const cropReview = onSource && details.cropReview ? { ...details.cropReview, document: editor.document } : undefined;
      const cursor = recordEdit(result, { ...details, pageHistory, resizedNote, cropRotation, cropReview,
        fieldKeys: details.keepFormDrafts ? details.fieldKeys ?? [] : undefined });
      await refresh(result, details.index, details.focus?.(result), {
        keepFrame: Boolean(result.rewrite && details.keepFrame), reviewNoteDocument: details.keepReviewNote ? current : null,
        preservePageText: details.preservePageText, resizedNote, appliedAnnotation: details.appliedAnnotation, confirmedEdit: details.confirmedEdit,
      });
      if (result.annotationIdentity) {
        const { before, after } = result.annotationIdentity;
        setSelected((previous) => previous === annotationKey(before) ? annotationKey(after) : previous);
      }
      if (details.done) details.done(result, cursor);
      return result;
    }, details.label, details.onFailure, true);
  }
  function keepsPendingDrafts(entry, direction) {
    const expected = direction === 'redo' ? entry?.resetDrafts : entry?.appliedDrafts;
    return entry?.fieldKeys?.every((key) => fill.drafts.get(key) === expected?.get(key));
  }
  function stepHistory(direction, onFailure) {
    const existing = history[direction].at(-1);
    const hadPending = hasDraftValues && !keepsPendingDrafts(existing, direction);
    if (direction === 'redo' && hadPending || !existing && !hadPending) return;
    return run(async () => {
      const entry = hadPending ? await commitValues() : existing;
      if (!entry?.id && !entry?.rewrite && !entry?.operations && !entry?.draftsOnly) return;
      const current = editor.document;
      let result;
      let updated = entry;
      try {
        if (entry.rewrite) editor.swapRewrite(entry.rewrite);
        else if (entry.operations) updated = { ...entry, operations: await reversePdfChanges(doc, entry.operations, signal) };
        else if (!entry.draftsOnly) {
          result = await guarded(doc.apply({ undoOf: entry.id }));
          updated = { ...entry, id: result.meta.opId };
        }
      } finally {
        if (!entry.draftsOnly) rotationOnlyHistory.current &&= verifiedRotationResult(result);
      }
      const other = direction === 'undo' ? 'redo' : 'undo';
      setHistory((previous) => ({
        ...previous, cursor: direction === 'undo' ? entry.before : entry.after,
        contentRewritten: direction === 'undo' ? entry.beforeContentRewrite : entry.afterContentRewrite,
        [direction]: previous[direction].slice(0, -1), [other]: [...previous[other], updated],
      }));
      setSelected(null);
      setTextSelection(null);
      setReveal(null);
      setOverlay(null);
      closeDetection();
      if (entry.resetDrafts) fill.restore(entry.fieldKeys, direction === 'undo' ? entry.resetDrafts : entry.appliedDrafts);
      if (entry.draftsOnly) return;
      const focus = entry.preservesPageRefs ? page.ref : undefined;
      const resizedNote = entry.resizedNote && direction === 'undo' ?
        { before: entry.resizedNote.after, after: entry.resizedNote.before } : entry.resizedNote;
      const nextPages = await refresh(result, undefined, focus, { keepFrame: entry.formRewrite || entry.keepFrame,
        preservePageText: entry.preservePageText, reviewNoteDocument: entry.formRewrite || entry.keepReviewNote ? current : null, resizedNote });
      if (entry.stampPlacement && samePage(entry.stampPlacement.page, page.ref)) {
        revealStamp(direction === 'undo' ? entry.stampPlacement.before : entry.stampPlacement.after);
      }
      const target = entry.pageHistory;
      if (target) return nextPages.find(({ ref }) => samePage(ref, target.ref)) ?? nextPages[Math.min(target.index, nextPages.length - 1)];
    }, undefined, onFailure, true);
  }
  function chooseMode(next, panel = next) {
    // Free text sizing needs embedded glyph metrics. Start the import while
    // the author types, before the placement transaction holds the canvas.
    if (next === 'text' && !navigator.connection?.saveData) void import('fontkit').catch(() => {});
    setFindOpen(false);
    setShownLayer(null);
    setSelected(null);
    setImageError('');
    setMode(next);
    setMenu(panel);
    if (panel !== 'certificate-sign') setCertificateTarget(null);
    setOverlay(null);
    setPan(false);
    setTextSelection(null);
    setReveal(null);
    setPrintedLinkRequest(null);
    setPrintedLinkFocus(null);
    closeDetection();
    if (next !== 'form-place') setPlacingField(null);
    if (!['image', 'table'].includes(next)) setAsset(null);
  }
  function cancelImagePlacement() {
    const active = document.activeElement;
    const restore = photoPlacement && (active === placementButton.current || active === cancelPlacementButton.current);
    chooseMode('select', 'pages');
    if (restore) focusToolsToggle();
  }
  function closePageList() {
    if (!mobilePages) return;
    setMobilePages(false);
    focusPageListToggle();
  }
  function togglePageList(event) {
    if (mobilePages) { closePageList(); return; }
    setToolsOpen(false);
    setMobilePages(true);
    if (event.detail === 0) focusPageListClose();
  }
  function dismissPageList(event) {
    if (!mobilePages || event.defaultPrevented || isCompositionKey(event) || event.key !== 'Escape') return;
    event.preventDefault();
    closePageList();
  }
  function pick(next, fromFind = false) {
    if (drafting) return;
    if (!fromFind) { setFindOpen(false); setShownLayer(null); }
    setRef(next.ref);
    setSelected(null);
    setOverlay(null);
    setTextSelection(null);
    setReveal(null);
    setPrintedLinkRequest(null);
    setPrintedLinkFocus(null);
    setImageError('');
    setTableError('');
  }
  function changeZoom(nextFit, factor) {
    if (nextFit === fit && factor === zoom) return;
    canvasZoom.current?.(nextFit, factor);
    setFit(nextFit);
    setZoom(factor);
  }
  function openBookmark(item) {
    const target = item.target?.destination;
    pick(pages[item.pageNumber - 1]);
    if (target?.kind === 'xyz') {
      setReveal({ x: target.x ?? 0, y: target.y ?? 0, width: 0, height: 0, align: 'start' });
    }
  }
  function chooseLinkMode(next = 'link-select') {
    if (!allowedTools.links) return;
    if (hasRedactionDraft) { reviewRedaction(); return; }
    setLinkError('');
    chooseMode(next, 'links');
  }
  function selectLink(note) {
    setLinkError('');
    setSelected(note ? annotationKey(note.ref) : null);
  }
  function revealLink(row) {
    chooseLinkMode();
    pick(row.source);
    selectLink(row.annotation);
    setReveal({ ...row.annotation.rect });
  }
  function startLink(rects) {
    if (!allowedTools.links || !rects.length) return;
    if (rects.length > 96) {
      setLinkError(t('请将较长的选区分成几段，每次最多链接 96 个文字区域。', 'Split this selection into smaller parts of up to 96 text areas.'));
      return;
    }
    setLinkError('');
    setDialog({ type: 'pdf-link', draft: { action: 'add', page, rects } });
  }
  function linkFromText() {
    startLink(textLinkAreas(textSelection?.segments ?? [], page));
  }
  function findPrintedLinks() {
    if (!printedLinkScope || printedLinks.pending || lock.current) return;
    setLinkError('');
    setPrintedLinkFocus(null);
    setPrintedLinkRequest({ scope: printedLinkScope, sequence: ++printedLinkSequence.current });
  }
  function showPrintedLink(address) {
    if (!printedLinkKey || !printedLinks.value?.addresses?.includes(address)) return;
    setPrintedLinkFocus({ key: printedLinkKey, rect: address.rect });
    setReveal({ ...address.rect });
  }
  function addPrintedLinks(chosen) {
    if (!printedLinkKey || !chosen.length || !chosen.every((address) => printedLinks.value?.addresses?.includes(address))) return;
    const ops = chosen.map(({ text, href, rect }) => ({ type: 'annotations.create', page: page.ref,
      data: { subtype: 'link', rect, contents: text, target: { kind: 'uri', uri: href } } }));
    const linkPlan = page.ref.kind === 'objectNumber' ? {
      page: page.ref.objectNumber,
      links: chosen.map(({ text, href, pdfRect: { left, bottom, right, top } }) => ({ text, href, rect: [left, bottom, right, top] })),
    } : undefined;
    setLinkError('');
    return write(() => guarded(doc.apply({ ops })), {
      keepFormDrafts: true, onFailure: setLinkError, focus: () => page.ref, linkPlan,
      done() {
        chooseLinkMode();
        focusPrintedLinkTrigger();
        report(t('已添加所选链接。', 'Selected links added.'));
      },
    });
  }
  function showLink(action, row) {
    if (!row || !allowedTools.links || action !== 'preview' && !canChangePdfLink(row.annotation)) return;
    setLinkError('');
    setDialog({ type: 'pdf-link', draft: { action, row, page: row.source } });
  }
  function closeLink() {
    if (busy) return;
    const existing = dialog.draft.row;
    setDialog(null);
    setLinkError('');
    if (existing && canChangePdfLink(existing.annotation)) focusLinkEdit();
    else focusLinkHint();
  }
  function moveLink(note, rect) {
    if (!allowedTools.links || !canChangePdfLink(note) || !linkGeometry.value) return;
    const [within] = textLinkAreas([{ rect }], page);
    if (!within) return;
    const key = annotationKey(note.ref);
    const options = { keepFormDrafts: true, onFailure: setLinkError };
    if (!linkGeometry.value.has(key)) return write(() => guarded(currentPage().annotations.update(note.ref, { rect: within })), options);
    return write(async () => {
      const file = await currentSourceFile(signal);
      const pdfRect = (area) => {
        const { left, bottom, right, top } = pdfRectOf(area, page.pdfCropBox);
        return [left, bottom, right, top];
      };
      const { bytes } = await runLinkGeometry('move', { file, key, index: page.index, previous: pdfRect(note.rect), next: pdfRect(within) }, signal);
      return editor.replace(bytes, { undoable: true, priorSize: file.size, expectedPages: pages.length });
    }, options);
  }
  function storeLink(patch) {
    const { action, row, page: sourcePage, rects } = dialog.draft;
    if (!allowedTools.links || row && !canChangePdfLink(row.annotation)) return;
    const ops = action === 'add' ? rects.map((rect) => ({ type: 'annotations.create', page: sourcePage.ref,
      data: { subtype: 'link', rect, ...patch } })) :
      action === 'remove' ? [{ type: 'annotations.delete', ref: row.annotation.ref }] :
        [{ type: 'annotations.update', ref: row.annotation.ref, patch }];
    setLinkError('');
    return write(() => guarded(doc.apply({ ops })), { keepFormDrafts: true, onFailure: setLinkError,
      focus: () => sourcePage.ref, done(result) {
        setDialog(null);
        const updated = result.items[0]?.annotation;
        chooseLinkMode();
        if (updated) {
          selectLink(updated);
          setReveal({ ...updated.rect });
        }
        focusLinkHint();
        report(action === 'remove' ? t('链接已删除。', 'Link removed.') : t('链接已保存。', 'Link saved.'));
      } });
  }
  function pickNote(note) {
    if (quickReview) setTextSelection(null);
    if (note && (signedEdit && !isReviewNote(note) || note.subtype === 'widget' && !info.editAllowed)) return;
    setSelected(note ? annotationKey(note.ref) : null);
    if (note && !['marks', 'design', 'review'].includes(menu)) {
      setMenu(isReviewNote(note) ? 'review' : 'object');
    }
  }
  function pickListedNote(note) {
    pickNote(note);
    if (note?.rect) setReveal({ ...note.rect });
  }
  const currentPage = () => editor.document.page(page.ref);
  function changeNote(note, patch, options) {
    return write(() => guarded(currentPage().annotations.update(note.ref, patch)), options);
  }
  function applyShapeAppearance(patch, onFailure) {
    const note = dialog.note;
    if (!canStyleShape || annotationKey(note.ref) !== selected || !samePage(note.ref.page, page.ref)) return;
    return write(() => guarded(currentPage().annotations.update(note.ref, patch)), {
      keepFormDrafts: true, keepReviewNote: true, onFailure,
      done: () => { clearModal(); setMarkFocus({ key: selected }); },
    });
  }
  function moveNote(note, rect, resizing, pendingMove) {
    if (note.subtype === 'widget') {
      if (!info.editAllowed) return;
      setFormError('');
      return write((current) => guarded(current.forms.updateWidget(note.ref, { rect })), { onFailure: setFormError });
    }
    if (resizing && note.subtype === 'free-text' && canFitFreeText(note)) {
      return write(() => editor.resizeFreeText(page, note, rect, annotationAppearanceOptions()), {
        keepReviewNote: true, keepFrame: true, preservesPageRefs: true, resizedNote: note,
      });
    }
    // A rect update already translates ink strokes. Supplying new points as well is a conflicting edit.
    if (pendingMove) {
      return write(async (current) => {
        const target = await pendingMove;
        if (!target || current !== doc) return;
        return guarded(current.page(note.ref.page).annotations.update(note.ref, { rect: target }));
      }, { keepFormDrafts: true });
    }
    return changeNote(note, { rect });
  }
  function selectImage(image, scroll = false) {
    setImageError('');
    setSelected(image?.id ?? null);
    if (scroll && image) setReveal({ ...image.rect });
  }
  function changePageImage(image, action, patch = {}) {
    if (!imageRead.value?.file) return;
    setImageError('');
    return write(async () => {
      const file = hasDraftValues ? await workingBlob() : imageRead.value.file;
      const result = await runPageImages({ file, pageIndex: page.index, pageSize: page.size,
        original: file === source.file ? undefined : source.file, change: { image, action, ...patch } }, signal);
      const { rewrite } = await editor.replace(result.bytes, { undoable: true, priorSize: file.size });
      return { rewrite, selection: result.selected };
    }, { onFailure: (reason) => {
      const message = pageImageIssue(reason, t);
      setImageError(message);
      if (action === 'replace') setDialog((current) => current?.type === 'page-image-photo' ? { ...current, error: message } : current);
    }, done: (result) => {
      if (action === 'replace') clearModal();
      setSelected(result.selection ?? null);
    } });
  }
  function changeAnnotationDraft(key, draft, note) {
    if (!draft && annotationDrafts.has(key)) {
      onRecoveryPending?.({ annotationDrafts: checkpointAnnotationDrafts(annotationDrafts, doc, key).items });
    }
    setAnnotationDrafts((previous) => {
      if (!draft && !previous.has(key)) return previous;
      const next = new Map(previous);
      if (draft) next.set(key, { document: doc, page, note, draft });
      else next.delete(key);
      return next;
    });
  }
  function annotationAppearanceOptions() {
    const ordinary = !signedEdit && !info.encrypted && !source.password && !onSaveEvidenceLayout && !onPrepareEvidenceRevision;
    return {
      prepareSharedAppearance: ordinary ? prepareFreeTextAppearance : undefined,
      appearanceSource: revision === 0 && !hasDraftValues && editor.document === doc && !editor.originalRevision ? inputFile : undefined,
      discard: history.redo.map(({ rewrite }) => rewrite).filter(Boolean),
    };
  }
  function changeText(note, draft) {
    if (editor.document !== doc || !samePage(note.ref.page, page.ref)) return;
    const key = annotationDraftKey(doc, note);
    return write(() => editor.changeFreeText(page, note, draft, annotationAppearanceOptions()), {
      keepFormDrafts: true,
      keepReviewNote: true,
      keepFrame: true,
      preservesPageRefs: true,
      appliedAnnotation: key,
      done: () => changeAnnotationDraft(key, null),
    });
  }
  function deleteAnnotation(note, details) {
    return write(async (current) => {
      if (current !== doc || !samePage(note.ref.page, page.ref)) return;
      const target = current.page(note.ref.page).annotations;
      const { annotations } = await guarded(target.list());
      const key = annotationKey(note.ref);
      const active = annotations.find((item) => annotationKey(item.ref) === key);
      if (!active || active.subtype !== note.subtype || active.nm !== note.nm) return;
      if (protectedAnnotationDeletes(annotations).has(key)) throw new Error(t(...linkedAnnotationLocked));
      return guarded(target.delete(active.ref));
    }, { ...details, keepFormDrafts: true });
  }
  function selectCreatedMark(annotation, pasteOrigin) {
    chooseMode('select', 'object');
    if (!annotation) return;
    const key = annotationKey(annotation.ref);
    setSelected(key);
    setMarkFocus({ key, pasteOrigin });
  }
  function deleteNote(note, keyboard = false) {
    const key = annotationDraftKey(doc, note);
    return deleteAnnotation(note, { done: () => {
      if (keyboard) deletedMark.current = { menu, page: page.ref, index: annotations.indexOf(note) };
      setSelected(null);
      changeAnnotationDraft(key, null);
    } });
  }
  function openMark(kind) {
    if (!allowedTools.review) return;
    if (kind === 'text') {
      if (quickReview && textSelection && !hasReviewNoteDraft) noteOnSelection();
      else chooseReview('review-note');
      return;
    }
    setMarkStyle((previous) => ({ kind, request: previous.request + 1 }));
    chooseReview('review-text');
    if (quickReview && textSelection) setTextSelection(textSelection);
  }
  const canReplaceSelection = allowedTools.replace && info.extractAllowed && (quickReview || mode === 'review-text') &&
    textSelection && replacementLines(page, textSelection);
  function openTextReplacement() {
    chooseMode('replace-text', 'replace');
    if (canReplaceSelection) setTextSelection({ ...textSelection, fromToolbar: true });
  }
  async function copyOriginalText() {
    if (!info.extractAllowed || !textSelection?.count) return;
    const previous = markClipboard.current;
    try {
      await copyText(async () => {
        const snapshot = await doc.page(page.ref).text.get();
        const text = cleanScriptSpacing(snapshot, textLayout.value, textSelection);
        signal.throwIfAborted();
        if (!text) throw new Error('No text in selection.');
        return text;
      }, { allowFallback: () => !signal.aborted });
      if (signal.aborted) return;
      // Pasting after a text copy must not duplicate the last copied annotation.
      if (markClipboard.current === previous) markClipboard.current = null;
      report(t('已复制。', 'Copied.'));
    } catch {
      if (!signal.aborted) report(t('无法写入剪贴板。请重试复制。', 'Clipboard access is unavailable. Try copying again.'), true);
    }
  }
  const selectionShortcut = useEffectEvent((event) => {
    if (!textSelection?.count || (!quickReview && mode !== 'review-text') || pan || busy || toolsOpen || mobilePages ||
        event.shiftKey || event.altKey || (event.target !== document.body && !event.target.closest?.('.pdf-editor'))) return;
    if (event.key === 'Escape' && quickReview) {
      event.preventDefault();
      setTextSelection(null);
      return true;
    }
    if (!(event.ctrlKey || event.metaKey) || event.key.toLowerCase() !== 'c' || !info.extractAllowed ||
        !window.getSelection()?.isCollapsed) return;
    event.preventDefault();
    if (!event.repeat) void copyOriginalText();
    return true;
  });
  function pasteAnnotation(saved, allowOverlap = false) {
    const origin = document.activeElement;
    void write(async (current) => {
      const snapshot = await saved;
      if (!snapshot || current !== doc) return;
      const result = await pasteMark(current, page, snapshot, signal, allowOverlap ? [] : notes.value?.annotations);
      if (!result) setDialog({ type: 'paste-overlap', proceed: () => pasteAnnotation(snapshot, true) });
      return result;
    }, { keepFormDrafts: true, done: ({ annotation }) => selectCreatedMark(annotation, origin) });
  }
  const annotationShortcut = useEffectEvent((event) => {
    if (event.key === 'Escape' && item && mode === 'select' && ['object', 'marks', 'review'].includes(menu) &&
        !busy && !mobilePages && !toolsOpen && (event.target === document.body || event.target.closest?.('.pdf-editor'))) {
      event.preventDefault();
      setSelected(null);
      setReveal(null);
      setMarkFocus({ key: null });
      return true;
    }
    if (busy || drafting || signedEdit || hasRedactionDraft || !allowedTools.select || mode !== 'select' || pan ||
        event.shiftKey || event.altKey || toolsOpen || mobilePages || (menu && menu !== 'object' && menu !== 'marks')) return;
    const command = event.ctrlKey || event.metaKey;
    const key = event.key.toLowerCase();
    const paste = command && key === 'v' && markClipboard.current;
    if (paste) {
      if (event.target !== document.body && !event.target.closest?.('.pdf-editor')) return;
    } else {
      if (!item || item.subtype === 'widget' || !canMoveAnnotation(item) || noteDeletionBlocked ||
          (event.target.dataset?.objectKey ?? event.target.dataset?.markKey) !== selected || (annotationOwner && annotationDrafts.has(annotationOwner))) return;
      if (command ? !['c', 'x', 'd'].includes(key) : !['delete', 'backspace'].includes(key)) return;
      if (command && (!info.extractAllowed || !canCopyMark(item, annotations))) return;
    }
    event.preventDefault();
    if (event.repeat) return true;
    if (!command) { void deleteNote(item, true); return true; }
    if (key === 'c') {
      markClipboard.current = copyMark(doc, page, item, signal).catch((error) => {
        if (!signal.aborted) report(<FailureMessage failure={error} />, true);
        return null;
      });
    } else if (key === 'x') {
      const saved = copyMark(doc, page, item, signal);
      void deleteAnnotation(item, {
        beforeCommit: () => saved,
        done: () => { markClipboard.current = saved; setSelected(null); },
      });
    } else {
      pasteAnnotation(paste ? markClipboard.current : copyMark(doc, page, item, signal));
    }
    return true;
  });
  function chooseReview(next = 'select') {
    setReviewError('');
    chooseMode(next, 'review');
  }
  function positionReviewNote(point) {
    if (!allowedTools.review || notePlacementBlocked) return;
    const rect = noteIconRect(page, point);
    setReviewNoteDraft((draft) => ({ document: doc, page, rect, text: draft?.text ?? '' }));
  }
  function noteOnSelection() {
    const end = textSelection?.segments.at(-1)?.quad.lowerRight;
    if (!end || hasReviewNoteDraft || !allowedTools.review) return;
    chooseReview('review-note');
    positionReviewNote({ x: end.x + 4, y: end.y });
  }
  function continueReviewNote() {
    if (!reviewNotePage) return;
    pick(reviewNotePage);
    chooseReview('review-note');
  }
  function discardReviewNote() {
    setReviewNoteDraft(null);
    setReviewError('');
  }
  function resumeReviewDraft(entry) {
    setDialog(null);
    if (!entry.target) return;
    openReview(entry.target.root, entry.target.page, entry.target.note.rect);
    review.setRequested(entry.key);
  }
  function openReview(note, target, area = note.rect) {
    chooseReview();
    setRef(target.ref);
    setSelected(annotationKey(note.ref));
    setReveal(area);
  }
  function createReview(draft, { select = true, addStickyNote = false } = {}) {
    setReviewError('');
    return write(async (current) => {
      if (addStickyNote && current !== doc) {
        const { pages: updated } = await guarded(current.pages.list());
        if (!sameRedactionPage(page, updated[page.index])) {
          throw new Error(t('便签的原始页面已不可用。', 'The original page for this note is unavailable.'));
        }
      }
      const result = await guarded(currentPage().annotations.create(draft));
      if (addStickyNote && result?.annotation) setReviewNoteDraft(null);
      return result;
    }, {
      // A reply adds an annotation without changing the original words or their offsets.
      preservePageText: Boolean(draft.reply),
      onFailure: quickReview ? (message) => report(message, true) : setReviewError, addStickyNote: addStickyNote ? draft : false,
      done: ({ annotation }) => {
        if (!select) return;
        chooseReview();
        setSelected(annotationKey(annotation.ref));
        setReveal(annotation.rect);
      },
    });
  }
  function markReview(subtype, color, selection = textSelection) {
    if (!selection?.segments.length) return;
    return createReview({ subtype, color, opacity: subtype === 'highlight' ? .43 : 1, print: true,
      quadPoints: selection.segments.map(({ quad }) => quad) }, { select: menu !== 'highlight-text' });
  }
  function activateTextHighlighter() {
    if (quickReview && textSelection?.segments.length) return markReview('highlight', highlight);
    setReviewError('');
    chooseMode('review-text', 'highlight-text');
  }
  function suggestReview(selection, original, replacement) {
    if (!canReviewProposal) return;
    setReviewError('');
    return write(() => postReviewProposal(doc, page, selection, original, replacement, signal), {
      keepFormDrafts: true, onFailure: proposalFailure, done: ({ annotation, mark }) => openReview(annotation, page, mark.rect),
    });
  }
  function proposalFailure(message) {
    setReviewError(message === changedReviewProposal ?
      t('建议对应的原文或位置已改变。请重新选择当前文字来提交建议。', changedReviewProposal) : message);
  }
  function previewReviewProposal(proposal) {
    if (!canReviewProposal) return;
    setReviewError('');
    void run(async () => {
      const choice = await reviewProposalChoice(doc, page, proposal, signal);
      setDialog({ type: 'replace', choice, proposal, document: doc, cursor: history.cursor });
    }, undefined, proposalFailure);
  }
  function declineReviewProposal(proposal) {
    if (!canReviewProposal) return;
    setReviewError('');
    return write(() => decideReviewProposal(doc, page.index, proposal, 'rejected', signal), {
      keepFormDrafts: true, onFailure: proposalFailure,
      done: () => report(t('已婉拒建议。可以撤销这个决定。', 'Suggestion declined. You can undo this decision.')),
    });
  }
  function finishReviewProposal(bytes, operationSignal) {
    return editor.withDocument(bytes, async (copy) => {
      const { selected } = await decideReviewProposal(copy, dialog.choice.index, dialog.proposal, 'accepted', operationSignal);
      const revised = await cancellable(copy.download({ mode: 'incremental' }), operationSignal);
      return { bytes: revised, selected };
    }, operationSignal);
  }
  function addReviewNote(contents) {
    if (!reviewNoteHere || !reviewNoteDraft || !allowedTools.review) return;
    return createReview({ subtype: 'text', rect: reviewNoteDraft.rect, contents, icon: 'comment', color: reviewColor('text') }, { addStickyNote: true });
  }
  function replyToReview(note, contents, state) {
    const rect = noteIconRect(page, note.rect);
    return createReview({ subtype: 'text', rect, contents, reply: { to: note.ref }, noView: true, print: false,
      ...(state && { state, hidden: true }) }, { select: false });
  }
  function editReview(note, contents) {
    setReviewError('');
    return write(() => guarded(currentPage().annotations.update(note.ref, { contents })), { onFailure: setReviewError });
  }
  function removeReview(note) {
    if (!allowedTools.review) return;
    setReviewError('');
    return deleteAnnotation(note, { onFailure: setReviewError, done: () => {
      if (annotationKey(note.ref) === selected) setSelected(null);
      setReveal(null);
    } });
  }
  function revealStamp(rect) {
    setReveal({ ...rect, align: 'stamp' });
  }
  function placeStamp(note, adjust) {
    if (!canMoveAnnotation(note)) return;
    const transform = pageTransform(page, { rotation: page.rotation, viewport: { kind: 'scale', scale: 1 } });
    const frame = note.noRotate && page.rotation % 360 ? stampFrame.current?.(note, transform) : null;
    if (frame === undefined) {
      report(t('正在绘制预览…', 'Rendering preview…'));
      return;
    }
    const current = frame?.rect ?? transform.pageToPixels(note.rect);
    const rect = adjust(current, transform);
    // Keep the displayed bounds. An upright stamp on a rotated crop can have a different native rectangle.
    const after = transform.pixelsToPage(rect);
    if (rect === current) return revealStamp(after);
    const action = stampTools.current?.contains(document.activeElement) && document.activeElement.value;
    return changeNote(note, { rect: frame ? frame.toPage(rect) : after }, {
      stampPlacement: { page: page.ref, before: transform.pixelsToPage(current), after },
      done() {
        if (action) stampReturn.current = { selected, action };
        revealStamp(after);
      },
    });
  }
  function alignNote(note, align) {
    return placeStamp(note, (rect, { width, height }) => {
      const horizontal = ['left', 'center', 'right'].includes(align);
      const axis = horizontal ? 'x' : 'y';
      const room = Math.max(0, horizontal ? width - rect.width : height - rect.height);
      const position = align === 'center' || align === 'middle' ? room / 2 :
        align === 'left' || align === 'top' ? Math.min(12, room) : Math.max(0, room - 12);
      // Repeating an alignment after the PDF coordinates round-trip should not add an undo step.
      return Math.abs(rect[axis] - position) < .001 ? rect : { ...rect, [axis]: position };
    });
  }
  function scaleNote(note, multiplier) {
    return placeStamp(note, (rect, { width: pageWidth, height: pageHeight }) => {
      const factor = Math.min(multiplier, pageWidth / rect.width, pageHeight / rect.height);
      const width = Math.max(4, rect.width * factor);
      const height = Math.max(4, rect.height * factor);
      const x = Math.max(0, Math.min(pageWidth - width, rect.x + (rect.width - width) / 2));
      const y = Math.max(0, Math.min(pageHeight - height, rect.y + (rect.height - height) / 2));
      return { x, y, width, height };
    });
  }
  function addStamp(annotations, box, rotation, artwork) {
    return guarded(annotations.create({ subtype: 'stamp', box, rotation, fit: 'contain', print: true, contents: artwork.contents,
      subject: artwork.label ?? t('插入的图片', 'Inserted image') }, { resources: { appearance: artwork.blob } }));
  }
  function drawShape(type) {
    setShape((previous) => ({ ...previous, type }));
    chooseMode('shape');
  }
  const drawingPath = mode === 'shape' && ['polygon', 'polyline', 'cloud'].includes(shape.type);
  const drawingLine = mode === 'shape' && (shape.type === 'line' || shape.type === 'arrow');
  function placeLine({ start, end }, transform) {
    const arrow = shape.type === 'arrow';
    return write(() => guarded(currentPage().annotations.create({
      subtype: 'line', subject: arrow ? t('箭头', 'Arrow') : t('直线', 'Line'),
      linePoints: { start: transform.pixelsToPage(start), end: transform.pixelsToPage(end) },
      lineEndings: { start: 'none', end: arrow ? 'open-arrow' : 'none' },
      color: shape.color, strokeWidth: shape.width, print: true,
    })), { done: ({ annotation }) => selectCreatedMark(annotation) });
  }
  function place(pixels, transform, automatic = false) {
    if (drawingPath) {
      return write(() => guarded(currentPage().annotations.create(shapePath(shape, pixels, transform))),
        { done: ({ annotation }) => selectCreatedMark(annotation) });
    }
    if (mode === 'link-box') return startLink(textLinkAreas([{ rect: transform.pixelsToPage(pixels) }], page));
    if (mode === 'table' && asset && allowedTools['page-tables']) {
      return changePageTable({ action: 'place', design: asset.spec, artwork: asset.blob, rect: transform.pixelsToPage(pixels) });
    }
    if (mode === 'form-place') return placeField(pixels, transform);
    if (mode === 'certificate-box') {
      const placement = formPlacement(page, pixels, transform);
      if (placement.box.width < 54 || placement.box.height < 16) {
        report(t('请把签名框画大一点，留出显示姓名的空间。', 'Make the signature box larger so it can display the signer’s name.'));
        return;
      }
      setMode('select');
      setCertificateTarget({ kind: 'new', page: page.index, placement, visible: true });
      setOverlay(transform.pixelsToPage(pixels));
      return;
    }
    if (mode === 'redaction-area') {
      const box = transform.pixelsToPage(pixels);
      if (box.width < 2 || box.height < 2) return;
      const mark = { id: 'area:' + (++nextArea.current), page: page.index, box };
      setRedactionMarks((previous) => [...previous, mark]);
      setRedactionFocus(mark);
      return;
    }
    if (mode === 'redact' || mode === 'crop') {
      const box = transform.pixelsToPage(pixels);
      if (box.width < 4 || box.height < 4) return;
      setOverlay(box);
      setDialog({ type: mode, box });
      return;
    }
    if (mode === 'text') setPlacementError(null);
    if (mode === 'text' && !text.value.trim()) {
      report(t('先输入要添加的文字。', 'Enter the text to place on the page.'));
      return;
    }
    if (['image', 'table'].includes(mode) && !asset) return;
    const box = uprightBox(pixels, transform, page.rotation);
    const rotation = uprightRotation(page.rotation);
    return write(async () => {
      if (mode === 'text') return editor.addFreeText(page, transform.pixelsToPage(pixels), {
        subtype: 'free-text', rotation, fontSize: text.size, fontFamily: text.family, contents: text.value,
        fontColor: text.color, strokeWidth: 0, print: true, opacity: text.watermark ? .24 : 1,
        textAlign: text.watermark ? 'center' : text.align, subject: text.watermark ? 'FellowEra watermark' : undefined,
      }, automatic && !text.watermark);
      const annotations = currentPage().annotations;
      if (['image', 'table'].includes(mode)) return addStamp(annotations, box, rotation, asset);
      if (mode === 'highlight') {
        return guarded(annotations.create({ subtype: 'square', box, rotation, opacity: .29, interiorColor: highlight, strokeWidth: 0, print: true,
          subject: t('区域标记', 'Highlighted area') }));
      }
      if (mode === 'shape' && shape.type === 'callout') {
        const { rect, calloutLine } = calloutPlacement(pixels, transform);
        return editor.addFreeText(page, rect, {
          subtype: 'free-text', intent: 'free-text-callout', calloutLine, lineEnding: 'open-arrow', rotation,
          fontSize: 12, fontFamily: initialText.family, contents: shape.callout?.trim() || t('文字', 'Text'),
          fontColor: shape.color, strokeWidth: shape.width, print: true,
        });
      }
      if (mode === 'shape') return guarded(annotations.create({
        subtype: shape.type, box, rotation, color: shape.color, strokeWidth: shape.width,
        ...(!shape.transparent && { interiorColor: shape.fillColor }), print: true, subject: t('图形', 'Shape'),
      }));
    }, { onFailure: mode === 'text' ? (message) => setPlacementError({ text, message }) : undefined, done: ({ annotation }) => {
      if (mode === 'image' && asset.keepSignature && annotation?.subtype === 'stamp') {
        const { blob, preview, width, height, label, initialWidth } = asset;
        const signature = { id: ++nextSignature.current, blob, preview, width, height, label, initialWidth };
        setSessionSignatures((items) => [...items, signature]);
      }
      if (mode === 'text') {
        if (textPreset) setTextPreset(textPreset.previous ?? null);
        else setPageText((current) => current === text ? initialText : current);
        if (text.returnToText) {
          focusTextDraft();
          return;
        }
      }
      selectCreatedMark(annotation);
    } });
  }
  function startField(input = fieldInput, appearance) {
    if (!allowedTools.design || form.pending || lock.current) return false;
    setFormError('');
    try {
      const next = formDraft(input);
      if (next.draft.actions && !canPlaceDate) return false;
      if (form.value?.fields.some((item) => item.name === next.draft.name)) {
        setFormError(t('已有同名字段，请换一个名称。', 'A field already uses this name. Choose a different name.'));
        return false;
      }
      chooseMode('form-place', 'design');
      setPlacingField({ ...next, widgets: [], appearance, kind: input.kind, datePattern: input.datePattern });
      return true;
    } catch (error) { setFormError(error.message); }
    return false;
  }
  function placeField(pixels, transform) {
    if (!placingField || busy) return;
    const { draft, slots, widgets, appearance } = placingField;
    const button = draft.kind === 'pushbutton';
    const exportValue = slots[widgets.length];
    const placement = formPlacement(page, pixels, transform, {
      color: '#54866c', interiorColor: '#ffffff', strokeWidth: .8, fontSize: 11, fontColor: '#21352b', ...(exportValue && { exportValue }),
      ...appearance,
    });
    if (placement.box.width < 5 || placement.box.height < 5) return;
    const next = [...widgets, { placement, rect: transform.pixelsToPage(pixels) }];
    if (next.length < slots.length) { setPlacingField({ ...placingField, widgets: next }); return; }
    setFormError('');
    return write(() => editor.createFormField({ ...draft, widgets: next.map(({ placement }) => placement) }), {
      keepFormDrafts: true,
      onFailure: setFormError,
      done: (result) => {
        chooseMode('select', 'design');
        setSelected(result.widgets?.at(-1) ? annotationKey(result.widgets.at(-1).ref) : null);
        if (!button) setFieldInput({ ...emptyField, kind: placingField.kind, datePattern: placingField.datePattern });
        report(button ? t('已添加重置按钮。', 'Added the reset button.') : t('字段已添加。', 'Added the form field.'));
      },
    });
  }
  function closeDetection() {
    detectionRequest.current?.abort();
    setDetection(null);
    setDetectionSelection(null);
  }
  function configureDetection() {
    setSelected(null);
    setOverlay(null);
    setFormError('');
    setDetection({ phase: 'settings' });
  }
  function openSuggestion(entry) {
    pick(pages[entry.page - 1]);
    setDetectionSelection(entry.id);
    setReveal({ ...entry.widgets[0].rect });
  }
  function scanFields(numbers, language) {
    if (lock.current || signal.aborted || detectionRequest.current || form.pending || !form.value || !preview.ready) return;
    const controller = new AbortController();
    detectionRequest.current = controller;
    const scanSignal = AbortSignal.any([signal, controller.signal]);
    setFormError('');
    return run(async () => {
      try {
        const result = await scanForm({ doc, pages: numbers.map((number) => pages[number - 1]), currentForm: form.value, pdf: preview.pdf, language, signal: scanSignal,
          progress: (status) => setDetection({ phase: 'scanning', ...status }),
          unnamed: (index) => t('字段 {field}', 'Field {field}', { field: index }) });
        scanSignal.throwIfAborted();
        setDetection({ phase: 'review', ...result });
        setDetectionSelection(null);
        if (result.suggestions.length && !result.suggestions.some((entry) => entry.page === page.index + 1)) pick(pages[result.suggestions[0].page - 1]);
      } catch (error) {
        if (signal.aborted) return;
        setDetection({ phase: 'settings' });
        if (!controller.signal.aborted) throw error;
      } finally {
        if (detectionRequest.current === controller) detectionRequest.current = null;
      }
    }, t('正在检查表单…', 'Checking form fields…'), setFormError);
  }
  function updateSuggestions(test, patch) {
    setFormError('');
    setDetection((state) => state?.phase === 'review' ?
      { ...state, suggestions: state.suggestions.map((entry) => test(entry) ? { ...entry, ...patch } : entry) } : state);
  }
  function applySuggestions() {
    if (!form.value || form.pending || detection?.phase !== 'review' || lock.current) return;
    const selectedSuggestions = detection.suggestions.filter(({ checked }) => checked);
    if (!selectedSuggestions.length) return;
    setFormError('');
    return write(() => {
      const names = new Set(form.value.fields.map(({ name }) => name.split('.')[0]));
      const drafts = selectedSuggestions.map(({ name, label, kind, widgets, required }) => {
        const { draft, slots } = formDraft({ ...emptyField, name, label, kind: kind === 'multiline' ? 'text' : kind, required: Boolean(required),
          textMode: kind === 'multiline' ? 'multiline' : 'single', options: kind === 'radio' ? widgets.map(({ choice }) => choice).join('\n') : '' });
        if (names.has(draft.name)) throw new Error(t('字段名称「{name}」已被使用。', 'The field name “{name}” is already in use.', { name: draft.name }));
        if (kind === 'radio' && slots.length !== widgets.length) {
          throw new Error(t('请为每个单选按钮填写不同的选项名称。', 'Enter a distinct name for every radio choice.'));
        }
        names.add(draft.name);
        return { ...draft, widgets: widgets.map(({ placement }, index) => ({ ...placement, ...(slots[index] && { exportValue: slots[index] }) })) };
      });
      return editor.createFormFields(drafts);
    }, { onFailure: setFormError, done: () => {
      closeDetection();
      report(t('已添加 {count} 个表单字段。', 'Added {count} form fields.', { count: selectedSuggestions.length }));
    } });
  }
  function updateField(field, patch) {
    setFormError('');
    if (!patch.name || /[.\u0000-\u001f]/.test(patch.name)) {
      setFormError(t('字段名称可以使用文字，请去掉句点和控制字符。', 'Use a name without dots or control characters.'));
      return;
    }
    return write(async (current) => {
      if (patch.name !== field.name && !field.name.includes('.') && !signedEdit && !info.encrypted && !source.password &&
          current.security.allows('doc.forms.script')) {
        const snapshot = await guarded(current.forms.list());
        const updates = [...formCalculationRenameOperations(snapshot, field, patch.name),
          ...resetActionsForFieldRename(snapshot, field, patch.name)];
        if (updates.length) return guarded(current.apply({ ops: [
          { type: 'forms.update', field: field.ref, expect: { name: field.name }, patch }, ...updates,
        ] }));
      }
      return guarded(current.forms.update(field.ref, patch));
    }, { onFailure: setFormError });
  }
  function deleteField(field) {
    setFormError('');
    const ordinary = !signedEdit && !info.encrypted && !source.password;
    const beforeCommit = ordinary ? async (current) => {
      if (!current.security.allows('doc.forms.script')) return;
      const form = await guarded(current.forms.list());
      const result = formCalculationDeletionBlocker(form, field);
      if (result) throw new Error(t('「{result}」的计算使用了此字段。请先在「{tool}」中修改该计算，再删除此字段。',
        'The calculation for “{result}” uses this field. Edit that calculation in {tool} before deleting the field.',
        { result: fieldLabel(result), tool: t('字段计算', 'Field calculations') }));
    } : undefined;
    return write(async (current) => {
      if (ordinary) {
        const form = await guarded(current.forms.list());
        const actions = resetActionsForFieldDeletion(form, field);
        if (actions.length) return guarded(current.apply({ ops: [
          ...actions, { type: 'forms.delete', field: field.ref, expect: { name: field.name } },
        ] }));
      }
      return guarded(current.forms.delete(field.ref));
    }, { beforeCommit, onFailure: setFormError, done: () => setSelected(null) });
  }
  function openFormCopy(sourceWidgets) {
    if (!allowedTools.design || form.pending || lock.current) return;
    setFormError('');
    setDialog({ type: 'form-copy', doc, revision, page, widgets: sourceWidgets });
  }
  function openFormAppearance(widget) {
    if (!allowedTools.design || form.pending || lock.current || !canStyleFormWidget(widget, info.encrypted)) return;
    const key = fieldKey(widget.fieldInfo);
    const placements = pages.flatMap(({ ref }) => formWidgets.get(pageKey(ref)) ?? [])
      .filter((entry) => fieldKey(entry.fieldInfo) === key && canStyleFormWidget(entry, info.encrypted));
    setFormError('');
    setDialog({ type: 'form-appearance', doc, revision, widget, page, placements });
  }
  function closeFormAppearance() {
    returningToAppearance.current = true;
    setDialog(null);
  }
  async function prepareFormAppearance(plan, operationSignal, forPreview) {
    if (!allowedTools.design || !styling || styling.doc !== editor.document || styling.revision !== revision || form.pending) {
      throw new Error(t('表单已修改。请重新打开字段外观。', 'The form changed. Open Field appearance again.'));
    }
    const reader = forPreview && (history.cursor === base ? source.pdf : preview.pdf);
    const original = forPreview && !reader ? await currentSourceFile(operationSignal) : undefined;
    const snapshot = await cancellable(editor.document.download({ mode: 'rewrite' }), operationSignal);
    const priorSize = snapshot.byteLength;
    const selected = plan.changes.flatMap(({ widget }) =>
      ['text', 'combobox', 'listbox'].includes(widget.fieldInfo.kind) && widget.fieldInfo.ref.kind === 'objectNumber' &&
        widget.ref.kind === 'objectNumber' ? [{ field: widget.fieldInfo.ref, widget: widget.ref }] : []);
    let working = snapshot;
    if (selected.length) {
      if (info.encrypted) {
        const { isolateProtectedFormWidgets } = await import('./form-resources-client.js');
        try {
          working = await isolateProtectedFormWidgets(snapshot, selected, source.password ?? '', operationSignal);
        } catch (error) {
          operationSignal.throwIfAborted();
          if (error.name === 'NotAllowedError') throw new Error(t(...pdfToolRestriction));
          throw new Error(t('无法核对所选字段的外观。', 'The selected field’s appearance could not be verified.'));
        }
      } else {
        const { prepareSharedFormWidgetAppearances } = await import('./form-shared-appearance.js');
        working = await prepareSharedFormWidgetAppearances(snapshot, selected, operationSignal);
      }
    }
    return editor.withDocument(working, async (copy) => {
      const choices = await editor.styleFormWidgets(copy, plan.changes, operationSignal);
      let bytes = await cancellable(copy.download({ mode: 'rewrite' }), operationSignal);
      if (choices.length) {
        const { repairFormChoiceLabels } = await import('./form-choice-appearance.js');
        bytes = await repairFormChoiceLabels(bytes, choices, { signal: operationSignal });
      }
      operationSignal.throwIfAborted();
      if (forPreview) return { original, reader, copy: new Blob([bytes], { type: 'application/pdf' }), priorSize };
      return { bytes, priorSize };
    }, operationSignal);
  }
  function applyFormAppearance(plan, prepared, onFailure) {
    if (!styling || lock.current || !allowedTools.design || form.pending || !plan.changes.length) return;
    if (styling.doc !== editor.document || styling.revision !== revision) {
      onFailure(t('表单已修改。请重新打开字段外观。', 'The form changed. Open Field appearance again.'));
      return;
    }
    return write(async () => {
      const candidate = prepared ?? await prepareFormAppearance(plan, signal, false);
      const bytes = candidate.bytes ?? new Uint8Array(await candidate.copy.arrayBuffer());
      return editor.replace(bytes, { undoable: true, priorSize: candidate.priorSize, expectedPages: pages.length });
    }, { keepFormDrafts: true, onFailure,
      label: t('正在应用字段外观…', 'Applying field appearance…'),
      done: () => {
        closeFormAppearance();
        report(t('已应用字段外观。可撤销。', 'Applied the field appearance. Undo is available.'));
      },
    });
  }
  function openFormLayout() {
    if (!allowedTools.design || form.pending || lock.current) return;
    setFormError('');
    setDialog({ type: 'form-layout', doc, revision, page, widgets, selected });
  }
  function openFormTabOrder() {
    if (!allowedTools.design || form.pending || lock.current) return;
    setFormError('');
    setDialog({ type: 'form-tab-order', doc, revision, page });
  }
  function closeFormTabOrder() {
    returningToTabOrder.current = true;
    setFormError('');
    setDialog(null);
  }
  function openFormCalculations() {
    if (!allowedTools.design || info.encrypted || form.pending || lock.current || !formSnapshot?.fields.some(canDesignFormCalculation)) return;
    setFormError('');
    setDialog({ type: 'form-calculations', doc, revision, snapshot: formSnapshot, selected: item?.fieldInfo && fieldKey(item.fieldInfo) });
  }
  function closeFormCalculations() {
    returningToCalculation.current = true;
    setFormError('');
    setDialog(null);
  }
  function applyFormCalculation(plan) {
    if (!allowedTools.design || info.encrypted || dialog?.type !== 'form-calculations' || form.pending ||
        lock.current || plan.issue || !plan.operations.length) return;
    if (dialog.doc !== editor.document || dialog.revision !== revision) {
      setFormError(t('表单已修改。请重新打开字段计算。', 'The form changed. Open Field calculations again.'));
      return;
    }
    setFormError('');
    const draft = plan.operation && fill.drafts.get(plan.key);
    const fieldKeys = draft ? [plan.key] : [];
    return write(() => editor.withWorkingCopy(async (copy, priorSize) => {
      await guarded(copy.apply({ ops: plan.operations }));
      if (plan.result.entries.length) await editor.setFormValues(plan.result.entries, copy);
      verifyFormCalculationDesign(await guarded(copy.forms.list()), plan, true);
      const bytes = await guarded(copy.download({ mode: 'rewrite' }));
      return editor.replace(bytes, { undoable: true, priorSize, expectedPages: pages.length });
    }), { keepFormDrafts: true, fieldKeys, resetDrafts: draft ? new Map([[plan.key, draft]]) : undefined,
      onFailure: setFormError, label: t('正在保存字段计算…', 'Saving field calculations…'),
      done: () => {
        if (fieldKeys.length) fill.clear(fieldKeys);
        closeFormCalculations();
        report(t('已保存字段计算。可撤销。', 'Saved field calculations. Undo is available.'));
      },
    });
  }
  function openFormNumberFormats() {
    if (!allowedTools.design || info.encrypted || form.pending || lock.current || !formSnapshot?.fields.some(canDesignFieldFormat)) return;
    setFormError('');
    setDialog({ type: 'form-number-formats', doc, revision, snapshot: formSnapshot, selected: item?.fieldInfo && fieldKey(item.fieldInfo) });
  }
  function closeFormNumberFormats() {
    returningToNumberFormat.current = true;
    setFormError('');
    setDialog(null);
  }
  function applyFormNumberFormat(plan) {
    if (!allowedTools.design || info.encrypted || dialog?.type !== 'form-number-formats' || form.pending ||
        lock.current || plan.issue || !plan.patch) return;
    if (dialog.doc !== editor.document || dialog.revision !== revision) {
      setFormError(t('表单已修改。请重新打开字段格式。', 'The form changed. Open Field formats again.'));
      return;
    }
    setFormError('');
    const key = fieldKey(plan.field);
    const pending = fill.drafts.get(key);
    const translated = pending && plan.nextDraft !== pending;
    const fieldKeys = translated ? [key] : [];
    const resetDrafts = translated ? new Map([[key, pending]]) : undefined;
    const appliedDrafts = translated ? new Map([[key, plan.nextDraft]]) : undefined;
    const placement = plan.field.widgets[0];
    const pageNumber = pages.findIndex(({ ref }) => samePage(ref, placement.page)) + 1;
    return write(async () => {
      const fileInput = await readTextFieldLayout({ pageNumber, objectNumber: placement.ref.objectNumber }, signal);
      if (fileInput !== false) throw new Error(fileInput
        ? t('文件选择字段需要保留文件输入。请选择其他字段。', 'File picker fields need file input. Choose a different field.')
        : t('无法确认这个字段的原始输入类型。', 'The original input type for this field could not be verified.'));
      return editor.withWorkingCopy(async (copy, priorSize) => {
        const changed = await guarded(copy.forms.update(plan.field.ref, plan.patch));
        if (changed.meta?.missingCharacters?.length) throw new Error('The PDF font could not display the saved field value.');
        if (plan.entry) {
          const painted = await editor.setFormValues([plan.entry], copy, { appearanceOnly: !plan.valueChanged });
          if (painted.meta?.missingCharacters?.length) throw new Error('The PDF font could not display the reviewed field format.');
        }
        verifyFormFieldFormat(await guarded(copy.forms.list()), plan, dialog.snapshot);
        const bytes = await guarded(copy.download({ mode: 'rewrite' }));
        return editor.replace(bytes, { undoable: true, priorSize, expectedPages: pages.length });
      });
    }, { keepFormDrafts: true, fieldKeys, resetDrafts, appliedDrafts, onFailure: setFormError,
      label: t('正在保存字段格式…', 'Saving the field format…'), done: () => {
        if (translated) fill.restore(fieldKeys, appliedDrafts);
        closeFormNumberFormats();
        report(plan.rangeChanged ? t('已保存数字设置。可撤销。', 'Saved number settings. Undo is available.') :
          t('已保存字段格式。可撤销。', 'Saved the field format. Undo is available.'));
      },
    });
  }
  function applyFormTabOrder(changes) {
    if (!allowedTools.design || info.encrypted || dialog?.type !== 'form-tab-order' || form.pending || lock.current || !changes.length) return;
    if (dialog.doc !== editor.document || dialog.revision !== revision) {
      setFormError(t('表单已修改。请重新打开填写顺序。', 'The form changed. Open Field tab order again.'));
      return;
    }
    setFormError('');
    return write(async () => {
      const file = await currentSourceFile(signal);
      const { bytes } = await runPdfTask(() => new Worker(new URL('./form-tab-order.worker.js', import.meta.url), { type: 'module' }),
        'PDF tab order preparation stopped.', 'prepare', { file, original: source.file, changes }, signal);
      return editor.replace(bytes, { undoable: true, priorSize: file.size, expectedPages: pages.length });
    }, { keepFormDrafts: true, onFailure: setFormError,
      label: t('正在保存填写顺序…', 'Saving the field tab order…'),
      done: () => {
        closeFormTabOrder();
        report(t('已保存填写顺序。可撤销。', 'Saved the field tab order. Undo is available.'));
      },
    });
  }
  function closeFormLayout() {
    returningToArrangeFields.current = true;
    setFormError('');
    setDialog(null);
  }
  function applyFormLayout(changes) {
    if (!allowedTools.design || dialog?.type !== 'form-layout' || form.pending || lock.current || !changes.length) return;
    if (dialog.doc !== editor.document || dialog.revision !== revision) {
      setFormError(t('表单已修改。请重新打开排列字段。', 'The form changed. Open Arrange fields again.'));
      return;
    }
    setFormError('');
    return write(() => editor.withWorkingCopy(async (copy, priorSize) => {
      const choices = await editor.arrangeFormWidgets(copy, changes);
      let bytes = await guarded(copy.download({ mode: 'rewrite' }));
      if (choices.length) {
        const { repairFormChoiceLabels } = await import('./form-choice-appearance.js');
        bytes = await repairFormChoiceLabels(bytes, choices, { signal });
      }
      return editor.replace(bytes, { undoable: true, priorSize, expectedPages: pages.length });
    }), { keepFormDrafts: true, onFailure: setFormError,
      label: t('正在排列字段…', 'Arranging fields…'),
      done: () => {
        closeFormLayout();
        report(t('已应用字段布局。可撤销。', 'Applied the field arrangement. Undo is available.'));
      },
    });
  }
  function closeFormCopy() {
    returningToCopyField.current = true;
    setDialog(null);
    setFormError('');
  }
  function applyFormCopy(plan) {
    if (!allowedTools.design || dialog?.type !== 'form-copy' || form.pending || lock.current || !plan.groups.length) return;
    if (dialog.doc !== editor.document || dialog.revision !== revision) {
      setFormError(t('表单已修改。请重新打开复制字段。', 'The form changed. Open Copy field again.'));
      return;
    }
    const field = dialog.widgets[0].fieldInfo;
    const pending = fill.drafts.get(fieldKey(field));
    const draft = pending?.display;
    setFormError('');
    return write(() => editor.withWorkingCopy(async (copy, priorSize) => {
      const result = await editor.copyFormField(copy, { ...plan, field, draft });
      let bytes = await guarded(copy.download({ mode: 'rewrite' }));
      if (result.splitWidget && (!info.encrypted || await preview.pdf?.hasReadingTags())) {
        const { repairSplitWidgetTag } = await import('../tagged-pages.js');
        bytes = await repairSplitWidgetTag(bytes, result.splitWidget, signal);
      }
      if (isFormToggle(field)) {
        const { repairCopiedToggleFields } = await import('./form-copy-toggle.js');
        bytes = await repairCopiedToggleFields(bytes, { field, copies: result.fields, link: plan.link, values: plan.values,
          draft, draftWidgetObjectNumber: pending?.value?.widgetObjectNumber, copiedWidgetRefs: result.copiedWidgetRefs, signal });
      }
      const choices = result.fields.filter((entry) => entry.kind === 'combobox' && fieldAppearanceText(entry, fieldValue(entry)) !== fieldValue(entry));
      if (choices.length) {
        const { repairFormChoiceLabels } = await import('./form-choice-appearance.js');
        bytes = await repairFormChoiceLabels(bytes, choices, { signal });
      }
      const adopted = await editor.replace(bytes, { undoable: true, priorSize, expectedPages: pages.length });
      return { ...adopted, first: result.first };
    }), {
      keepFormDrafts: true, onFailure: setFormError, index: plan.groups[0].page.index,
      label: t('正在复制表单字段…', 'Copying form field…'),
      done: (result) => {
        closeFormCopy();
        setSelected(annotationKey(result.first));
        report(t('已放置字段副本。可撤销。', 'Placed the field copies. Undo is available.'));
      },
    });
  }
  function openResetButton(widget) {
    if (!allowedTools.design || !formSnapshot || form.pending || lock.current) return;
    const reset = widget && formResetAction(widget);
    if (widget && !reset) return;
    setFormError('');
    setDialog({ type: 'form-reset-button', doc, revision, button: widget ? { widget, reset, key: annotationKey(widget.ref) } : null });
  }
  function closeResetButton() {
    returningToResetButton.current = dialog.button ? 'edit' : 'add';
    setFormError('');
    setDialog(null);
  }
  function applyResetButton(caption, action) {
    if (!allowedTools.design || dialog?.type !== 'form-reset-button' || form.pending || lock.current) return;
    if (dialog.doc !== editor.document || dialog.revision !== revision) {
      setFormError(t('表单已修改。请重新打开按钮设置。', 'The form changed. Open the button settings again.'));
      return;
    }
    const widget = dialog.button?.widget;
    if (!widget) {
      if (!action?.fields.length) return;
      const existing = new Set(formSnapshot.fields.map((field) => field.name.split('.')[0]));
      let name = 'Reset form';
      for (let suffix = 2; existing.has(name); suffix++) name = 'Reset form ' + suffix;
      if (startField({ ...emptyField, kind: 'pushbutton', name, label: caption },
        { caption, fontSize: 0, actions: { activate: action } })) setDialog(null);
      return;
    }
    const patch = {};
    if (caption !== (widget.caption ?? '')) patch.caption = caption;
    if (action) {
      const event = widget.actions.activate ? 'activate' : 'mouseUp';
      patch.actions = { [event]: action };
    }
    return write(() => editor.updateFormButton(widget.ref, patch), {
      keepFormDrafts: true, onFailure: setFormError,
      done: () => {
        closeResetButton();
        report(t('已保存重置按钮。可撤销。', 'Saved the reset button. Undo is available.'));
      },
    });
  }
  function openFormChoices(field) {
    if (!allowedTools.design || form.pending || busy) return;
    const key = fieldKey(field);
    setDialog({ type: 'form-choices', doc, revision, field, key, current: fill.value(field), pending: fill.drafts.get(key) });
  }
  function closeFormChoices() {
    returningToChoices.current = true;
    setDialog(null);
  }
  function applyFormChoices(plan, onFailure) {
    if (!allowedTools.design || dialog?.type !== 'form-choices' || form.pending) return;
    if (dialog.doc !== editor.document || dialog.revision !== revision) {
      onFailure(t('字段已修改。请重新打开选项。', 'The field changed. Open the choices again.'));
      return;
    }
    const { field, key } = dialog;
    const apply = () => {
      if (!plan.distinctDisplay) return editor.updateFormChoices(field.ref, plan);
      return editor.withWorkingCopy(async (copy, priorSize) => {
        const { repairFormChoiceLabels } = await import('./form-choice-appearance.js');
        const result = await editor.updateFormChoices(field.ref, plan, copy);
        const { fields } = await guarded(copy.forms.list());
        const updated = fields.find((entry) => fieldKey(entry) === key);
        if (!updated) throw new Error('The edited dropdown could not be found in the prepared copy.');
        const bytes = await guarded(copy.download({ mode: 'rewrite' }));
        const prepared = await repairFormChoiceLabels(bytes, [updated], { signal });
        const applied = await editor.replace(prepared, { undoable: true, priorSize, expectedPages: pages.length });
        return { ...applied, meta: result.meta };
      });
    };
    return write(apply, { keepFormDrafts: true, fieldKeys: [key], onFailure,
      done: () => {
        fill.clear([key]);
        closeFormChoices();
        report(t('已保存表单选项。可撤销。', 'Saved form choices. Undo is available.'));
      } });
  }
  function openFormTextSettings(field) {
    if (!allowedTools.design || form.pending || lock.current || field.kind !== 'text' || field.password) return;
    const key = fieldKey(field);
    const widget = field.widgets.find(({ ref }) => annotationKey(ref) === selected);
    setDialog({ type: 'form-text-settings', doc, revision, field, pending: fill.drafts.get(key)?.display,
      pages: formLocations.get(key) ?? [], pageNumber: page.index + 1, objectNumber: widget?.ref.objectNumber });
  }
  function closeFormTextSettings() {
    returningToTextSettings.current = true;
    setDialog(null);
  }
  function applyFormTextSettings(patch, onFailure) {
    if (!allowedTools.design || dialog?.type !== 'form-text-settings' || form.pending) return;
    if (dialog.doc !== editor.document || dialog.revision !== revision) {
      onFailure(t('字段已修改。请重新打开字段设置。', 'The field changed. Open the field settings again.'));
      return;
    }
    if (Object.hasOwn(patch, 'multiline') && textFieldLayout.value !== false) return;
    return write(() => editor.updateFormText(dialog.field, patch), {
      keepFormDrafts: true, onFailure, done: () => {
        closeFormTextSettings();
        report(t('已保存文字字段设置。可撤销。', 'Saved text field settings. Undo is available.'));
      },
    });
  }
  function addStroke(points) {
    if (pen.strokes.length >= 80) { report(t('请先保存这组笔迹，再继续书写。', 'Save these strokes before drawing more.')); return; }
    setPen((previous) => ({ ...previous, strokes: [...previous.strokes, points] }));
  }
  function saveInk() {
    if (!drafting) return;
    return write(() => guarded(currentPage().annotations.create({
      subtype: 'ink', inkList: pen.strokes, color: pen.color, strokeWidth: pen.width, print: true,
      subject: t('手写笔迹', 'Freehand ink'),
    })), { done: ({ annotation }) => {
      setPen((current) => ({ ...current, strokes: [] }));
      chooseMode('select', 'object');
      setSelected(annotationKey(annotation.ref));
    } });
  }
  function prepareTable(spec) {
    setTableError('');
    return run(async () => {
      try {
        const { tableAppearance } = await import('./table-appearance.js');
        const embedded = await (readingStructure.current ??= source.pdf.hasReadingTags().catch(() => false));
        const result = await tableAppearance(spec, signal, undefined, { embedded });
        const preview = startPdf(result.blob, signal);
        const canvas = document.createElement('canvas');
        let picture;
        try {
          await preview.info;
          const first = await preview.page(1);
          picture = await pagePng(first, canvas, Math.min(2, 1000 / Math.max(result.width, result.height)), signal);
        } catch {
          signal.throwIfAborted();
        } finally {
          canvas.width = canvas.height = 0;
          preview.close();
        }
        signal.throwIfAborted();
        setDialog(null);
        chooseMode('table');
        setAsset({ ...result, preview: picture, spec, label: t('表格', 'Table') });
      } catch (failure) { if (!signal.aborted) setTableError(failure.message); }
    }, t('正在制作表格…', 'Preparing the table…'));
  }
  function openTableDialog(initial) {
    if (hasRedactionDraft) { reviewRedaction(); return; }
    setTableError('');
    setDialog({ type: 'table', initial });
  }
  function choosePageTables() {
    if (!allowedTools['page-tables']) return;
    if (hasRedactionDraft) { reviewRedaction(); return; }
    setTableError('');
    setDialog(null);
    chooseMode('page-tables');
  }
  function selectTable(table, revealTable = false) {
    setTableError('');
    setSelected(table?.id ?? null);
    if (revealTable && table) setReveal(table.rect);
  }
  function editTable(table) {
    setTableError('');
    setDialog({ type: 'table', initial: table.spec, table: table.id });
  }
  function editExistingTable() {
    if (!allowedTools['existing-table']) return;
    if (hasRedactionDraft) { reviewRedaction(); return; }
    setDialog({ type: 'existing-table', document: doc, cursor: history.cursor, index: page.index });
  }
  function applyExistingTable(candidate, count, onFailure) {
    if (!allowedTools['existing-table'] || hasRedactionDraft || dialog.document !== doc || dialog.cursor !== history.cursor) {
      onFailure(t('当前 PDF 已改变。请重新打开表格更正。', 'The current PDF changed. Reopen table corrections.'));
      return;
    }
    return write(async () => editor.replace(await candidate.copy.arrayBuffer(), { undoable: true,
      expectedPages: pages.length, priorSize: candidate.file.size }), {
      index: dialog.index, keepFormDrafts: true, onFailure,
      label: t('正在应用表格更正…', 'Applying table corrections…'), done: () => {
        clearModal();
        chooseMode('select', 'pages');
        report(t('已更正 {count} 个表格单元格，可一次撤销。',
          'Corrected {count} table cells. Undo the corrections together.',
          { count }, 'Corrected {count} table cell. Undo the corrections together.'));
      },
    });
  }
  function runPageTables(file, change, operationSignal = signal) {
    return runPdfTask(() => new Worker(new URL('./page-tables.worker.js', import.meta.url), { type: 'module' }),
      'The table processor stopped.', 'tables', { file, change, pageIndex: page.index, base: document.baseURI,
        original: file === source.file ? undefined : source.file }, operationSignal);
  }
  function tableIssue(result) {
    if (result?.status === 'outside-artwork') return t('请将表格放在原页面的可见区域内。',
      'Keep the table inside the area visible on the original page.');
    if (result?.status === 'signed') return t('这份 PDF 有数字签名。请保留已签署的副本。', 'This PDF is digitally signed. Keep the signed copy.');
    if (result?.status === 'too-large') return t('表格编辑支持不超过 128 MiB 的 PDF。', 'Table editing supports PDFs up to 128 MiB.');
    if (result && result.status !== 'ready') return t('此 PDF 的保护设置限制了正文表格编辑。', 'This PDF’s protection restricts page table editing.');
    return '';
  }
  function changePageTable(change) {
    setTableError('');
    return write(async () => {
      const file = await currentSourceFile(signal);
      const result = await runPageTables(file, change);
      if (result.status !== 'ready') throw new Error(tableIssue(result));
      const edit = await editor.replace(result.bytes, { undoable: true, expectedPages: pages.length, priorSize: file.size });
      return { ...edit, selected: result.selected };
    }, { keepFormDrafts: true, onFailure: setTableError, label: t('正在更新表格…', 'Updating the table…'), done: (result) => {
      if (change.action !== 'frame') choosePageTables();
      setSelected(result.selected ?? null);
    } });
  }
  function orient(delta) {
    const rotation = nextTurn(page.rotation, delta);
    return write((current) => guarded(current.pages.rotate([page.ref], rotation)),
      { pageLayout: true, pageRotation: !redactionMarks.length, directPageRotation: true, cropRotation: cropRotationForPage(page, rotation) });
  }
  function movePages(refs, position, details = {}) {
    if (!info.assembleAllowed) return;
    return write(async (current) => {
      if (signedEdit || !info.encrypted && source.password || onSaveEvidenceLayout || onPrepareEvidenceRevision) {
        return guarded(current.pages.reorder(refs, position));
      }
      const useSource = history.cursor === base && !hasDraftValues;
      const file = useSource ? source.file : await workingBlob();
      const { reorderProtectedWithPageInheritance, reorderWithPageInheritance } = await import('./page-reorder-inheritance-client.js');
      try {
        if (info.encrypted) return await reorderProtectedWithPageInheritance(editor, current, {
          file, password: source.password ?? '', refs, position, signal,
        });
        return await reorderWithPageInheritance(editor, current, { file, loadWorkingCopy: useSource ? workingBlob : undefined, refs, position, signal });
      } catch (issue) {
        if (signal.aborted || issue.name === 'AbortError') throw issue;
        throw new Error(t('无法在保留原页面尺寸和外观的情况下移动页面。',
          'The pages could not be moved with their original size and appearance.'));
      }
    }, { pageLayout: true, preservesPageRefs: true, focus: () => page.ref, ...details });
  }
  function step(delta) {
    const other = pages[page.index + delta];
    if (other) return movePages([page.ref], delta < 0 ? { before: other.ref } : { after: other.ref });
  }
  function reorder(moved, other) {
    const from = pages.find((entry) => pageKey(entry.ref) === moved);
    if (!from || samePage(from.ref, other.ref)) return;
    return movePages([from.ref], from.index > other.index ? { before: other.ref } : { after: other.ref }, { focus: () => from.ref });
  }
  function stagePageImport(files) {
    if (!files.length || !info.assembleAllowed) return;
    setPageError('');
    setDialog({ type: 'organize', initialImport: { files, slot: pages.length + 1 } });
  }
  function insertPages(sources, slot, onFailure, progress) {
    const position = pageInsertPosition(pages, slot);
    if (!position) return onFailure(t('请选择有效的插入位置。', 'Choose a valid insertion position.'));
    let failureMessage = t('无法插入页面。', 'Could not insert pages.');
    return write(async (current) => {
      let result;
      try {
        const tagged = !info.encrypted && (sources.some(({ tagged }) => tagged) ||
          await (readingStructure.current ??= source.pdf.hasReadingTags().catch(() => false)));
        const relations = signedEdit || info.encrypted || source.password ? undefined : await readPageInsertionRelations(sources, signal);
        const canVerifyCalculations = relations && current.security.allows('doc.forms.script');
        const calculations = canVerifyCalculations && relations.calculations?.length;
        const unboundInputs = canVerifyCalculations ? await unboundPageInsertionCalculations(current, signal) : [];
        result = tagged || relations?.links.length || relations?.formResets.length || relations?.layers?.length || calculations || unboundInputs.length ?
          await insertSelectedPagesWithTags(editor, sources, slot, signal, progress, { ...relations, unboundInputs }) :
          await insertSelectedPages(current, sources, position, signal, progress);
        if (relations?.layers?.length) layerPresence.current = true;
        if (info.encrypted) for (const ref of result.insertedPages) protectedInsertions.current.add(pageKey(ref));
      } catch (error) {
        if (error.name === 'CopiedWebLinksError') {
          failureMessage = t('无法保留网页链接的原始地址。请选择其他页面或更正后的 PDF。',
            'A web link could not be kept with its original address. Choose different pages or a corrected PDF.');
        } else if (error.name === 'PageInsertionLayerError') {
          failureMessage = t('无法保留插入页面的图层显示设置。请选择图层较简单的 PDF。',
            'Could not preserve the PDF layer visibility for these pages. Choose a PDF with simpler layers.');
        } else if (error.name === 'CopiedFormCalculationError') {
          failureMessage = t('无法核对所选页面的表单计算。请一并选择包含输入字段的页面，或换一份 PDF。',
            'Could not verify the form calculations on these pages. Include the pages with the input fields or choose another PDF.');
        } else if (error.name === 'PageInsertionSourceError') {
          failureMessage = t('生成的页数与预览不符。', 'The prepared page count differs from the plan.');
        } else if (error.name === 'TagTransferError' && sources.some(({ keepTags }) => keepTags)) {
          failureMessage = t('无法安全保留此次插入的阅读结构。可取消勾选“保留来源阅读结构”后重试。',
            'The reading structure could not be preserved for this insertion. Clear Keep source reading structure to insert the pages.');
        }
        throw error;
      }
      if (result.taggedPages) readingStructure.current = true;
      if (!alternate && await needsFontPreview(editor.document, signal).catch(() => false)) setAlternate(true);
      return result;
    }, { index: slot - 1, pageHistory: { index: slot - 1 }, focus: (result) => result.insertedPages[0],
      onFailure: (detail) => onFailure(failureMessage, detail), label: t('正在插入所选页面…', 'Inserting the selected pages…'),
      done: ({ taggedPages }) => { if (taggedPages) report(t('已保留 {count} 页的阅读结构。', taggedPages === 1 ?
        'Kept the reading structure of {count} page.' : 'Kept the reading structure of {count} pages.', { count: formatNumber(taggedPages) })); } });
  }
  function replacePages(sources, selected, operationSignal, onFailure) {
    if (!allowedTools['replace-pages']) return;
    if (hasRedactionDraft) return onFailure(t('请先处理待应用的隐去标记。', 'Review pending redactions before replacing pages.'));
    const targets = selected.map(({ index }) => index);
    const jobSignal = AbortSignal.any([signal, operationSignal]);
    setPageNotice('');
    return write(async () => {
      const result = await replaceSelectedPages(editor, sources, targets, jobSignal);
      if (result.taggedPages) readingStructure.current = true;
      if (!alternate && await needsFontPreview(editor.document, signal).catch(() => false)) setAlternate(true);
      return result;
    }, {
      index: targets[0], pageHistory: selected[0], label: t('正在替换所选页面…', 'Replacing selected pages…'),
      onFailure: (detail) => onFailure(t('无法替换页面。', 'Could not replace pages.'), detail),
      done: () => setPageNotice(t('已替换 {count} 页的内容。', targets.length === 1 ?
        'Replaced the content on {count} page.' : 'Replaced the content on {count} pages.', { count: formatNumber(targets.length) })),
    });
  }
  function blank() {
    return write((current) => insertBlankPage(current, blankPageSize(page), { after: page.ref }, signal),
      { pageHistory: { index: page.index + 1 }, focus: (result) => result.insertedPages[0]?.ref ?? result.insertedPages[0] });
  }
  function extract(indices, { keepTags = true, keepBookmarks = true, zip = false, groups, sizeLimit, prepared, progress } = {}, operationSignal, onFailure) {
    const split = Boolean(groups || sizeLimit);
    if (!allowedTools[split ? 'split-pages' : 'extract-pages']) return;
    if (hasRedactionDraft) { reviewRedaction(); return; }
    const jobSignal = operationSignal ? AbortSignal.any([signal, operationSignal]) : signal;
    return run(async () => {
      if (dialog?.type === 'organize') setPageNotice('');
      const name = split ? pageSplitName(info.name) : pageExtractName(info.name, indices, zip);
      async function build() {
        try {
          const original = history.cursor === base && fill.drafts.size === 0;
          const protectedLayerSource = info.encrypted ? await verifyProtectedExtractionSource(
            source.pdf, jobSignal, original ? { file: source.file, password: source.password } : undefined,
          ) : undefined;
          const filled = await commitValues();
          jobSignal.throwIfAborted();
          const cursor = filled?.after ?? history.cursor;
          if (protectedLayerSource && cursor !== base) {
            throw new DOMException('The verified source revision changed.', 'ExtractLayersError');
          }
          const donor = info.encrypted ? null : cursor === base ? source.file : await workingBlob(cursor, jobSignal);
          return await extractWorkingPages(editor, pages, indices, {
            source: donor, sourceBytes: info.size, keepTags, keepBookmarks, name: info.name, zip, groups, sizeLimit, progress,
            protectedSource: info.encrypted, protectedLayerSource,
          }, jobSignal);
        } catch (error) {
          if (error instanceof PageSizeLimitError) return { overLimit: { page: error.page, bytes: error.bytes } };
          const message = pageDeliveryErrorMessage(error, split, keepTags, t);
          if (message) throw new Error(message, { cause: error });
          throw error;
        }
      }
      if (sizeLimit && !prepared) return build();
      let result = prepared;
      const delivery = await saveCopy(name, result?.blob.size ?? 0, async () => {
        result ??= await build();
        return result.blob;
      }, jobSignal);
      jobSignal.throwIfAborted();
      const copies = zip ? result.groups.length : indices.length;
      const notice = pageDeliveryNotice(result, copies, zip, t, formatNumber, delivery === 'requested' ? name : undefined);
      if (dialog?.type === 'organize') setPageNotice(notice);
      else if (delivery === 'written') report(notice);
      return { delivery, notice };
    }, sizeLimit && !prepared ? t('正在测量输出文件…', 'Measuring split files…') : t('正在提取页面…', 'Extracting pages…'), (message) => {
      if (jobSignal.aborted) return;
      if (onFailure) onFailure(message);
      else if (dialog?.type === 'organize') setSelectedExtraction({ selected: indices, issue: message });
      else setDialog({ type: 'extract', selected: indices, issue: message });
    });
  }
  async function loadSplitBookmarks(operationSignal) {
    const jobSignal = AbortSignal.any([signal, operationSignal]);
    const donor = history.cursor === base ? source.file : await workingBlob(history.cursor, jobSignal);
    return readPageSplitBookmarks(donor, jobSignal);
  }
  async function editsForPageDeletion(current, refs) {
    const read = (job) => guarded(job).catch(() => { signal.throwIfAborted(); return null; });
    const [links, form, outline] = await Promise.all([
      allowedTools.links ? read(current.annotations.list()) : null,
      mayRemovePageFormPlacements(current, allowedTools.design) ? read(current.forms.list()) : null,
      allowedTools.bookmarks ? read(current.outline.get()) : null,
    ]);
    const candidates = links ? linksTargetingDeletedPages(links.annotations, refs) : [];
    const fields = formsTargetingDeletedPages(form, refs);
    const bookmarkTargets = outline && !outline.incomplete ? bookmarksTargetingDeletedPages(outline.items, refs) : [];
    if (!candidates.length && !fields.length && !bookmarkTargets.length) return [];
    // Match native identities against one working snapshot before combining the edits.
    const file = await currentSourceFile(signal);
    const bookmarks = bookmarkTargets.map(({ objectNumber, target }) => ({ objectNumber, target }));
    const { keys, fieldIds, bookmarkIds = [] } = await runLinkGeometry('inspect-page-deletion', { file, candidates, fields, bookmarks }, signal);
    const confirmed = new Set(keys);
    const linkEdits = candidates.filter(({ key }) => confirmed.has(key))
      .map(({ ref, expectedTarget }) => ({ type: 'annotations.update', ref, expect: { target: expectedTarget }, patch: { target: null } }));
    const confirmedBookmarks = new Set(bookmarkIds);
    const bookmarkEdits = bookmarkTargets.filter(({ objectNumber }) => confirmedBookmarks.has(objectNumber))
      .map(({ ref, expectedTarget }) => ({ type: 'outline.update', ref, expect: { target: expectedTarget }, patch: { target: null } }));
    return [...linkEdits, ...confirmedFormRemovalOps(fields, fieldIds), ...bookmarkEdits];
  }
  async function deletePagesWithRelations(apply, refs, repairNavigation) {
    const deleted = refs.map(({ objectNumber }) => objectNumber);
    const removed = new Set(refs.map(pageKey));
    const remaining = pages.filter(({ ref }) => !removed.has(pageKey(ref)));
    const prepared = await editor.withWorkingCopy(async (copy, priorSize) => {
      if (priorSize > pdfCopyByteLimit) return;
      await apply(copy);
      const bytes = await guarded(copy.download({ mode: 'rewrite' }));
      const repaired = await runPageTagJob('repair-deleted-page-relations', { bytes, deleted, repairNavigation }, signal);
      if (repaired.bytes) return { bytes: repaired.bytes, priorSize };
    });
    if (!prepared) return;
    return editor.replace(prepared.bytes, { undoable: true, priorSize: prepared.priorSize, expectedPages: remaining.length,
      prepare(_, layout) {
        if (layout.pages.some(({ ref }, index) => !samePage(ref, remaining[index].ref))) {
          throw new Error('The repaired PDF could not confirm the remaining page references.');
        }
        return layout;
      } });
  }
  function deletePages(refs, details, reviewed) {
    return write(async (current) => {
      const manual = !reviewed && !info.encrypted && !signedEdit;
      const edits = manual ?
        await editsForPageDeletion(current, refs).catch(() => { signal.throwIfAborted(); return []; }) : [];
      const apply = (target) => guarded(edits.length ?
        target.apply({ ops: [...edits, { type: 'pages.delete', pages: refs }] }) : target.pages.delete(refs));
      if (manual && info.size <= pdfCopyByteLimit && refs.every(({ kind }) => kind === 'objectNumber')) {
        const [tagged, named, opening] = await Promise.all([
          readingStructure.current ??= source.pdf.hasReadingTags().catch(() => false),
          namedNavigation.current ??= source.pdf.namedDestinations().then((names) => names.size > 0).catch(() => false),
          guarded(current.actions.get()).then((actions) => deletesOpeningPage(actions, refs)).catch(() => {
            signal.throwIfAborted();
            return false;
          }),
        ]);
        if (tagged || named || opening) {
          const repaired = await deletePagesWithRelations(apply, refs, named).catch(() => { signal.throwIfAborted(); });
          if (repaired) return repaired;
        }
      }
      signal.throwIfAborted();
      return apply(current);
    }, details);
  }
  async function copyPagesWithRelations(selected, slot, protectedDocument) {
    try {
      return protectedDocument ? await copyProtectedSelectedPages(editor, protectedDocument, selected, slot, source.password ?? '', signal) :
        await copySelectedPagesWithRelations(editor, selected, slot, signal);
    }
    catch (issue) {
      if (issue.name === 'PageCopyLayerError') {
        throw new Error(t('无法核实 PDF 副本应显示哪些图层。',
          'Could not verify which PDF layers should be visible in the copy.'));
      }
      throw issue;
    }
  }
  function copyOrganizerPages(selected, slot, onFailure, focusCopies) {
    const position = pageInsertPosition(pages, slot);
    if (!selected.length || !position) return;
    const refs = selected.map(({ ref }) => ref);
    const selectedKeys = new Set(refs.map(pageKey));
    return write(async (current) => {
      if (info.encrypted && (refs.some((ref) => protectedInsertions.current.has(pageKey(ref))) ||
          await (layerPresence.current ??= source.pdf.optionalContent().then((config) => config.getOrder() !== null, () => true)))) {
        return copyPagesWithRelations(selected, slot, current);
      }
      if (!info.encrypted) {
        const tagged = await (readingStructure.current ??= source.pdf.hasReadingTags().catch(() => false));
        const layered = await (layerPresence.current ??= source.pdf.optionalContent().then(
          (config) => config.getOrder() !== null, () => true));
        if (tagged || layered) return copyPagesWithRelations(selected, slot);
        const [{ labels }, { annotations }, forms] = await Promise.all([
          guarded(current.pages.list()),
          guarded(current.annotations.list()),
          guarded(current.forms.list()),
        ]);
        const needsLabels = labels.length > 0 && selected.some(({ index }) => pageLabelAt(labels, index + 1).style === null);
        const needsLinks = annotations.some((entry) => isPdfLink(entry) && entry.target?.kind !== 'uri' && selectedKeys.has(pageKey(entry.page)));
        const widgets = formWidgetsByPage(forms);
        const needsReset = refs.some((ref) => widgets.get(pageKey(ref))?.some((widget) => {
          const action = formResetAction(widget);
          return action && !action.exclude && action.fields?.some(({ kind }) => kind === 'name');
        }));
        const needsCalculations = current.security.allows('doc.forms.script') && refs.some((ref) =>
          widgets.get(pageKey(ref))?.some(({ fieldInfo }) => fieldInfo.ref.kind === 'objectNumber' &&
            formCalculationRule(fieldInfo)));
        if (needsLabels || needsLinks || needsReset || needsCalculations) return copyPagesWithRelations(selected, slot);
        // Check the page tree before copying. Undoing a bad native copy would still alter history.
        if (info.size <= pdfCopyByteLimit && !signedEdit && !source.password && !onSaveEvidenceLayout && !onPrepareEvidenceRevision) {
          const file = await currentSourceFile(signal);
          const { copyMayChangeParent } = await import('./page-reorder-inheritance-client.js');
          if (file.size <= pdfCopyByteLimit && await copyMayChangeParent(file, signal)) return copyPagesWithRelations(selected, slot);
        }
      }
      return guarded(current.pages.copy(refs, position));
    }, { pageHistory: { index: slot - 1 }, onFailure, keepReviewNote: info.encrypted, preservesPageRefs: info.encrypted,
      focus: focusCopies ? (result) => result.insertedPages[0] : info.encrypted ? () => page.ref : undefined,
      label: t('正在复制所选页面…', 'Copying selected pages…') });
  }
  function organize(action, { selected, delta, move, sources, slot, operationSignal, onFailure, reviewedPages, progress }) {
    if (!info.assembleAllowed) return;
    setPageError('');
    const refs = selected.map(({ ref }) => ref);
    const last = selected.at(-1);
    const position = last ? { after: last.ref } : 'end';
    const insertion = { index: last ? last.index + 1 : pages.length };
    const details = { onFailure: onFailure ?? setPageError };
    switch (action) {
      case 'rotate': {
        const ops = rotationOps(selected, delta);
        const cropRotation = selected.length === 1 ? cropRotationForPage(selected[0], ops[0].rotation) : undefined;
        return write((current) => guarded(current.apply({ ops })),
          { ...details, pageHistory: selected[0], pageLayout: true, pageRotation: !redactionMarks.length, cropRotation });
      }
      case 'move': return movePages(move.refs, move.position,
        { ...details, pageHistory: pages.find(({ ref }) => samePage(ref, move.refs[0])) });
      case 'copy': return copyOrganizerPages(selected, slot ?? insertion.index + 1, details.onFailure, slot !== undefined);
      case 'delete': {
        if (!refs.length || refs.length >= pages.length) return;
        return deletePages(refs, { ...details, pageHistory: selected[0], done: reviewedPages ? () =>
          setPageNotice(t('已移除 {count} 页。可以撤销。', refs.length === 1 ?
            'Removed {count} page. You can undo this edit.' : 'Removed {count} pages. You can undo this edit.', {
            count: formatNumber(refs.length),
          })) : undefined }, reviewedPages);
      }
      case 'blank': {
        const size = blankPageSize(last ?? pages.at(-1));
        return write((current) => insertBlankPage(current, size, position, signal),
          { ...details, pageHistory: insertion });
      }
      case 'insert': return insertPages(sources, slot, onFailure ?? ((message) => setPageError(message)), progress);
      case 'replace': return replacePages(sources, selected, operationSignal, onFailure ?? ((message) => setPageError(message)));
      case 'extract': return extract(selected.map(({ index }) => index + 1));
      case 'split':
      case 'extract-zip':
        if (hasRedactionDraft) { reviewRedaction(); return; }
        setSelectedExtraction(action === 'split' ? { split: true } : { selected: selected.map(({ index }) => index + 1), startZip: true });
        return;
      case 'undo':
      case 'redo': return stepHistory(action, setPageError);
    }
  }
  async function workingBlob(cursor = history.cursor, operationSignal = signal, { previewBlob, byteLimit } = {}) {
    if (signedEdit && cursor === base) return source.file;
    if (signedEdit && signedSnapshot.current?.cursor === cursor) return signedSnapshot.current.blob;
    const current = editor.document;
    let bytes = previewBlob ? null : await cancellable(current.download({ mode: saveMode,
      ...(byteLimit && { snapshotByteLimit: byteLimit }) }), operationSignal);
    if (byteLimit && (bytes?.byteLength ?? previewBlob.size) > byteLimit) throw new Error('The PDF recovery snapshot is too large.');
    const inputBytes = async () => bytes ?? new Uint8Array(await cancellable(previewBlob.arrayBuffer(), operationSignal));
    if (!signedEdit) {
      const { formKind, fields, widgets } = await cancellable(current.forms.list(), operationSignal);
      const sharedFields = fields.filter((field) => field.kind === 'text' && /[^\x00-\xff]/u.test(field.value ?? ''));
      if (formKind === 'acroform' && !fields.length && !widgets.length) {
        const { saveFormResources } = await import('./form-resources-client.js');
        bytes = await saveFormResources(await inputBytes(), info.encrypted ? source.password ?? '' : undefined, operationSignal);
      } else if (!info.encrypted && (choiceLabelFields.current.size || filledAlignedText.current.size || sharedFields.length >= 2)) {
        const { changedChoiceFields, repairFormChoiceLabels } = await import('./form-choice-appearance.js');
        const textFields = fields.flatMap((field) => {
          const tracked = filledAlignedText.current.get(fieldKey(field));
          if (!tracked || tracked.name !== field.name) return [];
          const targets = field.widgets.filter(({ ref }) => tracked.widgets.get(annotationKey(ref))?.has(field.value));
          return targets.length ? [{ ...field, widgets: targets }] : [];
        });
        bytes = await repairFormChoiceLabels(await inputBytes(), changedChoiceFields(fields, choiceLabelFields.current), { signal: operationSignal, textFields, sharedFields });
      }
    }
    if (!signedEdit && !info.encrypted && createdRtlText.current.size && !previewBlob && !byteLimit) {
      // A foreign or oversized appearance must never prevent saving the native note.
      const { markFreeTextReading } = await import('./free-text-reading.js');
      bytes = await markFreeTextReading(bytes, createdRtlText.current, operationSignal).catch(() => bytes);
      operationSignal.throwIfAborted();
    }
    const blob = bytes ? new Blob([bytes], { type: 'application/pdf' }) : previewBlob;
    if (signedEdit && !await verifySignedSave(editor, source.file, bytes, signedEdit, signal)) {
      throw new Error(t('无法确认新修订版只包含签名允许的改动。编辑仍留在当前页面。',
        'The revision could not be confirmed to contain only allowed changes. Your edits are still open.'));
    }
    if (signedEdit) signedSnapshot.current = { cursor, blob };
    return blob;
  }
  async function reviewedWorkingBlob(cursor) {
    const change = history.undo.at(-1);
    if (onSaveEvidenceLayout && !signedEdit && !info.encrypted && change?.after === cursor && change.layoutOnly) {
      const reviewed = await onSaveEvidenceLayout(editor.document, signal);
      if (reviewed) return reviewed;
    }
    return workingBlob(cursor);
  }
  async function openEvidenceRevision(cursor, fromReading, dirty) {
    if (!onPrepareEvidenceRevision || !history.contentRewritten || signedEdit || info.encrypted) return false;
    const blob = await workingBlob(cursor);
    const draft = new File([blob], downloadName(cursor), { type: 'application/pdf' });
    setDialog({ type: 'evidence-revision', draft, cursor, fromReading, dirty, page: page.index + 1 });
    return true;
  }
  function closeEvidenceRevision() {
    setDialog(null);
    if (dialog.fromReading) focusRead();
    else focusDownload();
  }
  function savedEvidenceRevision(result) {
    if (result !== 'written') return;
    setHistory((previous) => ({ ...previous, saved: dialog.cursor }));
    report(t('已下载编辑版 PDF。', 'Downloaded the edited PDF.'));
  }
  function chooseSaveFile() {
    const modified = info.modified || history.cursor !== base || hasDraftValues || hasReplacementDraft;
    return window.showSaveFilePicker({ suggestedName: pdfPickerName(info.name, modified, source.repairOriginal), excludeAcceptAllOption: true,
      types: [{ description: 'PDF', accept: { 'application/pdf': ['.pdf'] } }] });
  }
  // An explicit omission applies only to the current operation. Review the note
  // and text drafts separately before filling form fields or preparing a file.
  function confirmAnnotationDrafts(destination, proceed) {
    function reviewTextBoxes() {
      if (hasAnnotationDraft) {
        setDialog({ type: 'download-annotations', destination, proceed });
        return;
      }
      return proceed();
    }
    function reviewPlacement() {
      if (!hasUnplacedText) return reviewTextBoxes();
      setDialog({ type: 'download-unplaced', destination, proceed: reviewTextBoxes });
    }
    function reviewComments() {
      if (!hasReviewDraft) return reviewPlacement();
      setDialog({ type: 'download-comments', destination, proceed: reviewPlacement });
    }
    if (reviewNoteDraft?.text.trim()) {
      setDialog({ type: 'download-note', destination, proceed: reviewComments });
      return;
    }
    return reviewComments();
  }
  function confirmTextDrafts(destination, proceed) {
    if (!hasReplacementDraft) return proceed();
    setDialog({ type: 'delivery-text', destination, proceed });
  }
  function omitDrafts() {
    setDialog(null);
    void dialog.proceed();
  }
  function download(destination, { reviewed = false, selectedFile, checkedDrafts = false } = {}) {
    const chooseFile = destination === 'file';
    if (busy || lock.current || drafting || chooseFile && !canSaveToFile) return;
    if (hasRedactionDraft) { reviewRedaction(); return; }
    if (!reviewed && !checkedDrafts && (hasAnnotationDraft || hasReviewDraft || hasUnplacedText || reviewNoteDraft?.text.trim())) {
      const target = chooseFile ? 'file' : 'download';
      return confirmAnnotationDrafts(target, () => download(target, { checkedDrafts: true }));
    }
    if (!reviewed && hasReplacementDraft) {
      const target = chooseFile ? 'file' : 'download';
      if (previewForSave.current) return previewForSave.current(target);
      return confirmTextDrafts(target, () => download(target, { reviewed: true }));
    }
    let fontWarning;
    function notify(message, error = false) {
      report(fontWarning ? <><div>{fontWarning}</div><div>{message}</div></> : message, Boolean(fontWarning) || error);
      fontWarning = null;
    }
    const fail = (message) => notify(chooseFile ? t('无法将 PDF 保存到文件。编辑仍留在当前页面。',
      'Could not save the PDF to a file. Your edits are still open.') : message, true);
    return run(async () => {
      let file;
      if (chooseFile) {
        try {
          file = selectedFile ?? await chooseSaveFile();
        } catch (issue) {
          if (issue.name === 'AbortError') return;
          throw issue;
        }
        signal.throwIfAborted();
        setFileSaveProgress({});
      }
      const filled = await commitValues(undefined, (message) => { fontWarning = message; });
      const cursor = filled?.after ?? history.cursor;
      if (await openEvidenceRevision(cursor, false, pendingEdits || Boolean(filled))) return;
      let saved;
      const snapshot = async () => {
        saved = cursor === base ? source.file : await reviewedWorkingBlob(cursor);
        return saved;
      };
      if (chooseFile) {
        const edited = await snapshot();
        const original = await preservePdfSource(source, signal);
        const blob = cursor === base ? original : edited;
        setFileSaveProgress({ value: 0, max: blob.size });
        try {
          await writeBlobToFile(file, blob, signal, (value, max) => {
            if (!signal.aborted) setFileSaveProgress({ value, max });
          });
        } catch (issue) {
          if (signal.aborted || issue.name !== 'AbortError') throw issue;
          fail();
          return;
        }
        signal.throwIfAborted();
        setHistory((previous) => ({ ...previous, saved: cursor }));
        notify(t('PDF 已保存到所选文件。', 'Saved PDF to the selected file.'));
        return;
      }
      const name = downloadName(cursor);
      const delivery = await saveCopy(name, info.size, snapshot, signal);
      signal.throwIfAborted();
      if (delivery !== 'written') {
        setRequestedCursor(cursor);
        notify(<DownloadCopyNotice name={name} />);
        return;
      }
      setHistory((previous) => ({ ...previous, saved: cursor }));
      notify(signedEdit && saved.size > source.file.size ? t('已下载 PDF 修订版。', 'Downloaded the PDF revision.') :
        signedEdit || cursor === base ? t('已下载 PDF。', 'Downloaded the PDF.') : t('已下载编辑版 PDF。', 'Downloaded the edited PDF.'));
    }, chooseFile ? t('正在将 PDF 保存到文件…', 'Saving PDF to a file…') : t('正在生成 PDF…', 'Creating the PDF…'), fail).finally(() => {
      if (chooseFile && !signal.aborted) setFileSaveProgress(null);
      if (fontWarning && !signal.aborted) report(fontWarning, true);
    });
  }
  // Save through the normal delivery path only after the verified rewrite owns the current document and history.
  useLayoutEffect(() => {
    const request = saveAfterReplacement.current;
    if (!request || busy) return;
    saveAfterReplacement.current = null;
    if (!signal.aborted && request.cursor === history.cursor && editor.document === doc) {
      void download(request.destination, { reviewed: true, selectedFile: request.selectedFile });
    }
  }, [busy, doc, history.cursor]);

  function downloadRevision(kind) {
    const available = kind === 'text' ? canDownloadTextRevision : kind === 'crop' ? canDownloadCropRevision : kind === 'note' ? canDownloadNoteRevision :
      kind === 'links' ? canDownloadLinkRevision : canDownloadRotationRevision;
    if (!available) return;
    const name = revisionName(info.name);
    return run(async () => {
      setVerifyingRevision(true);
      try {
        const { prepareCropRevision, prepareLinkRevision, prepareRotationRevision, prepareStickyNoteRevision, prepareTextRevision } = await import('./revision-copy-client.js');
        const blob = await (kind === 'crop' ? prepareCropRevision(editor, source.file, lastEdit.cropRevision.change, signal, lastEdit.cropRevision.rotation) :
          kind === 'links' ? prepareLinkRevision(editor, source.file, lastEdit.linkPlan, signal) :
          kind === 'text' ? prepareTextRevision(editor, source.file, lastEdit.textAdditions, signal) :
          kind === 'note' ? prepareStickyNoteRevision(editor, source.file, lastEdit.stickyNote, signal) :
            prepareRotationRevision(editor, source.file, signal));
        signal.throwIfAborted();
        downloadBlob(blob, name);
        report(<DownloadCopyNotice name={name} />);
      } finally {
        if (!signal.aborted) setVerifyingRevision(false);
      }
    }, revisionVerificationLabel, () => report(
      t('无法核对修订版副本。编辑仍留在当前页面。', 'Could not verify the revision copy. Your edits are still open.'), true));
  }
  function keepEditing() {
    setDialog(null);
    focusRead();
  }
  function read(discardMarks = false, discardNote = false, discardAnnotation = false) {
    if (hasReviewNoteDraft && !discardNote) {
      setDialog({ type: 'leave-review-note' });
      return;
    }
    const originalFileOpen = history.cursor === base && !hasDraftValues;
    let draft = null;
    // These search offsets belong to the immutable input, including after the editor is destroyed.
    if (originalFileOpen && hasRedactionDraft && !discardMarks && allowedTools.redaction &&
        (revision === 0 || rotationOnlyHistory.current) && inputFile === source.file && editor.document === sourceDocument.current) {
      const markedPages = [...new Set(redactionMarks.map(({ page }) => page))]
        .map((index) => {
          const original = layout.pages[index];
          if (!original || !sameRedactionPage(original, pages[index])) return null;
          const { ref, rotation, userUnit, size, pdfCropBox } = original;
          return { index, ref, rotation, userUnit, size, pdfCropBox };
        });
      if (markedPages.every(Boolean)) draft = { file: inputFile, nativeDirty: pendingEdits, marks: redactionMarks,
        pages: markedPages, nextArea: nextArea.current };
    }
    if (hasRedactionDraft && !draft && !discardMarks) {
      setDialog({ type: 'leave-redaction' });
      return;
    }
    if ((hasAnnotationDraft || hasReplacementDraft || hasUnplacedText || hasReviewDraft) && !discardAnnotation) {
      setDialog({ type: 'leave-edit-draft', discardMarks, discardNote });
      return;
    }
    if (discardAnnotation) {
      onRecoveryPending?.({ annotationDrafts: [] });
      setAnnotationDrafts(new Map());
      onDirty(pendingEdits || hasDraftValues || Boolean(draft), pages.length, { annotationDraft: false });
    }
    if (originalFileOpen) {
      if (discardMarks || discardNote || discardAnnotation) {
        recoveryController.current?.abort();
        if (recoveryAllowed) void onRecoveryCopy(source.file, { page: recoveryPage, dirty: pendingEdits, incomplete: Boolean(draft),
          ...(discardAnnotation && { annotationDrafts: [] }), signal: source.signal });
        if (!discardAnnotation) onDirty(pendingEdits || Boolean(draft), pages.length);
      }
      exit(page.index + 1, draft);
      return;
    }
    return run(async () => {
      const filled = await commitValues();
      const cursor = filled?.after ?? history.cursor;
      const dirty = pendingEdits || Boolean(filled);
      if (await openEvidenceRevision(cursor, true, dirty)) return;
      await onReadCopy(await reviewedWorkingBlob(cursor), dirty, page.index + 1, { resumeView: true });
    }, t('正在打开编辑后的预览…', 'Reopening the edited PDF…'));
  }
  function rememberPrintFocus() {
    const origin = toolFinder.open ? toolFinder.trigger.current : document.activeElement;
    const control = origin?.getAttribute('data-form-control');
    return () => {
      const trigger = toolFinder.trigger.current;
      const replacement = control && trigger?.closest('.pdf-editor')?.querySelector(`[data-form-control="${CSS.escape(control)}"]`);
      for (const target of [origin, replacement, trigger]) {
        if (!target?.isConnected || target === document.body) continue;
        target.focus?.({ preventScroll: true });
        if (document.activeElement === target) return;
      }
    };
  }
  function deliver(type, initialFormat, fromFormPanel = false) {
    if (signedEdit && pdfToolsThatRewrite.has(type)) return;
    // Share labels the unredacted source explicitly. Applying pending form entries here
    // would refresh the document and remove that warning before the share dialog opens.
    if (hasRedactionDraft && (type !== 'share' || hasDraftValues)) {
      reviewRedaction();
      return;
    }
    if (type === 'merge-pdf') {
      if (!onCombine || !allowedTools['merge-pdf']) return;
      const combine = () => run(async () => {
        if (hasDraftValues) await commitValues();
        // Read the live document after committing fields. React may still hold the previous history cursor.
        const changed = hasDraftValues || history.cursor !== base;
        const file = changed ? new File([await workingBlob()], pdfCopyName(info.name, true, source.repairOriginal),
          { type: 'application/pdf' }) : source.file;
        signal.throwIfAborted();
        onCombine(file, toolFinder.open ? toolFinder.close : focusToolsToggle);
      }, t('正在准备 PDF…', 'Preparing the PDF…'));
      return confirmAnnotationDrafts(type, () => confirmTextDrafts(type, combine));
    }
    const restoreFocus = type === 'print' ? rememberPrintFocus() : undefined;
    const show = () => setDialog((previous) => ({ type, attempt: (previous?.attempt ?? 0) + 1, initialFormat, fromFormPanel, restoreFocus }));
    const prepare = () => {
      if (!hasDraftValues) { show(); return; }
      return run(async () => { await commitValues(); show(); });
    };
    if (Object.hasOwn(draftReviewLabels, type)) {
      return confirmAnnotationDrafts(type, () => confirmTextDrafts(type, prepare));
    }
    return prepare();
  }
  function applyPreparedCopy(tool, file, priorSize, operationSignal, details) {
    if (!allowedTools[tool]) return;
    return write(async () => {
      const bytes = new Uint8Array(await file.arrayBuffer());
      return editor.replace(bytes, { undoable: true, priorSize, expectedPages: details.expectedPages ?? pages.length, operationSignal });
    }, { ...details,
      done: () => {
        setDialog(null);
        report(details.notice);
      },
    });
  }
  function applyRunningLabels(file, priorSize, changed, previewPage, operationSignal, onFailure) {
    return applyPreparedCopy('running-labels', file, priorSize, operationSignal, {
      index: previewPage - 1, onFailure, keepReviewNote: true, label: t('正在应用页眉页脚…', 'Applying the headers and footers…'),
      notice: t('已更新 {count} 页的页眉页脚。',
        'Updated headers and footers on {count} pages.',
        { count: changed }, 'Updated headers and footers on {count} page.'),
    });
  }
  function applyPageLabels(file, priorSize, operationSignal, onFailure) {
    return applyPreparedCopy('page-labels', file, priorSize, operationSignal, {
      index: page.index, onFailure, keepReviewNote: true, label: t('正在应用导航页标…', 'Applying navigation labels…'),
      notice: t('已应用导航页标。', 'Navigation labels applied.'),
    });
  }

  function applyPreflightEdits(file, priorSize, previewPage, counts, operationSignal, onFailure) {
    const form = counts.field || counts.widget;
    const label = counts.tableCells ? t('正在应用表头关联…', 'Applying table headers…') :
      counts.order ? t('正在应用阅读顺序…', 'Applying reading order…') :
      form ? t('正在应用说明…', 'Applying descriptions…') : t('正在应用插图说明…', 'Applying figure descriptions…');
    const notice = counts.tableCells ? t('已应用表头关联。', 'Applied the table headers.') :
      counts.order ? t('已应用阅读顺序。', 'Applied the reading order.') :
      form ? t('已应用说明。', 'Applied the descriptions.') : t('已应用插图说明。', 'Applied the figure descriptions.');
    return applyPreparedCopy('document-properties', file, priorSize, operationSignal, {
      index: previewPage - 1, onFailure, label, notice,
    });
  }
  function applyPaperSize(file, priorSize, changed, previewPage, operationSignal, onFailure) {
    return applyPreparedCopy('page-size', file, priorSize, operationSignal, {
      index: previewPage - 1, onFailure, label: t('正在应用纸张尺寸…', 'Applying paper sizes…'),
      notice: t('已调整 {count} 页的纸张尺寸。', changed === 1 ? 'Resized {count} page.' : 'Resized {count} pages.',
        { count: formatNumber(changed) }),
    });
  }
  function applyPageCrop(file, priorSize, changed, previewPage, operationSignal, onFailure, cropReview) {
    return applyPreparedCopy('page-crop', file, priorSize, operationSignal, {
      index: previewPage - 1, onFailure, cropReview, label: t('正在应用页面裁切…', 'Applying the page crops…'),
      notice: t('已裁切 {count} 页。', 'Cropped {count} pages.', { count: changed }, 'Cropped {count} page.'),
    });
  }
  function applyWatermark(file, priorSize, changed, previewPage, operationSignal, onFailure) {
    return applyPreparedCopy('watermark', file, priorSize, operationSignal, {
      index: previewPage - 1, onFailure, label: t('正在应用水印…', 'Applying watermark changes…'),
      notice: t('已更新 {count} 页的水印。', 'Updated watermarks on {count} pages.', { count: changed }, 'Updated watermarks on {count} page.'),
    });
  }
  function applyContents(output, priorSize, operationSignal, onFailure) {
    return applyPreparedCopy('contents-pages', output.file, priorSize, operationSignal, {
      expectedPages: output.total, index: output.offset, onFailure,
      label: t('正在插入目录页…', 'Inserting contents pages…'), notice: t('已插入目录页。', 'Contents pages inserted.'),
    });
  }
  function findHeadingBookmarks(action = 'heading-bookmarks') {
    if (!allowedTools[action]) return;
    if (hasRedactionDraft) { reviewRedaction(); return; }
    chooseMode('select', 'bookmarks');
    setDialog({ type: 'heading-bookmarks', printed: action === 'printed-bookmarks' });
  }
  function closeHeadingBookmarks() {
    clearModal();
    if (dialog?.printed) focusPrintedTrigger();
    else focusHeadingTrigger();
  }
  function applyHeadingBookmarks(entries, onFailure) {
    if (!allowedTools[dialog?.printed ? 'printed-bookmarks' : 'heading-bookmarks']) return;
    return write(async () => {
      const outline = bookmarkOutline.value;
      if (!outline || outline.incomplete || bookmarkOutline.pending) {
        throw new Error(t('请重新读取现有书签。', 'Read the existing bookmarks again.'));
      }
      const plan = headingBookmarkPlan(entries, pages, editBookmarks(outline.items, pages));
      if (!plan.length) throw new Error(t('这些标题都已加入书签。', 'These headings are already bookmarked.'));
      const targets = new Map(pages.map((item) => [item.index + 1, item.ref.objectNumber]));
      await guarded(doc.objectNumbers.reserve(plan.length));
      return guarded(doc.apply({ ops: sourceBookmarkOperations(plan, targets, () => doc.objectNumbers.take()) }));
    }, {
      keepFormDrafts: true, onFailure,
      label: t('正在添加书签…', 'Adding bookmarks…'),
      done: () => {
        closeHeadingBookmarks();
        report(t('已添加书签。', 'Bookmarks added.'));
      },
    });
  }
  function openBookmarkTransfer() {
    if (!allowedTools['bookmark-transfer']) return;
    if (hasRedactionDraft) { reviewRedaction(); return; }
    chooseMode('select', 'bookmarks');
    setDialog({ type: 'bookmark-transfer' });
  }
  function closeBookmarkTransfer() {
    clearModal();
    focusTransferTrigger();
  }
  function applyBookmarkTransfer(items, replace, onFailure) {
    if (!allowedTools['bookmark-transfer']) return;
    return write(async () => {
      const outline = bookmarkOutline.value;
      if (!outline || outline.incomplete || bookmarkOutline.pending) {
        throw new Error(t('请重新读取现有书签。', 'Read the existing bookmarks again.'));
      }
      const { planBookmarkTransfer } = await import('../bookmark-transfer.js');
      signal.throwIfAborted();
      const { create, remove } = planBookmarkTransfer(items, outline.items, pages, replace);
      if (!create.length && !remove.length) {
        closeBookmarkTransfer();
        report(t('所选书签已存在。', 'The selected bookmarks already exist.'));
        return;
      }
      if (create.length) await guarded(doc.objectNumbers.reserve(create.length));
      const targets = new Map(pages.map((item) => [item.index + 1, item.ref.objectNumber]));
      return guarded(doc.apply({ ops: [
        ...remove.map((ref) => ({ type: 'outline.delete', ref })),
        ...sourceBookmarkOperations(create, targets, () => doc.objectNumbers.take()),
      ] }));
    }, {
      keepFormDrafts: true, onFailure,
      label: t('正在应用书签…', 'Applying bookmarks…'),
      done: () => {
        closeBookmarkTransfer();
        report(replace ? t('已替换书签。', 'Bookmarks replaced.') : t('已添加所选书签。', 'Selected bookmarks added.'));
      },
    });
  }
  function selectCertificateField(field, targetPage) {
    if (targetPage) pick(targetPage);
    const widget = field.widget;
    const visible = Boolean(targetPage && widget?.rect?.width > 0 && widget.rect.height > 0 && !widget.hidden && !widget.noView);
    chooseMode('select', 'certificate-sign');
    setCertificateTarget({ kind: 'existing', name: field.fieldName, page: (targetPage ?? page).index, visible });
    if (visible) {
      setOverlay(widget.rect);
      setReveal(widget.rect);
    }
  }
  function chooseCertificate() {
    if (!certificateTarget || !allowedTools['certificate-sign']) return;
    if (hasRedactionDraft) { reviewRedaction(); return; }
    return run(async () => {
      const filled = await commitValues();
      setDialog({ type: 'certificate-sign', target: certificateTarget, cursor: filled?.after ?? history.cursor,
        hasSigned: certificateInventory.value?.hasSigned });
    });
  }
  function openOrganizer({ replace = false, review = null, task, returnToFinder = false } = {}) {
    if (review && hasRedactionDraft) { reviewRedaction(); return; }
    chooseMode('select', 'pages');
    setPageError('');
    setPageNotice('');
    setSelectedExtraction(null);
    setDialog({ type: 'organize', replace, review, task, returnToFinder });
  }
  function closeOrganizer() {
    clearModal();
    if (dialog.returnToFinder) toolFinder.close();
  }
  function openExtraction(split = false) {
    if (hasRedactionDraft) { reviewRedaction(); return; }
    chooseMode('select', 'pages');
    setPageError('');
    setDialog({ type: 'extract', range: String(page.index + 1), split });
  }
  function photoFromPage() {
    return run(async () => {
      if (!preview.ready) return;
      const result = await renderPageImage(doc, { ...page, rotation: 0 }, 2100, signal, preview.pdf);
      setDialog({ type: 'scan', blob: result.blob });
    }, t('正在准备扫描页…', 'Preparing the scanned page…'));
  }
  function previewDroppedImage(file, target, point) {
    if (file.size > photoInputBytes) {
      report(t('请选择 30 MiB 以内的图片。', 'Choose an image below 30 MiB.'));
      return;
    }
    setDialog({ type: 'photo', blob: file, drop: { target, point, revision, doc } });
  }
  function placePhoto(result) {
    if (dialog?.drop) {
      const { target, point, revision: droppedAt, doc: source } = dialog.drop;
      if (source !== doc || revision !== droppedAt || !allowedTools.image || !pages.includes(target)) {
        throw new Error(t('文件已更改，请重试。', 'The file changed. Try again.'));
      }
      const { box, transform } = droppedImagePlacement(target, point, result);
      const rect = uprightBox(box, transform, target.rotation);
      setDialog(null);
      return write((current) => addStamp(current.page(target.ref).annotations, rect, uprightRotation(target.rotation), result), {
        focus: () => target.ref, keepFormDrafts: true, preservePageText: true,
        done: ({ annotation }) => {
          if (menu === 'text' && text.value) focusTextDraft();
          else selectCreatedMark(annotation);
        },
      });
    }
    if (dialog?.type === 'page-image-photo') return changePageImage(dialog.image, 'replace', { blob: result.blob });
    if (dialog?.type === 'scan') {
      setDialog(null);
      return write(() => guarded(currentPage().annotations.create({
        subtype: 'stamp', box: { x: 0, y: 0, width: page.size.width, height: page.size.height }, fit: 'contain',
        subject: t('增强后的扫描图层', 'Enhanced scan layer'), print: true,
      }, { resources: { appearance: result.blob } })), { done: () => chooseMode('select', 'object') });
    }
    setDialog(null);
    chooseMode('image');
    setAsset({ ...result, placementKey: Symbol() });
  }
  function applyClear(box, color = '#ffffff') {
    setDialog(null);
    setOverlay(null);
    return write(async () => {
      const result = await prepareRedaction({ file: source.file, editor, marks: [{ page: page.index, box }],
        settings: { color }, signal, report: () => {} });
      if (result.status !== 'ready') throw new Error(t('无法清除所选区域。', 'This page region could not be cleared.'));
      return editor.replace(await result.file.arrayBuffer(), { undoable: true, expectedPages: pages.length });
    }, { done: () => { chooseMode('select'); report(t('已清除所选区域的内容。', 'The selected region has been cleared.')); } });
  }
  function showRedaction(mark) {
    setRedactionFocus(mark);
    if (!mark) { setReveal(null); return; }
    const target = pages[mark.page];
    pick(target);
    setReveal(redactionZones(mark, target)[0]?.box ?? null);
  }
  async function prepareRedactionExport(marks, settings, operationSignal, progress) {
    if (info.encrypted || source.password) return { status: 'encrypted' };
    operationSignal.throwIfAborted();
    const pending = await pendingFormEntries([...fill.drafts.keys()], operationSignal);
    const values = pending && checkedFormValues(pending.entries, pending.plan).values;
    const prepareCopy = values && (async (copy) => {
      const result = await cancellable(editor.setFormValues(values, copy), operationSignal);
      warnFormFonts(result, report);
    });
    return prepareRedaction({ file: source.file, editor, marks, settings, signal: operationSignal, report: progress, prepareCopy });
  }
  function reviewRedaction(extraTerms) {
    setDialog({ type: 'redaction-copy', marks: redactionMarks, extraTerms: Array.isArray(extraTerms) ? extraTerms : [] });
  }
  function openBatchReplace(fromPanel = false) {
    if (!allowedTools['batch-replace']) return;
    if (hasRedactionDraft) { reviewRedaction(); return; }
    setDialog({ type: 'batch-replace', fromPanel, document: doc, cursor: history.cursor });
  }
  function closeBatchReplace() {
    setDialog(null);
    if (dialog.fromPanel) focusBatchReplace();
    else toolFinder.close();
  }
  function applyBatchReplacement(candidate, onFailure) {
    if (!allowedTools['batch-replace'] || dialog.document !== doc || dialog.cursor !== history.cursor) {
      onFailure(t('文件已有改动。请重新打开查找与替换。', 'This PDF has changed. Open Find and replace again.'));
      return;
    }
    return write(async () => editor.replace(await candidate.copy.arrayBuffer(),
      { undoable: true, priorSize: candidate.file.size, expectedPages: pages.length }),
     { index: candidate.indices[0], keepFormDrafts: true, keepReviewNote: true, contentRewrite: true, onFailure, done() {
      closeBatchReplace();
      const values = { count: formatNumber(candidate.count) };
      report(candidate.count === 1
        ? t('已更新 {count} 处原文。可一次撤销。', 'Updated {count} match. Undo is available.', values)
        : t('已更新 {count} 处原文。可一次撤销。', 'Updated {count} matches. Undo is available.', values));
    } });
  }
  function replaceText(candidate, index, onApplied, committed) {
    const proposal = dialog?.proposal;
    const paragraph = dialog?.choice?.paragraph;
    let selectedFile;
    if (proposal && (!canReviewProposal || dialog.document !== doc || dialog.cursor !== history.cursor)) {
      setDialog(null);
      setReviewError(t('文件已有改动。请重新预览建议。', 'This PDF has changed. Preview the suggestion again.'));
      return;
    }
    setDialog(null);
    setOverlay(null);
    return write(async () => {
      const result = await editor.replace(await candidate.copy.arrayBuffer(), { undoable: true, expectedPages: pages.length });
      if (result) committed?.(true);
      return result;
    }, { index, keepFormDrafts: true, keepReviewNote: true, contentRewrite: true, confirmedEdit: dialog?.draftSnapshot,
      // Ask during the confirmation gesture, before committing anything if the picker is cancelled.
      beforeCommit: dialog?.saveTo === 'file' ? async () => { selectedFile = await chooseSaveFile(); } : undefined,
      onFailure: proposal ? setReviewError : undefined, done: (_, cursor) => {
      if (proposal) {
        chooseReview();
        setSelected(candidate.selected);
        report(t('已采纳建议并更新正文。可以撤销这个决定。', 'Suggestion applied to the page text. You can undo this decision.'));
      } else {
        chooseMode(paragraph ? 'replace-paragraph' : 'replace-text', 'replace');
        if (dialog?.saveTo) saveAfterReplacement.current = { destination: dialog.saveTo, selectedFile, cursor };
        report(candidate.formatting ? t('已更新页面文字格式。', 'The page text formatting has been updated.') :
          t('已替换页面文字。', 'The page text has been replaced.'));
        onApplied?.();
      }
    } });
  }
  function structure(command, box) {
    setDialog(null);
    setOverlay(null);
    return write(async (current) => {
      if (info.size > structureLimit) throw new Error(t('请将 PDF 拆小后再进行裁边或图层清理。', 'Split this PDF before cropping or removing named layers.'));
      const bytes = await guarded(current.download({ mode: 'rewrite' }));
      if (bytes.byteLength > structureLimit) throw new Error(t('请将 PDF 拆小后再进行裁边或图层清理。', 'Split this PDF before cropping or removing named layers.'));
      const worker = createWorkerClient(new Worker(new URL('./structure.worker.js', import.meta.url), { type: 'module' }),
        'The page structure processor stopped.');
      const close = () => worker.close();
      signal.addEventListener('abort', close, { once: true });
      try {
        const result = await worker.call('edit', { command, bytes, pageIndex: page.index, box }, null, [bytes.buffer]);
        if (!result.changed) {
          report(result.skipped ? t('没有找到可清除的命名水印，部分页面需要手动框选。',
            'No named watermark was found. Some pages need a manual selection.') :
            t('未找到可直接移除的命名水印。', 'No removable named watermark was found.'));
          return;
        }
        await editor.replace(result.bytes);
        return result;
      } finally { signal.removeEventListener('abort', close); close(); }
    }, { done: (result) => { chooseMode('select'); report(command === 'crop' ? t('已裁剪页面。', 'Cropped the page.') :
      t('已移除 {count} 处命名水印。', 'Removed {count} named watermarks.', { count: result.changed })); } });
  }
  function clearModal() { setDialog(null); setOverlay(null); }
  function addPageText() {
    setTextPreset(null);
    chooseMode('text');
    if (!window.matchMedia('(pointer: coarse)').matches) focusTextDraft();
  }
  function resumePageText() {
    setDialog(null);
    addPageText();
  }
  function insertDate() {
    if (!allowedTools['insert-date']) return;
    clearModal();
    if (menu !== 'text' || !text.dateOptions) {
      const now = new Date();
      const dateOptions = [...new Set([localCalendarDate(now, locale), localCalendarDate(now)])];
      setTextPreset({ ...initialText, value: dateOptions[0], size: 14, dateOptions,
        returnToText: menu === 'text', previous: menu === 'text' ? textPreset : null });
    }
    chooseMode('text');
    if (!window.matchMedia('(pointer: coarse)').matches) focusTextDraft();
  }
  function cancelDate() {
    setTextPreset(text.previous);
    if (text.returnToText) focusTextDraft();
    else {
      chooseMode('select', 'object');
      focusToolsToggle();
    }
  }
  function closeDelivery() {
    if (dialog?.type === 'fixed-form' && dialog.fromFormPanel) setReturningToFormTool('fixed-form');
    clearModal();
  }

  const compressTitle = hasRedactionDraft ? ['压缩原工作副本', 'Compress source PDF'] : ['压缩 PDF', 'Compress PDF'];
  const compressLabel = t(...compressTitle);
  const tools = [
    ['edit', t('编辑', 'Edit'), [
      ['select', MousePointer2, t('选择', 'Select'), () => chooseMode('select', 'object')],
      ['text', Pencil, t('加文字', 'Add text'), addPageText],
      ['image', ImagePlus, t('插入图片', 'Insert image'), () => setDialog({ type: 'photo' })],
      ['page-images', Image, t('编辑原图', 'Edit page images'), () => chooseMode('page-images')],
      ['table', Table2, t('加表格', 'Add table'), () => openTableDialog()],
      ['replace', Replace, t('编辑文字', 'Edit text'), openTextReplacement],
      ['watermark', Droplets, t(...watermarkTitle), () => deliver('watermark')],
      ['links', Link2, t(...pdfLinkEditTitle), () => { chooseLinkMode(); focusLinkHint(); }],
    ]],
    ['markup', t('批注与标记', 'Comments and markup'), [
      ['review', MessageSquare, t('审阅', 'Review'), () => chooseReview(reviewNoteDraft ? 'review-note' : 'select')],
      ['ink', PenLine, t('画笔', 'Pen'), () => chooseMode('ink')],
      ['highlight', ScanLine, t('标亮区域', 'Highlight area'), () => chooseMode('highlight')],
      ['shape', Square, t('图形', 'Shapes'), () => chooseMode('shape')],
    ]],
    ['form', t('填写和签名', 'Fill and sign'), [
      ['forms', BookOpen, t('填表', 'Forms'), () => chooseMode('forms')],
      ['design', SquarePen, t('制作表单', 'Design form'), () => { setFormError(''); chooseMode('select', 'design'); }],
      ['signature', Signature, t('签名', 'Sign'), () => setDialog({ type: 'signature' })],
      ['insert-date', CalendarPlus, t('插入日期', 'Insert date'), insertDate],
      ['certificate-sign', FileKey2, t('使用证书签署', 'Sign with a certificate'), () => chooseMode('select', 'certificate-sign')],
    ]],
    ['organize', t('整理页面', 'Organize pages'), [
      ['pages', Layers, t('整理页面', 'Organize pages'), () => chooseMode('select', 'pages')],
      ['running-labels', Rows3, t('页码', 'Page numbers'), () => deliver('running-labels')],
      ...(onCombine ? [['merge-pdf', Layers, t(...mergePdfTitle), () => deliver('merge-pdf')]] : []),
      ['page-crop', Crop, t(...pageCropTitle), () => deliver('page-crop')],
      ['page-size', Crop, t(...pageSizeTitle), () => deliver('page-size')],
      ['extract-pages', ArrowDownToLine, t('提取指定页', 'Extract page range'), () => openExtraction()],
      ...(pages.length > 1 ? [['split-pages', Scissors, t('拆分 PDF', 'Split PDF'), () => openExtraction(true)]] : []),
      ['bookmarks', Bookmark, t('书签', 'Bookmarks'), () => chooseMode('select', 'bookmarks')],
    ]],
    ['convert', t('转换文件', 'Convert files'), [
      ['compress', Minimize2, compressLabel, () => deliver('compress')],
      ['searchable', ScanLine, t('让 PDF 可搜索', 'Make PDF searchable'), () => deliver('searchable')],
      ['table-extract', FileSpreadsheet, t('PDF 转 Excel', 'PDF to Excel'), () => deliver('table-extract')],
      ['word-export', FileText, t('PDF 转 Word', 'PDF to Word'), () => deliver('word-export')],
      ['image-export', Image, t(...pageImageExportTitle), (format) => deliver('image-export', format === 'jpg' ? 'jpg' : undefined)],
    ]],
    ['privacy', t('保护与检查', 'Protection and checks'), [
      ['protection', LockKeyhole, t(...pdfPasswordTitle), () => deliver('protection')],
      ...(info.encrypted ? [['remove-protection', LockKeyhole, t(...removePasswordTitle), () => deliver('remove-protection')]] : []),
      ['redaction', Shield, t('PDF 脱敏', 'Redact'), () => chooseMode('select', 'redaction')],
      ['privacy', ShieldCheck, t('检查 PDF 隐私', 'Check PDF privacy'), () => deliver('privacy')],
      ['compare', GitCompareArrows, t('比较 PDF 版本', 'Compare PDF versions'), () => deliver('compare')],
      ['preflight', ScanSearch, t('PDF 交付检查', 'Check PDF delivery'), () => deliver('preflight')],
      ['marks', Eraser, t(...cleanupTitle), () => chooseMode('select', 'marks')],
      ['straighten', ScanLine, t('校正扫描倾斜', 'Straighten scanned pages'), () => deliver('straighten')],
    ]],
  ];
  const headerActions = {
    print: () => deliver('print'), share: () => deliver('share'), protection: () => deliver('protection'),
    compress: () => deliver('compress'), download,
  };
  const toolActions = toolFinder.open || initialAction && !initialActionOpened.current ? [
    ...tools.flatMap(([, , items]) => items.map(([id, icon, , run]) => ({ id, icon, run, allowed: allowedTools[id],
      label: id === 'compress' && hasRedactionDraft ? compressTitle : undefined }))),
    ...Object.entries(pdfReviewTools).map(([id, kind]) => ({ id, icon: markIcons[kind] ?? MessageSquare,
      run: () => openMark(kind), allowed: allowedTools[id] })),
    { id: 'find-text', icon: Search, allowed: canFind, run: (term) => {
      if (term) setFindQuery({ text: term, autoSearch: true });
      openFind();
    } },
    { id: 'draw-line', icon: Minus, run: () => drawShape('line'), allowed: allowedTools['draw-line'] },
    { id: 'draw-arrow', icon: ArrowUpRight, run: () => drawShape('arrow'), allowed: allowedTools['draw-arrow'] },
    { id: 'page-tables', icon: Table2, run: choosePageTables, allowed: allowedTools['page-tables'] },
    { id: 'existing-table', icon: Table2, run: editExistingTable, allowed: allowedTools['existing-table'] },
    { id: 'batch-replace', icon: Replace, run: () => openBatchReplace(), allowed: allowedTools['batch-replace'] },
    { id: 'copy-pages', icon: Copy, run: () => openOrganizer({ task: 'copy-pages', returnToFinder: true }), allowed: allowedTools['copy-pages'] },
    { id: 'delete-pages', icon: Trash2, run: () => openOrganizer({ task: 'delete-pages', returnToFinder: true }), allowed: allowedTools['delete-pages'] },
    { id: 'rotate-pages', icon: RotateCw, run: () => openOrganizer({ task: 'rotate-pages', returnToFinder: true }), allowed: allowedTools['rotate-pages'] },
    { id: 'insert-pages', icon: FilePlus2, run: () => openOrganizer({ task: 'insert-pages', returnToFinder: true }), allowed: allowedTools['insert-pages'] },
    { id: 'add-blank-page', icon: FilePlus2, run: () => openOrganizer({ task: 'add-blank-page', returnToFinder: true }), allowed: allowedTools['add-blank-page'] },
    { id: 'organize-pages', icon: Layers, run: (task) => openOrganizer({ task, returnToFinder: true }), allowed: allowedTools['organize-pages'] },
    { id: 'blank-pages', icon: ScanSearch, run: () => openOrganizer({ review: 'blank', returnToFinder: true }), allowed: allowedTools['blank-pages'] },
    { id: 'duplicate-pages', icon: CopyCheck, run: () => openOrganizer({ review: 'duplicates', returnToFinder: true }), allowed: allowedTools['duplicate-pages'] },
    { id: 'replace-pages', icon: FileCheck2, run: () => openOrganizer({ replace: true, returnToFinder: true }), allowed: allowedTools['replace-pages'] },
    { id: 'page-labels', icon: Tag, run: () => deliver('page-labels'), allowed: allowedTools['page-labels'] },
    { id: 'contents-pages', icon: ListOrdered, run: () => deliver('contents-pages'), allowed: allowedTools['contents-pages'] },
    { id: 'heading-bookmarks', icon: ScanSearch, run: () => findHeadingBookmarks(), allowed: allowedTools['heading-bookmarks'] },
    { id: 'printed-bookmarks', icon: ListOrdered, run: () => findHeadingBookmarks('printed-bookmarks'), allowed: allowedTools['printed-bookmarks'] },
    { id: 'bookmark-transfer', icon: ArrowRightLeft, run: openBookmarkTransfer, allowed: allowedTools['bookmark-transfer'] },
    { id: 'form-data', icon: FileJson, run: () => openFormData(), allowed: allowedTools['form-data'] },
    { id: 'form-reset', icon: RotateCcw, run: () => openFormReset(), allowed: allowedTools['form-reset'] },
    { id: 'review-exchange', icon: MessagesSquare, run: () => openReviewExchange(), allowed: allowedTools['review-exchange'] },
    { id: 'attachments', icon: Paperclip, run: () => openAttachments(), allowed: allowedTools.attachments },
    { id: 'form-responses', icon: FileSpreadsheet, run: openFormResponses, allowed: allowedTools['form-responses'] },
    { id: 'batch-fill', icon: FileSpreadsheet, run: openBatchFill, allowed: allowedTools['batch-fill'] },
    { id: 'batch-numbering', icon: ListOrdered, run: () => deliver('batch-numbering'), allowed: allowedTools['batch-numbering'] },
    { id: 'spread-split', icon: Scissors, run: () => deliver('spread-split'), allowed: allowedTools['spread-split'] },
    { id: 'photo-correct', icon: ScanLine, run: () => setDialog({ type: 'photo', perspective: true }), allowed: allowedTools['photo-correct'] },
    ...(onPhotos ? [{ id: 'photo-pdf', icon: Image, run: () => onPhotos(toolFinder.close), allowed: true }] : []),
    { id: 'detect-fields', icon: ScanLine, run: () => { chooseMode('select', 'design'); configureDetection(); }, allowed: allowedTools['detect-fields'] },
    { id: 'verify-signatures', icon: BadgeCheck, run: verifyOriginal, allowed: Boolean(verifyOriginal), label: ['验证原始 PDF 签名', 'Verify original PDF signatures'] },
    { id: 'fixed-form', icon: FileCheck2, run: () => deliver('fixed-form'), allowed: info.fillAllowed && !info.encrypted },
    { id: 'review-copy', icon: FileCheck2, run: () => deliver('review-copy'), allowed: true },
    { id: 'document-properties', icon: FileText, run: () => deliver('document-properties'), allowed: allowedTools['document-properties'] },
    { id: 'opening-view', icon: FileText, run: () => deliver('opening-view'), allowed: allowedTools['opening-view'] },
    { id: 'booklet', icon: BookOpen, run: () => deliver('booklet'), allowed: allowedTools.booklet },
    { id: 'print', icon: Printer, run: headerActions.print, allowed: info.printAllowed,
      label: hasRedactionDraft ? ['打印原工作副本', 'Print source PDF'] : undefined },
    { id: 'share', icon: Share2, run: headerActions.share, allowed: true,
      label: hasRedactionDraft ? ['分享原工作副本', 'Share source PDF'] : undefined },
    { id: 'download', icon: ArrowDownToLine, run: headerActions.download, allowed: true,
      label: hasRedactionDraft ? ['检查隐去副本', 'Review redacted copy'] : undefined },
    ...(canSaveToFile ? [{ id: 'save-local-file', icon: Save, run: () => download('file'), allowed: true }] : []),
  ].map(({ allowed, run, ...action }) => {
    const rewrite = signedEdit && pdfToolsThatRewrite.has(action.id);
    const restriction = signedEdit ? signedEditRestriction(signedEdit, rewrite) :
      encryptedRequirements?.has(action.id) ? encryptedPdfToolRestriction : pdfToolRestriction;
    return { ...action, disabled: !allowed || rewrite ? restriction : null,
      run: (...args) => { setMobilePages(false); setToolsOpen(false); run(...args); } };
  }) : [];
  useEffect(() => {
    if (!initialAction || initialActionOpened.current || signal.aborted) return;
    initialActionOpened.current = true;
    if (initialAction === 'attachment-add') { openAttachments('add'); return; }
    const command = toolActions.find(({ id, disabled }) => id === initialAction && !disabled);
    if (initialAction === 'organize-pages') command?.run(source.initialAction);
    else command?.run();
  }, [initialAction]);
  useEffect(() => {
    if (!initialReplacement || initialReplacementApplied.current) return;
    if (signal.aborted || !allowedTools.replace) { completeInitialProposal?.(false); return; }
    initialReplacementApplied.current = true;
    const applied = replaceText(initialReplacement, initialPage - 1, onReplacementApplied, completeInitialProposal);
    if (completeInitialProposal) void Promise.resolve(applied).finally(() => completeInitialProposal(false));
  }, [initialReplacement]);
  // The finder and H still open the review composer with style and search options.
  const canHighlightText = allowedTools['highlight-text'] && info.extractAllowed;
  const toolbarGroups = tools.map(([group, label, items]) => {
    const available = items.filter(([id]) => allowedTools[id]);
    if (group === 'markup' && canHighlightText) {
      available.unshift(['highlight-text', Highlighter, reviewLabel('highlight', t), activateTextHighlighter]);
    }
    return [group, label, available];
  }).filter(([, , items]) => items.length);
  const formWorkspace = menu === 'forms' || menu === 'design';
  const activeTool = !menu || menu === 'object' ? 'select' : menu === 'page-tables' ? 'table' : ['crop', 'scan', 'redact'].includes(mode) ? 'marks' : menu;
  const primaryIds = ['replace', 'text', 'signature', 'forms', 'pages'];
  const toolbarItems = toolbarGroups.flatMap(([, , items]) => items);
  const primaryTools = primaryIds.map((id) => toolbarItems.find(([key]) => key === id)).filter(Boolean);
  const shortcutIds = ['select', canHighlightText ? 'highlight-text' : 'highlight', 'ink', 'shape', 'image', 'redaction'];
  const desktopTools = shortcutIds.map((id) => toolbarItems.find(([key]) => key === id)).filter(Boolean);
  const moreTools = toolbarGroups.map(([group, heading, items]) => [group, heading, items.filter(([id]) => !primaryIds.includes(id))])
    .filter(([, , items]) => items.length);
  function toolButton([id, Icon, label, action], primary = false) {
    return <Button key={id} icon={Icon} data-edit-tool={id} data-wide-shortcut={shortcutIds.includes(id) || undefined}
      disabled={Boolean(busy) || drafting} aria-pressed={activeTool === id}
      aria-label={primary ? label : undefined} title={primary ? label : undefined}
      className={activeTool === id ? 'active-tool' : ''}
      onClick={(event) => {
        setToolsOpen(false);
        if (hasRedactionDraft && !['redaction', 'text', 'forms'].includes(id)) { reviewRedaction(); return; }
        action();
        if (!primary && id !== 'insert-date' && event.detail === 0) focusToolsToggle();
      }}>
      <span>{label}</span></Button>;
  }
  const undoNote = t('改动应用到当前副本后会从此处重新开始撤销记录。', 'This changes the working copy and starts a fresh undo history.');
  const printLabel = hasRedactionDraft ? t('打印原工作副本', 'Print source PDF') : t('打印 PDF', 'Print PDF');
  const shareLabel = hasRedactionDraft ? t('分享原工作副本', 'Share source PDF') : t('分享 PDF', 'Share PDF');
  const draftReviewLabels = {
    print: printLabel, share: shareLabel, compress: compressLabel, 'image-export': t(...pageImageExportTitle),
    'review-copy': t('制作审阅副本', 'Create review copy'),
    'merge-pdf': t(...mergePdfTitle), protection: t(...pdfPasswordTitle), 'remove-protection': t(...removePasswordTitle),
  };
  const reviewTextBeforeLeaving = hasReplacementDraft && (hasReviewDraft || hasAnnotationDraft || hasUnplacedText);
  const deliveryLabel = dialog && draftReviewLabels[dialog.destination];
  const deliveryDescription = deliveryLabel && <span ref={linkDialogDescription} id={deliveryDescriptionId}>{deliveryLabel}</span>;
  const omitAnnotationChanges = dialog && <Button onClick={omitDrafts}>
    {deliveryLabel ? t('不含这些改动，继续', 'Continue without these changes') :
      dialog.destination === 'file' ? t('保存不含这些改动的 PDF', 'Save without these changes') :
      t('下载不含这些改动的 PDF', 'Download without these changes')}
  </Button>;
  const unplacedText = dialog && hasUnplacedText && <label className="field">
    <span ref={deliveryLabel ? undefined : linkDialogDescription} id={deliveryLabel ? undefined : deliveryDescriptionId}>
      {t('这段文字尚未放到页面上。', 'This text has not been placed on the page.')}
    </span>
    <textarea dir="auto" rows={3} value={pageText.value} readOnly />
  </label>;
  return <section className="pdf-editor" data-form-workspace={formWorkspace || undefined} aria-label={t('PDF 编辑器', 'PDF editor')}>
    <header className="edit-header">
      <Button ref={readTrigger} icon={ArrowLeft} className="pdf-back-to-reader" aria-label={t('返回阅读', 'Back to reading')}
        title={t('返回阅读', 'Back to reading')} disabled={Boolean(busy) || drafting} onClick={() => read()}>
        <span>{t('返回阅读', 'Back to reading')}</span>
      </Button>
      <IconButton ref={findTrigger} icon={Search} className="edit-find-trigger" label={t('查找 PDF 正文', 'Find text in PDF')}
        aria-keyshortcuts="Control+f Meta+f Control+k Meta+k" aria-expanded={findOpen && canFind} disabled={!canFind}
        onClick={findOpen ? closeFind : openFind} />
      <PdfToolButton show={toolFinder.show} disabled={Boolean(busy) || drafting} trigger={toolFinder.trigger} />
      <div className="edit-desktop-tools">{desktopTools.map((item) => toolButton(item, true))}</div>
      <div className="edit-header-actions">
        <span aria-live="polite">{!fileSaveProgress && !verifyingRevision && (busy || (drafting ? t('保存笔迹后可下载', 'Save your pen strokes to export') :
          hasRedactionDraft ? t('隐去标记待应用', 'Redaction marks pending') :
          hasDraftValues ? t('表单填写待应用', 'Form entries pending') : pendingEdits ? t('改动待下载', 'Changes to download') : ''))}</span>
        <IconButton icon={Undo2} label={t('撤销 PDF 修改', 'Undo PDF edit')} disabled={Boolean(busy) || drafting || !history.undo.length && !hasDraftValues} onClick={() => stepHistory('undo')} />
        <IconButton icon={Redo2} label={t('重做 PDF 修改', 'Redo PDF edit')} disabled={Boolean(busy) || drafting || !history.redo.length ||
          hasDraftValues && !keepsPendingDrafts(history.redo.at(-1), 'redo')} onClick={() => stepHistory('redo')} />
        <Button icon={Printer} className="pdf-delivery-action" aria-label={printLabel} title={printRestriction ?? printLabel}
          aria-describedby={printRestriction ? restrictionId : screenOnlyCount ? formPrintNoteId : undefined} disabled={Boolean(busy) || drafting || !info.printAllowed} onClick={headerActions.print}><span>{t('打印', 'Print')}</span></Button>
        <Button icon={Share2} className="pdf-delivery-action" aria-label={shareLabel} title={shareLabel}
          disabled={Boolean(busy) || drafting} onClick={headerActions.share}><span>{t('分享', 'Share')}</span></Button>
        {!signedEdit && <><Button icon={LockKeyhole} className="pdf-delivery-secondary pdf-password-action" aria-label={t(...pdfPasswordTitle)}
          title={info.encrypted ? [t(...pdfPasswordTitle), t(...removePasswordTitle)].join(' · ') : t(...pdfPasswordTitle)}
          disabled={Boolean(busy) || drafting} onClick={headerActions.protection}><span>{t('密码', 'Password')}</span></Button>
          <Button icon={Minimize2} className="pdf-delivery-secondary pdf-compress-action" aria-label={compressLabel} title={compressLabel}
            disabled={Boolean(busy) || drafting} onClick={headerActions.compress}><span>{t('压缩', 'Compress')}</span></Button></>}
        <Button ref={downloadTrigger} icon={ArrowDownToLine} className="pdf-save-copy" variant="primary"
          aria-disabled={Boolean(busy) || undefined} disabled={drafting} onClick={headerActions.download}>
          <span>{hasRedactionDraft ? t('检查隐去副本', 'Review redacted copy') : t('下载 PDF', 'Download PDF')}</span></Button>
      </div>
      {offerRecovery && busy && !dialog && !showingWorkbook && source.hasRecoveryCopy?.() && <div className="pdf-editor-recovery">
        <p role="status">{t('恢复副本可能不包含最近的改动。', 'Recent changes may be missing from the recovery copy.')}</p>
        <Button onClick={() => { if (lock.current && !signal.aborted) source.reloadRecoveryCopy(); }}>
          {t('从恢复副本重新打开 PDF', 'Reload PDF from recovery copy')}</Button>
      </div>}
    </header>
    <PdfFileNotices indicators={fileIndicators} printRestriction={printRestriction} restrictionId={restrictionId}
      openAttachments={allowedTools.attachments && (() => openAttachments())} disabled={Boolean(busy) || drafting}
      checkPrivacy={!sourceInfo.encrypted && !signedEdit && (() => deliver('privacy'))} />
    {requestedCursor === history.cursor && pendingEdits && !recoveryIncomplete && <ConfirmPdfDownload host={pdfStatus}
      disabled={Boolean(busy)} confirm={() => {
        if (lock.current || signal.aborted) return;
        setHistory((previous) => previous.cursor === requestedCursor ? { ...previous, saved: requestedCursor } : previous);
        setRequestedCursor(null);
        focusDownload();
      }} />}
    {findOpen && canFind && <EditFindBar key={doc.id + ':' + revision} doc={doc} pages={pages} input={findInput} query={findQuery.text}
      layers={findLayers.value && previewRequest.pdf} signal={signal} revealLayer={(config) => setShownLayer({ pdf: previewRequest.pdf, config })}
      options={findOptions} configure={setFindOptions} autoSearch={findQuery.autoSearch}
      resume={findQuery.revision === revision && samePage(findQuery.page, page.ref) ? findQuery.index : undefined}
      change={(text) => { setFindQuery({ text }); setReveal((previous) => previous?.findSegments ? null : previous); }}
      locate={(target, match, index) => {
        setFindQuery({ text: findQuery.text, revision, page: target.ref, index });
        pick(target, true);
        if (match.segments?.length) setReveal({ ...match.segments[0].rect, findSegments: match.segments });
      }} close={closeFind} />}
    {(fileSaveProgress || verifyingRevision) && <div className="pdf-file-save-progress">
      <Loader value={fileSaveProgress?.value} max={fileSaveProgress?.max} phase={verifyingRevision ? 'revision' : fileSaveProgress.max ? 'write' : 'prepare'}>
        {verifyingRevision ? revisionVerificationLabel : fileSaveProgress.max ? busy : t('正在生成 PDF…', 'Creating the PDF…')}
      </Loader>
    </div>}
    {signedEdit && <div className="pdf-signed-status" role="status"><BadgeCheck size={16} aria-hidden="true" />{t(...signedEditMessage(signedEdit))}</div>}
    <div className={'edit-workarea' + (menu === 'bookmarks' ? ' has-bookmarks' : '') + (menu === 'links' ? ' has-links' : '') + (detection ? ' has-form-detection' : '') +
      (menu === 'redaction' ? ' has-redaction' : '') + (!hasInspector ? ' no-edit-panel' : '')} data-edit-panel={menu ?? undefined}>
      <nav className="edit-tools-bar" ref={toolbar} aria-label={t('PDF 修改工具', 'PDF editing tools')}
        onBlur={(event) => {
          if (toolsOpen && event.relatedTarget && !event.currentTarget.contains(event.relatedTarget)) setToolsOpen(false);
        }}>
        <div className="edit-primary-tools">{primaryTools.map((item) => toolButton(item, true))}</div>
        <IconButton className="edit-mobile" icon={PanelLeft} label={t('展开页面列表', 'Open page list')} ref={pageListToggle}
          aria-expanded={mobilePages} aria-controls={pageListId} onClick={togglePageList} onKeyDown={dismissPageList} />
        <Button icon={ChevronDown} className="edit-tools-toggle" ref={toolsToggle} aria-expanded={toolsOpen} aria-controls="pdf-edit-tool-buttons"
          onClick={() => { setMobilePages(false); setToolsOpen(!toolsOpen); }}>{t('编辑工具', 'Editing tools')}</Button>
        <div className={'edit-tool-buttons' + (toolsOpen ? ' tools-open' : '')} id="pdf-edit-tool-buttons">
          {moreTools.map(([group, heading, items]) => <div key={group} className="edit-tool-group" data-tool-group={group} role="group" aria-label={heading}>
            <span className="edit-tool-group-heading" aria-hidden="true">{heading}</span>
            {items.map((item) => toolButton(item))}
          </div>)}
        </div>
        {canShowPanel && <Button ref={panelToggle} className="edit-panel-toggle" icon={allowedTools.review ? MessagesSquare : PanelRight}
          aria-label={panelLabel} title={panelLabel} aria-expanded={showSuggestions} aria-controls={showSuggestions ? panelId : undefined}
          onClick={() => { setShowPanel(!showSuggestions); setToolsOpen(false); setMobilePages(false); }}>
          <span>{allowedTools.review ? t('批注', 'Comments') : panelLabel}</span></Button>}
        <CanvasControls zoom={zoom} fit={fit} onZoom={changeZoom} pan={pan} setPan={setPan} scale={canvasScale} />
      </nav>
      <PageRail id={pageListId} doc={doc} pages={pages} current={page} revision={revision} preview={preview}
        continuous={continuous} setContinuous={setContinuous} pick={pick} busy={Boolean(busy) || drafting} reorder={info.assembleAllowed ? reorder : undefined}
        mobile={mobilePages} close={closePageList} closeButton={pageListClose} onEscape={dismissPageList} />
      <Canvas doc={doc} page={page} pages={pages} continuous={continuous && !drafting} pick={pick} revision={revision} frameTransition={frameTransition} entryPaint={entryPaint} preview={canvasPreview} compatible={alternate} uprightStamps={uprightStamps} annotations={editingImages ?
        imageItems.map((image) => ({ ...image, subtype: 'page-image' })) :
        editingTables ? tableItems.map((table, index) => ({ ...table, subtype: 'page-table',
          subject: tableItems.length > 1 ? t('表格 {table}', 'Table {table}', { table: formatNumber(index + 1) }) : t('表格', 'Table') })) :
        detection || menu === 'redaction' || !info.annotateAllowed ? [] : canvasItems} selected={selected}
        mode={notePlacementBlocked ? 'select' : mode} asset={asset} line={drawingLine ? shape : null} pathShape={drawingPath ? shape : null}
        zoom={zoom} fit={fit} pan={pan} reportScale={setCanvasScale} busy={Boolean(busy || menu === 'forms' && form.pending)}
        onSelect={editingImages ? selectImage : editingTables ? selectTable : menu === 'links' ? selectLink : pickNote} onPlace={drawingLine ? placeLine : place}
        onDropImage={allowedTools.image && !dialog && !drafting && !asset && !hasRedactionDraft ? previewDroppedImage : undefined}
        placementButton={photoPlacement ? bindPhotoPlacement : undefined}
        onLineChange={!signedEdit && info.annotateAllowed ? (note, linePoints) => changeNote(note, { linePoints }) : undefined}
        onMove={editingImages ? (image, rect) => changePageImage(image, 'frame', { rect }) : editingTables ?
          (table, rect) => changePageTable({ action: 'frame', id: table.id, rect }) : menu === 'links' ? moveLink : moveNote}
        onEditLink={(note) => showLink('edit', projectPdfLinks([note], pages)[0])}
        onEditTable={editTable}
        linkAreas={dialog?.type === 'pdf-link' ? dialog.draft.rects : printedLinkOutline ? [printedLinkOutline] : undefined}
        linkMotion={Boolean(linkGeometry.value)}
        overlay={mode === 'review-note' ? reviewNoteHere && reviewNoteDraft.rect : overlay} pen={pen} onStroke={addStroke}
        field={placingField?.draft} fieldMarkers={placingField?.widgets.filter(({ placement }) => samePage(placement.page, page.ref)).map(({ rect }) => rect)}
        textLayout={textLayout.value} textLayoutPending={textLayout.pending} textSelection={paragraphMode ? paragraph : textSelection}
        annotationsPending={notes.pending} markFocus={markFocus} quickReview={quickReview} markReview={markReview}
        replaceSelectedText={canReplaceSelection ? openTextReplacement : undefined}
        copyOriginalText={info.extractAllowed ? copyOriginalText : undefined} noteOnSelection={hasReviewNoteDraft ? undefined : noteOnSelection}
        onTextSelection={menu === 'highlight-text' ? (span) => markReview('highlight', highlight, span) : setTextSelection}
        previewTextSelection={paragraphMode ? (span) => selectParagraph(visibleParagraphLines, span) : undefined}
        reveal={reveal} viewRef={canvasView} zoomRef={canvasZoom} stampFrameRef={stampFrame}
        suggestions={pageSuggestions} detectionSelection={detectionSelection} onSuggestion={openSuggestion} redactions={pageRedactions}
        fill={menu === 'forms' || hasDraftValues ? fill : null} filling={menu === 'forms'} pickFormDate={openFormDatePicker}
        onReviewPoint={positionReviewNote} />
      {showSuggestions && <aside id={panelId} className="edit-inspector edit-suggestions" aria-label={panelLabel}>
        <div className="edit-panel-heading">
          <h3>{panelLabel}</h3>
          <IconButton icon={PanelRight} label={t('收起{title}', 'Collapse {title}', { title: panelLabel })} onClick={() => { setShowPanel(false); focusPanelToggle(); }} />
        </div>
        {allowedTools.review && <section className="pdf-tool-section">
          <p>{t('点击一个词，或在原文上拖动。', 'Click a word or drag across the text.')}</p>
          {Object.values(pdfReviewTools).map((kind) => <Button key={kind} disabled={Boolean(busy)}
            icon={markIcons[kind] ?? MessageSquare} onClick={() => openMark(kind)}>
            {canHighlightText && kind === 'highlight' ? t('标记原文', 'Mark text') : reviewLabel(kind, t)}</Button>)}
        </section>}
        {allowedTools.pages && <section className="pdf-tool-section">
          {allowedTools.review && <h3>{t('页面', 'Pages')}</h3>}
          <Button disabled={Boolean(busy)} icon={Layers} onClick={() => openOrganizer()}>{t('页面总览', 'Page overview')}</Button>
        </section>}
      </aside>}
      <aside className="edit-inspector" hidden={!hasInspector} aria-label={t('编辑选项', 'Edit options')}>
        <ReplacePanel key={replacementSession.id} initialDrafts={replacementSession.drafts} revision={revision}
          pending={setHasReplacementDraft} canResume={!drafting && allowedTools.replace}
          delivery={dialog?.type === 'delivery-text' && { destination: dialog.destination, label: deliveryLabel, dismiss: () => setDialog(null), proceed: omitDrafts }}
          active={menu === 'replace'} doc={doc} pages={pages} page={page} busy={Boolean(busy)}
          layout={textLayout} selection={textSelection} paragraph={paragraph} paragraphMode={paragraphMode}
          openBatch={allowedTools['batch-replace'] ? () => openBatchReplace(true) : undefined} batchTrigger={batchReplaceTrigger}
          findInput={replaceFindInput} previewForSave={previewForSave}
          setParagraphMode={(enabled) => chooseMode(enabled ? 'replace-paragraph' : 'replace-text', 'replace')} seen={(target, match) => {
            if (target) pick(target);
            setTextSelection(match ?? null);
            setReveal(match?.segments[0]?.rect ?? null);
          }}
          addText={allowedTools.text ? addPageText : undefined}
          replace={(choice, takeWorker, saveTo, draftSnapshot, discard) => setDialog({ type: 'replace', choice, takeWorker, saveTo, draftSnapshot, discard })} />
        {detachedAnnotationDrafts.length > 0 && <section className="pdf-tool-section" aria-label={detachedAnnotationMessage}>
          <p role="status">{detachedAnnotationMessage}</p>
          {detachedAnnotationDrafts.map(([key, { draft }]) => <div className="pdf-form-field" key={key}>
            <label className="field">{t('标注文字', 'Annotation text')}
              <textarea dir="auto" rows={3} value={draft.value} readOnly />
            </label>
            <TextAppearanceFields value={draft.style} disabled />
            <Button disabled={Boolean(busy)} onClick={() => { changeAnnotationDraft(key, null); focusRead(); }}>
              {t('丢弃改动', 'Discard changes')}
            </Button>
          </div>)}
        </section>}
        {menu === 'links' && <LinkPanel doc={doc} pages={pages} page={page} revision={revision} notes={notes} signal={signal} mode={mode}
          chooseMode={chooseLinkMode} selected={selected} selectionCount={textSelection?.segments.length}
          activate={revealLink} edit={(row) => showLink('edit', row)} inspect={(row) => showLink('preview', row)}
          remove={(row) => showLink('remove', row)} newFromText={linkFromText} busy={Boolean(busy)} error={dialog ? '' : linkError}
          report={report} editButton={linkEditTrigger} sourceButton={linkHint} focusSource={focusLinkHint} linkGeometry={linkGeometry}
          findAddresses={printedLinkScope ? findPrintedLinks : undefined} addressRead={printedLinks} addressReadKey={printedLinkKey}
          addressTrigger={printedLinkTrigger} showAddress={showPrintedLink} addAddresses={addPrintedLinks}
          revisionAction={canDownloadLinkRevision && <RevisionCopyAction busy={Boolean(busy)} download={() => downloadRevision('links')} />} />}
        {editingImages && <PageImagePanel page={page.index + 1} result={imageRead.value?.result} pending={imageRead.pending}
          progress={imageScanProgress?.key === imageScan ? imageScanProgress : undefined}
          error={imageError} scanError={imageRead.error} retry={retryImageScan ? () => setImageScanAttempt((value) => value + 1) : undefined}
          selected={activeImage} busy={Boolean(busy)} replaceTrigger={imageReplaceTrigger}
          select={(image) => selectImage(image, true)} edit={changePageImage}
          replace={(image) => setDialog({ type: 'page-image-photo', image })}
          insert={allowedTools.image ? () => setDialog({ type: 'photo' }) : undefined} />}
        {menu === 'bookmarks' && <BookmarkPanel key={doc.id} pages={pages} page={page} snapshot={bookmarkOutline} busy={Boolean(busy)}
          createContents={allowedTools['contents-pages'] ? () => deliver('contents-pages') : undefined}
          detectHeadings={allowedTools['heading-bookmarks'] ? () => findHeadingBookmarks() : undefined} headingTrigger={headingTrigger}
          readContents={allowedTools['printed-bookmarks'] ? () => findHeadingBookmarks('printed-bookmarks') : undefined} printedTrigger={printedTrigger}
          transfer={allowedTools['bookmark-transfer'] ? openBookmarkTransfer : undefined} transferTrigger={transferTrigger}
          open={openBookmark} captureView={() => canvasView.current?.()} edit={(task, onFailure) => write((current) => guarded(task(current)), { onFailure })} />}
        {menu === 'pages' && <PageCommands page={page} total={pages.length} busy={Boolean(busy)} turn={orient} step={step} allowExtract={info.extractAllowed}
          downloadRevision={canDownloadCropRevision ? () => downloadRevision('crop') : canDownloadRotationRevision ? () => downloadRevision() : undefined}
          pageLabels={allowedTools['page-labels'] ? () => deliver('page-labels') : undefined}
          runningLabels={allowedTools['running-labels'] ? () => deliver('running-labels') : undefined}
          pageSize={allowedTools['page-size'] ? () => deliver('page-size') : undefined}
          pageCrop={allowedTools['page-crop'] ? () => deliver('page-crop') : undefined}
          booklet={allowedTools.booklet ? () => deliver('booklet') : undefined}
          remove={() => deletePages([page.ref])} blank={blank} append={stagePageImport}
          extract={() => extract([page.index + 1])} extractRange={() => openExtraction()} split={() => openExtraction(true)} organize={openOrganizer} />}
        {menu === 'certificate-sign' && <CertificateSigningPanel inventory={certificateInventory} pages={pages} target={certificateTarget}
          placing={mode === 'certificate-box'} busy={Boolean(busy)} select={selectCertificateField} proceed={chooseCertificate}
          place={() => { setCertificateTarget(null); chooseMode('certificate-box', 'certificate-sign'); }}
          invisible={() => { chooseMode('select', 'certificate-sign'); setCertificateTarget({ kind: 'new', page: page.index, visible: false }); }} />}
        {menu === 'forms' && <FormPanel fields={formSnapshot?.fields ?? []} locations={formLocations} pages={pages} page={page} pending={form.pending} error={formError || form.error} busy={Boolean(busy || form.pending)}
          printNoteId={formPrintNoteId} screenOnlyCount={screenOnlyCount}
          writeOnPage={allowedTools.text ? addPageText : undefined}
          design={allowedTools.design ? () => { setFormError(''); chooseMode('select', 'design'); } : undefined}
          fill={fill} pickDate={openFormDatePicker} save={(field) => saveValues([fieldKey(field)])} saveAll={() => saveValues()}
          formReset={allowedTools['form-reset'] ? () => openFormReset(true) : undefined} resetTrigger={formResetTrigger}
          formData={allowedTools['form-data'] ? () => openFormData(true) : undefined} dataTrigger={formDataTrigger}
          fixCopy={!signedEdit && !info.encrypted ? () => deliver('fixed-form', undefined, true) : undefined} fixCopyTrigger={fixedFormTrigger} />}
        {menu === 'design' && (detection ? <FormDetection state={detection} page={page.index + 1} pages={pages.length} selected={detectionSelection}
          pending={!form.value || form.pending || !preview.ready} error={formError || form.error || preview.error} busy={busy} scan={scanFields}
          cancelScan={() => detectionRequest.current?.abort()} close={closeDetection} open={openSuggestion}
          clearSelection={() => setDetectionSelection(null)}
          openPage={(number) => { pick(pages[number - 1]); setDetectionSelection(null); }}
          update={(id, patch) => updateSuggestions((entry) => entry.id === id, patch)}
          selectPage={(number, checked) => updateSuggestions((entry) => entry.page === number, { checked })}
          apply={applySuggestions} /> : <FormDesigner fields={form.value?.fields ?? []} widgets={widgets} selected={item} pick={pickNote}
          input={fieldInput} setInput={setFieldInput} placing={placingField} add={startField} cancel={() => chooseMode('select', 'design')}
          selectFill={() => chooseMode('forms')} pending={form.pending} error={formError || form.error} busy={busy || form.pending} update={updateField} remove={deleteField}
          detect={configureDetection} editChoices={openFormChoices} choiceTrigger={choiceTrigger}
          editTextSettings={openFormTextSettings} textSettingsTrigger={textSettingsTrigger}
          editAppearance={item && canStyleFormWidget(item, info.encrypted) ? openFormAppearance : undefined} appearanceTrigger={appearanceTrigger}
          editReset={openResetButton} addResetTrigger={addResetTrigger} editResetTrigger={editResetTrigger}
          copyField={openFormCopy} copyFieldTrigger={copyFieldTrigger} arrangeFields={openFormLayout} arrangeTrigger={arrangeFieldsTrigger}
          editTabOrder={fill.order.some((entry) => samePage(entry.page, page.ref)) ? openFormTabOrder : undefined} tabOrderTrigger={tabOrderTrigger}
          editCalculations={!info.encrypted && formSnapshot?.fields.some(canDesignFormCalculation) ? openFormCalculations : undefined}
          calculationTrigger={calculationTrigger}
          editNumberFormats={!info.encrypted && formSnapshot?.fields.some(canDesignFieldFormat) ? openFormNumberFormats : undefined}
          numberFormatTrigger={numberFormatTrigger} canPlaceDate={canPlaceDate} />)}
        <RedactionPanel drafts={fill.drafts} loadFile={currentSourceFile} key={'redaction:' + doc.id + ':' + revision} active={menu === 'redaction'} doc={doc} pages={pages}
          marks={redactionMarks} focus={redactionFocus} busy={Boolean(busy || drafting)} drawing={mode === 'redaction-area'}
          draw={() => chooseMode(mode === 'redaction-area' ? 'select' : 'redaction-area', 'redaction')} show={showRedaction}
          update={setRedactionMarks} review={reviewRedaction} />
        <ReviewPanel session={review} markStyle={markStyle} active={menu === 'review'} doc={doc} revision={revision} page={page} pages={pages} mode={mode}
          busy={Boolean(busy)} error={reviewError} layout={textLayout} selection={textSelection} noteDraft={reviewNoteDraft}
          notePage={reviewNotePage} noteInput={reviewNoteInput} selected={selected} continueNote={continueReviewNote} discardNote={discardReviewNote}
          changeNoteText={(text) => setReviewNoteDraft((draft) => draft && { ...draft, text })}
          choose={chooseReview} chooseText={setTextSelection} mark={markReview} addNote={addReviewNote} open={openReview}
          edit={editReview} reply={replyToReview} resolve={(note, state) => replyToReview(note, undefined, state)} remove={removeReview}
          suggest={canReviewProposal ? suggestReview : undefined} previewProposal={canReviewProposal ? previewReviewProposal : undefined}
          declineProposal={canReviewProposal ? declineReviewProposal : undefined}
          reviewCopy={!signedEdit ? () => deliver('review-copy') : undefined}
          downloadRevision={canDownloadNoteRevision ? () => downloadRevision('note') : undefined}
          exchange={allowedTools['review-exchange'] ? () => openReviewExchange(true) : undefined} exchangeTrigger={reviewExchangeTrigger} />
        {menu === 'text' && <section className="pdf-tool-section" onKeyDown={(event) => {
          if (text.dateOptions && event.key === 'Escape' && !isCompositionKey(event) && !busy) {
            event.preventDefault();
            cancelDate();
          }
        }}>
          <h3>{text.dateOptions ? t('插入日期', 'Insert date') : text.watermark ? t('加文字水印', 'Add watermark text') : t('要添加的文字', 'Text to add')}</h3>
          {text.dateOptions?.length > 1 && <label className="field">{t('日期格式 ', 'Date format ')}
            <select dir="ltr" value={text.dateOptions.includes(text.value) ? text.value : ''}
              onChange={(event) => setText({ ...text, value: event.target.value })}>
              {!text.dateOptions.includes(text.value) && <option disabled value="">{t('自定义', 'Custom')}</option>}
              {text.dateOptions.map((value) => <option key={value}>{value}</option>)}
            </select>
          </label>}
          <label className="field"><span>{t('文字', 'Text')}</span><textarea ref={textDraft} dir="auto" rows={3} value={text.value}
            aria-invalid={Boolean(textIssue) || undefined} aria-describedby={textIssue ? textIssueId : undefined}
            onChange={(event) => setText({ ...text, value: event.target.value })} /></label>
          {placementFailure ? <div className="pdf-form-field" ref={placementNotice}>
            <span id={textIssueId} role="alert" className="error-text"><FailureMessage failure={placementFailure} /></span>
            <Button onClick={() => { setPlacementError({ text, message: '' }); focusTextDraft(); }}>{t('关闭', 'Dismiss')}</Button>
          </div> : textIssue && <span id={textIssueId} role="status" className="error-text">{textIssue}</span>}
          {text.dateOptions && <Button disabled={Boolean(busy)} onClick={cancelDate}>{t('取消放置', 'Cancel placement')}</Button>}
          <TextAppearanceFields value={text} change={setText} disabled={Boolean(busy)} showAlign={!text.watermark} />
          {!textPreset && <Button disabled={Boolean(busy) || pageText === initialText} onClick={() => {
            setPageText(initialText);
            focusTextDraft();
          }}>{t('丢弃草稿', 'Discard draft')}</Button>}
          <p>{t('点一下放置，或拖出所需宽度。高度会随文字调整。', 'Click to place or drag to set the width. The box grows to fit the text.')}</p>
        </section>}
        {menu === 'image' && <section className="pdf-tool-section"><h3>{asset?.label ?? t('放置图片', 'Place the image')}</h3>
          <p>{t('点页面选择位置，或拖出想要的大小。', 'Click to choose the location, or drag to size.')}</p>
          <Button ref={cancelPlacementButton} disabled={Boolean(photoPlacement && busy)} onClick={cancelImagePlacement}>
            {t('取消放置', 'Cancel placement')}
          </Button>
        </section>}
        {menu === 'table' && <section className="pdf-tool-section"><h3>{t('放置表格', 'Place the table')}</h3>
          <p>{t('点在页面上放置，或拖出区域来控制大小。', 'Click on the page or drag out an area to set the size.')}</p>
          {tableError && <p className="error-text" role="alert"><FailureMessage failure={tableError} /></p>}
          <Button onClick={() => openTableDialog(asset?.spec)}>{t('返回单元格', 'Back to cells')}</Button>
          <Button onClick={() => chooseMode('select', 'pages')}>{t('取消放置', 'Cancel placement')}</Button>
        </section>}
        {editingTables && <section className="pdf-tool-section" aria-label={t('本页表格', 'Tables on this page')}>
          <h3>{t('本页表格', 'Tables on this page')}</h3>
          {tableRead.pending && <Loader>{t('正在查找表格…', 'Finding tables…')}</Loader>}
          {(tableError || tableRead.error || tableIssue(tableRead.value)) && <p className="error-text" role="alert">
            {tableError || tableRead.error || tableIssue(tableRead.value)}</p>}
          {tableRead.value?.status === 'ready' && !tableItems.length && <p>{t('本页没有可编辑的已放置表格。', 'There are no editable placed tables on this page.')}</p>}
          <div className="pdf-tool-stack">
            {tableItems.map((table, index) => <Button key={table.id} disabled={Boolean(busy)} aria-pressed={selected === table.id}
              onClick={() => selectTable(table, true)}>{t('表格 {table}', 'Table {table}', { table: formatNumber(index + 1) })}
              {' · ' + formatNumber(table.spec.rows.length) + ' × ' + formatNumber(table.spec.rows[0].length)}</Button>)}
            {activeTable && <>
              <Button icon={Table2} variant="primary" disabled={Boolean(busy)} onClick={() => editTable(activeTable)}>{t('编辑单元格', 'Edit cells')}</Button>
              <Button icon={Eraser} disabled={Boolean(busy)} onClick={() => changePageTable({ action: 'remove', id: activeTable.id })}>
                {t('删除表格', 'Remove table')}</Button>
            </>}
            <Button icon={Table2} disabled={Boolean(busy) || !allowedTools.table} onClick={() => openTableDialog()}>{t('添加另一张表格', 'Add another table')}</Button>
            {allowedTools['existing-table'] && <Button icon={Table2} disabled={Boolean(busy)} onClick={editExistingTable}>
              {t('识别并更正原有表格', 'Find and correct existing tables')}</Button>}
          </div>
        </section>}
        {(menu === 'highlight' || menu === 'highlight-text') && <section className="pdf-tool-section">
          {menu === 'highlight-text' ? <>
            <h3>{reviewLabel('highlight', t)}</h3>
            {textLayout.pending && <Loader>{t('正在定位文字…', 'Locating page text…')}</Loader>}
            {(reviewError || textLayout.error) && <p role="alert" className="error-text">{reviewError || textLayout.error}</p>}
            {textLayout.value && <p>{textLayout.value.charCount ?
              t('点击一个词，或在原文上拖动。', 'Click a word or drag across the text.') :
              t('本页没有可选原文。你仍可添加便签。', 'This page has no selectable text. You can still add a note.')}</p>}
            {allowedTools.highlight && <Button icon={ScanLine} disabled={Boolean(busy)} onClick={() => chooseMode('highlight')}>
              {t('标亮区域', 'Highlight area')}</Button>}
          </> : <>
            <h3>{t('标亮页面内容', 'Highlight the page')}</h3>
            <p>{t('在纸上拖一个框，给选中的区域加浅色标记。', 'Drag a rectangle on the page to highlight an area.')}</p>
          </>}
          <label className="field">{t('标记颜色', 'Highlight color')}<input type="color" value={highlight} onChange={(event) => setHighlight(event.target.value)} /></label>
        </section>}
        {menu === 'ink' && <section className="pdf-tool-section">
          <h3>{t('直接在纸上写', 'Write on the page')}</h3>
          <div className="pdf-text-options">
            <label className="field">{t('画笔颜色', 'Pen color')}<input type="color" value={pen.color} onChange={(event) =>
              setPen({ ...pen, color: event.target.value })} /></label>
            <label className="field">{t('笔尖粗细', 'Pen width')}<select value={pen.width} onChange={(event) =>
              setPen({ ...pen, width: Number(event.target.value) })}>{[1, 1.5, 2.5, 4, 6, 9, 12].map((n) => <option key={n}>{n}</option>)}</select></label>
          </div>
          <p>{t('用鼠标、触笔或手指写画。写好后点击保存笔迹。', 'Draw with a mouse, pen, or finger, then save the strokes.')}</p>
          <div className="pdf-tool-stack">
            <Button icon={PenLine} variant="primary" disabled={!drafting || Boolean(busy)} onClick={saveInk}>{t('保存笔迹', 'Save pen strokes')}</Button>
            <Button icon={Undo2} disabled={!drafting || Boolean(busy)} onClick={() =>
              setPen({ ...pen, strokes: pen.strokes.slice(0, -1) })}>{t('撤回一笔', 'Undo last stroke')}</Button>
            <Button icon={Eraser} disabled={!drafting || Boolean(busy)} onClick={() => setPen({ ...pen, strokes: [] })}>{t('清空本次笔迹', 'Clear these strokes')}</Button>
          </div>
        </section>}
        {menu === 'shape' && <section className="pdf-tool-section">
          <h3>{t('画一个图形', 'Draw a shape')}</h3>
          <p>{drawingPath ? t('逐点单击，再选“完成”。', 'Click each point, then choose Done.') :
            t('选择样式后，在页面上拖出图形。', 'Choose a style, then drag on the page to draw.')}</p>
          <label className="field">{t('形状', 'Shape')}<select value={shape.type} onChange={(event) => setShape({ ...shape, type: event.target.value })}>
            <option value="square">{t('矩形', 'Rectangle')}</option><option value="circle">{t('椭圆', 'Ellipse')}</option>
            <option value="line">{t('直线', 'Line')}</option><option value="arrow">{t('箭头', 'Arrow')}</option>
            <option value="polyline">{t('折线', 'Polyline')}</option><option value="polygon">{t('多边形', 'Polygon')}</option>
            <option value="cloud">{t('云线', 'Cloud outline')}</option>
            {allowedTools.text && <option value="callout">{t('引线标注', 'Callout')}</option>}
          </select></label>
          {shape.type === 'callout' && <label className="field">{t('文字', 'Text')}
            <textarea dir="auto" rows={2} value={shape.callout ?? ''} onChange={(event) => setShape({ ...shape, callout: event.target.value })} />
          </label>}
          <ShapeFields value={shape} change={setShape} />
          {allowedTools.image && <ShapeStamps disabled={Boolean(busy)} place={placePhoto} upload={() => setDialog({ type: 'photo' })} />}
        </section>}
        {menu === 'marks' && <section className="pdf-tool-section">
          <h3>{t(...cleanupTitle)}</h3>
          <div className="pdf-tool-stack">
            <Button icon={Eraser} onClick={() => setDialog({ type: 'marks-all' })}>{t('移除命名水印', 'Remove named watermarks')}</Button>
            <Button icon={Eraser} aria-pressed={mode === 'redact'} onClick={() => chooseMode('redact', 'marks')}>{t('框选并清除', 'Draw an area to erase')}</Button>
            <Button icon={Crop} aria-pressed={mode === 'crop'} onClick={() => chooseMode('crop', 'marks')}>{t('框选要保留的页面', 'Draw a page crop')}</Button>
            <Button icon={ScanLine} disabled={!preview.ready} onClick={photoFromPage}>{t('增强扫描页', 'Enhance scanned page')}</Button>
            {allowedTools.watermark && <Button icon={Droplets} onClick={() => deliver('watermark')}>
              {t('添加或编辑多页水印', 'Add or edit watermarks on pages')}</Button>}
            <Button icon={Droplets} onClick={() => { chooseMode('text'); setTextPreset({ ...initialText, value: t('草稿', 'DRAFT'), size: 40, color: '#526258', watermark: true }); }}>
              {t('加文字水印', 'Add text watermark')}</Button>
          </div>
          {(mode === 'redact' || mode === 'crop') && <p>{mode === 'redact' ? t('在页面上拖出要清除的区域。', 'Drag over the region to remove.') :
            t('在页面上拖出要保留的区域。', 'Drag over the part of the page to keep.')}</p>}
          <h4>{t('可选水印与印章', 'Selectable watermarks and stamps')}</h4>
          <MarkList key={pageKey(page.ref)} annotations={annotations} selected={selected} pick={pickListedNote} watermarks />
          {item && <Button icon={Eraser} disabled={Boolean(busy || noteDeletionBlocked)}
            onClick={() => deleteNote(item)}>{t('移除这处标记', 'Remove this mark')}</Button>}
          {noteDeletionBlocked && <p className="muted">{t(...linkedAnnotationLocked)}</p>}
        </section>}
        {menu === 'object' && <section className="pdf-tool-section">
          <h3>{t('页面上的标注', 'Page annotations')}</h3>
          <MarkList key={pageKey(page.ref)} annotations={annotations} selected={selected} pick={pickListedNote} />
          {item && <>
            {canStyleShape && <Button icon={Pencil} disabled={Boolean(busy)} aria-haspopup="dialog"
              onClick={() => setDialog({ type: 'shape-appearance', note: item })}>{t('外观', 'Appearance')}</Button>}
            {annotationOwner && <AnnotationTextField key={annotationOwner} input={annotationInput} note={item} busy={Boolean(busy)} save={changeText}
              draft={annotationDrafts.get(annotationOwner)?.draft} changeDraft={(draft) => changeAnnotationDraft(annotationOwner, draft, item)} />}
            {item.subtype === 'stamp' && <div className="pdf-tool-stack" ref={stampTools}>
              {allowedTools['insert-date'] && <Button icon={CalendarPlus} disabled={Boolean(busy)} onClick={insertDate}>
                {t('插入日期', 'Insert date')}</Button>}
              <div className="pdf-button-grid">
                {[
                  ['left', t('贴近页面左边', 'Align to left margin')], ['right', t('贴近页面右边', 'Align to right margin')],
                  ['top', t('贴近页面顶边', 'Align to top margin')], ['bottom', t('贴近页面底边', 'Align to bottom margin')],
                  ['center', t('水平居中', 'Center horizontally')], ['middle', t('垂直居中', 'Center vertically')],
                ].map(([edge, label]) => <Button key={edge} value={edge} disabled={stampPositionLocked}
                  onClick={() => alignNote(item, edge)}>{label}</Button>)}
              </div>
              <div className="pdf-button-grid">
                <Button value="shrink" disabled={stampPositionLocked} onClick={() => scaleNote(item, .9)}>{t('缩小对象', 'Shrink image')}</Button>
                <Button value="enlarge" disabled={stampPositionLocked} onClick={() => scaleNote(item, 1.1)}>{t('放大对象', 'Enlarge image')}</Button>
              </div>
            </div>}
            <Button icon={Eraser} disabled={Boolean(busy || noteDeletionBlocked)}
              onClick={() => deleteNote(item)}>{t('删除选中的标注', 'Delete selected annotation')}</Button>
            {noteDeletionBlocked && <p className="muted">{t(...linkedAnnotationLocked)}</p>}
          </>}
          {canDownloadTextRevision && <>
            {lastEdit.textAdditions.some(({ cjkBytes }) => cjkBytes) && <p className="muted">
              {t('字体嵌入', 'Embedded fonts')} · Noto CJK ≈ {sizeLabel(lastEdit.textAdditions.reduce(
                (sum, value) => sum + (value.cjkBytes || 0), 0), locale)}
            </p>}
            <RevisionCopyAction busy={Boolean(busy)} download={() => downloadRevision('text')} />
          </>}
          {notes.error && <p role="alert" className="error-text"><FailureMessage failure={notes.error} /></p>}
        </section>}
      </aside>
    </div>
    {['photo', 'scan', 'signature-photo', 'page-image-photo'].includes(dialog?.type) && <PhotoDialog scan={dialog.type === 'scan'} signature={dialog.type === 'signature-photo'}
      replacement={dialog.type === 'page-image-photo'} perspective={dialog.perspective} placementError={dialog.error} input={dialog.blob}
      dropPage={dialog.drop && formatNumber(dialog.drop.target.index + 1)}
      close={dialog.type === 'page-image-photo' ? () => { clearModal(); focusImageReplacement(); } : clearModal}
      place={(value) => placePhoto(dialog.type === 'signature-photo' ?
        { ...value, label: t('签名图片', 'Signature image'), keepSignature: dialog.keepSignature } : value)} />}
    {dialog?.type === 'signature' && <SignatureDialog close={clearModal} insertDate={insertDate} place={placePhoto}
      saved={sessionSignatures} forget={(item) => setSessionSignatures((items) => items.filter((entry) => entry !== item))}
      upload={(keepSignature) => setDialog({ type: 'signature-photo', keepSignature })} />}
    {dialog?.type === 'certificate-sign' && <CertificateSigningDialog editor={editor} source={{ ...source, signal }}
      name={info.name} target={dialog.target} hasSigned={dialog.hasSigned} close={clearModal} openResult={onReadCopy} report={report}
      loadFile={() => dialog.cursor === base ? source.file : workingBlob(dialog.cursor)} />}
    {dialog?.type === 'table' && <TableDialog initial={dialog.initial} editing={Boolean(dialog.table)} close={clearModal}
      browse={allowedTools['page-tables'] && !dialog.table && !editingTables && mode !== 'table' ? choosePageTables : undefined}
      place={dialog.table ? (design, origins) => changePageTable({ action: 'edit', id: dialog.table, design, origins }) : prepareTable}
      working={busy} placementError={tableError} />}
    {dialog?.type === 'existing-table' && <ExistingTableEntry source={{ ...source, signal }} page={dialog.index + 1} pages={pages.length}
      workbookCodec={tableWorkbookCodec} loadFile={() => currentSourceFile(signal)} writing={Boolean(busy)} close={clearModal} apply={applyExistingTable} />}
    {toolFinder.open && <PdfToolFinder encrypted={info.encrypted} actions={toolActions} filename={info.name} search={toolSearch} update={updateToolSearch}
      close={toolFinder.close} exactActionTerms={exactActionTerms} />}
    {dialog?.type === 'compare' && <RevisionDialog source={{ ...source, signal }}
      filename={copyName}
      loadFile={history.cursor === base ? () => source.file : workingBlob} close={clearModal} />}
    {dialog?.type === 'preflight' && <PreflightDialog key={dialog.attempt} filename={copyName}
      page={page.index + 1} pages={pages.length} source={{ ...source, signal }} encrypted={info.encrypted} accessAllowed={info.accessibilityAllowed}
      loadFile={history.cursor === base ? () => source.file : workingBlob} close={clearModal}
      editProperties={allowedTools['document-properties'] && !hasRedactionDraft}
      applyEdits={applyPreflightEdits} report={report} />}
    {['document-properties', 'opening-view'].includes(dialog?.type) && <DocumentPropertiesDialog key={`${dialog.type}:${dialog.attempt}`}
      filename={copyName} source={{ ...source, signal }} encrypted={info.encrypted}
      loadFile={history.cursor === base ? () => source.file : workingBlob} currentPage={page.index + 1}
      focusField={dialog.type === 'opening-view' ? 'openingTarget' : 'title'} close={clearModal} />}
    {dialog?.type === 'straighten' && <StraightenPdfDialog key={dialog.attempt} filename={copyName} source={{ ...source, signal }}
      page={page.index + 1} pages={pages.length} encrypted={info.encrypted} loadFile={history.cursor === base ? () => source.file : workingBlob}
      close={clearModal} report={report} onReadCopy={onReadCopy}
      fixForm={!signedEdit && form.value?.fields.length ? () => deliver('fixed-form') : undefined}
      reviewCopy={!signedEdit ? () => deliver('review-copy') : undefined} />}
    {dialog?.type === 'spread-split' && <SpreadSplitEntry key={dialog.attempt} filename={copyName}
      source={{ ...source, signal }} page={page.index + 1} encrypted={info.encrypted} loadFile={history.cursor === base ? () => source.file : workingBlob}
      close={clearModal} report={report} onReadCopy={onReadCopy} />}
    {dialog?.type === 'page-size' && <PageSizeEntry key={dialog.attempt} filename={copyName}
      source={{ ...source, signal }} page={page.index + 1} encrypted={info.encrypted} loadFile={history.cursor === base ? () => source.file : workingBlob}
      close={clearModal} report={report} apply={applyPaperSize} />}
    {dialog?.type === 'page-crop' && <PageCropEntry key={dialog.attempt} filename={copyName}
      source={{ ...source, signal }} page={page.index + 1} encrypted={info.encrypted} loadFile={history.cursor === base ? () => source.file : workingBlob}
      revisionSource={cropRevisionSource} close={clearModal} report={report} apply={applyPageCrop} />}
    {dialog?.type === 'watermark' && <WatermarkEntry key={dialog.attempt} filename={info.name} source={{ ...source, signal }}
      page={page.index + 1} encrypted={info.encrypted} loadFile={history.cursor === base ? () => source.file : workingBlob}
      close={clearModal} report={report} apply={applyWatermark} />}
    {dialog?.type === 'running-labels' && <RunningLabelsDialog key={dialog.attempt} filename={info.name} source={{ ...source, signal }}
      page={page.index + 1} pages={pages.length} encrypted={info.encrypted}
      loadFile={history.cursor === base ? () => source.file : workingBlob} close={clearModal} report={report} apply={applyRunningLabels} />}
    {dialog?.type === 'page-labels' && <PageLabelsDialog key={dialog.attempt} filename={info.name} source={{ ...source, signal }}
      page={page.index + 1} encrypted={info.encrypted}
      loadFile={history.cursor === base ? () => source.file : workingBlob} close={clearModal} report={report} apply={applyPageLabels} />}
    {dialog?.type === 'contents-pages' && <PdfContentsEntry key={dialog.attempt} filename={info.name} source={{ ...source, signal }}
      currentPage={page.index + 1} encrypted={info.encrypted} loadFile={history.cursor === base ? () => source.file : workingBlob}
      close={clearModal} report={report} apply={applyContents} editBookmarks={() => { clearModal(); chooseMode('select', 'bookmarks'); }}
      findHeadings={allowedTools['heading-bookmarks'] ? () => findHeadingBookmarks() : undefined}
      readContents={allowedTools['printed-bookmarks'] ? () => findHeadingBookmarks('printed-bookmarks') : undefined} />}
    {dialog?.type === 'heading-bookmarks' && <HeadingBookmarksEntry key={String(dialog.printed)} printed={dialog.printed}
      source={{ ...source, signal }} outline={bookmarkOutline} pages={pages}
      currentPage={page.index + 1} revision={revision} loadFile={history.cursor === base ? () => source.file : workingBlob}
      renderReady={preview.ready} render={(target, request) => renderPageImage(doc, target, 680, request, preview.pdf, { pixelRatio: 1 })}
      retryOutline={() => setOutlineAttempt((value) => value + 1)}
      close={closeHeadingBookmarks} apply={applyHeadingBookmarks} searchable={allowedTools.searchable ? () => deliver('searchable') : undefined}
      switchMode={() => findHeadingBookmarks(dialog.printed ? 'heading-bookmarks' : 'printed-bookmarks')} />}
    {dialog?.type === 'bookmark-transfer' && <BookmarkTransferEntry source={{ ...source, signal }} outline={bookmarkOutline} pages={pages}
      revision={revision} loadFile={history.cursor === base ? () => source.file : workingBlob}
      renderReady={preview.ready} render={(target, request) => renderPageImage(doc, target, 680, request, preview.pdf, { pixelRatio: 1 })}
      retryOutline={() => setOutlineAttempt((value) => value + 1)} close={closeBookmarkTransfer} apply={applyBookmarkTransfer} report={report} />}
    {dialog?.type === 'form-choices' && <FormChoiceDialog field={dialog.field} current={dialog.current} pendingValue={dialog.pending}
      busy={Boolean(busy)} dismiss={closeFormChoices} apply={applyFormChoices} />}
    {textSettings && <FormTextDialog field={textSettings.field} pending={textSettings.pending} pages={textSettings.pages}
      layout={textFieldLayout} busy={Boolean(busy)} dismiss={closeFormTextSettings} apply={applyFormTextSettings} />}
    {styling && <FormAppearanceDialog widget={styling.widget} placements={styling.placements} page={styling.page} pages={pages}
      fonts={appearanceFonts} source={source} ready={preview.ready} revision={revision}
      render={(target, request) => renderPageImage(doc, target, 680, request, preview.pdf, { pixelRatio: 1 })}
      busy={Boolean(busy || form.pending)} dismiss={closeFormAppearance} prepare={prepareFormAppearance} apply={applyFormAppearance} />}
    {dialog?.type === 'form-copy' && <FormCopyDialog source={dialog.page} widgets={dialog.widgets} pages={pages} existing={formWidgets}
      ready={preview.ready} signal={signal} revision={revision}
      render={(target, request) => renderPageImage(doc, target, 680, request, preview.pdf, { pixelRatio: 1 })}
      error={formError} busy={Boolean(busy || form.pending)} dismiss={closeFormCopy} apply={applyFormCopy} />}
    {dialog?.type === 'form-layout' && <FormLayoutDialog page={dialog.page} widgets={dialog.widgets} selectedKey={dialog.selected}
      encrypted={info.encrypted} ready={preview.ready} signal={signal} revision={revision}
      render={(target, request) => renderPageImage(doc, target, 680, request, preview.pdf, { pixelRatio: 1 })}
      error={formError} busy={Boolean(busy || form.pending)} dismiss={closeFormLayout} apply={applyFormLayout} />}
    {dialog?.type === 'form-tab-order' && <FormTabOrderDialog page={dialog.page} pages={pages} widgetsByPage={formWidgets} valueFor={fill.value}
      encrypted={info.encrypted} ready={preview.ready} signal={signal} revision={revision}
      render={(target, request) => renderPageImage(doc, target, 680, request, preview.pdf, { pixelRatio: 1 })}
      error={formError} busy={Boolean(busy || form.pending)} dismiss={closeFormTabOrder} apply={applyFormTabOrder} />}
    {dialog?.type === 'form-calculations' && <FormCalculationDialog snapshot={dialog.snapshot} selected={dialog.selected} drafts={fill.drafts}
      busy={Boolean(busy || form.pending)} error={formError} dismiss={closeFormCalculations} apply={applyFormCalculation} />}
    {dialog?.type === 'form-number-formats' && <FormFieldFormatDialog snapshot={dialog.snapshot} selected={dialog.selected} drafts={fill.drafts}
      busy={Boolean(busy || form.pending)} error={formError} dismiss={closeFormNumberFormats} apply={applyFormNumberFormat} />}
    {dialog?.type === 'form-date-picker' && <FormDatePickerDialog picker={dialog.picker} value={dialog.value}
      fieldLabel={fieldLabel(dialog.field)} limit={formTextLimit(dialog.field)} dismiss={closeFormDatePicker} apply={applyFormDatePicker} />}
    {dialog?.type === 'form-reset-button' && <FormResetButtonDialog widget={dialog.button?.widget} fields={formSnapshot?.fields ?? []}
      scope={resetScope} busy={Boolean(busy || form.pending)} error={formError} dismiss={closeResetButton} apply={applyResetButton} />}
    {dialog?.type === 'form-reset' && <FormResetDialog rows={resetRows} calculations={calculations} locations={formLocations} page={page.index + 1} pages={pages.length}
      button={resetButton && (resetButton.widget.caption || resetButton.widget.fieldInfo.name)}
      pending={form.pending || !formSnapshot && !form.error || Boolean(resetScope?.missing.length && !resetError)}
      issue={resetError} busy={Boolean(busy)} apply={applyFormReset} dismiss={closeFormReset} />}
    {dialog?.type === 'form-data' && <FormDataDialog fields={formSnapshot?.fields ?? []} calculations={calculations}
      drafts={fill.drafts} calculatedDrafts={fill.preview.entries}
      pending={form.pending} loadError={form.error} canImport={allowedTools.forms} canExport={info.extractAllowed}
      name={info.name} signal={signal} close={closeFormData} apply={applyFormData} report={report} />}
    {dialog?.type === 'review-exchange' && <ReviewExchangeEntry doc={doc} revision={revision} pages={pages}
      sourcePages={doc === sourceDocument.current ? layout.pages : null} preview={preview}
      render={(target, request) => renderPageImage(doc, target, 750, request, preview.pdf, { pixelRatio: 1 })} reviewLabel={reviewLabel}
      filename={info.name} documentId={info.documentId} revisionId={info.revisionId} signal={signal}
      canImport={allowedTools.review} canExport={info.extractAllowed} close={closeReviewExchange} apply={applyReviewExchange} report={report} />}
    {dialog?.type === 'attachments' && <PdfAttachmentsEntry doc={doc} pages={pages} currentPage={page.index + 1} revision={revision} initialMode={dialog.mode}
      signal={signal} filename={info.name} canRead={info.extractAllowed} encrypted={info.encrypted} loadFile={currentSourceFile}
      canEditDocument={canEditAttachments} canEditPin={canPinAttachments} canEditDetails={canEditAttachmentDetails}
      preview={preview} render={(target, request) => renderPageImage(doc, target, 750, request, preview.pdf, { pixelRatio: 1 })}
      place={(target, point) => noteIconRect(target, { x: point.x - 10, y: point.y - 10 })}
      locate={(row) => { pick(pages[row.page - 1]); setReveal(row.placement ?? null); setDialog(null); }}
      mutate={changeAttachments} updateDetails={editAttachmentDetails} close={closeAttachments} tableWorkspace={tableWorkspace} report={report} />}
    {dialog?.type === 'pdf-link' && <LinkEditorDialog draft={dialog.draft} pages={pages} preview={preview} revision={revision}
      signal={signal} render={(target, request) => renderPageImage(doc, target, 620, request, preview.pdf, { pixelRatio: 1 })}
      busy={Boolean(busy)} error={linkError} close={closeLink} save={storeLink} remove={() => storeLink()}
      go={(target, destination) => {
        closeLink();
        openBookmark({ pageNumber: target.index + 1, target: { destination } });
      }} />}
    {dialog?.type === 'form-responses' && <FormResponsesEntry sessionSignal={signal} workbookCodec={tableWorkbookCodec} tableWorkspace={tableWorkspace}
      initial={{ name: info.name, readCurrent: readCurrentFormResponse }}
      close={clearModal} report={report} />}
    {dialog?.type === 'batch-fill' && <BatchFillEntry sessionSignal={signal} workbookCodec={tableWorkbookCodec}
      initial={{ load: batchFillTemplate }} close={clearModal} report={report} />}
    {dialog?.type === 'batch-numbering' && <BatchNumberingEntry key={dialog.attempt} sessionSignal={signal}
      initial={{ name: info.name, original: source.file, load: (operationSignal) =>
        history.cursor === base ? source.file : workingBlob(history.cursor, operationSignal) }} close={clearModal} report={report} />}
    {dialog?.type === 'image-export' && <PageImageExportEntry key={dialog.attempt} filename={info.name} page={page.index + 1} pages={pages.length}
      initialFormat={dialog.initialFormat} initialScope="all" source={{ ...source, signal }}
      loadFile={history.cursor === base ? () => source.file : workingBlob} close={clearModal} report={report} />}
    {dialog?.type === 'word-export' && <PdfWordDialog key={dialog.attempt} filename={copyName}
      page={page.index + 1} pages={pages.length} source={{ ...source, signal }}
      loadFile={history.cursor === base ? () => source.file : workingBlob} close={clearModal}
      tableWorkbookCodec={tableWorkbookCodec} />}
    {dialog?.type === 'booklet' && <BookletEntry key={dialog.attempt} filename={info.name} source={{ ...source, signal }}
      page={page.index + 1} pages={pages.length}
      loadFile={(operationSignal) => history.cursor === base ? source.file : workingBlob(history.cursor, operationSignal)} close={closeDelivery} />}
    {['print', 'share', 'compress', 'searchable', 'privacy', 'protection', 'remove-protection', 'fixed-form', 'review-copy', 'table-extract'].includes(dialog?.type) && <DeliveryDialog key={dialog.attempt} mode={dialog.type} filename={copyName}
      page={page.index + 1} pages={pages.length} source={{ ...source, signal }} encrypted={info.encrypted}
      loadFile={dialog.type === 'share' ? workingBlob : currentSourceFile} close={closeDelivery} restoreFocus={dialog.restoreFocus}
      report={report} tableWorkbookCodec={tableWorkbookCodec} tableWorkspace={tableWorkspace} checkPrivacy={() => deliver('privacy')}
      reviewRedaction={dialog.type === 'share' && hasRedactionDraft ? reviewRedaction : undefined}
      checkDelivery={() => deliver('preflight')}
      protect={!signedEdit ? () => deliver('protection') : undefined}
      fixForm={!signedEdit && form.value?.fields.length ? () => deliver('fixed-form') : undefined}
      reviewCopy={!signedEdit ? () => deliver('review-copy') : undefined} />}
    {dialog?.type === 'organize' && <PageOrganizer doc={doc} pages={pages} page={page} revision={revision} preview={preview} allowExtract={allowedTools['extract-pages']} allowReadingTags={!info.encrypted}
      busy={busy} error={pageError} notice={pageNotice} close={closeOrganizer} inspect={(item) => { pick(item); clearModal(); }}
      undo={history.undo.length > 0} redo={history.redo.length > 0} act={organize} targetName={info.name} initialImport={dialog.initialImport}
      pageReview={!hasRedactionDraft ? { blank: allowedTools['blank-pages'], duplicates: allowedTools['duplicate-pages'],
        source: { ...source, signal }, reader: source.pdf, encrypted: info.encrypted,
        loadFile: history.cursor === base ? () => source.file : workingBlob } : undefined} startReview={dialog.review}
      allowReplace={allowedTools['replace-pages']} startReplace={dialog.replace} task={dialog.task} active={!selectedExtraction} />}
    {(dialog?.type === 'extract' || selectedExtraction) && <PageExtractDialog key={dialog?.split ? 'split' : 'extract'}
      {...(selectedExtraction ?? dialog)} pageCount={pages.length}
      filename={info.name} doc={doc} pages={pages} revision={revision} preview={preview}
      loadBookmarks={!info.encrypted ? loadSplitBookmarks : undefined} allowPreservation={!info.encrypted}
      extractRange={dialog?.split && allowedTools['extract-pages'] ? () => openExtraction() : undefined}
      busy={busy} close={selectedExtraction ? () => setSelectedExtraction(null) : clearModal} download={extract} />}
    {dialog?.type === 'shape-appearance' && <ShapeAppearanceDialog note={dialog.note} page={page} busy={Boolean(busy)}
      apply={applyShapeAppearance} close={clearModal} />}
    {dialog?.type === 'paste-overlap' && <Dialog title={t('粘贴', 'Paste')} dismiss={clearModal} initialFocus={keepNoteButton}
      description={<span ref={linkDialogDescription} id={deliveryDescriptionId}>{t(
        '副本会和已有标注完全重合。仍要粘贴吗？也可以取消后移开标注或换页。',
        'Paste directly over another annotation? You can cancel and move the annotation or choose another page.')}</span>}>
      <div className="dialog-actions">
        <Button ref={keepNoteButton} onClick={clearModal}>{t('取消', 'Cancel')}</Button>
        <Button variant="primary" onClick={() => { clearModal(); dialog.proceed(); }}>{t('粘贴', 'Paste')}</Button>
      </div>
    </Dialog>}
    {dialog?.type === 'redact' && <Dialog title={t('清除这块区域？', 'Erase this region?')} dismiss={clearModal}>
      <p>{t('区域内的文字、图像和图形会从下载的 PDF 中删除。请先检查框选范围。', 'Text, images and drawings in the selection will be removed from the exported PDF. Check the marked area first.')}</p>
      <p className="muted">{t('清除后可以撤销。', 'You can undo this change.')}</p>
      <div className="dialog-actions"><Button onClick={clearModal}>{t('取消', 'Cancel')}</Button>
        <Button onClick={() => applyClear(dialog.box, '#000000')}>{t('清除并填黑', 'Erase and fill black')}</Button>
        <Button variant="primary" onClick={() => applyClear(dialog.box)}>{t('清除并填白', 'Erase and fill white')}</Button></div>
    </Dialog>}
    {dialog?.type === 'redaction-copy' && <RedactionExport extraTerms={dialog.extraTerms} filename={info.name} marks={dialog.marks} pages={pages} source={{ ...source, signal }}
      prepare={(settings, operationSignal, progress) => prepareRedactionExport(dialog.marks, settings, operationSignal, progress)} close={clearModal} report={report} />}
    {dialog?.type === 'leave-redaction' && <Dialog title={t('隐去标记待应用', 'Redaction marks pending')}
      description={t('此工作副本仍包含已标记为隐去的内容。', 'This working copy still contains the content marked for redaction.')}
      initialFocus={keepMarksButton} dismiss={keepEditing}>
      <div className="dialog-actions">
        <Button ref={keepMarksButton} variant="primary" onClick={keepEditing}>{t('继续编辑', 'Keep editing')}</Button>
        <Button variant="danger" onClick={() => { setDialog(null); void read(true); }}>
          {t('清除标记', 'Clear marks') + ' · ' + t('返回阅读', 'Back to reading')}
        </Button>
      </div>
    </Dialog>}
    {dialog?.type === 'download-comments' && <Dialog initialFocus={keepNoteButton} description={deliveryDescription} dismiss={() => setDialog(null)}
      title={t('审阅', 'Review') + ' · ' + t('有未保存的改动', 'Unsaved changes')}>
      {review.pending.map((entry, index) => {
        const target = entry.target;
        const page = target ? t('第 {page} 页', 'Page {page}', { page: formatNumber(target.page.index + 1) }) :
          review.snapshot.pending ? t('正在读取批注…', 'Reading comments…') : detachedAnnotationMessage;
        const label = entry.reply ? t('回复内容', 'Reply text') : t('批注内容', 'Comment');
        const original = (target?.note ?? entry.note).contents;
        return <div className="pdf-form-field" key={entry.key}>
          <p>{page}</p>
          {original && <small dir="auto" className="muted" title={original}
            style={{ display: 'block', overflow: 'hidden', whiteSpace: 'nowrap', textOverflow: 'ellipsis' }}>{original}</small>}
          <label className="field">{label}
            <textarea dir="auto" rows={2} value={entry.reply ? entry.draft : entry.draft.value} readOnly /></label>
          {target ? <Button ref={index === 0 ? keepNoteButton : undefined} variant={index === 0 ? 'primary' : undefined}
            onClick={() => resumeReviewDraft(entry)}>
            {t('继续编辑', 'Keep editing')}{review.pending.length > 1 && ' · ' + page + ' · ' + label}
          </Button> : !review.snapshot.pending && <Button onClick={() => { review.discard(entry.key); setDialog(null); }}>
            {t('丢弃改动', 'Discard changes')}
          </Button>}
        </div>;
      })}
      <div className="dialog-actions">{omitAnnotationChanges}</div>
    </Dialog>}
    {dialog?.type === 'download-unplaced' && <Dialog initialFocus={keepNoteButton} description={deliveryDescription} dismiss={() => setDialog(null)}
      title={t('加文字', 'Add text') + ' · ' + t('有未保存的改动', 'Unsaved changes')}>
      {unplacedText}
      <div className="dialog-actions">
        <Button ref={keepNoteButton} variant="primary" onClick={resumePageText}>{t('继续编辑', 'Keep editing')}</Button>
        {omitAnnotationChanges}
      </div>
    </Dialog>}
    {dialog?.type === 'download-annotations' && <Dialog initialFocus={keepNoteButton} description={deliveryDescription} dismiss={() => setDialog(null)}
      title={t('页面上的标注', 'Page annotations') + ' · ' + t('有未保存的改动', 'Unsaved changes')}>
      {[...annotationDrafts].map(([key, entry], index) => {
        const target = !detachedAnnotationDrafts.some(([id]) => id === key) &&
          pages.find(({ ref }) => samePage(ref, entry.page.ref));
        const label = target ? t('第 {page} 页', 'Page {page}', { page: formatNumber(target.index + 1) }) : detachedAnnotationMessage;
        return <div className="pdf-form-field" key={key}>
          <p>{label}</p>
          <label className="field">{t('标注文字', 'Annotation text')}
            <textarea dir="auto" rows={2} value={entry.draft.value} readOnly /></label>
          <Button ref={index === 0 ? keepNoteButton : undefined} variant={index === 0 ? 'primary' : undefined} onClick={() => {
            setDialog(null);
            if (!target) return;
            chooseMode('select', 'object');
            pick(target);
            setSelected(annotationKey(entry.note.ref));
            setReveal({ ...entry.note.rect });
            resumeAnnotation.current = key;
          }}>{t('继续编辑', 'Keep editing')}{annotationDrafts.size > 1 && target && ' · ' + label}</Button>
        </div>;
      })}
      <div className="dialog-actions">
        {omitAnnotationChanges}
      </div>
    </Dialog>}
    {dialog?.type === 'download-note' && <Dialog initialFocus={keepNoteButton} description={deliveryDescription} dismiss={() => setDialog(null)}
      title={reviewNotePage ? t('第 {page} 页有未发布的便签。', 'Unposted sticky note on page {page}.',
        { page: formatNumber(reviewNotePage.index + 1) }) : t('便签的原始页面已不可用。', 'The original page for this note is unavailable.')}>
      <label className="field">{t('便签内容', 'Note text')}
        <textarea dir="auto" rows={3} value={reviewNoteDraft.text} readOnly /></label>
      <div className="dialog-actions">
        <Button ref={keepNoteButton} variant="primary" onClick={() => {
          setDialog(null);
          if (reviewNotePage) {
            continueReviewNote();
            setReveal(reviewNoteDraft.rect);
          } else chooseReview();
          focusReviewNote();
        }}>{t('返回便签', 'Back to note')}</Button>
        <Button onClick={omitDrafts}>{deliveryLabel ? t('不含此便签，继续', 'Continue without this note') :
          dialog.destination === 'file' ? t('保存不含此便签的 PDF', 'Save without this note') :
          t('下载不含此便签的 PDF', 'Download without this note')}</Button>
      </div>
    </Dialog>}
    {dialog?.type === 'leave-review-note' && <Dialog title={t('丢弃未保存的改动？', 'Discard unsaved changes?')}
      initialFocus={keepNoteButton} dismiss={keepEditing}>
      <div className="dialog-actions">
        <Button ref={keepNoteButton} variant="primary" onClick={keepEditing}>{t('继续编辑', 'Keep editing')}</Button>
        <Button variant="danger" onClick={() => { discardReviewNote(); setDialog(null); void read(false, true); }}>
          {t('丢弃便签', 'Discard note') + ' · ' + t('返回阅读', 'Back to reading')}
        </Button>
      </div>
    </Dialog>}
    {dialog?.type === 'leave-edit-draft' && <Dialog title={t('丢弃未保存的改动？', 'Discard unsaved changes?')}
      description={hasReviewDraft ? t('审阅', 'Review') + ' · ' + t('有未保存的改动', 'Unsaved changes') :
        !hasAnnotationDraft ? hasReplacementDraft && t('原文修改待确认', 'Text edit pending') : annotationDetached ? detachedAnnotationMessage :
        t('离开前，可使用「{action}」应用尚未保存的标注更改。', 'Use {action} to apply the pending annotation changes before leaving.',
        { action: t('更新文字', 'Update annotation') })} initialFocus={keepNoteButton} dismiss={keepEditing}>
      {hasReviewDraft && review.pending.map((entry) => <label key={entry.key} className="field">
        {entry.reply ? t('回复内容', 'Reply text') : t('批注内容', 'Comment')}
        <textarea dir="auto" rows={2} value={entry.reply ? entry.draft : entry.draft.value} readOnly />
      </label>)}
      {unplacedText}
      {hasReplacementDraft && (hasReviewDraft || hasAnnotationDraft) && <p>{t('原文修改待确认', 'Text edit pending')}</p>}
      <div className="dialog-actions">
        <Button ref={keepNoteButton} variant="primary" onClick={hasReviewDraft ? () => resumeReviewDraft(review.pending[0]) :
          hasUnplacedText ? resumePageText : keepEditing}>
          {t('继续编辑', 'Keep editing')}
        </Button>
        {reviewTextBeforeLeaving ? <Button onClick={() =>
          confirmTextDrafts('read', () => read(dialog.discardMarks, dialog.discardNote, true))}>
          {t('不含这些改动，继续', 'Continue without these changes')}
        </Button> : <Button variant="danger" onClick={() => { setDialog(null); void read(dialog.discardMarks, dialog.discardNote, true); }}>
          {t('丢弃改动', 'Discard changes') + ' · ' + t('返回阅读', 'Back to reading')}
        </Button>}
      </div>
    </Dialog>}
    {dialog?.type === 'crop' && <Dialog title={t('保留框内区域？', 'Keep the cropped area?')} dismiss={clearModal}>
      <p>{t('这会改变本页的可见边界。', 'This changes the visible boundaries of this page.')}</p>
      <p className="muted">{undoNote}</p>
      <div className="dialog-actions"><Button onClick={clearModal}>{t('取消', 'Cancel')}</Button>
        <Button variant="primary" onClick={() => structure('crop', dialog.box)}>{t('应用裁剪', 'Apply crop')}</Button></div>
    </Dialog>}
    {dialog?.type === 'marks-all' && <Dialog title={t('移除 PDF 命名水印', 'Remove PDF watermark layers')} dismiss={clearModal}>
      <p>{t('自动识别明确标为水印的页面内容或图层。直接烧入扫描图的痕迹可用框选清除或扫描增强。', 'Find explicitly marked watermark content or layers. For a mark printed into a scan, use region removal or scan enhancement.')}</p>
      <p className="muted">{undoNote}</p>
      <div className="dialog-actions"><Button onClick={clearModal}>{t('取消', 'Cancel')}</Button>
        <Button onClick={() => structure('marks')}>{t('只处理本页', 'Current page')}</Button>
        <Button variant="primary" onClick={() => structure('marks-all')}>{t('处理所有页', 'All pages')}</Button></div>
    </Dialog>}
    {dialog?.type === 'replace' && <ReplacementDialog takeWorker={dialog.takeWorker} choice={dialog.choice} source={{ ...source, signal }} encrypted={info.encrypted}
      pages={pages.length} loadSource={currentSourceFile} formEntriesPending={hasDraftValues}
      discard={dialog.discard && (() => { dialog.discard(); clearModal(); })}
      showParagraph={dialog.discard && !dialog.choice.paragraph && (() => {
        clearModal();
        chooseMode('replace-paragraph', 'replace');
        setTextSelection(textSelection);
      })}
      addText={dialog.discard && allowedTools.text ? resumePageText : undefined}
      finish={dialog.proposal ? finishReviewProposal : undefined} close={clearModal} apply={replaceText}
      saveTo={dialog.saveTo} saveBefore={() => { clearModal(); void download(dialog.saveTo, { reviewed: true }); }}
      onKeyboardApplied={dialog.proposal ? undefined : dialog.saveTo ? focusDownload : focusReplaceFind} />}
    {dialog?.type === 'batch-replace' && <BatchReplaceDialog doc={doc} pages={pages} source={{ ...source, signal }} loadFile={currentSourceFile}
      writing={Boolean(busy)} close={closeBatchReplace} apply={applyBatchReplacement} />}
    {dialog?.type === 'evidence-revision' && <EvidenceRevisionEntry draft={dialog.draft} prepare={onPrepareEvidenceRevision}
      signal={signal} dismiss={closeEvidenceRevision} onDownload={savedEvidenceRevision}
      openCopy={(file) => run(() => onReadCopy(file, dialog.dirty && history.saved !== dialog.cursor, dialog.page),
        t('正在打开编辑后的预览…', 'Reopening the edited PDF…'))} />}
  </section>;
}
