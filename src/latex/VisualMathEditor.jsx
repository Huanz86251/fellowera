import { isCompositionKey } from '../shared/keyboard.js';
import { useEffectEvent, useId, useImperativeHandle, useLayoutEffect, useRef, useState } from 'react';
import { flushSync } from 'react-dom';
import { Grid2X2, Keyboard } from 'lucide-react';
import { MathfieldElement, validateLatex } from 'mathlive';
import 'katex/dist/katex.min.css';
import { Button, useFocusRequest } from '../shared/ui.jsx';
import { useLanguage } from '../shared/locale.jsx';
import { visualFormulaDraft, visualMathSlotCount } from './compose.js';
import { FormulaDraftNavigation } from './FormulaFeedback.jsx';
import { matrixFences, matrixMathChoice, matrixSizes, previewMathCurrency, quickMathChoices } from './mathPalette.js';

// MathLive and KaTeX ship identical WOFF2 math faces. The existing local
// stylesheet owns the fonts for both views.
MathfieldElement.fontsDirectory = null;
MathfieldElement.soundsDirectory = null;
MathfieldElement.keypressVibration = false;

export function visualMathCompatible(body) {
  // MathLive accepts TS1 commands inside \text and can display their literal names.
  try { return !body || previewMathCurrency(body) === body && validateLatex(body).length === 0; }
  catch { return false; }
}

