import { previewPrefix } from '../shared/text-segments.js';
import { isCompositionKey } from '../shared/keyboard.js';
import { FailureMessage } from '../shared/FailureMessage.jsx';
import { useEffect, useId, useMemo, useReducer, useRef, useState } from 'react';
import { flushSync } from 'react-dom';
import {
  AlignCenter, ArrowDownToLine, ArrowLeft, ArrowRight, ChartLine, ChevronDown, ChevronUp, CircleHelp, ClipboardPaste, Copy, Crop, FlipHorizontal2, Grid2X2, Hand, LayoutTemplate, Maximize2, Minus, MousePointer2, Paintbrush, Pencil, Plus, Redo2,
  Files, FolderOpen, Frame, ImagePlus, Import, Layers, Link2, PaintRoller, PenTool, RefreshCw, Ruler, Save, Scan, Search, Shapes, SlidersHorizontal, Sparkles, SquareDashed, Type, Undo2, Workflow,
} from 'lucide-react';
import { Button, Dialog, DownloadCopyNotice, IconButton, useFocusRequest } from '../shared/ui.jsx';
import { copyPng, fitSuggestedFilename, saveCopy } from '../shared/io.js';
import { useLanguage } from '../shared/locale.jsx';
import { changeSurface } from './appearance.js';
import { pointBounds } from '../shared/ink.js';
import { pruneDatabaseBindings } from './database-links.js';
import { DatabaseRelationFields } from './DatabaseRelationFields.jsx';
import { shapeCatalog, shapesById } from './catalog.js';
import { canInsertContourPoint, contourBendPoint, contourPoints, contourPointPosition, contourSegments, editableContour, insertContourPoint, moveContourPoint, setContourAnchorMode } from './contour-points.js';
import { contourRemovalTarget, planContourRemoval } from './contour-removal.js';
import { contourJoinTargets, openContourEnds, planContourJoin } from './contour-join.js';
import { contourCutAnchor, planContourCut } from './contour-cut.js';
import { editableContourTopology, planContourSegmentChange } from './contour-topology.js';
import { segmentPoint } from './paths.js';
import { drawingBackgroundScene } from './background.js';
import { defaultDiagramLayers, editableDiagramIds, editableLayer, layerOf, maxDiagramLayers, mergeDiagramLayers,
  nextLayerId, putOnLayer, savedDiagramLayers, visibleDiagramObjects } from './layers.js';
import { materializeRecognition, shapeBoxAt } from './drawing.js';
import { bookFormat } from '../spreadsheet/format.js';
import {
  angularSourceMap, arrangeFlow, arrangeSelection, attachOpenEnds, boxItem, canArrangeUnit, captureDiagramBlock, changeImageCrop, clamp, cloneDiagramItems, connectDiagramBlocks, coordinateDimensionFor, describeDiagramObjectCapacity, diagramBoxLimit, diagramDefaults, diagramLabelLength, diagramObjectCapacity, dimensionBetween, duplicateSelection, imageOrientationPlan,
  expandGroups, groupSelection, isNode, maxDiagramLabel, maxDiagramNote, maxDiagramObjects, nextDiagramId, removeItems, selectionUnits, shapeMap,
  placeSelectionInLane, radialDimensionFor, refreshDrawingDimensions, refreshSwimlaneMembership, replaceImageAsset, reshapeSwimlanePool, translateItem, translateSelection, ungroupSelection, withEditedLabel, withLaneMembers,
} from './model.js';
import { angularMode, arcLengthKind, radialMode } from './dimensions.js';
import { drawingImageError, imageAccept, imageFile, imageItem, imageResizeMessage, localId, newWorkbookAsset, prepareImage, referencedAssets, worksheetItem } from './media.js';
import { drawingIntakeAccept } from './intake-types.js';
import { exportName, packDrawingFile } from './project-file.js';
import { DiagramCanvas } from './DiagramCanvas.jsx';
import { DiagramDimensionDialog, DimensionAction } from './DiagramDimensionDialog.jsx';
import { ImageCropDialog } from './ImageCropDialog.jsx';
import { ImageOrientationDialog } from './ImageOrientationDialog.jsx';
import { ImageReplaceDialog } from './ImageReplaceDialog.jsx';
import { DiagramLabelLength, InlineDrawingText } from './InlineDrawingText.jsx';
import { readInlineLabelDraft, removeInlineLabelDraft, restoreInlineLabel, storeInlineLabelDraft } from './inline-label-recovery.js';
import { PathEditTools } from './PathEditTools.jsx';
import { PathPenTools } from './PathPenTools.jsx';
import { canClosePenPath, maxPenAnchors, pathPenTool, penPathItem } from './path-pen.js';
import { DrawingFormatDialog } from './DrawingFormatDialog.jsx';
import { drawingHistory, nextDrawingEdit, reduceDrawingHistory } from './drawing-history.js';
import { LayersDialog } from './LayersDialog.jsx';
import { DiagramLanesDialog } from './DiagramLanesDialog.jsx';
import { canBelongToLane, makeSwimlanePool, withoutLane } from './swimlanes.js';
import { FigurePanelsDialog } from './FigurePanelsDialog.jsx';
import { DiagramPagesDialog, PageLinkDialog } from './DiagramPagesDialog.jsx';
import { canLinkToDrawingPage, drawingPageDestination } from './page-links.js';
import { documentAssets } from './pages.js';
import { emptyFigurePanels, maxFigurePanels, panelLetter, validPanelBox } from './panels.js';
import { ExportDialog } from './ExportDialog.jsx';
import { FlowDialog } from './FlowDialog.jsx';
import { GraphImportDialog } from './GraphImportDialog.jsx';
import { graphmlFile } from './graphml-format.js';
import { maxMermaidText, mermaidFile } from './mermaid-source.js';
import { markdownOutlineFile } from './outline-format.js';
import { foldedMindMap, mindMapTopology, unfoldTopic, withoutTopicBranch } from './mind-map.js';
import { addMindMapTopic } from './mind-map-drawing.js';
import { withoutWorksheetOrigin } from './worksheet-origin.js';
import { worksheetScope } from './worksheet-refresh.js';
import { recognizeStroke, recognizeStrokeGroup } from './recognize.js';
import { figureBounds, figureScene, fixedDimensionLabels, loadFigureFont, measureFigureText, wrapFigureText } from './scene.js';
import { applyDrawingStyle, captureDrawingStyle } from './style-transfer.js';
import { GestureHint, Inspector, Palette, ShapeLibrary, ShortcutDialog, StrokePicker, TemplateDialog, TextEmphasis } from './StudioPanels.jsx';
import { buildTemplate } from './templates.js';
import { WorksheetDialog } from './WorksheetDialog.jsx';
import './diagram.css';

const brushes = [
  ['select', MousePointer2, '选择与移动', 'Select and move', 'V', '选择', 'Select'],
  ['smart', Sparkles, '智能画', 'Smart draw', 'A', '智能画', 'Smart'],
  ['pen', Pencil, '普通笔', 'Plain pen', 'B', '普通笔', 'Pen'],
  ['polish', Paintbrush, '润色笔', 'Polished pen', 'P'],
  [pathPenTool, PenTool, '钢笔', 'Pen path', 'N', '钢笔', 'Path'],
];
const lineTools = [
  ['line', Minus, '线段', 'Line', 'L'], ['arrow', ArrowRight, '箭头', 'Arrow', 'R'],
];
const textTool = ['text', Type, '文字', 'Text', 'T'];
const keys = new Map([...brushes, ...lineTools, textTool].map(([mode, , , , key]) => [key.toLowerCase(), mode]));
const isApple = () => /Mac|iPhone|iPad/.test(navigator.platform);
const emptySelection = new Set();
const drawingClipboardType = 'application/x-strata-drawing-block';
const emptyPenDraft = { anchors: [], redo: [] };
let gestureHintDismissed = false;

// Voice control needs the visible words in the accessible name. A translated
// abbreviation can use a different word or inflection from the full command.
function compactCaption(name, short) {
  return (' ' + name.toLowerCase() + ' ').includes(' ' + short.toLowerCase() + ' ') ? short : name;
}

function writableLayer(layers, requested) {
  const current = layers.find(({ id }) => id === requested);
  return editableLayer(current) ? current : layers.findLast(editableLayer);
}

function availableSelection({ objects, layers }, picked) {
  const editable = editableDiagramIds(objects, layers);
  return expandGroups(objects, new Set([...picked].filter((id) => editable.has(id))));
}

function defaultView() {
  return window.matchMedia('(max-width: 700px)').matches ? { x: 0, y: 0, width: 520, height: 650 } :
    { x: 0, y: 0, width: 1020, height: 640 };
}

function fitView(objects, layers = defaultDiagramLayers, background = [], dimensionScale) {
  const visible = visibleDiagramObjects(objects, layers);
  if (!visible.length && !background.length) return defaultView();
  return fitBounds(figureBounds([...background, ...figureScene(visible, undefined, layers, dimensionScale)], 60));
}

function fitBounds(box) {
  const width = Math.max(window.matchMedia('(max-width: 700px)').matches ? 360 : 560, box.width);
  const height = Math.max(330, box.height);
  return { x: box.x - (width - box.width) / 2, y: box.y - (height - box.height) / 2, width, height };
}

function newTextBox(item, label) {
  const { fontSize } = item;
  const measure = (value, size) => measureFigureText(value, size, item);
  const rowsAt = (width) => wrapFigureText(label, width * .89, fontSize, measure).length;
  const rows = rowsAt(item.width);
  const width = rows > 8 ? Math.max(item.width, 480) : item.width;
  const height = Math.min(diagramBoxLimit.height, Math.ceil((width === item.width ? rows : rowsAt(width)) * fontSize * 1.19 / .86));
  return { ...item, width, height: Math.max(item.height, height), label };
}

function LabelDialog({ item, objects, close, save }) {
  const { t } = useLanguage();
  const [label, setLabel] = useState(item.label);
  const [settings, setSettings] = useState(item);
  const advance = (key, value) => setSettings((current) => ({ ...current, [key]: value }));
  const relation = settings.databaseRelation;
  const firstColumn = useRef(null);
  const labelInput = useRef(null);
  const countId = useId();
  const count = diagramLabelLength(label);
  const tooLong = count > maxDiagramLabel;
  const labelFields = <>
    <TextEmphasis settings={settings} advance={advance} />
    <label className="field">{t('文字', 'Label text')}
      <textarea className="diagram-label-input" ref={labelInput} value={label}
        aria-invalid={tooLong || undefined} aria-describedby={count >= maxDiagramLabel * .9 ? countId : undefined}
        style={{ color: settings.textColor ?? settings.color, fontStyle: settings.italic ? 'italic' : 'normal',
          fontWeight: settings.bold ? 700 : 400, textDecoration: settings.underline ? 'underline' : 'none' }}
        onChange={(event) => setLabel(event.target.value)} spellCheck={false} dir="auto" />
    </label>
    <DiagramLabelLength count={count} id={countId} />
    <Palette settings={settings} advance={advance} textOnly />
  </>;
  return <Dialog initialFocus={relation ? firstColumn : labelInput} title={relation ? t('编辑关系', 'Edit relationship') : t('编辑图形文字', 'Edit diagram label')} dismiss={close}>
    <form onSubmit={(event) => { event.preventDefault(); if (!tooLong) save(withEditedLabel(settings, label)); }}>
      {relation && <DatabaseRelationFields edge={settings} objects={objects} firstColumn={firstColumn} noteLimit={maxDiagramNote} change={(value) => advance('databaseRelation', value)} />}
      {relation ? <details className="diagram-topic-note">
        <summary>{t('连线文字与样式', 'Connector label and style')}</summary>
        {labelFields}
      </details> : labelFields}
      {settings.topic && <label className="diagram-check">
        <input type="checkbox" checked={Boolean(settings.completed)} onChange={(event) => advance('completed', event.target.checked)} />
        {t('标为已完成', 'Mark topic complete')}
      </label>}
      {typeof settings.note === 'string' && <details className="diagram-topic-note">
        <summary>{settings.topic ? t('节点备注', 'Topic notes') : t('图形备注', 'Shape notes')}</summary>
        <textarea className="diagram-label-input" aria-label={t('备注内容', 'Note text')} dir="auto"
          maxLength={maxDiagramNote} value={settings.note} onChange={(event) => advance('note', event.target.value)} />
      </details>}
      <div className="dialog-actions"><Button onClick={close}>{t('取消', 'Cancel')}</Button>
        <button type="submit" className="button primary" disabled={tooLong}>{relation ? t('保存关系', 'Save relationship') : t('应用文字', 'Apply label')}</button></div>
    </form>
  </Dialog>;
}

function ConvertDialog({ item, guess, names, close, convert }) {
  const { t } = useLanguage();
  const canGuess = guess && ['shape', 'edge', 'arc'].includes(guess.kind);
  const guessed = canGuess ? guess.shape ?? (guess.kind === 'arc' ? 'curve' : guess.arrow ? 'arrow' : guess.elbow ? 'elbow' : 'line') : null;
  return <Dialog title={item.kind === 'ink' ? t('笔迹转图形', 'Convert stroke') : t('更改图形', 'Change shape')} dismiss={close}
    description={item.kind === 'ink' ? t('选一个图形来替换笔迹。可以用撤销恢复原样。', 'Choose a shape to replace the stroke. Undo restores the handwriting.') : undefined}>
    <div className="diagram-convert-options">
      {canGuess && <Button variant="primary" icon={Sparkles} onClick={() => convert(null)}>{t('自动识别 · {value}', 'Auto-fit · {value}', { value: names[guessed] })}</Button>}
      {['rectangle', 'rounded', 'ellipse', 'diamond', 'triangle', 'trapezoid'].map((shape) =>
        <Button key={shape} onClick={() => convert(shape)} aria-pressed={item.shape === shape}>{names[shape]}</Button>)}
    </div>
  </Dialog>;
}

function NameDialog({ title, description, initial, close, save, submitLabel }) {
  const { t } = useLanguage();
  const input = useRef(null);
  const [name, setName] = useState(initial);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  return <Dialog title={title} description={description} dismiss={close} initialFocus={input}>
    <form onSubmit={async (event) => {
      event.preventDefault();
      if (!name.trim() || busy) return;
      setBusy(true);
      try { await save(name.trim()); close(); }
      catch (failure) {
        setError(failure.name === 'QuotaExceededError' ? t('本地空间不足。可以下载备份后清理旧项目。', 'Local storage is full. Download a backup or remove older projects.') : failure.message);
        setBusy(false);
      }
    }}>
      <label className="field">{t('名称', 'Name')}<input ref={input} dir="auto" maxLength={160} value={name} onChange={(event) => setName(event.target.value)} /></label>
      {error && <p role="alert" className="error-text"><FailureMessage failure={error} /></p>}
      <div className="dialog-actions"><Button onClick={close}>{t('取消', 'Cancel')}</Button>
        <button type="submit" className="button primary" disabled={busy || !name.trim()}>{submitLabel ?? t('保存', 'Save')}</button></div>
    </form>
  </Dialog>;
}

