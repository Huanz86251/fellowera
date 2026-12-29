import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { ChevronLeft, ChevronRight, FileSpreadsheet, Grid2X2, Redo2, Search, SquareFunction, Type, Undo2 } from 'lucide-react';
import { Button, Dialog, Loader, Segmented, useFocusRequest } from '../shared/ui.jsx';
import { preserveTextBreaks, textareaText } from '../shared/textarea-text.js';
import { isCompositionKey } from '../shared/keyboard.js';
import { paragraphKey, proseKeys } from './proseInput.js';
import { useLanguage } from '../shared/locale.jsx';
import { BrandWait } from '../shared/BrandWait.jsx';
import { webLocale } from '../app/web-locales.js';
import { assetInsertion, formulaToolsUsedEvent } from './authoring.js';
import { assetFormulaInsertion, convertFormulaMode, formulaBody, formulaDraftSlots, formulaEditIssue, formulaEditPlan, formulaPreviewBody, formulaSource,
  inlineFormulaSource, matrixInsertionPlan, paragraphSource, simpleFormulaMode, sourceFormulaInsertion, visualFormulaDraft, visualFormulaSource, visualMathSlotCount } from './compose.js';
import { FormulaDraftNavigation, FormulaFeedback } from './FormulaFeedback.jsx';
import { readMatrixClipboard, tableClipboard } from './clipboardTable.js';
import { MatrixDraftEditor } from './MatrixDraftEditor.jsx';
import { MatrixIntakeNotice, MatrixPlacement } from './MatrixPlacement.jsx';
import { NewMatrixDraft } from './NewMatrixDraft.jsx';
import { readWorksheetDrop } from './WorksheetRangeFields.jsx';
import { nativeMatrices, retainMatrixFormatting } from './matrixDraft.js';
import { quickMathChoices } from './mathPalette.js';
import { useMathInput } from './useMathInput.js';
import { createFeatureLoader } from '../shared/feature-module.js';
import { SourceChangePreview } from './SourceChangePreview.jsx';
import visualMathCopy from './visual-math-copy.json';

const loadMathPalette = createFeatureLoader('MathPalette', ['default'], () => import('./MathPalette.jsx'));
const loadMathPreview = createFeatureLoader('FormulaPreview', ['default'], () => import('./FormulaPreview.jsx'));
const loadVisualMath = createFeatureLoader('VisualMathEditor', ['default', 'visualMathCompatible', 'prepareVisualMathFonts'],
  () => import('./VisualMathEditor.jsx'));

function retainFormulaTools(group, fonts) {
  document.dispatchEvent(new CustomEvent(formulaToolsUsedEvent, { detail: { group, fonts } }));
}

export async function loadMathTools(signal) {
  const beforeClaim = !navigator.serviceWorker?.controller;
  const palette = await loadMathPalette(signal);
  if (!signal?.aborted) retainFormulaTools('math-tools', beforeClaim);
  return palette;
}