export async function prepareVisualMathFonts() {
  const mathFaces = [...document.fonts].filter(({ family }) => /^['"]?KaTeX_/.test(family));
  await Promise.allSettled(mathFaces.map((face) => face.load()));
}

function patternSource(choice, selected) {
  return [...choice.slots].reverse().reduce((source, { from, to }, index) =>
    source.slice(0, from) + (selected && index === choice.slots.length - 1 ? '#@' : '#?') + source.slice(to), choice.source);
}

function selectBlank(input, to) {
  input.focus({ preventScroll: true });
  input.selection = { ranges: [[to - 1, to]], direction: 'forward' };
  input.executeCommand('scrollIntoView');
}

function isBlankAt(input, to) {
  return input.getValue(to - 1, to, 'latex') === '\\placeholder{}';
}

function moveToBlank(input, direction) {
  const bounds = input.selection.ranges.flat();
  const last = input.lastOffset;
  let to = direction > 0 ? Math.max(...bounds) + 1 : Math.min(...bounds);
  for (let checked = 0; checked < last; checked++, to += direction) {
    if (to < 1) to = last;
    if (to > last) to = 1;
    if (!isBlankAt(input, to)) continue;
    selectBlank(input, to);
    return;
  }
}

export default function VisualMathEditor({ body, inline, visible, matrixOpen, setMatrixOpen, matrixActions, change, unsupported, onSearch, editorRef }) {
  const { t } = useLanguage();
  const field = useRef(null);
  const keyboardHost = useRef(null);
  const pendingMatrix = useRef(null);
  const pendingBlankInput = useRef(null);
  const blankSnapshots = useRef(new Set());
  const matrixId = useId();
  const [rowsField, focusRows] = useFocusRequest();
  const [keyboardOpen, setKeyboardOpen] = useState(false);
  const [matrix, setMatrix] = useState({ rows: 2, columns: 2, environment: 'pmatrix' });
  const [inputIssue, setInputIssue] = useState('');
  const reportUnsupported = useEffectEvent(unsupported);
  const remaining = visualMathSlotCount(body);
  const showKeyboard = keyboardOpen && !matrixOpen;
  const keyboardLabel = showKeyboard ? t('收起公式键盘', 'Hide math keyboard') : t('公式键盘', 'Math keyboard');

  function insert(choice) {
    const input = field.current;
    const selection = input.getValue(input.selection, 'latex');
    const argument = selection.trim() && !visualMathSlotCount(selection);
    input.insert(patternSource(choice, argument), { mode: 'math', format: 'latex', selectionMode: 'placeholder', focus: true });
    input.focus();
  }
  useImperativeHandle(editorRef, () => ({
    insert, closeMatrix,
    flushPending() {
      const input = field.current;
      if (input.getValue('latex') !== body) flushSync(() => syncDraft(input));
    },
    selected: () => field.current.getValue(field.current.selection, 'latex'),
    sourceParts() {
      const input = field.current;
      if (input.selection.ranges.length !== 1) return null;
      const [from, to] = [...input.selection.ranges[0]].sort((a, b) => a - b);
      const part = (start, end) => start === end ? '' : input.getValue(start, end, 'latex');
      return [part(0, from), part(from, to), part(to, input.lastOffset)];
    },
    focus(blank) {
      const input = field.current;
      input.focus();
      setInputIssue('');
      if (blank === undefined) return;
      for (let to = 1; to <= input.lastOffset; to++) {
        if (isBlankAt(input, to) && blank-- === 0) {
          selectBlank(input, to);
          break;
        }
      }
    },
  }));

  useLayoutEffect(() => {
    const input = field.current;
    input.smartMode = false;
    input.mathVirtualKeyboardPolicy = 'manual';
    input.menuItems = [];
    input.focus();
  }, []);

  useLayoutEffect(() => {
    const input = field.current;
    const mode = inline ? 'inline-math' : 'math';
    if (input.defaultMode !== mode) input.defaultMode = mode;
    if (input.getValue('latex') === body) return;
    // MathLive may deliver a typed edit on the next frame. Resync only when the draft or placement changes.
    pendingBlankInput.current = null;
    blankSnapshots.current.clear();
    input.setValue(body, { mode: 'math', format: 'latex', silenceNotifications: true });
    if (input.getValue('latex') !== body || input.errors.length) reportUnsupported();
  }, [body, inline]);

  useLayoutEffect(() => {
    if (matrixOpen || !pendingMatrix.current) return;
    const choice = pendingMatrix.current;
    pendingMatrix.current = null;
    insert(choice);
  }, [matrixOpen]);

  useLayoutEffect(() => {
    if (!visible || !showKeyboard) return;
    const keyboard = window.mathVirtualKeyboard;
    const host = keyboardHost.current;
    const previous = { container: keyboard.container, layouts: keyboard.layouts, editToolbar: keyboard.editToolbar };
    keyboard.container = host;
    keyboard.layouts = [
      { label: t('数字', 'Numbers'), rows: [
        ['7', '8', '9', '[backspace]'], ['4', '5', '6', '+'],
        ['1', '2', '3', '-'], ['0', '.', 'x', '='],
      ] },
      { label: t('符号', 'Symbols'), rows: [
        ['\u03b1', '\u03b2', '\u03b8', '\u03c0'], ['\u00d7', '\u00b1', '\u2264', '\u2265'],
        ['\u221e', '\u2211', '(', ')'], ['[left]', '[right]', '[backspace]', '='],
      ] },
    ];
    keyboard.editToolbar = 'none';
    const measure = () => { host.style.height = Math.ceil(keyboard.boundingRect.height) + 'px'; };
    keyboard.addEventListener('geometrychange', measure);
    field.current.focus();
    keyboard.show({ animate: false });
    measure();
    const reveal = requestAnimationFrame(() => host.scrollIntoView({ block: 'nearest' }));
    return () => {
      cancelAnimationFrame(reveal);
      keyboard.removeEventListener('geometrychange', measure);
      keyboard.hide({ animate: false });
      keyboard.container = previous.container;
      keyboard.layouts = previous.layouts;
      keyboard.editToolbar = previous.editToolbar;
      host.style.height = '';
    };
  }, [showKeyboard, t, visible]);

  useLayoutEffect(() => {
    const input = field.current;
    let steppingPastBlank = false;

    function recordBlank(event) {
      const pending = pendingBlankInput.current;
      if (!pending || event.inputType !== 'insertText') return;
      const value = input.getValue('latex');
      if (visualMathSlotCount(value) === pending.count - 1) pending.cleared = value;
    }

    function nativeHistory(event) {
      const command = event.detail?.type;
      if (steppingPastBlank || command !== 'undo' && command !== 'redo') return;
      // A printable key clears the selected placeholder before inserting its
      // value. MathLive snapshots that short-lived empty cell separately.
      if (blankSnapshots.current.has(input.getValue('latex'))) {
        steppingPastBlank = true;
        try { input.executeCommand(command); }
        finally { steppingPastBlank = false; }
      }
      syncDraft(input);
    }

    input.addEventListener('beforeinput', recordBlank);
    input.addEventListener('undo-state-change', nativeHistory);
    return () => {
      input.removeEventListener('beforeinput', recordBlank);
      input.removeEventListener('undo-state-change', nativeHistory);
    };
  }, [change]);

  function edited(event) {
    const { inputType } = event.nativeEvent;
    if (inputType === 'historyUndo' || inputType === 'historyRedo') return;
    const input = event.currentTarget;
    const snapshots = blankSnapshots.current;
    const { cleared } = pendingBlankInput.current ?? {};
    pendingBlankInput.current = null;
    if (cleared !== undefined) {
      snapshots.add(cleared);
      if (snapshots.size > 32) snapshots.delete(snapshots.values().next().value);
    }
    snapshots.delete(input.getValue('latex'));
    syncDraft(input);
  }

  function syncDraft(input) {
    const value = input.getValue('latex');
    const tooLong = value.length > 6000;
    const incomplete = !tooLong && (visualMathSlotCount(value) || input.errors.length > 0);
    setInputIssue(tooLong ? 'long' : incomplete ? 'incomplete' : '');
    change(value, !tooLong && !incomplete);
  }

  function openMatrix() {
    setMatrixOpen(true);
    focusRows();
  }

  function closeMatrix() {
    setMatrixOpen(false);
    requestAnimationFrame(() => field.current?.focus());
  }

  function insertMatrix() {
    pendingMatrix.current = matrixMathChoice(matrix.rows, matrix.columns, matrix.environment);
    setMatrixOpen(false);
  }

  return <div className="latex-visual-math" onKeyDownCapture={(event) => {
    if (matrixOpen || isCompositionKey(event)) return;
    const input = field.current;
    const printable = event.target === input && event.key.length === 1 && !event.ctrlKey && !event.metaKey && !event.altKey;
    pendingBlankInput.current = printable && input.getValue(input.selection, 'latex') === '\\placeholder{}'
      ? { count: visualMathSlotCount(input.getValue('latex')) } : null;
    if (!(event.ctrlKey || event.metaKey) || event.code !== 'Space') return;
    event.preventDefault();
    event.stopPropagation();
    onSearch();
  }}>
    <div className="latex-visual-math-work" hidden={matrixOpen}>
      <math-field ref={field} aria-label={t('可视公式', 'Visual formula')} default-mode={inline ? 'inline-math' : 'math'}
        math-virtual-keyboard-policy="manual" onInput={edited} onPasteCapture={(event) => {
          const text = event.clipboardData.getData('text/plain');
          if (!text.includes('\\') || visualFormulaDraft(text) && visualMathCompatible(text)) return;
          event.preventDefault();
          event.stopPropagation();
          setInputIssue('paste');
        }} />
      <div className="latex-visual-work-controls">
        <Button className="latex-visual-keyboard-toggle" icon={Keyboard} aria-label={keyboardLabel} title={keyboardLabel}
          aria-pressed={showKeyboard} onClick={() => setKeyboardOpen(!keyboardOpen)}>
          <span>{keyboardLabel}</span>
        </Button>
        {remaining > 0 && <FormulaDraftNavigation remaining={remaining} move={(direction) => moveToBlank(field.current, direction)} />}
      </div>
      <div className="latex-visual-keyboard" ref={keyboardHost} hidden={!showKeyboard} theme="dark" />
    </div>
    <div className="latex-visual-structures" hidden={matrixOpen}>
      <div className="latex-math-palette" role="group" aria-label={t('可视公式结构', 'Visual formula structures')}>
        {quickMathChoices.map((choice) => <Button key={choice.id} title={t(choice.zh, choice.en)}
          aria-label={t(choice.zh, choice.en)} onMouseDown={(event) => event.preventDefault()}
          onClick={() => insert(choice)}>{choice.sample}</Button>)}
      </div>
      <div className="latex-matrix-tools">
        <Button icon={Grid2X2} aria-expanded={matrixOpen} aria-controls={matrixOpen ? matrixId : undefined}
          onClick={openMatrix}>{t('矩阵', 'Matrix')}</Button>
        {matrixActions}
      </div>
    </div>
    {matrixOpen && <fieldset className="latex-matrix-options" id={matrixId}>
      <legend>{t('矩阵设置', 'Matrix settings')}</legend>
      <div className="latex-form-row">
        <label>{t('行数', 'Rows')}
          <select ref={rowsField} value={matrix.rows} onChange={(event) => setMatrix({ ...matrix, rows: Number(event.target.value) })}>
            {matrixSizes.map((size) => <option key={size} value={size}>{size}</option>)}
          </select>
        </label>
        <label>{t('列数', 'Columns')}
          <select value={matrix.columns} onChange={(event) => setMatrix({ ...matrix, columns: Number(event.target.value) })}>
            {matrixSizes.map((size) => <option key={size} value={size}>{size}</option>)}
          </select>
        </label>
      </div>
      <label>{t('括号', 'Delimiters')}
        <select value={matrix.environment} onChange={(event) => setMatrix({ ...matrix, environment: event.target.value })}>
          {matrixFences.map(([value, zh, en]) => <option key={value} value={value}>{t(zh, en)}</option>)}
        </select>
      </label>
      <div className="latex-matrix-actions">
        <Button onClick={closeMatrix}>{t('返回公式', 'Back to formula')}</Button>
        <Button variant="primary" onClick={insertMatrix}>{t('插入矩阵', 'Insert matrix')}</Button>
      </div>
    </fieldset>}
    {inputIssue && <p className="error-text" role="status">{inputIssue === 'paste'
      ? t('请把这段内容粘贴到 LaTeX 源码中。', 'Paste this expression in LaTeX source.')
      : inputIssue === 'long' ? t('公式较长，请缩短后写回。', 'Shorten the formula before applying it.')
        : t('请填完公式中的空位。', 'Complete the empty parts of the formula.')}</p>}
  </div>;
}