export default function Diagram({ session, onSnapshot, onClose, report, storageState, intakeBusy, workspace, chooserRef, initialIntake, routeFiles, captureRef }) {
  const { language, t, formatNumber } = useLanguage();
  const pasteBlockLabel = t('粘贴图块', 'Paste block');
  const { formatClipboard, setFormatClipboard, drawingClipboard, setDrawingClipboard } = workspace;
  const prefs = session.settings ?? {};
  const { pages, activeId: activePage, paged, previousLinkPage, backgrounds, backgroundAssets } = workspace.pageInfo;
  const backgroundId = backgrounds.at(-1)?.id;
  const [state, dispatch] = useReducer(reduceDrawingHistory, session, (page) => page.history ?? drawingHistory({
    objects: page.objects, layers: page.layers ?? defaultDiagramLayers, panels: page.panels ?? emptyFigurePanels, dimensionScale: page.dimensionScale,
  }));
  const { board } = state;
  const { objects, layers, panels, dimensionScale } = board;
  const [requestedLayer, requestLayer] = useState(prefs.activeLayerId ?? 0);
  const currentLayer = writableLayer(layers, requestedLayer);
  const visibleObjects = useMemo(() => visibleDiagramObjects(objects, layers), [objects, layers]);
  const editableIds = useMemo(() => editableDiagramIds(objects, layers), [objects, layers]);
  const [title, setTitle] = useState(session.name);
  const [assets, setAssets] = useState(session.assets);
  const [tool, setTool] = useState(session.penDraft ? pathPenTool : prefs.tool ?? 'select');
  const [panelDraft, setPanelDraft] = useState(null);
  const [panelGuides, setPanelGuides] = useState(prefs.panelGuides ?? true);
  const [selection, setPicked] = useState(() => availableSelection(board,
    session.selection ?? (prefs.selection == null ? emptySelection : new Set([prefs.selection]))));
  const [style, setStyle] = useState(() => prefs.style ?? ({ ...diagramDefaults, fill: 'none' }));
  const [snap, setSnap] = useState(prefs.snap ?? true);
  const [align, setAlign] = useState(prefs.align ?? true);
  const [fontRevision, setFontRevision] = useState(0);
  const background = useMemo(() => drawingBackgroundScene(backgrounds), [backgrounds, fontRevision]);
  const previousBackground = useRef(backgroundId);
  const hasArtwork = objects.length > 0 || background.length > 0;
  const [view, setView] = useState(() => prefs.view ?? fitView(objects, layers, background, dimensionScale));
  useEffect(() => {
    if (previousBackground.current !== backgroundId && !visibleObjects.length && background.length) setView(fitView([], layers, background));
    previousBackground.current = backgroundId;
  }, [backgroundId, background, visibleObjects, layers]);
  const [dialog, setDialog] = useState(null);
  const [inlineText, setInlineText] = useState(() => restoreInlineLabel(session.labelDraft, session.pageId, objects, editableIds));
  const inlineInput = useRef(null);
  const retiredInlineLabel = useRef(null);
  const composingLabel = useRef(false);
  const prepareLabel = useRef(null);
  useEffect(() => {
    if (!inlineText || inlineText.detached) return;
    function protectDraft(event) {
      if (retiredInlineLabel.current === inlineText) return;
      const input = inlineInput.current;
      if (!input || input.value === inlineText.item.label) return;
      const saved = rememberInlineLabel(input);
      const project = new URL(window.location.href).searchParams.get('project');
      if (saved && workspace.hasSavedProject() && project === session.id) return;
      event.preventDefault();
      event.returnValue = true;
    }
    window.addEventListener('beforeunload', protectDraft);
    return () => window.removeEventListener('beforeunload', protectDraft);
  }, [inlineText, session.id]);
  const initialTemplate = useRef(session.initialTemplate);
  const [placement, setPlacement] = useState(null);
  const [paintFormat, setPaintFormat] = useState(null);
  const [pathEdit, setPathEdit] = useState(null);
  const [penDraft, setPenDraft] = useState(session.penDraft ?? emptyPenDraft);
  const [penPan, setPenPan] = useState(false);
  const penActive = tool === pathPenTool && !panelDraft && !paintFormat;
  useEffect(() => {
    if (tool === pathPenTool) return;
    setPenDraft(emptyPenDraft);
    setPenPan(false);
  }, [tool]);
  const [conversion, setConversion] = useState(null);
  const [lastInk, setLastInk] = useState(null);
  const [showHint, setShowHint] = useState(() => !(prefs.hintDismissed || gestureHintDismissed));
  const [mobilePane, setMobilePane] = useState(prefs.mobilePane ?? null);
  const [focusCanvas, setFocusCanvas] = useState(false);
  const [libraryGroup, setLibraryGroup] = useState(prefs.libraryGroup ?? 'common');
  const [libraryQuery, setLibraryQuery] = useState('');
  const libraryId = useId();
  const [gridOn, setGridOn] = useState(prefs.gridOn ?? true);
  const [space, setSpace] = useState(false);
  const [status, setStatus] = useState('');
  const [busy, setBusy] = useState(false);
  const [exportProgress, setExportProgress] = useState(null);
  const [error, setError] = useState('');
  const [importing, setImporting] = useState(false);
  useEffect(() => {
    if (!showHint || gestureHintDismissed || !window.matchMedia('(max-width: 700px)').matches) return;
    gestureHintDismissed = true;
    setShowHint(false);
    report(t('用双指移动画布或缩放。', 'Pan or pinch with two fingers.'));
  }, [showHint, report, t]);
  const exporting = useRef(null);
  const recent = useRef([]);
  const preferredObject = useRef(null);
  const [canvasRef, requestCanvasFocus] = useFocusRequest();
  const [historyTools, requestHistoryFocus] = useFocusRequest({ preventScroll: true });
  const [formatAction, requestFormatFocus] = useFocusRequest();
  const [pathAction, requestPathFocus] = useFocusRequest();
  const [cropAction, requestCropFocus] = useFocusRequest();
  const [dimensionAction, requestDimensionFocus] = useFocusRequest();
  const [orientationAction, requestOrientationFocus] = useFocusRequest();
  const [replaceImageAction, requestReplaceImageFocus] = useFocusRequest();
  const [pathAddAction, requestPathAddFocus] = useFocusRequest();
  const [pathRemoveAction, requestPathRemoveFocus] = useFocusRequest();
  const [pathKeepAction, requestPathKeepFocus] = useFocusRequest();
  const [pathJoinAction, requestPathJoinFocus] = useFocusRequest();
  const [pathJoinTarget, requestPathJoinTargetFocus] = useFocusRequest();
  const [pathCutAction, requestPathCutFocus] = useFocusRequest();
  const [pathCutTarget, requestPathCutTargetFocus] = useFocusRequest();
  const [segmentAction, requestSegmentFocus] = useFocusRequest();
  const [segmentTarget, requestSegmentTargetFocus] = useFocusRequest();
  useEffect(() => { if (session.focusCanvas) requestCanvasFocus(); }, [session.focusCanvas, requestCanvasFocus]);
  const fileInput = useRef(null);
  const pictureInput = useRef(null);
  const libraryTrigger = useRef(null);
  const worksheetInput = useRef(null);
  const pendingWorksheet = useRef(null);
  const [worksheetAction, focusWorksheetAction] = useFocusRequest();
  const boardRef = useRef(board);
  const layerRef = useRef(requestedLayer);
  const importingRef = useRef(false);
  const latestSnapshot = useRef(null);
  const previousSnapshot = useRef(null);
  const [searchRef, requestSearchFocus] = useFocusRequest();
  const [libraryList, requestLibraryFocus] = useFocusRequest();
  const [arrangeRef, requestArrangeFocus] = useFocusRequest();
  const [layersRef, requestLayersFocus] = useFocusRequest();
  const [panelsRef, requestPanelsFocus] = useFocusRequest();
  const [pagesRef, requestPagesFocus] = useFocusRequest();
  useEffect(() => { if (session.focusPages) requestPagesFocus(); }, [session.focusPages, requestPagesFocus]);
  const instructions = useId();
  boardRef.current = board;
  layerRef.current = requestedLayer;
  const pickedUnits = useMemo(() => selectionUnits(objects, selection), [objects, selection]);
  const hasGroup = pickedUnits.some(({ groupId }) => groupId !== undefined);
  const batchSelected = selection.size > 1 || hasGroup;
  const selected = !batchSelected ? objects.find(({ id }) => selection.has(id)) : null;
  const formatSource = captureDrawingStyle(selected);
  const selectedId = selected?.id ?? null;
  const pathTargets = tool === 'select' && !panelDraft && !paintFormat && pickedUnits.length === 1 ?
    pickedUnits[0].items.filter((item) => editableIds.has(item.id) && editableContour(item)) : [];
  const pathItem = pathEdit && pathTargets.find(({ id }) => id === pathEdit.item);
  const pathAnchors = useMemo(() => pathItem ? contourPoints(pathItem) : [], [pathItem]);
  const pathBend = useMemo(() => contourBendPoint(pathItem), [pathItem]);
  const pathPoints = pathBend ? [...pathAnchors, pathBend] : pathAnchors;
  const pathPoint = pathPoints.find(({ id }) => id === pathEdit?.point) ?? pathPoints[0];
  const pathSegments = useMemo(() => pathItem ? contourSegments(pathItem, pathAnchors) : [], [pathItem, pathAnchors]);
  const pathPointLimit = pathItem && !canInsertContourPoint(pathItem);
  const canAddPathPoint = pathSegments.length > 0 && !pathPointLimit;
  const addingPathPoint = canAddPathPoint && Boolean(pathEdit?.adding);
  const pathRemoval = pathEdit?.removal?.source === pathItem ? pathEdit?.removal : null;
  const joiningPath = pathEdit?.joining?.objects === objects && pathEdit.joining.layers === layers ? pathEdit.joining : null;
  const cuttingPath = pathEdit?.cutting?.objects === objects && pathEdit.cutting.layers === layers ? pathEdit.cutting : null;
  const changingSegment = pathEdit?.segmentChange?.objects === objects && pathEdit.segmentChange.layers === layers ?
    pathEdit.segmentChange : null;
  const reviewingPath = Boolean(pathRemoval || joiningPath || cuttingPath || changingSegment);
  const removalTarget = useMemo(() => pathItem && pathPoint && !pathPoint.bend && !addingPathPoint && !reviewingPath ?
    contourRemovalTarget(pathItem, pathPoint) : null, [pathItem, pathPoint, addingPathPoint, reviewingPath]);
  const pathEnds = useMemo(() => pathItem ? openContourEnds(pathItem) : [], [pathItem]);
  const joinStart = !addingPathPoint && !reviewingPath ? pathEnds.find(({ point }) => point.id === pathPoint?.id) : null;
  const canJoin = useMemo(() => !contourJoinTargets(joinStart, objects, editableIds).next().done, [joinStart, objects, editableIds]);
  const joiningSource = joiningPath?.source;
  const joinChoices = useMemo(() => Array.from(contourJoinTargets(joiningSource, objects, editableIds)), [joiningSource, objects, editableIds]);
  const joinTarget = joiningPath && joinChoices.find(({ key }) => key === joiningPath.target);
  const joinPlan = useMemo(() => joinTarget ? planContourJoin(objects, joiningPath.source, joinTarget, editableIds) : null,
    [objects, joiningPath, joinTarget, editableIds]);
  const pathAnchor = pathPoint?.anchor ?? pathPoint?.id;
  const pathJoin = pathPoint?.bend ? null : pathPoint?.anchor ? pathAnchors.find(({ id }) => id === pathAnchor) : pathPoint;
  const canCut = useMemo(() => !addingPathPoint && !reviewingPath && editableContourTopology(pathItem) &&
    (canAddPathPoint || pathAnchors.some((point) => contourCutAnchor(pathItem, point))),
  [addingPathPoint, reviewingPath, pathItem, canAddPathPoint, pathAnchors]);
  const canChangeSegment = !addingPathPoint && !reviewingPath && editableContourTopology(pathItem) && pathSegments.length > 0;
  const chosenSegment = changingSegment && pathSegments.find(({ id }) => id === changingSegment.choice);
  const segmentPlan = useMemo(() => chosenSegment ?
    planContourSegmentChange(objects, changingSegment.source, chosenSegment, editableIds) : null,
  [objects, changingSegment, chosenSegment, editableIds]);
  const cutActive = Boolean(cuttingPath);
  const cutAnchors = useMemo(() => cutActive && pathItem ? pathAnchors.filter((point) => contourCutAnchor(pathItem, point)) : [],
    [cutActive, pathItem, pathAnchors]);
  const cutPlan = useMemo(() => cuttingPath?.target ? planContourCut(objects, cuttingPath.source, cuttingPath.target, editableIds) : null,
    [cuttingPath, objects, editableIds]);
  const cutEnds = pathEdit?.cut?.endpoints;
  const adjacentPathSegment = addingPathPoint && (pathPoint?.bend ? pathSegments[0] :
    pathSegments.find(({ from }) => from === pathAnchor) ?? pathSegments.find(({ to }) => to === pathAnchor));
  useEffect(() => {
    if (pathEdit && !pathItem) setPathEdit(null);
    else if (pathEdit?.removal && !pathRemoval || pathEdit?.joining && !joiningPath || pathEdit?.cutting && !cuttingPath ||
      pathEdit?.segmentChange && !changingSegment) {
      setPathEdit({ item: pathEdit.item, point: pathEdit.point });
    }
  }, [pathEdit, pathItem, pathRemoval, joiningPath, cuttingPath, changingSegment]);
  const pictureChoices = tool === 'select' && !panelDraft && !paintFormat && !pathItem && pickedUnits.length === 1 ?
    pickedUnits[0].items.filter((item) => item.kind === 'image' && editableIds.has(item.id) && assets.has(item.asset)) : [];
  const selectedImage = pictureChoices.length === 1 ? pictureChoices[0] : pictureChoices.find(({ id }) => id === preferredObject.current);
  const mindMap = useMemo(() => mindMapTopology(objects), [objects]);
  const foldedTopics = useMemo(() => foldedMindMap(objects).counts, [objects]);
  const selectedTopic = !panelDraft && !paintFormat && tool === 'select' ? mindMap.topics.get(selectedId) : null;
  const hasBranches = selectedTopic && mindMap.children.has(selectedId);
  const canAddSibling = selectedTopic && editableIds.has(mindMap.parents.get(selectedId)?.from.port.id);
  const worksheetIds = new Set(pickedUnits.flatMap(({ items }) => items.flatMap(({ worksheet }) => worksheet ? [worksheet.id] : [])));
  const selectedWorksheet = worksheetIds.size === 1 ? worksheetIds.values().next().value : null;
  const plots = tool === 'select' && !panelDraft && !paintFormat && !pathItem && pickedUnits.length === 1
    ? pickedUnits[0].items.filter((item) => item.plot && assets.has(item.asset)) : [];
  const selectedPlot = plots.length === 1 ? plots[0] : null;
  const [plotAction, focusPlotAction] = useFocusRequest();
  const settings = selected || style;
  const id = nextDiagramId(objects);
  const pickedObjects = pickedUnits.flatMap(({ items }) => items);
  const dimension = tool === 'select' && !panelDraft && !paintFormat && !pathItem && selection.size > 0 &&
    dimensionBetween(id, pickedObjects, style, selection.size === 2 ? shapeMap(objects) : undefined);
  const coordinateOption = dimension && selection.size === 2 && coordinateDimensionFor(id, pickedObjects, style);
  const editingDimension = Boolean(selected?.dimension);
  const radialOption = dimension && selected && !editingDimension ? radialDimensionFor(id, selected, style) : null;
  const angle = dimension?.dimension?.mode === angularMode;
  const names = useMemo(() => ({
    ...Object.fromEntries(shapeCatalog.map(({ id, zh, en }) => [id, t(zh, en)])),
    ellipse: t('圆形', 'Ellipse'),
    curve: t('曲线', 'Curve'),
    line: t('线段', 'Line'), arrow: t('箭头', 'Arrow'), elbow: t('折线', 'Elbow connector'), check: t('对勾', 'Check mark'),
    angle: t('角度标注', 'Angle'), dimension: t('尺寸标注', 'Dimension'), edge: t('连接线', 'Connector'), ink: t('笔迹', 'Ink stroke'),
    text: t('文字', 'Text'), table: t('工作表', 'Worksheet'), image: t('图片', 'Image'),
  }), [t]);
  const activeLayerId = currentLayer?.id;
  const storedLayers = savedDiagramLayers(layers);
  const storedPanels = panels.length ? panels : undefined;
  const preferences = useMemo(() => ({ tool: tool === pathPenTool ? 'select' : tool, selection: selectedId, style, snap, align, gridOn, mobilePane, libraryGroup, view,
    hintDismissed: !showHint, activeLayerId: storedLayers ? activeLayerId : undefined, panelGuides: storedPanels ? panelGuides : undefined }),
    [tool, selectedId, style, snap, align, gridOn, mobilePane, libraryGroup, view, showHint, activeLayerId, storedLayers, panelGuides, storedPanels]);
  const snapshot = useMemo(() => ({ kind: 'project', name: title, objects, layers: storedLayers, panels: storedPanels, dimensionScale, assets, settings: preferences }),
    [title, objects, storedLayers, storedPanels, dimensionScale, assets, preferences]);
  latestSnapshot.current = snapshot;
  prepareLabel.current = prepareInlineLabel;
  const capturedState = useRef(null);
  const pendingPen = tool === pathPenTool && (penDraft.anchors.length || penDraft.redo.length) ?
    { pageId: session.pageId, draft: penDraft } : null;
  capturedState.current = { history: state, selection, assets, pendingPen };

  useEffect(() => {
    const previous = previousSnapshot.current;
    if (!previous && (session.revision || session.initialTemplate)) { previousSnapshot.current = snapshot; return; }
    if (previous === snapshot) return;
    const write = () => { previousSnapshot.current = snapshot; onSnapshot(snapshot, session.signal); };
    if (!previous || previous.objects !== objects || previous.layers !== storedLayers || previous.panels !== storedPanels ||
        previous.dimensionScale !== dimensionScale || previous.name !== title) { write(); return; }
    const timer = setTimeout(write, 170);
    return () => clearTimeout(timer);
  }, [snapshot, onSnapshot, session.revision, session.initialTemplate, session.signal, objects, storedLayers, storedPanels, dimensionScale, title]);
  useEffect(() => {
    const savePending = () => {
      if (latestSnapshot.current !== previousSnapshot.current) {
        previousSnapshot.current = latestSnapshot.current;
        onSnapshot(latestSnapshot.current, session.signal);
      }
      return capturedState.current;
    };
    const capture = ({ applyLabel = false } = {}) => {
      if (applyLabel && !prepareLabel.current()) return null;
      return savePending();
    };
    captureRef.current = capture;
    window.addEventListener('pagehide', savePending, true);
    return () => {
      if (captureRef.current === capture) captureRef.current = null;
      window.removeEventListener('pagehide', savePending, true);
    };
  }, [onSnapshot, captureRef, session.signal]);
  useEffect(() => {
    const keep = referencedAssets(...[...state.past, board, ...state.future].map((entry) => entry.objects));
    setAssets((prior) => prior.size > keep.size ? new Map([...prior].filter(([key]) => keep.has(key))) : prior);
  }, [state, board]);
  useEffect(() => {
    let stale = false;
    loadFigureFont([...objects, ...panels, ...backgrounds.flatMap((page) => page.objects)]).then((fonts) => { if (!stale && fonts.length) setFontRevision((current) => current + 1); }).catch(() => {});
    return () => { stale = true; };
  }, [objects, panels, backgrounds]);
  useEffect(() => () => exporting.current?.abort(), []);

  function selectAvailable(picked, primary) {
    preferredObject.current = primary;
    setPicked(availableSelection(boardRef.current, picked));
  }
  function setSelection(id) {
    if (id == null) setPicked(emptySelection);
    else selectAvailable(new Set([id]));
  }
  function retainSelection(next) {
    setPicked((current) => {
      if (!current.size) return current;
      const remaining = availableSelection(next, current);
      return remaining.size === current.size && [...remaining].every((id) => current.has(id)) ? current : remaining;
    });
  }
  function commit(objects, layers = boardRef.current.layers, panels = boardRef.current.panels, scale = boardRef.current.dimensionScale) {
    const next = { objects: refreshDrawingDimensions(pruneDatabaseBindings(objects)), layers, panels, dimensionScale: scale,
      edit: { order: workspace.nextEditOrder() } };
    boardRef.current = next;
    retainSelection(next);
    dispatch({ type: 'commit', board: next });
    recent.current = [];
    setConversion(null);
    setLastInk(null);
    setStatus('');
  }
  function closePanels() {
    setDialog(null);
    requestPanelsFocus();
  }
  function startPanel(id) {
    setDialog(null);
    setPaintFormat(null);
    setPanelDraft({ id });
    setStatus('');
    requestCanvasFocus();
  }
  function cancelPanel() {
    setPanelDraft(null);
    setStatus('');
  }
  function savePanel(panel) {
    const { objects, layers, panels } = boardRef.current;
    commit(objects, layers, panels.map((prior) => prior.id === panel.id ? panel : prior));
  }
  function removePanel(id) {
    const { objects, layers, panels } = boardRef.current;
    commit(objects, layers, panels.filter((panel) => panel.id !== id));
  }
  function placePanel(bounds, replacing) {
    if (!validPanelBox(bounds)) {
      setStatus(t('请框出一块更大的区域。', 'Drag across a larger area.'));
      return;
    }
    const { objects, layers, panels } = boardRef.current;
    const box = Object.fromEntries(Object.entries(bounds).map(([key, value]) => [key, Math.round(value * 100) / 100]));
    const prior = panels.find(({ id }) => id === replacing);
    if (prior) savePanel({ ...prior, ...box });
    else {
      if (panels.length >= maxFigurePanels) return;
      let index = panels.length;
      while (panels.some(({ label }) => label === panelLetter(index))) index++;
      const label = panelLetter(index);
      const panel = { ...box, id: nextDiagramId(panels), label, name: t('分图 ', 'Panel ') + label };
      commit(objects, layers, [...panels, panel]);
      setPanelGuides(true);
      return panel.id;
    }
    setPanelGuides(true);
    return prior.id;
  }
  function finishPanel(box) {
    if (!panelDraft) return;
    const id = placePanel(box, panelDraft.id);
    if (id === undefined) return;
    setPanelDraft(null);
    setDialog({ type: 'panels', id });
  }
  function frameSelection() {
    const scene = figureScene(visibleObjects, undefined, layers, dimensionScale).filter(({ id }) => selection.has(id));
    return scene.length ? placePanel(figureBounds(scene, 16)) : undefined;
  }
  function previewPanel(panel) {
    setView(fitBounds({ x: panel.x - 30, y: panel.y - 30, width: panel.width + 60, height: panel.height + 60 }));
    setPanelGuides(true);
    closePanels();
  }
  function closeLayers() {
    setDialog(null);
    requestLayersFocus();
  }
  function selectLayer(id) {
    layerRef.current = id;
    requestLayer(id);
    recent.current = [];
    setStatus('');
  }
  function requireLayer() {
    const target = writableLayer(boardRef.current.layers, layerRef.current);
    if (!target) setDialog({ type: 'layers' });
    return target;
  }
  function capacityMessage(current, count) {
    return describeDiagramObjectCapacity(t, formatNumber, diagramObjectCapacity(maxDiagramObjects - current, count));
  }
  function addLayer(name, source) {
    const { objects, layers } = boardRef.current;
    const origin = source === undefined ? undefined : layers.find((layer) => layer.id === source);
    const members = origin ? objects.filter((item) => layerOf(item) === source) : [];
    if (layers.length >= maxDiagramLayers || objects.length + members.length > maxDiagramObjects) return;
    const layer = { ...origin, id: nextLayerId(layers), name };
    const at = origin ? layers.indexOf(origin) + 1 : layers.length;
    const copies = members.length ? cloneDiagramItems(members, objects, 0, 0, shapeMap(objects), { keepExternalPorts: true }).copies : [];
    commit([...objects, ...copies.map((item) => putOnLayer(item, layer.id))], [...layers.slice(0, at), layer, ...layers.slice(at)]);
    if (editableLayer(layer)) selectLayer(layer.id);
    return layer.id;
  }
  function editLayer(id, changes) {
    const { objects, layers } = boardRef.current;
    commit(objects, layers.map((layer) => layer.id === id ? { ...layer, ...changes } : layer));
  }
  function raiseLayer(id, delta) {
    const { objects, layers } = boardRef.current;
    const index = layers.findIndex((layer) => layer.id === id);
    const swap = index + delta;
    if (index < 0 || swap < 0 || swap >= layers.length) return;
    const ordered = layers.slice();
    [ordered[index], ordered[swap]] = [ordered[swap], ordered[index]];
    commit(objects, ordered);
  }
  function removeEmptyLayer(id) {
    const { objects, layers } = boardRef.current;
    if (layers.length > 1 && !objects.some((item) => layerOf(item) === id)) commit(objects, layers.filter((layer) => layer.id !== id));
  }
  function moveToLayer(id) {
    const { objects, layers } = boardRef.current;
    if (!editableLayer(layers.find((layer) => layer.id === id))) return;
    const picked = withLaneMembers(objects, availableSelection(boardRef.current, selection));
    if (!objects.some((item) => picked.has(item.id) && layerOf(item) !== id)) return;
    commit(objects.map((item) => {
      if (!picked.has(item.id) || layerOf(item) === id) return item;
      return putOnLayer(picked.has(item.lane?.pool) ? item : withoutLane(item), id);
    }));
    selectLayer(id);
  }
  function selectLayerItems(id) {
    const { objects } = boardRef.current;
    const picked = new Set(objects.filter((item) => layerOf(item) === id && editableIds.has(item.id)).map((item) => item.id));
    if (!picked.size) return;
    selectLayer(id);
    setTool('select');
    setPicked(availableSelection(boardRef.current, picked));
    closeLayers();
  }
  function attachVisibleEnds(objects, item, magnet, layers) {
    if (!magnet) return objects;
    const editable = editableDiagramIds(objects, layers);
    return attachOpenEnds(objects, item, magnet, (edge) => editable.has(edge.id));
  }
  function change(item) {
    const { objects, layers } = boardRef.current;
    if (!editableDiagramIds(objects, layers).has(item.id)) return false;
    const index = objects.findIndex(({ id }) => id === item.id);
    const previous = objects[index];
    const keepsBranch = !item.topicBranch ||
      previous.from.port?.id === item.from.port?.id && previous.to.port?.id === item.to.port?.id;
    const placed = putOnLayer(keepsBranch ? item : withoutTopicBranch(item), layerOf(previous));
    if (previous.lanePool && placed.lanePool) {
      commit(reshapeSwimlanePool(objects, previous, placed));
      return true;
    }
    const geometryChanged = ['x', 'y', 'width', 'height', 'points'].some((key) => previous[key] !== placed[key]);
    let next = objects.map((prior) => prior.id === placed.id ? placed : prior);
    if (isNode(previous) && !isNode(placed)) {
      next = removeItems(objects, new Set([placed.id]));
      next.splice(index, 0, placed);
    } else if (previous.kind === 'ink' && placed.kind === 'shape') {
      next = attachVisibleEnds(next, placed, snap ? 18 / canvasScale() : 0, layers);
    }
    commit(geometryChanged && canBelongToLane(placed) ? refreshSwimlaneMembership(next, new Set([placed.id])) : next);
    return true;
  }

  function selectTool(next) {
    setPlacement(null);
    setPanelDraft(null);
    setPaintFormat(null);
    setPathEdit(null);
    setPenPan(false);
    setTool(next);
    if (next !== 'select') setSelection(null);
    recent.current = [];
    setStatus('');
  }

  function addPenAnchor(anchor) {
    if (!penActive) return;
    if (penDraft.anchors.length >= maxPenAnchors) {
      setStatus(t('锚点已达上限。可以完成这条路径，再画下一条。', 'Finish this path to start another. Its anchor limit has been reached.'));
      return;
    }
    setPenDraft((draft) => {
      const last = draft.anchors.at(-1)?.point;
      if (draft.anchors.length >= maxPenAnchors || last && Math.hypot(anchor.point[0] - last[0], anchor.point[1] - last[1]) < 1e-6) return draft;
      return { anchors: [...draft.anchors, anchor], redo: [] };
    });
  }

  function finishPenPath(closed) {
    if (!penActive) return;
    const item = penPathItem(nextDiagramId(boardRef.current.objects), penDraft.anchors, closed, style);
    if (!item || !add({ item })) return;
    selectTool('select');
    setSelection(item.id);
    requestCanvasFocus();
  }

  function cancelPenPath() {
    selectTool('select');
    requestCanvasFocus();
  }

  function fitDrawing() {
    const draft = penActive && penPathItem(id, penDraft.anchors, false, style);
    setView(fitView(draft ? [...objects, draft] : objects, layers, background, dimensionScale));
  }

  function canvasScale() {
    return Math.abs(canvasRef.current?.getScreenCTM()?.a ?? 1) || 1;
  }
  function editLabel(item, laneId, phaseId) {
    setSelection(item.id);
    if (item.lanePool) setDialog({ type: 'lanes', item, laneId, phaseId });
    else if (item.dimension) setDialog({ type: 'dimension', item, editing: true });
    else if (item.kind !== 'image') setDialog({ type: 'label', item });
  }

  function beginInlineLabel(item, laneId, phaseId) {
    if (inlineText || !editableIds.has(item.id) || item.kind === 'image') return;
    if (item.lanePool || item.dimension) {
      editLabel(item, laneId, phaseId);
      return;
    }
    setSelection(item.id);
    setInlineText({ item, creating: false });
  }

  function closeInlineLabel() {
    retiredInlineLabel.current = inlineText;
    removeInlineLabelDraft(window, session.id);
    setInlineText(null);
    requestCanvasFocus();
  }

  function rememberInlineLabel(input, applied) {
    if (!inlineText || inlineText.detached || retiredInlineLabel.current === inlineText) return false;
    const { item, creating } = inlineText;
    const { value: label } = input;
    if (creating ? !label : label === item.label) {
      removeInlineLabelDraft(window, session.id);
      return true;
    }
    const stored = input.ownerDocument.activeElement === input ? null : readInlineLabelDraft(window, session.id);
    const previousRange = stored?.label === label && stored.pageId === session.pageId ? stored : null;
    const { start, end } = previousRange ?? { start: input.selectionStart, end: input.selectionEnd };
    return storeInlineLabelDraft(window, session.id, { pageId: session.pageId, label, start, end,
      ...(creating ? { item: { ...item, label: '' } } : { targetId: item.id, original: JSON.stringify(item) }),
      ...(applied && { applied: { id: applied.id, kind: applied.kind, x: applied.x, y: applied.y } }),
    });
  }

  function formatInlineLabel(label) {
    const item = boardRef.current.objects.find(({ id }) => id === inlineText.item.id);
    if (item) setDialog({ type: 'label', item: withEditedLabel(item, label), fromCanvas: true });
    retiredInlineLabel.current = inlineText;
    setInlineText(null);
  }

  function closeLabelDialog() {
    if (dialog.fromCanvas) {
      removeInlineLabelDraft(window, session.id);
      requestCanvasFocus();
    }
    setDialog(null);
  }

  function saveInlineLabel(restoreFocus = true) {
    if (!inlineText) return true;
    const input = inlineInput.current;
    if (!input) return false;
    const label = input.value;
    const reject = (message) => {
      if (message) report(message, true);
      input.focus({ preventScroll: true });
      return false;
    };
    if (inlineText.detached) return reject();
    if (composingLabel.current) return reject(t('请先完成文字输入。', 'Finish composing the label first.'));
    if (diagramLabelLength(label) > maxDiagramLabel) return reject();
    const { objects, layers } = boardRef.current;
    let applied;
    if (inlineText.creating) {
      if (label.trim()) {
        const target = writableLayer(layers, layerRef.current);
        if (!target) return reject(t('显示并解锁图层即可编辑。', 'Show and unlock a layer to edit it.'));
        if (objects.length >= maxDiagramObjects) return reject(capacityMessage(objects.length, 1));
        const item = putOnLayer(newTextBox({ ...inlineText.item, id: nextDiagramId(objects) }, label), target.id);
        commit(refreshSwimlaneMembership([...objects, item], new Set([item.id])));
        applied = item;
        setSelection(item.id);
        revealBox(item);
      }
    } else {
      const item = objects.find(({ id }) => id === inlineText.item.id);
      if (!item || label !== item.label && !change(withEditedLabel(item, label))) {
        return reject(t('当前图形不可编辑。', 'This drawing item is unavailable for editing.'));
      }
      if (label !== item.label) applied = item;
    }
    if (applied) rememberInlineLabel(input, applied);
    else removeInlineLabelDraft(window, session.id);
    retiredInlineLabel.current = inlineText;
    setInlineText(null);
    if (restoreFocus) requestCanvasFocus();
    return true;
  }

  function prepareInlineLabel(restoreFocus = false) {
    if (!inlineText) return true;
    // The download and project capture read the committed snapshot in the same event.
    let applied;
    flushSync(() => { applied = saveInlineLabel(restoreFocus); });
    return applied;
  }

  function closeDimension() {
    setDialog(null);
    requestDimensionFocus();
  }

  function saveDimension(item, scale) {
    const current = boardRef.current;
    let next;
    if (dialog.editing) {
      if (!editableDiagramIds(current.objects, current.layers).has(item.id)) return;
      next = current.objects.map((prior) => prior.id === item.id ? item : prior);
    } else {
      const layer = requireLayer();
      if (!layer || current.objects.length >= maxDiagramObjects) return;
      item = putOnLayer(item, layer.id);
      next = [...current.objects, item];
    }
    commit(next, current.layers, current.panels, scale);
    setSelection(item.id);
    revealBox(figureBounds(figureScene(next, undefined, current.layers, scale).filter(({ id }) => id === item.id), 10));
    closeDimension();
  }

  function revealBox(box) {
    const frame = canvasRef.current?.viewBox.baseVal;
    if (frame && (box.x < frame.x || box.y < frame.y ||
      box.x + box.width > frame.x + frame.width || box.y + box.height > frame.y + frame.height)) {
      const x = Math.min(frame.x, box.x - 32), y = Math.min(frame.y, box.y - 32);
      const right = Math.max(frame.x + frame.width, box.x + box.width + 32);
      const bottom = Math.max(frame.y + frame.height, box.y + box.height + 32);
      setView(fitBounds({ x, y, width: right - x, height: bottom - y }));
    }
  }

  function revealPathPoint(item, point) {
    const [x, y] = contourPointPosition(item, point);
    revealBox({ x: x - 16, y: y - 16, width: 32, height: 32 });
  }

  function openPath(id) {
    const item = pathTargets.find((target) => target.id === id) ?? pathTargets[0];
    if (!item) return;
    beginPath(item, contourPoints(item)[0]);
  }

  function beginPath(item, point) {
    setPathEdit({ item: item.id, point: point.id });
    setMobilePane(null);
    revealPathPoint(item, point);
    requestCanvasFocus();
  }

  function choosePathPoint(id, reveal = false) {
    const point = pathPoints.find((candidate) => candidate.id === id);
    if (!point) return;
    setPathEdit({ ...pathEdit, point: id });
    if (reveal) revealPathPoint(pathItem, point);
  }

  function closePath() {
    setPathEdit(null);
    requestPathFocus();
  }

  function addPathPoint(segment, ratio, reveal = false) {
    if (!addingPathPoint || !segment) return;
    const current = boardRef.current.objects.find(({ id }) => id === pathItem.id);
    if (current !== pathItem) return;
    const added = insertContourPoint(current, segment, ratio);
    if (!added) return;
    change(added.item);
    setPathEdit({ item: current.id, point: added.point.id });
    if (reveal) revealPathPoint(added.item, added.point);
    requestCanvasFocus();
  }

  function chooseHandleMode(mode) {
    const next = setContourAnchorMode(pathItem, pathJoin, pathPoint, mode);
    if (next !== pathItem) change(next);
  }

  function applyPathRemoval(plan) {
    const current = boardRef.current.objects.find(({ id }) => id === plan.source.id);
    if (current !== plan.source || current !== pathItem) return;
    change(plan.item);
    setPathEdit({ item: current.id, point: plan.point.id });
    requestCanvasFocus();
  }

  function removePathPoint() {
    if (!removalTarget) return;
    const plan = planContourRemoval(pathItem, removalTarget);
    if (plan.kind === 'exact') {
      applyPathRemoval(plan);
      return;
    }
    setPathEdit({ ...pathEdit, removal: plan });
    revealBox(plan.bounds);
    requestPathKeepFocus();
  }

  function keepPathPoint() {
    setPathEdit({ item: pathEdit.item, point: pathEdit.point });
    requestPathRemoveFocus();
  }

  function startPathJoin() {
    if (!canJoin) return;
    setPathEdit({ ...pathEdit, joining: { source: joinStart, objects, layers, target: '' } });
    requestPathJoinTargetFocus();
  }

  function selectPathJoinEnd(key, reveal = false) {
    if (!joiningPath) return;
    const end = joinChoices.find((choice) => choice.key === key);
    setPathEdit({ ...pathEdit, joining: { ...joiningPath, target: end?.key ?? '' } });
    if (end && reveal) revealPathPoint(end.item, end.point);
  }

  function cancelPathJoin() {
    setPathEdit({ item: pathEdit.item, point: pathEdit.point });
    requestPathJoinFocus();
  }

  function applyPathJoin() {
    if (!joinPlan || joinPlan.issue || boardRef.current.objects !== joiningPath.objects || boardRef.current.layers !== joiningPath.layers) return;
    commit(joinPlan.objects);
    selectAvailable(new Set([joinPlan.item.id]), joinPlan.item.id);
    setPathEdit({ item: joinPlan.item.id, point: joinPlan.point.id });
    requestCanvasFocus();
  }

  function startPathCut() {
    if (!canCut) return;
    const point = contourCutAnchor(pathItem, pathJoin) ? pathJoin : null;
    setPathEdit({ ...pathEdit, cutting: { source: pathItem, objects, layers, target: point && { point },
      choice: point ? 'p:' + point.id : '' } });
    requestPathCutTargetFocus();
  }

  function choosePathCut(target, choice = 'canvas', reveal = false) {
    if (!cuttingPath || target && !target.point && !target.segment) return;
    setPathEdit({ ...pathEdit, cutting: { ...cuttingPath, target, choice } });
    if (!reveal || !target) return;
    if (target.point) revealPathPoint(pathItem, target.point);
    else {
      const [x, y] = segmentPoint(target.segment.projected, target.t);
      revealBox({ x: x - 16, y: y - 16, width: 32, height: 32 });
    }
  }

  function cancelPathCut() {
    setPathEdit({ ...pathEdit, cutting: undefined });
    requestPathCutFocus();
  }

  function applyPathCut() {
    if (!cutPlan || cutPlan.issue || boardRef.current.objects !== cuttingPath.objects || boardRef.current.layers !== cuttingPath.layers) return;
    commit(cutPlan.objects);
    const [, after] = cutPlan.endpoints;
    selectAvailable(new Set([after.item]), after.item);
    setPathEdit({ ...after, cut: { endpoints: cutPlan.endpoints, board: boardRef.current,
      source: { item: pathItem.id, point: pathPoint.id } } });
    requestCanvasFocus();
  }

  function startSegmentChange() {
    if (!canChangeSegment) return;
    const fromControl = pathPoint?.anchor && pathSegments.find(({ part, index }) =>
      part === pathPoint.part && index === pathPoint.refs[0][0]);
    setPathEdit({ ...pathEdit, segmentChange: { source: pathItem, objects, layers, choice: fromControl?.id ?? '' } });
    requestSegmentTargetFocus();
  }

  function chooseSegment(key, reveal = false) {
    if (!changingSegment) return;
    setPathEdit({ ...pathEdit, segmentChange: { ...changingSegment, choice: key } });
    const segment = reveal && pathSegments.find(({ id }) => id === key);
    if (segment) {
      const [x, y] = segmentPoint(segment.projected, .5);
      revealBox({ x: x - 16, y: y - 16, width: 32, height: 32 });
    }
  }

  function cancelSegmentChange() {
    setPathEdit({ ...pathEdit, segmentChange: undefined });
    requestSegmentFocus();
  }

  function applySegmentChange() {
    if (!segmentPlan || segmentPlan.issue || boardRef.current.objects !== changingSegment.objects ||
      boardRef.current.layers !== changingSegment.layers) return;
    commit(segmentPlan.objects);
    setPathEdit({ ...pathEdit, segmentChange: undefined, point: segmentPlan.point.id });
    requestCanvasFocus();
  }

  function choosePathCutEnd(index) {
    const end = cutEnds?.[index];
    const item = end && objects.find(({ id }) => id === end.item);
    const point = item && contourPoints(item).find(({ id }) => id === end.point);
    if (!point || !editableIds.has(item.id)) return;
    selectAvailable(new Set([item.id]), item.id);
    setPathEdit({ ...pathEdit, ...end });
    revealPathPoint(item, point);
    requestCanvasFocus();
  }

  function toggleTopic(item) {
    if (!item.folded) { change({ ...item, folded: true }); return; }
    const previous = new Set(visibleObjects.map(({ id }) => id));
    change(unfoldTopic(item));
    const { objects, layers } = boardRef.current;
    const revealed = visibleDiagramObjects(objects, layers).filter((topic) => topic.topic && !previous.has(topic.id));
    if (revealed.length) revealBox(figureBounds(figureScene(revealed, undefined, layers, dimensionScale), 0));
  }

  function saveTopic(label) {
    const { objects } = boardRef.current;
    const { anchor, sibling } = dialog;
    const planned = addMindMapTopic(objects, anchor, label, sibling);
    if (!planned) throw new Error(t('没有足够的画布空间添加主题。可以移动附近的图形或换一个页面。',
      'There is no room for this topic. Move nearby items or use another page.'));
    const { child } = planned;
    commit(planned.objects);
    setSelection(child.id);
    revealBox(child);
    setDialog(null);
    requestCanvasFocus();
  }

  function saveSwimlanes(item) {
    const previous = boardRef.current.objects.find(({ id }) => id === item.id);
    change(item);
    const resized = boardRef.current.objects.find(({ id }) => id === item.id);
    const frame = canvasRef.current?.viewBox.baseVal;
    if (previous && resized && frame && (resized.width > previous.width || resized.height > previous.height) &&
        (resized.x + resized.width > frame.x + frame.width || resized.y + resized.height > frame.y + frame.height)) {
      setView(fitView([resized], boardRef.current.layers));
    }
    setDialog(null);
    if (mobilePane === 'style') setMobilePane(null);
  }

  function chooseLane(key) {
    const { objects } = boardRef.current;
    const [pool, id] = key.split(':').map(Number);
    changeSelection(placeSelectionInLane(objects, selection, key ? { pool, id } : null));
  }
  function add({ item, recognized, original, magnet, gestureTool, scale }) {
    if (inlineText) return;
    const target = requireLayer();
    if (!target) return;
    const { objects, layers } = boardRef.current;
    let retained = objects;
    if (original) original = putOnLayer(original, target.id);
    let originals = original ? [original] : [];
    const now = performance.now();
    const fresh = gestureTool === 'smart' ? { original, now } : null;
    const candidates = recent.current.filter((entry) => now - entry.now < 12_000 &&
      layerOf(entry.original) === target.id && objects.some(({ id }) => id === entry.original.id));
    const previous = candidates.length && now - candidates.at(-1).now < 3600 ? candidates : [];
    let combined = false;
    if (fresh && (item.kind !== 'shape' || recognized === 'curve') && recognized !== 'arrow') {
      for (let count = Math.min(3, previous.length); count > 0; count--) {
        const group = [...previous.slice(-count).map((entry) => entry.original), original];
        const match = recognizeStrokeGroup(group.map(({ points }) => points), scale);
        if (!match) continue;
        retained = removeItems(objects, new Set(group.slice(0, -1).map(({ id }) => id)));
        ({ item, recognized } = materializeRecognition(match, item.id, style, visibleDiagramObjects(retained, layers), magnet));
        originals = group;
        combined = true;
        break;
      }
    }
    if (retained.length >= maxDiagramObjects) {
      setStatus(capacityMessage(retained.length, 1));
      return;
    }
    item = putOnLayer(item, target.id);
    if (item.kind === 'text') {
      setTool('select');
      setInlineText({ item, creating: true });
      return true;
    }
    if (item.shape === 'swimlane') {
      item = makeSwimlanePool({ ...item, label: t('跨职能流程', 'Cross-functional process') },
        [t('泳道 1', 'Lane 1'), t('泳道 2', 'Lane 2')]);
    }
    const updated = attachVisibleEnds(retained, item, magnet, layers);
    commit(refreshSwimlaneMembership([...updated, item], new Set([item.id])));
    if (item.lanePool) { setTool('select'); setSelection(item.id); }
    if (fresh) recent.current = !combined && (!recognized || ['line', 'elbow', 'curve'].includes(recognized)) ? [...previous, fresh].slice(-3) : [];
    if (recognized) {
      setConversion({ id: item.id, originals });
      setStatus(recognized === 'curve' ? t('已识别为曲线', 'Recognized as a curve.') :
        t('已识别为{name}', 'Recognized as {name}', { name: names[recognized].toLowerCase() }));
    } else if (item.kind === 'ink' && gestureTool !== 'pen') {
      setLastInk(item);
    }
    if (item.kind === 'edge' && (item.from.port || item.to.port) && !recognized) {
      setStatus(t('线头已接到图形。', 'Connector attached to a shape.'));
    }
    return true;
  }
  function step(type) {
    if (penActive) {
      setPenDraft((draft) => {
        const { anchors, redo } = draft;
        if (type === 'undo' && anchors.length) return { anchors: anchors.slice(0, -1), redo: [anchors.at(-1), ...redo] };
        if (type === 'redo' && redo.length) return { anchors: [...anchors, redo[0]], redo: redo.slice(1) };
        return draft;
      });
      setStatus('');
      return;
    }
    const edit = nextDrawingEdit(state, type);
    if (edit && readInlineLabelDraft(window, session.id)?.applied) removeInlineLabelDraft(window, session.id);
    if (edit?.group) {
      workspace.stepTogether(type);
      return;
    }
    const next = type === 'undo' ? state.past.at(-1) : state.future[0];
    if (next) {
      const undoneCut = type === 'undo' && pathEdit?.cut?.board === boardRef.current ? pathEdit.cut : null;
      boardRef.current = next;
      if (undoneCut) {
        selectAvailable(new Set([undoneCut.source.item]), undoneCut.source.item);
        setPathEdit(undoneCut.source);
      } else retainSelection(next);
    }
    dispatch({ type });
    recent.current = [];
    setConversion(null);
    setLastInk(null);
    setStatus('');
  }
  function stepFromHistoryToolbar(type, trigger) {
    const remaining = type === 'undo' ? state.past.length : state.future.length;
    const moveFocus = !penActive && remaining === 1 && !nextDrawingEdit(state, type)?.group &&
      trigger.ownerDocument.activeElement === trigger;
    step(type);
    if (moveFocus) requestHistoryFocus();
  }
  function remove() {
    if (!selection.size) return;
    commit(removeItems(objects, selection));
    setSelection(null);
    if (batchSelected) closeArrangePanel();
  }
  function duplicate() {
    if (!selection.size) return;
    const copies = duplicateSelection(objects, selection, 24 / canvasScale(), ({ id }) => editableIds.has(id));
    if (!copies) {
      setStatus(capacityMessage(objects.length));
      return;
    }
    commit([...objects, ...copies]);
    setTool('select');
    setPicked(new Set(copies.map(({ id }) => id)));
    if (batchSelected) closeArrangePanel();
  }
  function selectedBlock() {
    const picked = captureDiagramBlock(objects, selection, ({ id }) => editableIds.has(id));
    if (!picked.length) return null;
    const label = selected?.label || picked.find((item) => item.groupFrame && item.label)?.label;
    const name = previewPrefix(label || '', 80) || t('未命名图块', 'Untitled block');
    return { objects: picked, name, dimensionScale,
      assets: new Map([...referencedAssets(picked)].map((key) => [key, assets.get(key)])) };
  }

  function openBlockTemplate() {
    const block = selectedBlock();
    if (block) setDialog({ type: 'template-block', block });
  }

  function copyBlock(event) {
    if (event && (!event.clipboardData || dialog || window.getSelection()?.toString() ||
        event.target.closest?.('input, textarea, select, [contenteditable=true]'))) return;
    const block = selectedBlock();
    if (!block) return;
    const token = localId();
    if (event) {
      event.clipboardData.setData(drawingClipboardType, token);
      event.preventDefault();
    }
    setDrawingClipboard({ ...block, token });
    setStatus(event ? t('已复制图块。可粘贴一份，或在模板里连续放置。', 'Block copied. Paste one copy or place several from Templates.') :
      t('图块已复制到当前绘图工作台。选择「{paste}」放置。', 'Block copied in this drawing workspace. Choose {paste} to insert it.',
        { paste: pasteBlockLabel }));
  }

  function placeBlock(block, point) {
    const added = populate(block.objects, { attached: block.assets, incomingScale: block.dimensionScale,
      at: point, selectInserted: true });
    if (added) setStatus(t('已放置图块，可撤销。', 'Block placed. Undo removes this copy.'));
    return added;
  }

  function pasteBlock(event) {
    if (!drawingClipboard || dialog || event.target.closest?.('input, textarea, select, [contenteditable=true]') ||
        event.clipboardData?.getData(drawingClipboardType) !== drawingClipboard.token) return;
    event.preventDefault();
    event.stopPropagation();
    insertCopiedBlock();
  }

  function insertCopiedBlock() {
    let point = viewCenter();
    if (selection.size) {
      const source = figureBounds(figureScene(drawingClipboard.objects, undefined, undefined, drawingClipboard.dimensionScale), 0);
      const area = figureBounds(figureScene(objects.filter(({ id }) => selection.has(id)), undefined, layers, dimensionScale), 0);
      const gap = 26 / canvasScale();
      if (area.x + area.width + gap + source.width <= view.x + view.width) {
        point = [area.x + area.width + gap + source.width / 2, area.y + area.height / 2];
      } else if (area.y + area.height + gap + source.height <= view.y + view.height) {
        point = [area.x + area.width / 2, area.y + area.height + gap + source.height / 2];
      } else {
        point = [area.x + area.width / 2 + gap, area.y + area.height / 2 + gap];
      }
    }
    placeBlock(drawingClipboard, point);
  }

  function beginBlockPlacement(block) {
    if (!block.objects.length) return;
    selectTool('select');
    setSelection(null);
    setPlacement(block);
    setDialog(null);
    setMobilePane(null);
    requestCanvasFocus();
  }

  function linkBlocks() {
    const { objects } = boardRef.current;
    const link = connectDiagramBlocks(objects, selection, style);
    const layer = link && requireLayer();
    if (!layer) return;
    commit([...objects, putOnLayer(link, layer.id)]);
    setStatus(t('已连接两块图形。', 'The two blocks are connected.'));
    requestCanvasFocus();
  }

  function closeArrangePanel() {
    if (mobilePane !== 'style' || !arrangeRef.current?.getClientRects().length) return;
    setMobilePane(null);
    requestArrangeFocus();
  }
  function arrangePicked(direction) {
    const arranged = arrangeSelection(objects, selection, direction);
    changeSelection(arranged);
    if (direction === 'auto') setStatus(arranged === objects ? t('保持现有位置。可在排列中指定方向。', 'Positions kept. Choose a direction in Arrange if needed.') :
      t('已对齐所选对象。可用撤销回到原位置。', 'Items aligned. Undo restores their original positions.'));
    closeArrangePanel();
  }
  function changeGrouping(ungroup) {
    if (!ungroup && new Set(objects.filter(({ id }) => selection.has(id)).map(layerOf)).size > 1) {
      setStatus(t('请先把所选对象移到同一图层，再组合。', 'Move the selected items onto one layer to group them.'));
      return;
    }
    const next = ungroup ? ungroupSelection(objects, selection) : groupSelection(objects, selection);
    if (next === objects) return;
    changeSelection(next);
    closeArrangePanel();
  }
  function changeSelection(next) {
    if (next !== objects) commit(next);
  }
  function advanceStyle(key, value) {
    if (selected && key === 'elbow') {
      const next = { ...selected };
      if (value === 'avoid') next.avoidShapes = true;
      else {
        delete next.avoidShapes;
        if (value !== 'waypoints') {
          delete next.waypoints;
          next.elbow = value;
        }
      }
      change(next);
    } else if (selected && key === 'surface') {
      change({ ...selected, ...changeSurface(selected, value, diagramDefaults.fill) });
    } else if (selected) change({ ...selected, [key]: value });
    else setStyle((current) => ({ ...current, [key]: value }));
  }

  function closeFormat() {
    setDialog(null);
    requestFormatFocus();
  }
  function copyFormat(scope) {
    const style = captureDrawingStyle(selected, scope);
    if (!style) return;
    setFormatClipboard({ style, scope });
    setStatus(scope === 'text' ? t('已复制文字样式。', 'Text style copied.') : t('已复制样式。', 'Style copied.'));
  }
  function formatSelection(scope, picked = selection) {
    const board = boardRef.current;
    const expanded = expandGroups(board.objects, picked);
    const allowed = editableDiagramIds(board.objects, board.layers);
    const ids = new Set([...expanded].filter((id) => allowed.has(id)));
    return applyDrawingStyle(board.objects, ids, formatClipboard?.style, scope);
  }
  function applyFormat(scope, picked) {
    const next = formatSelection(scope, picked);
    if (next.changed) {
      commit(next.objects);
      setStatus(t('已应用样式 · {count} 个对象', 'Style applied · {count}', { count: next.changed }));
    } else setStatus(t('所选对象的样式无需更改。', 'The selected items already match or have no compatible styles.'));
  }
  function beginFormatPainting(scope) {
    selectTool('select');
    setMobilePane(null);
    setPaintFormat(scope);
    setDialog(null);
    requestCanvasFocus();
  }
  function finishFormatPainting() {
    setPaintFormat(null);
    setStatus('');
    requestCanvasFocus();
  }

  function restoreInk() {
    commit([...removeItems(objects, new Set([conversion.id])), ...conversion.originals]);
    setSelection(null);
  }

  function convertItem(shape) {
    const { item, guess } = dialog;
    if (item.kind === 'shape') change({ ...item, shape });
    else {
      const bounds = pointBounds(item.points);
      const geometry = shape ? { kind: 'shape', shape, x: bounds.left, y: bounds.top,
        width: bounds.right - bounds.left, height: bounds.bottom - bounds.top } : guess;
      change(materializeRecognition(geometry, item.id, { ...style, color: item.color, weight: item.weight }, visibleObjects, snap ? 18 / canvasScale() : 0).item);
    }
    setDialog(null);
    setTool('select');
    setSelection(item.id);
  }

  function openConvert(item) {
    setDialog({ type: 'convert', item, guess: item.kind === 'ink' ? recognizeStroke(item.points, canvasScale()) : null });
  }

  function viewCenter() {
    return [view.x + view.width / 2, view.y + view.height / 2];
  }

  function placeAtCenter(mode) {
    const center = viewCenter();
    add({ item: boxItem(id, mode === 'text' ? 'text' : 'shape', mode, shapeBoxAt(center, mode), style), magnet: snap ? 18 / canvasScale() : 0 });
  }

  function focusSearch() {
    setMobilePane('library');
    requestSearchFocus();
  }

  useEffect(() => {
    function key(event) {
      if (isCompositionKey(event) || window.document.querySelector('dialog[open]')) return;
      const character = event.key.toLowerCase();
      const command = (event.ctrlKey || event.metaKey) && !event.altKey;
      const editingField = event.target.closest?.('input, textarea, select, [contenteditable=true]');
      if (command && character === 's' && (inlineText || !editingField)) {
        event.preventDefault();
        if (!event.repeat) void saveProject();
        return;
      }
      if (inlineText) return;
      if (command && !event.shiftKey && character === 'f') {
        event.preventDefault();
        workspace.openFind();
        return;
      }
      if (command && character === 'h' && event.shiftKey === isApple()) {
        event.preventDefault();
        workspace.openReplace();
        return;
      }
      if (joiningPath && event.key === 'Escape') {
        event.preventDefault();
        cancelPathJoin();
        return;
      }
      if (cuttingPath && event.key === 'Escape') {
        event.preventDefault();
        cancelPathCut();
        return;
      }
      if (changingSegment && event.key === 'Escape') {
        event.preventDefault();
        cancelSegmentChange();
        return;
      }
      if (editingField) return;
      if (placement && (event.key === 'Escape' || event.key === 'Enter' && event.target === canvasRef.current)) {
        event.preventDefault();
        if (event.key === 'Escape') setPlacement(null);
        else if (!event.repeat) placeBlock(placement, viewCenter());
        return;
      }
      if (event.altKey && !event.shiftKey && !event.getModifierState('AltGraph') && ['KeyC', 'KeyV'].includes(event.code) &&
          event.target.closest?.('.diagram-workspace')) {
        const scope = event.ctrlKey || event.metaKey ? 'text' : 'full';
        const copy = event.code === 'KeyC';
        if (copy ? formatSource && (scope === 'full' || formatSource.text) :
          selection.size && formatClipboard && (scope === 'full' ? formatClipboard.scope === 'full' : formatClipboard.style.text)) {
          event.preventDefault();
          if (!event.repeat) copy ? copyFormat(scope) : applyFormat(scope);
        }
      } else if (command && ['z', 'y'].includes(character)) {
        event.preventDefault();
        step(character === 'y' || event.shiftKey ? 'redo' : 'undo');
      } else if (command && character === 'a' && event.target.closest?.('.diagram-workspace')) {
        event.preventDefault();
        selectTool('select');
        setPicked(availableSelection(board, editableIds));
        canvasRef.current?.focus({ preventScroll: true });
      } else if (command && event.shiftKey && character === 'l' && event.target.closest?.('.diagram-workspace')) {
        event.preventDefault();
        setDialog({ type: 'layers' });
      } else if (command && character === 'd' && selection.size && event.target.closest?.('.diagram-workspace')) {
        event.preventDefault();
        duplicate();
      } else if (command && character === 'g' && batchSelected && event.target.closest?.('.diagram-workspace')) {
        event.preventDefault();
        changeGrouping(event.shiftKey);
      } else if (command && selected && !['ink', 'image'].includes(selected.kind) && ['b', 'i', 'u'].includes(character)) {
        event.preventDefault();
        const key = { b: 'bold', i: 'italic', u: 'underline' }[character];
        advanceStyle(key, !selected[key]);
      } else if (command || event.altKey) return;
      else if (event.code === 'Space' && !event.target.closest?.('button, summary')) {
        event.preventDefault();
        setSpace(true);
      } else if (keys.has(character)) {
        event.preventDefault();
        selectTool(keys.get(character));
        canvasRef.current?.focus({ preventScroll: true });
      } else if (character === 'f') {
        event.preventDefault();
        focusSearch();
      } else if (character === '?') {
        event.preventDefault();
        setDialog({ type: 'shortcuts' });
      } else if (event.key === 'Escape') {
        if (pathRemoval) { keepPathPoint(); return; }
        if (addingPathPoint) {
          setPathEdit({ ...pathEdit, adding: false });
          requestPathAddFocus();
          return;
        }
        if (pathItem) { closePath(); return; }
        if (penActive) { cancelPenPath(); return; }
        if (paintFormat) { finishFormatPainting(); return; }
        cancelPanel();
        setSelection(null);
        setTool('select');
      } else if (penActive && event.key === 'Backspace' && event.target.closest?.('.diagram-workspace')) {
        event.preventDefault();
        step('undo');
      } else if (selection.size && ['Delete', 'Backspace'].includes(event.key) &&
          event.target.closest?.('.diagram-workspace')) {
        event.preventDefault();
        if (!pathItem) remove();
        else if (event.target === canvasRef.current && !event.repeat) removePathPoint();
      } else if (selection.size && ['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown'].includes(event.key) &&
          event.target.closest?.('.diagram-workspace')) {
        if (event.target.closest?.('button')) return;
        const size = event.shiftKey ? 10 : 2;
        const dx = event.key === 'ArrowLeft' ? -size : event.key === 'ArrowRight' ? size : 0;
        const dy = event.key === 'ArrowUp' ? -size : event.key === 'ArrowDown' ? size : 0;
        event.preventDefault();
        if (pathItem && !reviewingPath && event.target === canvasRef.current) {
          const moved = moveContourPoint(pathItem, pathPoint, dx, dy);
          if (moved !== pathItem) {
            change(moved);
            revealPathPoint(moved, pathPoint);
          }
        } else if (pathItem) return;
        else if (selected?.kind === 'edge') change(translateItem(selected, dx, dy, shapeMap(objects),
          selected.dimension?.rays && angularSourceMap(objects)));
        else changeSelection(refreshSwimlaneMembership(translateSelection(objects, selection, dx, dy), selection));
      } else if (event.target === canvasRef.current && !event.altKey && !command && character === 'j' && canJoin && !joiningPath) {
        event.preventDefault();
        if (!event.repeat) startPathJoin();
      } else if (event.target === canvasRef.current && character === 'x' && canCut && !cuttingPath) {
        event.preventDefault();
        if (!event.repeat) startPathCut();
      } else if (event.target === canvasRef.current && character === 'c' && canChangeSegment) {
        event.preventDefault();
        if (!event.repeat) startSegmentChange();
      } else if (event.key === 'Enter' && event.target === canvasRef.current && changingSegment) {
        event.preventDefault();
        if (!event.repeat) applySegmentChange();
      } else if (event.key === 'Enter' && event.target === canvasRef.current && cuttingPath) {
        event.preventDefault();
        if (!event.repeat) applyPathCut();
      } else if (event.key === 'Enter' && event.target === canvasRef.current && joiningPath) {
        event.preventDefault();
        if (!event.repeat) applyPathJoin();
      } else if (event.key === 'Enter' && event.target === canvasRef.current && addingPathPoint) {
        event.preventDefault();
        addPathPoint(adjacentPathSegment, .5, true);
      } else if (event.key === 'Enter' && event.target === canvasRef.current && penActive) {
        event.preventDefault();
        finishPenPath(false);
      } else if (event.key === 'Enter' && event.target === canvasRef.current && pathTargets.length && !pathItem) {
        event.preventDefault();
        openPath(preferredObject.current);
      } else if (event.key === 'Enter' && event.target.matches?.('.diagram-canvas') &&
          !panelDraft && (shapesById.has(tool) || tool === 'text')) {
        event.preventDefault();
        placeAtCenter(tool);
      }
    }
    window.addEventListener('keydown', key);
    return () => window.removeEventListener('keydown', key);
  }, [objects, selected, selection, tool, style, view, snapshot, id, language, state, mobilePane, board, editableIds, visibleObjects, panelDraft, placement, inlineText,
    formatClipboard, paintFormat, pathItem, pathPoint, pathTargets, pathEdit, pathRemoval, removalTarget, addingPathPoint, adjacentPathSegment, penActive, penDraft,
    joiningPath, joinChoices, joinPlan, joinStart, canJoin, cuttingPath, cutPlan, canCut,
    reviewingPath, changingSegment, canChangeSegment, pathSegments, segmentPlan,
    workspace.openFind, workspace.openReplace, workspace.stepTogether]);

  useEffect(() => {
    const release = (event) => { if (event.type === 'blur' || event.code === 'Space') setSpace(false); };
    window.addEventListener('keyup', release);
    window.addEventListener('blur', release);
    return () => { window.removeEventListener('keyup', release); window.removeEventListener('blur', release); };
  }, []);

  function addAssets(attached) {
    if (attached.size) setAssets((current) => new Map([...current, ...attached]));
  }
  function populate(generated, { attached = new Map(), restored, incomingLayers, incomingPanels = emptyFigurePanels, incomingScale,
    keepWorksheetOrigin = false, at, selectInserted = false } = {}) {
    const { objects: existing, layers, panels, dimensionScale } = boardRef.current;
    const empty = !existing.length;
    const scale = empty ? incomingScale ?? dimensionScale : dimensionScale;
    if (!empty && incomingScale && (incomingScale.unit !== scale?.unit || incomingScale.factor !== scale?.factor ||
        incomingScale.precision !== scale?.precision)) generated = fixedDimensionLabels(generated, incomingScale);
    const imported = incomingLayers && mergeDiagramLayers(layers, incomingLayers, empty);
    if (incomingLayers && !imported) {
      report(t('没有足够空间放入模板的图层。', 'This drawing has too many layers for the template.'), true);
      return;
    }
    const layer = imported ? null : requireLayer();
    if (!imported && !layer) return;
    if (generated.length + existing.length > maxDiagramObjects) {
      report(capacityMessage(existing.length, generated.length), true);
      return;
    }
    const visible = visibleDiagramObjects(existing, layers);
    const target = visible.length ? figureBounds(figureScene(visible, undefined, layers, dimensionScale), 0) : null;
    const group = figureBounds(figureScene(generated, undefined, incomingLayers, scale), 0);
    const across = at ? at[0] - group.x - group.width / 2 : 0;
    const down = at ? at[1] - group.y - group.height / 2 : target ? target.y + target.height + 72 - group.y : 0;
    if (group.x + across < -12_000 || group.x + group.width + across > 12_000 ||
        group.y + down < -12_000 || group.y + group.height + down > 12_000) {
      report(t('画布空间不足。请调整布局后再添加。', 'Arrange the current drawing to make room for the new steps.'), true);
      return;
    }
    const shiftedPanels = incomingPanels.map((area) => ({ ...area, x: area.x + across, y: area.y + down }));
    if (panels.length + shiftedPanels.length > maxFigurePanels || !shiftedPanels.every(validPanelBox)) {
      report(t('模板中的分图范围无法放入当前画布。', 'The template panels cannot fit on this canvas.'), true);
      return;
    }
    const nextPanels = panels.slice();
    for (const area of shiftedPanels) nextPanels.push({ ...area, id: nextDiagramId(nextPanels) });
    const { ids: links, copies } = cloneDiagramItems(generated, existing, across, down, undefined, { keepWorksheetOrigin });
    const all = [...existing, ...copies.map((item) => putOnLayer(item, imported ? imported.ids.get(layerOf(item)) : layer.id))];
    const nextLayers = imported?.layers ?? layers;
    addAssets(attached);
    commit(all, nextLayers, nextPanels, scale);
    if (imported) {
      const nextLayer = writableLayer(nextLayers, imported.ids.get(restored?.activeLayerId));
      if (nextLayer) selectLayer(nextLayer.id);
    }
    if (!selectInserted) setView(empty && restored?.view ? restored.view : fitView(all, nextLayers, background, scale));
    setDialog(null);
    setTool(empty && restored?.tool ? restored.tool : 'select');
    if (selectInserted) selectAvailable(new Set(copies.map(({ id }) => id)));
    else setSelection(empty && restored?.selection ? links.get(restored.selection) ?? null : null);
    if (empty && restored) {
      if (restored.style) setStyle(restored.style);
      if (restored.snap !== undefined) setSnap(restored.snap);
      if (restored.align !== undefined) setAlign(restored.align);
      if (restored.gridOn !== undefined) setGridOn(restored.gridOn);
      if (restored.mobilePane) setMobilePane(restored.mobilePane);
      if (restored.libraryGroup) setLibraryGroup(restored.libraryGroup);
      if (restored.panelGuides !== undefined) setPanelGuides(restored.panelGuides);
    }
    return true;
  }
  function organize(axis) {
    const candidates = objects.filter((item) => editableIds.has(item.id) && (item.kind !== 'edge' ||
      [item.from, item.to].every((end) => !end.port || editableIds.has(end.port.id))));
    const result = arrangeFlow(candidates, axis);
    if (!result) {
      setStatus(t('图中有回环或布局过长，请拖动图形手动整理。', 'A loop or the size of the diagram needs manual arrangement.'));
      return;
    }
    const arranged = new Map(result.map((item) => [item.id, item]));
    const next = result === candidates ? objects : objects.map((item) => arranged.get(item.id) ?? item);
    if (next !== objects) commit(next);
    setTool('select');
    setView(fitView(next, layers, background, dimensionScale));
  }
  function zoom(factor) {
    setView((current) => {
      if (current.width * factor < 145 || current.width * factor > 25_000) return current;
      return { x: current.x + current.width * (1 - factor) / 2, y: current.y + current.height * (1 - factor) / 2,
        width: current.width * factor, height: current.height * factor };
    });
  }
  async function saveProject() {
    if (!prepareInlineLabel(inlineInput.current === document.activeElement)) return;
    try {
      const project = workspace.project(latestSnapshot.current);
      const { filename, delivery } = await workspace.download('project', [project], project.assets, project.name);
      if (!session.signal.aborted) report(<DownloadCopyNotice name={filename} written={delivery === 'written'} />);
    } catch (failure) { if (!session.signal.aborted) report(<FailureMessage failure={failure} />, true); }
  }
  function openExport(scope) {
    if (!prepareInlineLabel()) return;
    if (scope === undefined && !latestSnapshot.current.objects.length && !background.length && pages.length < 2) {
      report(t('添加绘图内容后即可导出。', 'Add drawing content before exporting.'), true);
      return;
    }
    setError('');
    setDialog({ type: 'export', scope });
  }
  function closeExport() {
    exporting.current?.abort();
    exporting.current = null;
    setBusy(false);
    setExportProgress(null);
    setDialog(null);
  }
  async function saveFigure(options, copy = false) {
    if (exporting.current) return;
    const controller = new AbortController();
    exporting.current = controller;
    const signal = AbortSignal.any([controller.signal, session.signal]);
    const extension = options.archivePages ? '.zip' : '.' + options.format;
    const stem = exportName(options.title);
    let name = fitSuggestedFilename(stem, extension);
    if (name !== stem + extension && options.automaticFilenameSuffix) {
      const suffix = ' - ' + exportName(options.automaticFilenameSuffix) + extension;
      const withSuffix = fitSuggestedFilename(exportName(title), suffix);
      if (withSuffix !== suffix) name = withSuffix;
    }
    setBusy(true);
    setExportProgress(null);
    setError('');
    const onProgress = (progress) => {
      if (!signal.aborted && exporting.current === controller) setExportProgress(progress);
    };
    try {
      let delivery;
      if (options.format === 'strata-diagram') {
        const project = workspace.project({ ...snapshot, name: options.title });
        const bytes = [...documentAssets(project)].reduce((sum, id) => sum + (project.assets.get(id)?.blob.size ?? 0), 0);
        delivery = await saveCopy(name, bytes, () => packDrawingFile('project', [project], project.assets, null, signal, onProgress), signal);
      } else {
        const render = async () => {
          const { exportDrawingPages, exportFigure } = await import('./export.js');
          signal.throwIfAborted();
          const project = options.allPages || backgrounds.length ? workspace.project(snapshot) : null;
          if (options.allPages) return exportDrawingPages(project.pages, { ...options, onProgress }, signal, project.assets);
          return exportFigure(objects, { ...options, backgrounds, dimensionScale, onProgress }, signal, project?.assets ?? assets);
        };
        if (copy) await copyPng(render);
        else delivery = await saveCopy(name, 0, render, signal);
      }
      if (signal.aborted) return;
      setDialog(null);
      report(copy ? t('图片已复制，可以粘贴到幻灯片。', 'Image copied. You can paste it into a slide.') :
        <DownloadCopyNotice name={name} written={delivery === 'written'} />);
    } catch (failure) {
      if (signal.aborted) return;
      if (copy && failure instanceof DOMException) {
        setError(t('无法访问剪贴板，可以下载 PNG 后插入。', 'Clipboard access is unavailable. Download and insert the PNG.'));
        return failure.name === 'NotAllowedError' ? 'download-fallback' : undefined;
      }
      setError(failure.message);
      if (!copy && failure.name !== 'AbortError') return 'download-failed';
    } finally {
      if (exporting.current === controller) {
        exporting.current = null;
        setBusy(false);
        setExportProgress(null);
      }
    }
  }

  function addMedia(entries, attached, fit = false) {
    if (!entries.length) return true;
    const target = requireLayer();
    if (!target) return false;
    let { objects: next, layers } = boardRef.current;
    if (next.length + entries.length > maxDiagramObjects) {
      report(capacityMessage(next.length, entries.length), true);
      return false;
    }
    let recent;
    const added = new Set();
    for (const make of entries) {
      recent = putOnLayer(make(nextDiagramId(next)), target.id);
      added.add(recent.id);
      next = [...attachVisibleEnds(next, recent, snap ? 18 / canvasScale() : 0, layers), recent];
    }
    addAssets(attached);
    commit(refreshSwimlaneMembership(next, added));
    setTool('select');
    setSelection(recent.id);
    if (fit || entries.length > 1) setView(fitView(next, layers, background, dimensionScale));
    return true;
  }

  async function importItems(files, position, preparedImage) {
    if (importingRef.current) return;
    const diagrams = files.filter(({ name }) => mermaidFile(name) || graphmlFile(name) || markdownOutlineFile(name));
    if (diagrams.length) {
      const [file] = diagrams;
      if (files.length !== 1) {
        report(t('每次请选择一个 Markdown、Mermaid 或 GraphML 文件。', 'Choose one Markdown, Mermaid or GraphML file at a time.'), true);
        return;
      }
      if (!requireLayer()) return;
      if (graphmlFile(file.name)) { setDialog({ type: 'graphml', file }); return; }
      if (file.size > maxMermaidText * 4) {
        report(t('源文件过大。请拆分后再导入。', 'This source file is too large. Split it before importing.'), true);
        return;
      }
      importingRef.current = true;
      setImporting(true);
      try {
        const initial = await file.text();
        if (!session.signal.aborted) setDialog({ type: 'flow', fileName: file.name, initial });
      } catch {
        if (!session.signal.aborted) report(t('无法读取源文件。', 'Could not read the source file.'), true);
      } finally { importingRef.current = false; if (!session.signal.aborted) setImporting(false); }
      return;
    }
    const sheets = files.filter(({ name }) => bookFormat(name));
    const images = files.filter(imageFile);
    if (sheets.length > 1 || sheets.length + images.length !== files.length) {
      report(t('支持图片和 Excel、CSV、TSV。一次选择一个工作簿。', 'Choose images or one Excel, CSV or TSV workbook.'), true);
      return;
    }
    if (!requireLayer()) return;
    if (images.length + boardRef.current.objects.length > maxDiagramObjects) {
      report(capacityMessage(boardRef.current.objects.length, images.length), true);
      return;
    }
    importingRef.current = true;
    setImporting(true);
    const { objects, layers } = boardRef.current;
    const visible = visibleDiagramObjects(objects, layers);
    const existing = visible.length && images.length && !position ? figureBounds(figureScene(visible, undefined, layers, dimensionScale), 0) : null;
    const center = position ?? (existing ? [existing.x + Math.min(existing.width / 2, 210), existing.y + existing.height + 204] :
      [view.x + view.width / 2, view.y + view.height / 2]);
    const attached = new Map();
    const entries = [];
    const imageErrors = [];
    const resizedImages = [];
    try {
      for (const [index, file] of images.entries()) {
        try {
          const asset = preparedImage ?? await prepareImage(file, session.signal);
          attached.set(asset.id, asset);
          entries.push((id) => imageItem(id, asset, [center[0] + 34 * index, center[1] + 30 * index], style));
          if (asset.sourceSize) resizedImages.push(imageResizeMessage(asset, t, formatNumber));
        } catch (failure) {
          if (session.signal.aborted) return;
          imageErrors.push(`${file.name} · ${drawingImageError(failure, t)}`);
        }
      }
      if (!session.signal.aborted) {
        if (!addMedia(entries, attached, Boolean(existing))) return;
        if (imageErrors.length || resizedImages.length) report([...imageErrors, ...resizedImages].join(' · '), Boolean(imageErrors.length));
        if (sheets.length) setDialog({ type: 'worksheet', asset: newWorkbookAsset(sheets[0]), origin: position });
        return Boolean(entries.length || sheets.length);
      }
    } finally { importingRef.current = false; if (!session.signal.aborted) setImporting(false); }
  }

  useEffect(() => {
    const routes = { files: importItems, drawing(project, at) {
      const page = project.pages.find(({ id }) => id === project.activePageId);
      const inserted = populate(page.objects, { attached: project.assets, incomingLayers: page.layers, at });
      if (inserted) requestCanvasFocus();
      return inserted;
    } };
    chooserRef.current = routes;
    if (initialTemplate.current) {
      const { template, entry, repeat } = initialTemplate.current;
      initialTemplate.current = null;
      if (template) insertBuiltInTemplate(template, repeat);
      else insertTemplate(entry, repeat);
    }
    if (initialIntake.current) {
      const { files, point, preparedImage } = initialIntake.current;
      initialIntake.current = null;
      void importItems(files, point, preparedImage);
    }
    return () => { if (chooserRef.current === routes) chooserRef.current = null; };
  });

  function chooseWorksheetFile() {
    pendingWorksheet.current = selectedWorksheet;
    worksheetInput.current?.click();
  }

  function openWorksheetRevision(event) {
    const [file] = event.currentTarget.files;
    event.currentTarget.value = '';
    const id = pendingWorksheet.current;
    pendingWorksheet.current = null;
    if (!file || !id) return;
    if (!bookFormat(file.name)) {
      report(t('请选择 Excel、CSV 或 TSV 文件。', 'Choose an Excel, CSV or TSV file.'), true);
      return;
    }
    const { objects, layers } = boardRef.current;
    const { items, source } = worksheetScope(objects, id);
    if (items.length) setDialog({ type: 'worksheet', asset: newWorkbookAsset(file), refresh: { id, objects, layers, count: items.length, source } });
  }

  function closeWorksheet() {
    setDialog(null);
    if (dialog?.refresh) focusWorksheetAction();
    if (dialog?.source) focusPlotAction();
  }

  function acceptWorksheetResult(result) {
    if (!dialog.refresh) { populate(result, { keepWorksheetOrigin: true }); return; }
    if (boardRef.current.objects !== dialog.refresh.objects || boardRef.current.layers !== dialog.refresh.layers) {
      closeWorksheet();
      report(t('画布内容已变动，请重新预览更新。', 'This drawing changed. Preview the worksheet update again.'), true);
      return;
    }
    commit(result.objects);
    if (!result.objects.some(({ id }) => selection.has(id))) {
      const { items } = worksheetScope(result.objects, result.scope);
      setSelection(items.find((item) => item.lanePool)?.id ?? items[0]?.id);
    }
    closeWorksheet();
    report(t('流程图已更新，可撤销这次修改。', 'Flowchart updated. You can undo this change.'));
  }

  function browseTable(item) { setDialog({ type: 'worksheet', asset: assets.get(item.asset), item }); }

  function plotWorksheet(result, source) {
    const { asset, origin } = dialog;
    const items = result.items.map((item) => item.id === result.anchor ? { ...item, asset: asset.id, plot: source } : item);
    if (populate(items, { attached: new Map([[asset.id, asset]]), at: origin })) {
      report(t('图表已放入画布，原工作簿已保存在图中。', 'Chart inserted with its original workbook.'));
      requestCanvasFocus();
    }
  }

  function applyWorksheet(entries) {
    const { asset, item, origin } = dialog;
    if (item) {
      change({ ...item, preview: entries[0].preview });
    } else {
      const { objects, layers } = boardRef.current;
      const current = visibleDiagramObjects(objects, layers);
      const occupied = current.length && !origin ? figureBounds(figureScene(current, undefined, layers, dimensionScale), 0) : null;
      const at = origin ?? (occupied ? [occupied.x, occupied.y + occupied.height + 49] : [view.x + view.width * .15, view.y + view.height * .15]);
      let x = at[0];
      let y = at[1];
      let band = 0;
      const placed = entries.map(({ sheet, preview }) => {
        const table = worksheetItem(0, asset, sheet, preview, [x, y], style);
        if (x > at[0] && x + table.width > at[0] + 1160) {
          x = at[0]; y += band + 40; band = 0;
        }
        const position = [x, y];
        band = Math.max(band, table.height);
        x += table.width + 38;
        return { table, position };
      });
      if (placed.some(({ position }) => position.some((value) => Math.abs(value) > 12_000))) {
        report(t('这些工作表在同一画布上排不下。请分批放入不同项目。', 'These tables would exceed the canvas. Insert them into separate drawings in groups.'), true);
        return;
      }
      if (!addMedia(placed.map(({ table, position }) => (id) => ({ ...table, id, x: position[0], y: position[1] })), new Map([[asset.id, asset]]), true)) return;
    }
    setDialog(null);
  }

  function closeImageCrop() {
    setDialog(null);
    requestCropFocus();
  }

  function applyImageCrop(crop) {
    const { item } = dialog;
    const current = boardRef.current.objects.find(({ id }) => id === item.id);
    if (current === item) change(changeImageCrop(item, crop));
    closeImageCrop();
  }

  function closeImageOrientation() {
    setDialog(null);
    requestOrientationFocus();
  }

  function reviewImageOrientation(rotation, flip) {
    const { objects, layers } = boardRef.current;
    return imageOrientationPlan(objects, dialog.item, rotation, flip, editableDiagramIds(objects, layers));
  }

  function applyImageOrientation(rotation, flip) {
    const plan = reviewImageOrientation(rotation, flip);
    if (plan.issue) return;
    commit(plan.objects);
    closeImageOrientation();
  }

  function closeImageReplacement() {
    setDialog(null);
    requestReplaceImageFocus();
  }

  function applyImageReplacement(asset, crop) {
    const { item } = dialog;
    if (boardRef.current.objects.includes(item) && change(replaceImageAsset(item, asset.id, crop))) {
      addAssets(new Map([[asset.id, asset]]));
      report(t('图片已替换。', 'Image replaced.'));
    }
    closeImageReplacement();
  }

  function downloadAsset(id) {
    const asset = assets.get(id);
    if (!asset) return;
    const name = asset.kind === 'image' ? `${exportName(asset.name.replace(/\.[^.]+$/, ''))}.${asset.blob.type === 'image/jpeg' ? 'jpg' : 'png'}` : asset.name;
    saveCopy(name, asset.blob.size, () => asset.blob, session.signal).catch((failure) => {
      if (failure.name !== 'AbortError') report(<FailureMessage failure={failure} />, true);
    });
  }

  function placeTemplate(name, templateObjects, attached = new Map(), templateLayers, templateScale) {
    const visible = new Set(visibleDiagramObjects(templateObjects, templateLayers).map(({ id }) => id));
    const block = captureDiagramBlock(templateObjects, visible, ({ id }) => visible.has(id));
    beginBlockPlacement({ name, objects: block, assets: attached, dimensionScale: templateScale });
  }

  function insertTemplate(entry, repeat) {
    if (repeat) placeTemplate(entry.name, entry.objects, entry.assets, entry.layers, entry.dimensionScale);
    else populate(entry.objects, { attached: entry.assets, restored: entry.settings, incomingLayers: entry.layers,
      incomingPanels: entry.panels, incomingScale: entry.dimensionScale });
  }

  function insertBuiltInTemplate(template, repeat) {
    insertTemplate({ name: t(...template.name), objects: buildTemplate(template, language) }, repeat);
  }

  async function insertSaved(id, repeat) {
    try {
      const entry = await workspace.load(id);
      session.signal.throwIfAborted();
      insertTemplate(entry, repeat);
    } catch (failure) { if (!session.signal.aborted) report(<FailureMessage failure={failure} />, true); }
  }

  async function insertSymbol(id, position) {
    try {
      const record = await workspace.load(id);
      session.signal.throwIfAborted();
      const item = record.objects[0];
      const bounds = figureBounds(figureScene([item]), 0);
      const at = position ?? [view.x + view.width / 2, view.y + view.height / 2];
      const shifted = translateItem(item, at[0] - (bounds.x + bounds.width / 2), at[1] - (bounds.y + bounds.height / 2));
      if (addMedia([(id) => ({ ...shifted, id })], record.assets)) setMobilePane(null);
    } catch (failure) { if (!session.signal.aborted) report(<FailureMessage failure={failure} />, true); }
  }

  const pageIndex = pages.findIndex(({ id }) => id === activePage);
  const pagesById = new Map(pages.map((page) => [page.id, page]));
  const destination = drawingPageDestination(selected, activePage, pagesById);
  const returnPage = pagesById.get(previousLinkPage);
  const editPageLink = canLinkToDrawingPage(selected) && (pages.length > 1 || selected.targetPageId) ?
    () => setDialog({ type: 'page-link', item: selected }) : null;
  const apple = isApple();
  const modifier = apple ? '⌘' : 'Ctrl';
  const recognizedItem = conversion && objects.find(({ id }) => id === conversion.id);
  const recognizedBend = recognizedItem && editableIds.has(recognizedItem.id) ? contourBendPoint(recognizedItem) : null;
  const currentShape = shapesById.get(tool);
  const descriptions = {
    smart: t('画方框、圆、线段、弧线或箭头，松手自动整理。', 'Sketch a box, ellipse, line, arc or arrow to tidy it.'),
    pen: t('原样保留笔迹。', 'Keep the original stroke.'),
    polish: t('平滑抖动，保留手写走势与笔锋。', 'Smooth tremor and give handwriting tapered ends.'),
    [pathPenTool]: t('点按放锚点，拖动拉出曲线。点起点闭合。', 'Tap to place a point or drag to curve it. Tap the start to close.'),
    select: t('在空白处拖动可框选。按住 Shift 可逐个加选。', 'Drag from blank space to box-select. Hold Shift to add items.'),
    line: t('按住并拖动，靠近图形时自动吸附。', 'Drag to connect. Ends snap near shapes.'),
    arrow: t('按住并拖动。可在样式中更换箭头。', 'Drag an arrow. Choose its markers in Style.'),
    text: t('点击画布放置文字。', 'Click the canvas to add text.'),
    ellipse: t('点按放置圆形，拖动放置椭圆。按住 Shift 可画圆。', 'Tap to place a circle. Drag for an ellipse or hold Shift for a circle.'),
    pan: t('拖动画布；可用加减按钮缩放。', 'Drag to pan. Use the zoom buttons to resize the view.'),
  };
  const canLinkBlocks = !placement && !pathItem && !penActive && !paintFormat && !panelDraft && selection.size >= 2 &&
    Boolean(connectDiagramBlocks(objects, selection, style));
  const placementHint = t('点画布放一份，继续点可放更多。按回车在中央放置，按 Esc 结束。',
    'Tap the canvas to place a copy and tap again for more. Enter places at the center. Esc finishes.');
  const paintHint = paintFormat && t('点按对象刷格式，按 Esc 或点「完成」退出。', 'Tap items to apply the style. Press Esc or choose Done to finish.');
  const description = penActive && penPan ? descriptions.pan :
    addingPathPoint ? t('点按线段或曲线加点。也可按回车在相邻段的中点添加。', 'Tap a segment to add a point, or press Enter to add at the adjacent midpoint.') :
    pathBend ? t('拖动两端调整位置，拖动中间的菱形调整弯曲程度。', 'Drag either endpoint to move it, or drag the diamond to change the bend.') :
    pathItem ? t('拖动方形锚点或圆形控制点。方向键微调，按 Esc 退出。', 'Drag a square anchor or round control. Arrow keys nudge. Esc exits.') :
    paintHint || (panelDraft ? t('拖动框出要导出的区域。', 'Drag to mark the export area.') :
    selected?.dimension?.kind === arcLengthKind ? t('拖动标注可调整弧线间距。', 'Drag the dimension to adjust its offset.') :
    selected?.dimension?.mode === radialMode ? t('拖动标注可调整引线。', 'Drag the dimension to position its line.') :
    radialOption ? t('拖动右下角等比缩放。按住 Alt 可自由缩放。', 'Drag the corner to resize proportionally. Hold Alt to stretch.') :
    descriptions[tool] ?? (currentShape && t('{name} · 点击或拖动放置', '{name} · Click or drag to place', { name: names[tool] })));

  function choose(next) {
    selectTool('select');
    setSelection(next);
  }
  function showLibraryShape(shape) {
    selectTool(shape);
    setMobilePane(null);
    canvasRef.current?.focus({ preventScroll: true });
  }
  function dismissHint() {
    gestureHintDismissed = true;
    setShowHint(false);
  }
  function showShortcuts() {
    setDialog({ type: 'shortcuts' });
  }
  const saveSymbol = selected && ['shape', 'image', 'ink'].includes(selected.kind) ? () => setDialog({ type: 'symbol', item: selected }) : null;
  const selectionStatus = batchSelected ? (hasGroup && pickedUnits.length === 1 ?
    t('已选 1 个组合 · {count} 项', '1 group selected · {count} items', { count: formatNumber(selection.size) }) :
    t('已选 {count} 项', '{count} items selected', { count: formatNumber(selection.size) })) : '';
  const layerStatus = storedLayers && (currentLayer ?
    t('当前图层 · ', 'Drawing on ') + (currentLayer.name ?? t('绘图', 'Drawing')) :
    t('显示并解锁图层即可编辑。', 'Show and unlock a layer to edit it.'));
  const queued = storageState === 'saved' && previousSnapshot.current && previousSnapshot.current !== snapshot;
  const savedText = queued || storageState === 'saving' ? t('正在保存到本机…', 'Saving on this device…') : storageState === 'saved' ?
    t('已保存到本机', 'Saved on this device') : storageState ? t('等待本地保存', 'Local save pending') : '';

  const outlinedSelection = selected && ['shape', 'edge', 'ink'].includes(selected.kind) && !selected.lanePool;
  const strokePattern = (outlinedSelection ? selected : style).strokeStyle ?? 'solid';
  function chooseStroke(next) {
    if (outlinedSelection) {
      if (next !== strokePattern) advanceStyle('strokeStyle', next);
      return;
    }
    setStyle((current) => ({ ...current, strokeStyle: next }));
    if (['select', 'pan', 'text'].includes(tool)) selectTool('line');
  }

  function chooseLibraryGroup(group) {
    setLibraryGroup(group);
    setLibraryQuery('');
  }

  function showShapeGroup(group, trigger) {
    libraryTrigger.current = trigger;
    chooseLibraryGroup(group);
    setMobilePane('library');
    requestLibraryFocus();
  }

  function closeShapeLibrary() {
    setMobilePane(null);
    libraryTrigger.current?.focus({ preventScroll: true });
  }

  const closeLabel = t('关闭绘图', 'Close diagram');
  const saveLabel = t('保存可编辑文件', 'Save editable file');

  function drawingTool([mode, icon, zh, en, key, shortZh = zh, shortEn = en]) {
    const name = t(zh, en);
    return <Button key={mode} icon={icon} className={tool === mode ? 'active-tool' : ''}
      title={descriptions[mode] + ' (' + key + ')'} aria-label={name} aria-keyshortcuts={key}
      aria-pressed={tool === mode} onClick={() => {
        selectTool(mode);
        if (mode === pathPenTool) requestCanvasFocus();
      }}>{compactCaption(name, t(shortZh, shortEn))}</Button>;
  }

  function openPictures(event) {
    const files = Array.from(event.currentTarget.files);
    event.currentTarget.value = '';
    if (!files.length) return;
    if (files.every(imageFile)) {
      void importItems(files, viewCenter());
    } else report(t('请选择图片文件。', 'Choose image files.'), true);
  }

  return <section className="diagram-workspace" data-inline-text={inlineText ? '' : undefined}
    data-focus-canvas={focusCanvas ? '' : undefined} aria-label={t('绘图工作台', 'Diagram Studio workspace')}
    onCopy={copyBlock} onPaste={pasteBlock}>
    <div className="diagram-titlebar">
      <div className="diagram-title"><span className="diagram-title-icon"><Workflow size={24} aria-hidden="true" /></span>
        <div><div className="diagram-title-name"><h1 title={title}>{title}</h1>
          <IconButton icon={Pencil} className="ghost" label={t('重命名绘图', 'Rename drawing')} onClick={() => setDialog({ type: 'rename' })} /></div>
          {savedText && <span className={'diagram-save-status ' + (storageState === 'saved' ? 'saved' : '')} role="status">{savedText}</span>}</div>
      </div>
      <div className="diagram-main-actions">
        <Button icon={FolderOpen} aria-label={closeLabel} title={t('返回本地项目', 'Back to local projects')}
          onClick={onClose}>{compactCaption(closeLabel, t('关闭', 'Close'))}</Button>
        <Button icon={Import} onClick={() => fileInput.current?.click()} disabled={importing || intakeBusy}>{importing || intakeBusy ? t('正在导入…', 'Importing…') : t('导入', 'Import')}</Button>
        <Button icon={LayoutTemplate} className="diagram-template-button" onClick={() => setDialog({ type: 'templates' })}>{t('模板', 'Templates')}</Button>
        <Button icon={Save} className="diagram-save-button" onClick={saveProject} aria-label={saveLabel}
          title={saveLabel + ' · ' + modifier + '+S'}>
          <span className="diagram-save-label">{saveLabel}</span>
          <span className="diagram-save-compact">{compactCaption(saveLabel, t('保存', 'Save'))}</span></Button>
        <Button icon={ArrowDownToLine} variant="primary" onClick={() => openExport()}
          disabled={!hasArtwork && pages.length < 2 && !inlineText?.creating}>
          {t('导出', 'Export')}</Button>
      </div>
    </div>
    <div className="diagram-toolbars">
      <div className="diagram-tool-group" role="group" aria-label={t('绘制', 'Draw')}>
        <span className="diagram-tool-heading" aria-hidden="true">{t('绘制', 'Draw')}</span>
        <div className="diagram-tool-items diagram-tool-grid">{brushes.map(drawingTool)}</div>
      </div>
      <div className="diagram-tool-group diagram-insert-group" role="group" aria-label={t('插入', 'Insert')}>
        <span className="diagram-tool-heading" aria-hidden="true">{t('插入', 'Insert')}</span>
        <div className="diagram-tool-items diagram-tool-grid">
          <Button icon={Shapes} aria-label={t('图形库', 'Shapes')} aria-controls={libraryId}
            onClick={(event) => showShapeGroup('common', event.currentTarget)}>{t('图形', 'Shapes')}</Button>
          <Button icon={Frame} aria-label={t('边框图形', 'Frame shapes')} aria-controls={libraryId}
            onClick={(event) => showShapeGroup('frames', event.currentTarget)}>{t('边框图形', 'Frame shapes')}</Button>
          <Button icon={ImagePlus} aria-label={t('插入图片', 'Insert image')} disabled={importing || intakeBusy}
            onClick={() => pictureInput.current?.click()}>{t('图片', 'Image')}</Button>
          {drawingTool(textTool)}
          <Button icon={Workflow} aria-label={t('从文字生成', 'Build from text')} aria-haspopup="dialog"
            onClick={() => setDialog({ type: 'flow' })}>{t('文字转图', 'From text')}</Button>
        </div>
      </div>
      <div className="diagram-tool-group diagram-line-group" role="group" aria-label={t('线条与样式', 'Lines and style')}>
        <span className="diagram-tool-heading" aria-hidden="true">{t('线条与样式', 'Lines and style')}</span>
        <div className="diagram-tool-items">
          {lineTools.map(drawingTool)}
          <StrokePicker value={strokePattern} select={chooseStroke} selection={outlinedSelection} />
          <Button className="diagram-style-button" ref={arrangeRef} icon={SlidersHorizontal} aria-expanded={mobilePane === 'style'}
            onClick={() => setMobilePane(mobilePane === 'style' ? null : 'style')}>
            {batchSelected ? t('排列', 'Arrange') : t('样式', 'Style')}</Button>
        </div>
      </div>
      <div ref={historyTools} tabIndex={-1} className="diagram-tool-group diagram-history" role="group" aria-label={t('编辑与帮助', 'Edit and help')}>
        <span className="diagram-tool-heading" aria-hidden="true">{t('编辑与帮助', 'Edit and help')}</span>
        <div className="diagram-tool-items">
          <Button icon={Undo2} className="diagram-history-button" aria-label={penActive ? t('撤销锚点', 'Undo anchor') : t('撤销绘图', 'Undo drawing')} aria-keyshortcuts={apple ? 'Meta+Z' : 'Control+Z'}
            title={t('撤销', 'Undo') + ' · ' + modifier + '+Z'} disabled={!(penActive ? penDraft.anchors.length : state.past.length)}
            onClick={(event) => stepFromHistoryToolbar('undo', event.currentTarget)}><kbd aria-hidden="true">{modifier}+Z</kbd></Button>
          <Button icon={Redo2} className="diagram-history-button" aria-label={penActive ? t('恢复锚点', 'Redo anchor') : t('重做绘图', 'Redo drawing')} aria-keyshortcuts={apple ? 'Meta+Shift+Z' : 'Control+Shift+Z Control+Y'}
            title={t('重做', 'Redo') + ' · ' + modifier + '+Shift+Z'} disabled={!(penActive ? penDraft.redo.length : state.future.length)}
            onClick={(event) => stepFromHistoryToolbar('redo', event.currentTarget)}><kbd aria-hidden="true">{modifier}+⇧Z</kbd></Button>
          <IconButton icon={Search} ref={workspace.findButton} label={t('在绘图中查找', 'Find in drawing')}
            aria-expanded={workspace.findOpen} aria-keyshortcuts={apple ? 'Meta+F' : 'Control+F'} onClick={workspace.openFind} />
          <IconButton icon={CircleHelp} label={t('绘图快捷键', 'Drawing shortcuts')} onClick={showShortcuts} />
          <IconButton icon={Maximize2} className="diagram-focus-canvas" label={t('专注画布', 'Focus canvas')} aria-pressed={focusCanvas}
            onClick={() => { setFocusCanvas(!focusCanvas); setMobilePane(null); }} />
        </div>
      </div>
    </div>
    <div className="diagram-body">
      <ShapeLibrary id={libraryId} active={tool} select={showLibraryShape} insert={(shape) => { placeAtCenter(shape); setMobilePane(null); }}
        mobileOpen={mobilePane === 'library'} close={closeShapeLibrary} searchRef={searchRef}
        listRef={libraryList} query={libraryQuery} setQuery={setLibraryQuery} group={libraryGroup} setGroup={chooseLibraryGroup}
        workspace={workspace} insertSymbol={insertSymbol} saveSymbol={saveSymbol} />
      <div className="diagram-paper">
        {penActive && <PathPenTools canFinish={penDraft.anchors.length >= 2} canClose={canClosePenPath(penDraft.anchors)}
          finish={finishPenPath} cancel={cancelPenPath} />}
        {pathItem && <PathEditTools targets={pathTargets} item={pathItem} points={pathPoints} active={pathPoint}
          chooseItem={openPath} choosePoint={(id) => choosePathPoint(id, true)} close={closePath}
          handleMode={pathJoin?.mode} chooseHandleMode={chooseHandleMode}
          removeRef={pathRemoveAction} canRemove={Boolean(removalTarget)} removePoint={removePathPoint}
          removal={pathRemoval} reviewInstructions={instructions} keepRef={pathKeepAction}
          keepPoint={keepPathPoint} applyRemoval={() => applyPathRemoval(pathRemoval)}
          join={{ active: joiningPath, canStart: canJoin, actionRef: pathJoinAction, start: startPathJoin,
            targetRef: pathJoinTarget, choices: joinChoices, target: joinTarget, plan: joinPlan,
            chooseTarget: (key) => selectPathJoinEnd(key, true), cancel: cancelPathJoin, apply: applyPathJoin }}
          cut={{ active: cuttingPath, canStart: canCut, actionRef: pathCutAction, targetRef: pathCutTarget,
            start: startPathCut, anchors: cutAnchors, segments: canAddPathPoint ? pathSegments : [], choice: cuttingPath?.choice ?? '',
            choose: choosePathCut, cancel: cancelPathCut, plan: cutPlan, apply: applyPathCut }}
          segment={{ active: changingSegment, canStart: canChangeSegment, actionRef: segmentAction, targetRef: segmentTarget,
            start: startSegmentChange, segments: pathSegments, choice: changingSegment?.choice ?? '',
            choose: (key) => chooseSegment(key, true), cancel: cancelSegmentChange, plan: segmentPlan, apply: applySegmentChange }}
          cutEnds={cutEnds} chooseCutEnd={choosePathCutEnd}
          addRef={pathAddAction} canAdd={canAddPathPoint} atLimit={pathPointLimit} adding={addingPathPoint}
          toggleAdd={() => setPathEdit({ ...pathEdit, adding: !addingPathPoint })}
          canAddMidpoint={Boolean(adjacentPathSegment)} addMidpoint={() => addPathPoint(adjacentPathSegment, .5, true)} />}
        {placement && <div className="diagram-placement-bar">
          <LayoutTemplate size={17} aria-hidden="true" />
          <strong dir="auto">{placement.name}</strong>
          <span id={instructions} role="status">{placementHint}</span>
          <Button onClick={() => { setPlacement(null); requestCanvasFocus(); }}>{t('完成放置', 'Finish placing')}</Button>
        </div>}
        <div className="diagram-canvas-stage">
          <DiagramCanvas objects={objects} layers={layers} dimensionScale={dimensionScale} visibleObjects={visibleObjects} editableIds={editableIds} assets={assets} selection={selection} select={selectAvailable} selectMode={() => selectTool('select')}
            tool={pathItem ? 'path' : paintFormat ? 'format' : panelDraft ? 'panel' : tool} paintStyle={(id) => applyFormat(paintFormat, new Set([id]))}
            placement={placement} placeTemplate={(point) => placeBlock(placement, point)}
            pathItem={pathItem} pathPoints={pathPoints} pathPoint={pathPoint} choosePathPoint={choosePathPoint} pathRemoval={pathRemoval}
            pathConnection={joiningPath && { source: joiningPath.source, choices: joinChoices, target: joinTarget, plan: joinPlan, select: selectPathJoinEnd }}
            pathCut={cuttingPath && { source: cuttingPath.source, anchors: cutAnchors, canCutSegment: canAddPathPoint,
              plan: cutPlan, select: choosePathCut }}
            pathSegment={changingSegment && { source: changingSegment.source, plan: segmentPlan, select: chooseSegment }}
            addingPathPoint={addingPathPoint} pathSegments={pathSegments} addPathPoint={addPathPoint}
            penAnchors={penDraft.anchors} addPenAnchor={addPenAnchor} finishPenPath={finishPenPath}
            panels={panelGuides || panelDraft ? panels : emptyFigurePanels} finishPanel={finishPanel} style={style} snap={snap} align={align} gridOn={gridOn} space={space || penActive && penPan} view={view} onView={setView}
            add={add} change={change} changeSelection={changeSelection} editLabel={beginInlineLabel} nextId={id} fontRevision={fontRevision}
            background={background} backgroundAssets={backgroundAssets} foldedTopics={foldedTopics}
            findTarget={workspace.findTarget?.pageId === activePage ? workspace.findTarget : null}
            canvasRef={canvasRef} instructions={instructions} modeHint={!reviewingPath && !placement && <span id={instructions}>{description}</span>}
            gestureHint={showHint && !inlineText && !placement && !pathItem && !penActive && <GestureHint dismiss={dismissHint} shortcuts={showShortcuts} />}
            dropSymbol={insertSymbol} dropFiles={(files, point) => {
              if (!routeFiles(files, point)) report(t('可拖入图片、工作簿、脑图 (.mm、.xmind)、OPML 提纲、tldraw、Excalidraw、Visio、diagrams.net、Markdown、Mermaid、GraphML 或 FellowEra 文件。', 'Drop images, workbooks, mind maps (.mm, .xmind), OPML outlines, tldraw, Excalidraw, Visio, diagrams.net, Markdown, Mermaid, GraphML or FellowEra files here.'), true);
            }}
            label={t('绘图画布', 'Diagram canvas')} blank={<div className="diagram-empty-hint">
              <Workflow size={30} aria-hidden="true" />
              {objects.length ? <strong>{t('图形已隐藏。可在图层中重新显示。', 'Show a layer to see its drawing items.')}</strong> : <>
                <strong>{t('从一笔或一个图形开始', 'Start with a stroke or a shape')}</strong>
                <span>{t('在这里画画，也可拖入图片或 Excel。', 'Draw here, or drop in an image or workbook.')}</span>
              </>}
            </div>} />
          {inlineText && <InlineDrawingText item={inlineText.item} creating={inlineText.creating} canvasRef={canvasRef}
            view={view} input={inlineInput} composing={composingLabel} recovered={inlineText.label} detached={inlineText.detached}
            remember={rememberInlineLabel} close={closeInlineLabel} save={() => saveInlineLabel()}
            format={formatInlineLabel} />}
          <span className="diagram-canvas-notice" role="status" dir="auto">{status || (!paintFormat && (selectionStatus || layerStatus))}</span>
        </div>
        {selectedTopic && !pathItem && <div className="diagram-topic-actions" role="group" aria-label={t('思维导图主题', 'Mind map topic')}>
          <Button icon={Plus} aria-haspopup="dialog" disabled={objects.length + 2 > maxDiagramObjects}
            onClick={() => setDialog({ type: 'add-topic', anchor: selectedId })}>{t('子主题', 'Add child topic')}</Button>
          {canAddSibling && <Button icon={Plus} aria-haspopup="dialog" disabled={objects.length + 2 > maxDiagramObjects}
            onClick={() => setDialog({ type: 'add-topic', anchor: selectedId, sibling: true })}>{t('同级主题', 'Add sibling topic')}</Button>}
          {hasBranches && <Button icon={selectedTopic.folded ? ChevronDown : ChevronUp} aria-expanded={!selectedTopic.folded}
            onClick={() => toggleTopic(selectedTopic)}>
            {selectedTopic.folded ? t('展开分支', 'Expand branch') + ' (' + foldedTopics.get(selectedId) + ')' : t('折叠分支', 'Collapse branch')}
          </Button>}
          {objects.length + 2 > maxDiagramObjects && <span className="muted">{t('此页已达到绘图容量。', 'This page is at its drawing capacity.')}</span>}
        </div>}
        <div className="diagram-canvas-footer">
          <div className="diagram-status">
            {paintFormat ? <Button className="diagram-format-action" onClick={finishFormatPainting}>{t('完成', 'Done')}</Button> :
              !pathItem && !panelDraft && selection.size > 0 && (formatSource || formatClipboard) &&
              <Button ref={formatAction} className="diagram-format-action" icon={PaintRoller} aria-haspopup="dialog"
                onClick={() => setDialog({ type: 'format' })}>{t('格式刷', 'Format painter')}</Button>}
            {!placement && batchSelected && <Button className="diagram-path-action" icon={Copy} onClick={() => copyBlock()}>
              {t('复制图块', 'Copy block')}</Button>}
            {!placement && drawingClipboard && <Button className="diagram-path-action" icon={ClipboardPaste}
              onClick={insertCopiedBlock}>{pasteBlockLabel}</Button>}
            {canLinkBlocks && <Button className="diagram-path-action" icon={Link2}
              title={t('按位置从左到右或从上到下连线', 'Connect left to right or top to bottom based on position')}
              onClick={linkBlocks}>{t('连接两块', 'Connect two blocks')}</Button>}
            {!placement && batchSelected && pickedUnits.filter(canArrangeUnit).length >= 2 && <Button className="diagram-align-action" icon={AlignCenter}
              title={t('根据所选对象的方向对齐成一行或一列', 'Align the selection into a row or column')}
              onClick={() => arrangePicked('auto')}>{t('一键对齐', 'Auto-align')}</Button>}
            {pathTargets.length > 0 && !pathItem && <Button ref={pathAction} className="diagram-path-action" icon={PenTool}
              aria-keyshortcuts="Enter" title={t('编辑路径 · Enter', 'Edit path · Enter')}
              onClick={() => openPath(preferredObject.current)}>{t('编辑路径', 'Edit path')}</Button>}
            {dimension && (editingDimension || currentLayer && objects.length < maxDiagramObjects) &&
              <DimensionAction ref={dimensionAction} icon={Ruler} className="diagram-path-action" aria-haspopup="dialog"
                onClick={() => setDialog({ type: 'dimension', item: dimension, radialOption, coordinateOption, editing: editingDimension })}>
                {angle ? (editingDimension ? t('编辑角度标注', 'Edit angle') : t('添加角度标注', 'Add angle')) :
                  (editingDimension ? t('编辑尺寸', 'Edit dimension') : t('添加尺寸', 'Add dimension'))}
              </DimensionAction>}
            {selectedPlot && <Button ref={plotAction} icon={ChartLine} className="diagram-path-action" aria-haspopup="dialog"
              disabled={importing || busy} onClick={() => setDialog({ type: 'worksheet', asset: assets.get(selectedPlot.asset), source: selectedPlot.plot })}>
              {t('图表数据', 'Chart data')}
            </Button>}
            {selectedImage && <Button ref={cropAction} icon={Crop} className="diagram-path-action" aria-haspopup="dialog"
              onClick={() => setDialog({ type: 'image-crop', item: selectedImage, asset: assets.get(selectedImage.asset) })}>{t('裁剪图片', 'Crop image')}</Button>}
            {selectedImage && <Button ref={replaceImageAction} icon={RefreshCw} className="diagram-path-action" aria-haspopup="dialog"
              onClick={() => setDialog({ type: 'image-replace', item: selectedImage })}>{t('替换图片', 'Replace image')}</Button>}
            {selectedImage && <Button ref={orientationAction} icon={FlipHorizontal2} className="diagram-path-action" aria-haspopup="dialog"
              onClick={() => setDialog({ type: 'image-orientation', item: selectedImage, asset: assets.get(selectedImage.asset) })}>{t('旋转与翻转', 'Rotate or flip')}</Button>}
            {destination && <Button icon={Link2} className="diagram-page-action" disabled={importing || busy}
              title={destination.name} aria-label={t('打开链接页面 ', 'Open linked page ') + destination.name}
              onClick={() => workspace.editPages({ type: 'follow', id: destination.id })}>
              <span dir="auto">{destination.name}</span>
            </Button>}
            {returnPage && <Button icon={ArrowLeft} className="diagram-page-action" disabled={importing || busy}
              title={returnPage.name} aria-label={t('返回页面 ', 'Back to page ') + returnPage.name}
              onClick={() => workspace.editPages({ type: 'back' })}>
              <span dir="auto">{t('返回 ', 'Back to ') + returnPage.name}</span>
            </Button>}
            {recognizedBend && !pathItem && tool !== 'select' && <Button className="diagram-path-action" icon={PenTool} onClick={() => {
              selectTool('select');
              setSelection(recognizedItem.id);
              beginPath(recognizedItem, recognizedBend);
            }}>{t('编辑曲线', 'Edit curve')}</Button>}
            {conversion && !pathItem && <Button onClick={restoreInk}>{t('还原原笔迹', 'Keep original stroke')}</Button>}
            {recognizedItem?.kind === 'shape' && !recognizedBend && <Button onClick={() => openConvert(recognizedItem)}>{t('更改识别结果', 'Change recognized shape')}</Button>}
            {panelDraft && <Button onClick={cancelPanel}>{t('取消画框', 'Cancel drawing panel')}</Button>}
            {lastInk && !panelDraft && <Button icon={Sparkles} onClick={() => openConvert(lastInk)}>{t('笔迹转图形', 'Convert stroke')}</Button>}
          </div>
          <div className="diagram-view-controls" role="group" aria-label={t('画布视图', 'Canvas view')}>
            <Button ref={pagesRef} icon={Files} className="diagram-pages-button" aria-haspopup="dialog"
              aria-label={t('页面', 'Pages')} title={pages[pageIndex].name}
              aria-description={t('当前页：', 'Current page: ') + pages[pageIndex].name}
              disabled={importing || busy} onClick={() => {
                if (!prepareInlineLabel()) return;
                cancelPanel(); setDialog({ type: 'pages' });
              }}>
              <span className="diagram-pages-label" dir="auto">{paged ? pages[pageIndex].name : t('页面', 'Pages')}</span>
              {pages.length > 1 && <span className="diagram-page-position">{pageIndex + 1} / {pages.length}</span>}
            </Button>
            <Button ref={layersRef} icon={Layers} className="diagram-layers-button" aria-haspopup="dialog"
              title={t('图层', 'Layers') + ' · ' + modifier + '+Shift+L'}
              aria-keyshortcuts={apple ? 'Meta+Shift+L' : 'Control+Shift+L'} onClick={() => setDialog({ type: 'layers' })}>
              {t('图层', 'Layers')}</Button>
            <Button ref={panelsRef} icon={SquareDashed} className="diagram-panels-button" aria-haspopup="dialog"
              aria-label={t('论文分图', 'Figure panels')} title={t('论文分图', 'Figure panels')}
              onClick={() => { cancelPanel(); setDialog({ type: 'panels' }); }}>
              <span className="diagram-panels-label">{t('分图', 'Panels')}</span></Button>
            <IconButton icon={Grid2X2} label={t('显示网格', 'Show grid')} aria-pressed={gridOn} className={gridOn ? 'active-tool' : ''}
              onClick={() => setGridOn((current) => !current)} />
            <IconButton icon={Hand} label={t('平移画布', 'Pan canvas')} title={t('平移画布 · 空格 + 拖动', 'Pan canvas · Space + drag')}
              className={tool === 'pan' || penActive && penPan ? 'active-tool' : ''} aria-pressed={tool === 'pan' || penActive && penPan}
              onClick={() => penActive ? setPenPan(!penPan) : selectTool(tool === 'pan' ? 'select' : 'pan')} />
            <IconButton icon={Minus} label={t('缩小画布', 'Zoom out drawing')} onClick={() => zoom(1.26)} />
            <IconButton icon={Plus} label={t('放大画布', 'Zoom in drawing')} onClick={() => zoom(1 / 1.26)} />
            <Button icon={Scan} onClick={fitDrawing}>{t('适合窗口', 'Fit drawing')}</Button>
          </div>
        </div>
      </div>
      <Inspector objects={visibleObjects.filter(({ id }) => editableIds.has(id))} selected={selected} units={pickedUnits} batchSelected={batchSelected} choose={choose} names={names} settings={settings} advance={advanceStyle}
        tool={tool} snap={snap} setSnap={setSnap} align={align} setAlign={setAlign} label={editLabel} remove={remove}
        convert={openConvert} organize={organize} mobileOpen={mobilePane === 'style'}
        duplicate={duplicate} arrange={arrangePicked} group={pickedUnits.length > 1 ? () => changeGrouping(false) : null}
        ungroup={hasGroup ? () => changeGrouping(true) : null}
        saveSymbol={saveSymbol} browseTable={browseTable} downloadAsset={downloadAsset} editPageLink={editPageLink} chooseLane={chooseLane}
        linkedPageUnavailable={Boolean(selected?.targetPageId && !destination)}
        refreshWorksheet={selectedWorksheet && !importing && !busy ? chooseWorksheetFile : null} worksheetAction={worksheetAction} />
    </div>
    <input ref={fileInput} type="file" className="sr-only" multiple tabIndex={-1} aria-label={t('选择要导入的文件', 'Choose files to import')}
      accept={drawingIntakeAccept} onChange={(event) => {
        const files = Array.from(event.currentTarget.files);
        if (files.length && !routeFiles(files)) report(t('请选择图片、工作簿、DXF 工程图、PostgreSQL (.sql)、DBML、脑图 (.mm、.xmind)、OPML 提纲、tldraw、Excalidraw、Visio、diagrams.net、Markdown、Mermaid、GraphML 或 FellowEra 文件。', 'Choose an image, workbook, DXF drawing, PostgreSQL (.sql), DBML schema, mind map (.mm, .xmind), OPML outline, tldraw, Excalidraw, Visio, diagrams.net, Markdown, Mermaid, GraphML or FellowEra file.'), true);
        event.currentTarget.value = '';
      }} />
    <input ref={pictureInput} type="file" className="sr-only" multiple tabIndex={-1}
      aria-label={t('选择要插入的图片', 'Choose images to insert')} accept={imageAccept} onChange={openPictures} />
    <input ref={worksheetInput} type="file" className="sr-only" tabIndex={-1} aria-label={t('选择更新用的工作表文件', 'Choose a revised worksheet file')}
      accept=".xlsx,.xlsm,.xls,.csv,.tsv" onChange={openWorksheetRevision} />
    {dialog?.type === 'format' && <DrawingFormatDialog source={formatSource} clipboard={formatClipboard} close={closeFormat}
      copy={(scope) => { copyFormat(scope); closeFormat(); }} apply={(scope) => { applyFormat(scope); closeFormat(); }}
      paint={beginFormatPainting} count={(scope) => formatSelection(scope).changed} />}
    {dialog?.type === 'image-crop' && <ImageCropDialog item={dialog.item} asset={dialog.asset}
      close={closeImageCrop} apply={applyImageCrop} />}
    {dialog?.type === 'dimension' && <DiagramDimensionDialog item={dialog.item} radialOption={dialog.radialOption}
      coordinateOption={dialog.coordinateOption} nodes={shapeMap(objects)} scale={dimensionScale}
      sources={dialog.item.dimension.rays && angularSourceMap(objects)}
      editing={dialog.editing} close={closeDimension} save={saveDimension} />}
    {dialog?.type === 'image-orientation' && <ImageOrientationDialog item={dialog.item} asset={dialog.asset}
      close={closeImageOrientation} review={reviewImageOrientation} apply={applyImageOrientation} />}
    {dialog?.type === 'image-replace' && <ImageReplaceDialog item={dialog.item} signal={session.signal}
      close={closeImageReplacement} apply={applyImageReplacement} />}
    {dialog?.type === 'label' && <LabelDialog item={dialog.item} objects={objects} close={closeLabelDialog} save={(item) => {
      change(item); closeLabelDialog();
    }} />}
    {dialog?.type === 'add-topic' && <NameDialog initial="" title={dialog.sibling ? t('添加同级主题', 'Add sibling topic') : t('添加子主题', 'Add child topic')}
      submitLabel={t('添加主题', 'Add topic')} close={() => setDialog(null)} save={saveTopic} />}
    {dialog?.type === 'lanes' && <DiagramLanesDialog item={dialog.item} objects={objects} laneId={dialog.laneId} phaseId={dialog.phaseId}
      close={() => setDialog(null)} save={saveSwimlanes} />}
    {dialog?.type === 'flow' && <FlowDialog close={() => setDialog(null)} add={(generated) => {
      if (populate(generated)) setMobilePane(null);
    }} available={maxDiagramObjects - objects.length}
      fileName={dialog.fileName} initial={dialog.initial} />}
    {dialog?.type === 'graphml' && <GraphImportDialog file={dialog.file} signal={session.signal} available={maxDiagramObjects - objects.length}
      close={() => setDialog(null)} add={(generated) => {
        if (populate(generated)) requestCanvasFocus();
      }} />}
    {dialog?.type === 'templates' && <TemplateDialog close={() => setDialog(null)} occupied={objects.length} workspace={workspace}
      insert={insertBuiltInTemplate} insertSaved={insertSaved}
      saveCurrent={hasArtwork ? () => setDialog({ type: 'template-name' }) : undefined}
      saveSelection={selection.size ? openBlockTemplate : undefined}
      placeCopied={drawingClipboard ? () => beginBlockPlacement(drawingClipboard) : undefined}
      onError={(failure) => { if (failure.name !== 'AbortError') report(<FailureMessage failure={failure} />, true); }} />}
    {dialog?.type === 'rename' && <NameDialog title={t('重命名绘图', 'Rename drawing')} initial={title} close={() => setDialog(null)} save={setTitle} />}
    {dialog?.type === 'template-name' && <NameDialog title={t('将当前页存为模板', 'Save current page as a template')} initial={title}
      description={pages.length > 1 ? t('将保存页面「{value}」。', 'This template captures the page “{value}”.', { value: pages[pageIndex].name }) : undefined}
      close={() => setDialog(null)}
      save={(name) => workspace.saveLibrary({ ...snapshot, name, kind: 'template' }, assets)} />}
    {dialog?.type === 'template-block' && <NameDialog title={t('将所选存为模板', 'Save selection as template')} initial={dialog.block.name}
      description={t('保存所选图形、文字和内部连线，可在本机绘图中重复放置。',
        'Save the selected objects, text and internal connections for repeated use in local drawings.')}
      close={() => setDialog(null)} save={(name) => workspace.saveLibrary({ ...dialog.block, kind: 'template', name },
        dialog.block.assets, { includeBackgrounds: false })} />}
    {dialog?.type === 'symbol' && <NameDialog title={t('加入我的图形', 'Add to My shapes')}
      initial={dialog.item.label || (assets.get(dialog.item.asset)?.name.replace(/\.[^.]+$/, '')) ||
        names[contourBendPoint(dialog.item) ? 'curve' : dialog.item.shape ?? dialog.item.kind]}
      close={() => setDialog(null)} save={(name) => workspace.saveLibrary({ kind: 'symbol', name, objects: [putOnLayer(withoutLane(withoutWorksheetOrigin(dialog.item)), 0)] }, assets)} />}
    {dialog?.type === 'worksheet' && <WorksheetDialog asset={dialog.asset} item={dialog.item} refresh={dialog.refresh} source={dialog.source}
      close={closeWorksheet} apply={applyWorksheet} build={!dialog.source && acceptWorksheetResult} plot={plotWorksheet}
      available={maxDiagramObjects - objects.length + (dialog.refresh?.count ?? 0)} download={() => downloadAsset(dialog.asset.id)} />}
    {dialog?.type === 'shortcuts' && <ShortcutDialog close={() => setDialog(null)} />}
    {dialog?.type === 'page-link' && <PageLinkDialog item={dialog.item} pages={pages} activeId={activePage} close={() => setDialog(null)}
      save={(targetPageId) => {
        const { targetPageId: previousTarget, ...item } = dialog.item;
        change(targetPageId ? { ...item, targetPageId } : item);
        setDialog(null);
      }} />}
    {dialog?.type === 'pages' && <DiagramPagesDialog pages={pages} activeId={activePage} edit={workspace.editPages}
      hasIncomingPageLinks={workspace.hasIncomingPageLinks}
      linkedPageIds={new Set(visibleObjects.filter((item) => !editableIds.has(item.id) || item.groupIds?.length)
        .flatMap((item) => drawingPageDestination(item, activePage, pagesById)?.id ?? []))}
      close={() => { setDialog(null); requestPagesFocus(); }} />}
    {dialog?.type === 'layers' && <LayersDialog layers={layers} objects={objects} activeId={activeLayerId} editableIds={editableIds}
      selection={selection} activate={selectLayer} add={addLayer} edit={editLayer} raise={raiseLayer} remove={removeEmptyLayer}
      move={moveToLayer} selectItems={selectLayerItems} close={closeLayers} />}
    {dialog?.type === 'convert' && <ConvertDialog item={dialog.item} guess={dialog.guess} names={names} close={() => setDialog(null)} convert={convertItem} />}
    {dialog?.type === 'panels' && <FigurePanelsDialog panels={panels} initial={dialog.id} guides={panelGuides}
      showGuides={setPanelGuides} selection={selection.size > 0} draw={startPanel} frameSelection={frameSelection}
      edit={savePanel} remove={removePanel} focus={previewPanel} close={closePanels} download={(id) => openExport(String(id))} />}
    {dialog?.type === 'export' && <ExportDialog title={title} objects={objects} layers={layers} dimensionScale={dimensionScale}
      panels={panels} initialScope={dialog.scope} fontRevision={fontRevision} backgroundScene={background} backgrounds={backgrounds}
      pages={workspace.project(snapshot).pages} activePageId={activePage}
      close={closeExport} save={saveFigure} busy={busy} progress={exportProgress} error={error} clearError={() => setError('')} />}
  </section>;
}