export function ContentDialog({ kind, location, project: opened, dismiss, insert, trialFormula, existing, initial, prepareMath, sourceTarget, startWithPatterns = false, patternQuery = '' }) {
  // An insertion line belongs to the snapshot that supplied it. A peer may
  // move the text while this dialog is open. insertionSnapshot checks it.
  const [project] = useState(opened);
  const { locale, t } = useLanguage();
  const visualCopy = visualMathCopy[webLocale(locale).id] ?? visualMathCopy.en;
  const math = kind === 'formula';
  const [field, focusSource] = useFocusRequest();
  const reference = useRef(null);
  const [errorNotice, focusErrorNotice] = useFocusRequest();
  // The browser counts each line break once. Keep raw source for the edit plan.
  const [rawValue, setRawValue] = useState(initial?.value ?? existing?.text ?? sourceTarget?.initial ?? '');
  const value = textareaText(rawValue);
  function setValue(next) {
    const caret = field.current?.value === next ? field.current.selectionEnd : 0;
    setRawValue(previous => preserveTextBreaks(previous, next, caret));
  }
  const latestValue = useRef(value);
  latestValue.current = value;
  const visualEditor = useRef(null);
  const visualRequest = useRef(null);
  const visualChoice = useRef(null);
  const pendingSlotSelection = useRef(null);
  const matrixCursor = useRef(undefined);
  const resumeFormula = useRef(null);
  const escapedInnerView = useRef(false);
  const [visual, setVisual] = useState(null);
  const [visualTools, setVisualTools] = useState(null);
  const [visualLoading, setVisualLoading] = useState('');
  const [matrixView, setMatrixView] = useState(null);
  const [matrixIntake, setMatrixIntake] = useState(null);
  const [matrixPlacement, setMatrixPlacement] = useState(null);
  const [matrixHistory, setMatrixHistory] = useState({ past: [], future: [] });
  const [visualIssue, setVisualIssue] = useState('');
  const [visualValid, setVisualValid] = useState(true);
  const [placement, setPlacement] = useState(sourceTarget?.anchor ? 'inline' : 'display');
  const [library, setLibrary] = useState(startWithPatterns ? 'search' : null);
  const [preparedParameters, setPreparedParameters] = useState(null);
  const libraryRange = useRef(null);
  const returnLibraryRange = useRef(null);
  const [tools, setTools] = useState(null);
  const [toolsFailed, setToolsFailed] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const [paletteButton, focusPaletteButton] = useFocusRequest();
  const [parameterButton, focusParameterButton] = useFocusRequest();
  const [numbered, setNumbered] = useState(false);
  const [key, setKey] = useState('');
  const [issue, setIssue] = useState(null);
  const [checking, setChecking] = useState(false);
  const pendingTrial = useRef(null);
  const reviewedDraft = useRef(false);
  const title = existing ? t('编辑公式', 'Edit formula') : math ? t('插入公式', 'Insert formula') : t('插入正文', 'Insert text');
  const blanks = math ? formulaDraftSlots(value) : [];
  const mathInput = useMathInput(field, value, setValue, () => { setIssue(null); setVisualIssue(''); }, blanks);
  const nativeMode = existing && simpleFormulaMode(value);
  const mode = existing ? nativeMode || (existing.display ? 'display' : 'inline') : placement;
  const showPlacement = sourceTarget?.display && (!existing || nativeMode && simpleFormulaMode(existing.text));
  const anchor = sourceTarget?.anchor;
  const draftSlot = blanks[0];
  const resumableParameters = !visual && preparedParameters?.value === value ? preparedParameters : null;
  const matrixEditing = typeof matrixView === 'number' || matrixView === 'data' || matrixView === 'placement';
  const matrixOpen = matrixView !== null;
  const matrices = useMemo(() => math && value.includes('\\begin') ? nativeMatrices(value) : [], [math, value]);
  const undoMatrix = matrixHistory.past.at(-1);
  const redoMatrix = matrixHistory.future.at(-1);
  const canUndoMatrix = undoMatrix?.after.value === value;
  const canRedoMatrix = redoMatrix?.before.value === value;
  const canApply = !draftSlot && !matrixOpen && (!visual || visualValid);
  const visualScope = { requireWrapper: Boolean(existing) };

  useEffect(() => () => {
    visualRequest.current?.abort();
    pendingTrial.current?.abort();
  }, []);

  useEffect(() => {
    const controller = new AbortController();
    const options = { capture: true, signal: controller.signal };
    function cancelEscapeSequence() { escapedInnerView.current = false; }
    function continueEscapeSequence(event) {
      if (!escapedInnerView.current || isCompositionKey(event)) return;
      if (event.key === 'Escape' && event.repeat) {
        event.preventDefault();
        return;
      }
      cancelEscapeSequence();
      if (event.key !== 'Escape' || matrixOpen || library || event.defaultPrevented) return;
      event.preventDefault();
      event.stopPropagation();
      dismiss();
    }
    // Focus can briefly be on the document and MathLive has its own Escape key.
    document.addEventListener('keydown', continueEscapeSequence, options);
    document.addEventListener('pointerdown', cancelEscapeSequence, options);
    return () => controller.abort();
  }, [dismiss, library, matrixOpen]);

  useEffect(() => {
    if (!math) return;
    const controller = new AbortController();
    const resources = prepareMath?.(project.engine, controller.signal);
    Promise.all([loadMathTools(controller.signal), loadMathPreview(controller.signal), resources]).then(([palette, preview]) => {
      if (!controller.signal.aborted) setTools({ default: palette.default, FormulaPreview: preview.default });
    }).catch(() => { if (!controller.signal.aborted) setToolsFailed(true); });
    return () => controller.abort();
  }, [math, attempt, project.engine, prepareMath]);

  useLayoutEffect(() => {
    if (numbered) reference.current?.scrollIntoView({ block: 'nearest' });
  }, [numbered]);

  useLayoutEffect(() => {
    if (issue && !library) errorNotice.current?.scrollIntoView({ block: 'nearest' });
  }, [issue, library]);

  useLayoutEffect(() => {
    const input = field.current;
    if (!existing) {
      if (anchor && input.value) input.select();
      if (startWithPatterns) libraryRange.current = { from: input.selectionStart, to: input.selectionEnd };
      return;
    }
    const body = formulaBody(input.value);
    const start = input.value.indexOf(body);
    const end = body !== input.value ? start + body.length : input.value.lastIndexOf('\\end{');
    const at = end > 0 ? end : input.value.length;
    // Inline editor selections are already textarea offsets. Source ranges use Y.Text.
    let selection = initial ?? sourceTarget?.selection;
    if (!initial && selection && existing.text.includes('\r')) {
      const offset = index => textareaText(existing.text.slice(0, index)).length;
      selection = { start: offset(selection.start), end: offset(selection.end) };
    }
    const inside = selection && selection.start >= start && selection.end <= at && selection.start > 0;
    const range = { from: inside ? selection.start : at, to: inside ? selection.end : at };
    input.setSelectionRange(range.from, range.to);
    if (startWithPatterns) libraryRange.current = range;
  }, [anchor, existing, initial, sourceTarget, startWithPatterns]);

  useLayoutEffect(() => {
    if (library || !returnLibraryRange.current) return;
    const { from, to } = returnLibraryRange.current;
    returnLibraryRange.current = null;
    field.current?.setSelectionRange(from, to);
  }, [library]);

  useLayoutEffect(() => {
    if (library || !visualChoice.current) return;
    const choice = visualChoice.current;
    visualChoice.current = null;
    visualEditor.current?.insert(choice);
  }, [library]);

  useLayoutEffect(() => {
    if (!field.current || !pendingSlotSelection.current) return;
    const { from, to } = pendingSlotSelection.current;
    pendingSlotSelection.current = null;
    field.current.setSelectionRange(from, to);
  }, [visual]);

  useLayoutEffect(() => {
    if (matrixOpen || !resumeFormula.current) return;
    const { selection, blank } = resumeFormula.current;
    resumeFormula.current = null;
    if (visual) visualEditor.current?.focus(blank);
    else if (field.current) {
      field.current.focus();
      if (selection) field.current.setSelectionRange(selection.from, selection.to);
    }
  }, [matrixOpen, value, visual]);

  function showSource(restoreFocus = true) {
    visualRequest.current?.abort();
    visualRequest.current = null;
    setVisualLoading('');
    if (visual) pendingSlotSelection.current = draftSlot;
    setMatrixView((current) => current === 'insert' ? null : current);
    setVisual(null);
    setVisualIssue('');
    if (restoreFocus) focusSource();
  }

  function unsupportedVisual() {
    showSource();
    setVisualIssue('source');
  }

  async function showVisual() {
    if (visual || visualRequest.current) return;
    if (!visualFormulaDraft(value, visualScope)) {
      setVisualIssue('source');
      return;
    }
    setVisualIssue('');
    const controller = new AbortController();
    const { signal } = controller;
    visualRequest.current = controller;
    try {
      let module = visualTools;
      if (!module) {
        setVisualLoading('editor');
        // The palette and preview may have started the shared KaTeX stylesheet.
        // Wait for its original import before reading the registered font faces.
        [module] = await Promise.all([
          loadVisualMath(signal), loadMathTools(signal), loadMathPreview(signal),
        ]);
        if (signal.aborted) return;
        setVisualLoading('fonts');
        await module.prepareVisualMathFonts();
      }
      if (signal.aborted) return;
      setVisualTools(module);
      const draft = visualFormulaDraft(latestValue.current, visualScope);
      if (!draft || !module.visualMathCompatible(draft.body)) {
        setVisualIssue('source');
        return;
      }
      retainFormulaTools('visual-math', true);
      setVisualValid(Boolean(draft.body));
      setVisual(draft);
    } catch {
      if (!signal.aborted) setVisualIssue('load');
    } finally {
      if (visualRequest.current === controller) {
        visualRequest.current = null;
        setVisualLoading('');
      }
    }
  }

  function editVisual(body, valid) {
    setVisualValid(valid && Boolean(body.trim()));
    setVisual({ ...visual, body });
    const next = visual.before + visualFormulaSource(body) + visual.after;
    mathInput.change(retainMatrixFormatting(value, next));
  }

  function formulaSelection() {
    if (!visual) {
      const input = field.current;
      return input && { from: input.selectionStart, to: input.selectionEnd };
    }
    const parts = visualEditor.current?.sourceParts();
    if (!parts) return null;
    const [head, selected, tail] = parts.map(visualFormulaSource);
    const before = visual.before + head;
    return before + selected + tail + visual.after === value
      ? { from: before.length, to: before.length + selected.length } : null;
  }

  function openNewMatrix(intake = matrixIntake, selection = formulaSelection()) {
    const { target, issue } = matrixInsertionPlan(value, selection, Boolean(existing));
    visualRequest.current?.abort();
    visualRequest.current = null;
    setVisualLoading('');
    setMatrixIntake(intake);
    if (issue?.kind === 'selection' && visual) {
      showSource();
      setVisualIssue('matrix-selection');
      return;
    }
    if (issue) {
      if (visual) showSource(false);
      setMatrixPlacement({ issue, value, selection });
      setMatrixView('placement');
      return;
    }
    setMatrixPlacement(null);
    matrixCursor.current = target;
    setMatrixView('data');
  }

  function chooseMatrixPlacement(target) {
    openNewMatrix(matrixIntake, matrixPlacement.value === value ? target : null);
  }

  function adjustMatrixPlacement() {
    resumeFormula.current = { selection: matrixPlacement.value === value ? matrixPlacement.selection : null };
    setMatrixPlacement(null);
    setMatrixView(null);
  }

  function openMatrixEditor(intake = matrixIntake) {
    const input = field.current;
    const selection = !visual && input ? { from: input.selectionStart, to: input.selectionEnd } : undefined;
    matrixCursor.current = selection;
    const selected = visual && visualEditor.current?.selected();
    const matches = selected ? matrices.filter(({ from, to }) => value.slice(from, to) === visualFormulaSource(selected)) : [];
    const index = selection ? matrices.findLastIndex(({ from, to }) => from <= selection.from && to >= selection.to)
      : matches.length === 1 ? matrices.indexOf(matches[0]) : -1;
    setMatrixIntake(intake);
    setMatrixView(matrices.length === 1 ? 0 : index);
  }

  function pasteIntoFormula(event) {
    if (matrixOpen || library || event.target !== field.current && !event.target.matches?.('math-field')) return;
    const data = tableClipboard(event.clipboardData);
    if (!/<table(?:\s|>)/i.test(data.html) && /^\s*(?:\\begin\b|\\\[|\\\(|\$\$)/.test(data.text)) return;
    const paste = readMatrixClipboard(data);
    if (!paste?.rows && !paste?.issue) return;
    event.preventDefault();
    event.stopPropagation();
    if (matrices.length) openMatrixEditor({ paste });
    else openNewMatrix({ paste });
  }

  function dropIntoFormula(event) {
    if (matrixOpen || library) return;
    const drop = readWorksheetDrop(event);
    if (!drop) return;
    if (matrices.length) openMatrixEditor(drop);
    else openNewMatrix(drop);
  }

  function closeMatrixEditor() {
    resumeFormula.current = { selection: matrixCursor.current };
    setMatrixIntake(null);
    setMatrixView(null);
  }

  function setMatrixDraft({ value: next, selection }) {
    const slot = selection ? formulaDraftSlots(next).findIndex(({ from }) => from === selection.from) : -1;
    resumeFormula.current = { selection, blank: slot >= 0 ? slot : undefined };
    mathInput.change(next);
    if (visual) {
      const draft = visualFormulaDraft(next, visualScope);
      if (draft && visualTools.visualMathCompatible(draft.body)) {
        setVisual(draft);
        setVisualValid(Boolean(draft.body.trim()));
      } else {
        setVisual(null);
        setVisualIssue('source');
      }
    }
    setMatrixView(null);
  }

  function applyMatrix({ value: next, selection }) {
    const before = { value, selection: matrixCursor.current };
    const after = { value: next, selection };
    const past = canUndoMatrix ? matrixHistory.past.slice(-15) : [];
    setMatrixHistory({ past: [...past, { before, after }], future: [] });
    setMatrixIntake(null);
    setMatrixDraft(after);
  }

  function moveMatrixHistory(redo) {
    const { past, future } = matrixHistory;
    if (redo) {
      setMatrixHistory({ past: [...past, redoMatrix], future: future.slice(0, -1) });
      setMatrixDraft(redoMatrix.after);
    } else {
      setMatrixHistory({ past: past.slice(0, -1), future: [...future, undoMatrix] });
      setMatrixDraft(undoMatrix.before);
    }
  }

  function matrixUndoKeys(event) {
    if (matrixOpen || event.target === reference.current || event.altKey || isCompositionKey(event) || !(event.ctrlKey || event.metaKey)) return;
    const key = event.key.toLowerCase();
    const redo = key === 'y' || key === 'z' && event.shiftKey;
    if ((!redo && key !== 'z') || !(redo ? canRedoMatrix : canUndoMatrix)) return;
    event.preventDefault();
    event.stopPropagation();
    moveMatrixHistory(redo);
  }

  function openLibrary() {
    libraryRange.current = formulaSelection();
    setLibrary('search');
  }

  function parameterArgument() {
    if (visual) {
      const selected = visualEditor.current?.selected() ?? '';
      return visualMathSlotCount(selected) ? '' : selected;
    }
    const selection = libraryRange.current;
    const selected = selection ? value.slice(selection.from, selection.to) : '';
    return formulaDraftSlots(selected).length ? '' : selected;
  }

  function choose(choice, { parameters } = {}) {
    const revising = library === 'parameters';
    if (revising && !resumableParameters) {
      return t('公式草稿已改动。请返回源码继续编辑。', 'The formula draft has changed. Return to the source to continue editing.');
    }
    try {
      let nextParameters = null;
      if (visual && visualTools.visualMathCompatible(choice.source)) {
        visualChoice.current = choice;
      } else {
        const range = revising ? resumableParameters.range : library ? libraryRange.current : formulaSelection();
        if (parameters && !range) return t('请先回到 LaTeX 源码，选择这个公式的插入位置。',
          'Return to LaTeX source to choose where this formula goes.');
        if (visual) showSource(!range);
        if (range) {
          const result = mathInput.choose(choice, range);
          if (parameters) nextParameters = { ...parameters, value: result.value,
            range: { from: range.from, to: result.selection.to } };
        }
        if (visual) setVisualIssue(range ? 'pattern-source' : 'pattern-selection');
      }
      if (parameters) reviewedDraft.current = true;
      setPreparedParameters(nextParameters);
      setLibrary(null);
    } catch (failure) {
      const problem = formulaEditIssue(failure, t, value);
      if (parameters) return problem.message;
      setIssue(problem);
    }
  }

  function closeLibrary() {
    setLibrary(null);
    if (library === 'parameters') focusParameterButton();
    else {
      returnLibraryRange.current = libraryRange.current;
      focusPaletteButton();
    }
  }

  function handleDialogKey(event) {
    if (event.key !== 'Escape' || event.defaultPrevented || isCompositionKey(event) ||
        event.target.matches?.('select:is(:open)')) return;
    if (!matrixOpen && !library) return;
    event.preventDefault();
    escapedInnerView.current = true;
    if (matrixView === 'placement') adjustMatrixPlacement();
    else if (matrixEditing) closeMatrixEditor();
    else if (matrixOpen) visualEditor.current?.closeMatrix();
    else if (library) closeLibrary();
  }

  function changePlacement(next) {
    if (mode === next) return;
    try {
      if (existing) {
        const draft = convertFormulaMode(value, next);
        mathInput.change(draft);
        if (visual) setVisual(visualFormulaDraft(draft, visualScope));
      }
      else { setPlacement(next); setIssue(null); }
    } catch (failure) { setIssue(formulaEditIssue(failure, t, value)); }
  }

  async function submit(event) {
    event.preventDefault();
    if (library || !canApply || pendingTrial.current) return;
    let controller;
    try {
      let plan;
      if (existing) plan = formulaEditPlan(project, existing, rawValue);
      else {
        const content = math
          ? mode === 'inline' ? inlineFormulaSource(value) : formulaSource(value, numbered, key, project.files)
          : { snippet: paragraphSource(value) };
        plan = anchor ? sourceFormulaInsertion(project, anchor, content, mode)
          : math && startWithPatterns ? assetFormulaInsertion(project, location, content)
          : assetInsertion(project, location, content.snippet, content.neededPackage);
      }
      const change = { ...plan, project };
      if (reviewedDraft.current && trialFormula) {
        controller = new AbortController();
        pendingTrial.current = controller;
        setIssue(null);
        setChecking(true);
        change.verified = await trialFormula(change, controller.signal, resumableParameters);
        controller.signal.throwIfAborted();
      }
      insert(change);
      dismiss();
    } catch (failure) {
      if (!controller?.signal.aborted) {
        setIssue({ ...formulaEditIssue(failure, t, value), trial: Boolean(controller),
          correction: controller ? failure.cause : undefined });
        if (controller) focusErrorNotice();
      }
    } finally {
      if (controller) {
        pendingTrial.current = null;
        if (!controller.signal.aborted) setChecking(false);
      }
    }
  }

  const MathPalette = tools?.default;
  const FormulaPreview = tools?.FormulaPreview;
  const VisualMathEditor = visualTools?.default;
  const activeParameter = mathInput.slots[mathInput.active]?.field;
  const matrixActions = <>
    <Button icon={FileSpreadsheet} onMouseDown={(event) => event.preventDefault()} onClick={() => openNewMatrix()}>
      {t('从数据生成矩阵', 'Matrix from data')}
    </Button>
    {Boolean(matrices.length) && <Button icon={Grid2X2} onClick={() => openMatrixEditor()}>{t('调整矩阵', 'Edit matrix')}</Button>}
    {canUndoMatrix && <Button icon={Undo2} onPointerDown={(event) => event.preventDefault()} onClick={() => moveMatrixHistory(false)}>{t('撤回矩阵调整', 'Undo matrix change')}</Button>}
    {canRedoMatrix && <Button icon={Redo2} onPointerDown={(event) => event.preventDefault()} onClick={() => moveMatrixHistory(true)}>{t('重做矩阵调整', 'Redo matrix change')}</Button>}
  </>;
  const loading = toolsFailed ? <div className="latex-math-unavailable" role="status">
    <p>{t('公式工具未能加载。恢复网络后可以重试。', 'The equation tools could not load. Reconnect and retry.')}</p>
    <Button onClick={() => { setToolsFailed(false); setAttempt((count) => count + 1); }}>
      {t('重试公式工具', 'Retry equation tools')}</Button>
  </div> : <Loader>{t('正在加载公式工具…', 'Loading equation tools…')}</Loader>;

  return <Dialog wide title={title} initialFocus={library ? undefined : field} dismiss={dismiss} onKeyDown={handleDialogKey} className="latex-writing-dialog latex-content-dialog">
    <form className="latex-dialog-form latex-content-form" onSubmit={submit}
      onClickCapture={(event) => {
        // MathLive posts input asynchronously. Commit a pending edit before a
        // button can unmount the field, change placement or submit an old draft.
        if (event.target.closest('button')) visualEditor.current?.flushPending();
      }}>
      <div className="latex-content-fields" inert={checking || undefined}>
        {library && (MathPalette ? <MathPalette choose={choose} back={closeLibrary} parameterArgument={parameterArgument} initialQuery={patternQuery}
          resume={library === 'parameters' ? resumableParameters : undefined}
          correction={library === 'parameters' ? issue?.correction?.parameter : undefined}
          excerpt={library === 'parameters' ? issue?.correction?.excerpt : undefined}
          definition={library === 'parameters' ? issue?.correction?.definition : undefined} />
          : <><Button onClick={closeLibrary}>{t('返回公式', 'Back to formula')}</Button>{loading}</>)}
        <div className="latex-formula-composer" hidden={library || matrixEditing} onKeyDownCapture={matrixUndoKeys}
          onPasteCapture={math ? pasteIntoFormula : undefined}
          onDropCapture={math && !matrixOpen ? dropIntoFormula : undefined}
          onDragOver={math && !matrixOpen ? (event) => {
            if (event.dataTransfer.types.includes('Files')) event.preventDefault();
          } : undefined}>
          <div className="latex-asset-heading">{math ? <SquareFunction size={19} /> : <Type size={19} />}
            <strong>{t('源文件', 'Source file')}</strong><code>{existing?.path || anchor?.path || location?.path || project.main}</code>
          </div>
          {showPlacement && !matrixOpen && <Segmented label={t('公式位置', 'Formula placement')} value={mode} onChange={changePlacement}
            items={[{ id: 'inline', label: t('行内', 'Inline') }, { id: 'display', label: t('独立一行', 'Display') }]} />}
          {anchor && !showPlacement && <p className="latex-help">{t('行内公式会随正文一起排版。', 'The inline formula flows with the surrounding text.')}</p>}
          {math && <Segmented label={t('公式编辑方式', 'Formula editor mode')} value={visual ? 'visual' : 'source'}
            onChange={(next) => next === 'visual' ? showVisual() : (visual || visualLoading) && showSource()}
            items={[{ id: 'source', label: t('LaTeX 源码', 'LaTeX source') },
              { id: 'visual', label: t('可视编辑', 'Visual editor') }]} />}
          {visualLoading && <BrandWait label={visualCopy[visualLoading]} phase={visualLoading}>
            <Button onClick={() => showSource()}>{visualCopy.cancel}</Button>
          </BrandWait>}
          {visualIssue === 'matrix-selection' && <p className="latex-help" role="status">
            {t('请在源码中选定矩阵位置，再继续导入。', 'Choose the matrix location in LaTeX source to continue the import.')}</p>}
          {visualIssue === 'pattern-source' && <p className="latex-help" role="status">
            {t('模板已插入，并保留可编译的 LaTeX 写法。', 'The template was inserted using its compilable LaTeX source.')}
          </p>}
          {visualIssue === 'pattern-selection' && <p className="latex-help" role="status">
            {t('请在源码中选择插入位置，再选一次模板。', 'Choose a location in the source, then select the template again.')}
          </p>}
          {visualIssue === 'source' && <p className="latex-help" role="status">
            {t('这段公式适合在 LaTeX 源码中编辑，原稿已保留。', 'Continue in LaTeX source to preserve this expression.')}
          </p>}
          {visualIssue === 'load' && <p className="latex-help" role="status">
            {visualCopy.retry}
          </p>}
          {visual ? <VisualMathEditor editorRef={visualEditor} body={visual.body} inline={mode === 'inline'} visible={!library && !matrixEditing}
            matrixOpen={matrixView === 'insert'} setMatrixOpen={(open) => setMatrixView(open ? 'insert' : null)} matrixActions={matrixActions}
            change={editVisual} unsupported={unsupportedVisual} onSearch={openLibrary} /> : <label>
            {math ? t('公式 LaTeX', 'Formula LaTeX') : t('正文', 'Paragraph text')}
            <textarea ref={field} value={value} maxLength={18000} rows={math ? 3 : 5} autoCapitalize={math ? 'off' : undefined} spellCheck={!math}
              placeholder={math ? 'a^2 + b^2 = c^2' : t('在这里输入一段新正文', 'Type a new paragraph here')}
              onChange={(event) => {
                if (math) mathInput.change(event.target.value);
                else setValue(event.target.value);
              }}
              onSelect={math ? mathInput.select : undefined} onKeyDown={math ? (event) => {
                if (isCompositionKey(event)) return;
                if ((event.ctrlKey || event.metaKey) && event.code === 'Space') {
                  event.preventDefault();
                  openLibrary();
                } else mathInput.keydown(event);
              } : paragraphKey} />
          </label>}
          {issue && <FormulaFeedback issue={issue} notice={errorNotice} parameterButton={parameterButton}
            editParameters={issue.trial && resumableParameters ? () => setLibrary('parameters') : undefined}
            onConvert={(draft) => {
              mathInput.change(draft);
              showSource();
            }} />}
          {!visual && math && <div className="latex-matrix-tools">{matrixActions}</div>}
          {!matrixOpen && (matrixIntake?.file || matrixIntake?.paste) && <div className="latex-matrix-resume">
            <MatrixIntakeNotice intake={matrixIntake} />
            <Button onClick={() => setMatrixIntake(null)}>{t('清除矩阵数据', 'Clear matrix data')}</Button>
          </div>}
          {!visual && draftSlot && <>
            <FormulaDraftNavigation remaining={blanks.length} move={(direction) => mathInput.step(direction, true)} />
            <p className="error-text" role="status">
              {t('请替换源码中的空位标记，或切回可视编辑填完空位。', 'Replace the draft markers in source or fill the empty parts in the visual editor.')}
            </p>
          </>}
          {math ? <>
            {!visual && !draftSlot && mathInput.slots.length > 0 && <div className="latex-math-slots" role="group" aria-label={t('填写公式模板', 'Fill equation pattern')}>
              <Button icon={ChevronLeft} disabled={mathInput.active <= 0} onClick={() => mathInput.step(-1)}>
                {t('上一项', 'Previous field')}</Button>
              <small role="status">{activeParameter
                ? t(...activeParameter) + ' · ' + (mathInput.active + 1) + ' / ' + mathInput.slots.length
                : t('模板共 {count} 项', '{count} pattern fields', { count: mathInput.slots.length })}</small>
              <Button icon={ChevronRight} disabled={mathInput.active >= mathInput.slots.length - 1} onClick={() => mathInput.step(1)}>
                {t('下一项', 'Next field')}</Button>
            </div>}
            {!visual && <div className="latex-math-palette" role="group" aria-label={t('符号与模板', 'Symbols and patterns')}>
              {quickMathChoices.map((choice) => <Button key={choice.id} title={t(choice.zh, choice.en)}
                aria-label={t(choice.zh, choice.en)} onClick={() => choose(choice)}>{choice.sample}</Button>)}
            </div>}
            {!matrixOpen && <Button ref={paletteButton} icon={Search} onClick={openLibrary}>
              {t('搜索符号与模板', 'Search symbols and patterns')}</Button>}
            {!visual && !draftSlot && (FormulaPreview
              ? <FormulaPreview value={formulaPreviewBody(value)} inline={mode === 'inline'} showHint={!checking && !issue?.trial} />
              : loading)}
            {!matrixOpen && !existing && mode === 'display' && <label className="latex-checkbox"><input type="checkbox" checked={numbered} onChange={(event) => setNumbered(event.target.checked)} />
              {t('为公式编号', 'Number the equation')}</label>}
            {!matrixOpen && !existing && mode === 'display' && numbered && <label>{t('引用标签（可选）', 'Reference key (optional)')}<input ref={reference} value={key} maxLength={80}
              placeholder="eq:example" onChange={(event) => setKey(event.target.value)} /></label>}
          </> : <p className="latex-help">{proseKeys(t)}</p>}
        </div>
        {typeof matrixView === 'number' && <MatrixDraftEditor value={value} matrices={matrices} initialIndex={matrixView} cursor={matrixCursor.current}
          intake={matrixIntake} apply={applyMatrix} dismiss={closeMatrixEditor} />}
        {matrixView === 'placement' && <MatrixPlacement issue={matrixPlacement.issue} intake={matrixIntake}
          choose={chooseMatrixPlacement} adjust={adjustMatrixPlacement} />}
        {matrixView === 'data' && <NewMatrixDraft value={value} target={matrixCursor.current}
          intake={matrixIntake} apply={applyMatrix} dismiss={closeMatrixEditor} />}
        {!library && !matrixEditing && anchor && anchor.from !== anchor.to && <SourceChangePreview {...anchor} inline />}
      </div>
      <div className="dialog-actions" hidden={library || matrixEditing}><Button onClick={dismiss}>{t('取消', 'Cancel')}</Button>
        {checking && <Loader>{t('正在试编译公式…', 'Trial-compiling the formula…')}</Loader>}
        <Button type="submit" variant="primary" disabled={!value.trim() || Boolean(existing && rawValue === existing.text) || !canApply || checking}>
          {existing ? t('写回并重新编译', 'Apply and recompile') : t('插入并编译', 'Insert and compile')}</Button></div>
    </form>
  </Dialog>;
}
