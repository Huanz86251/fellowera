import { PDFDict, PDFName, PDFNumber } from 'pdf-lib';
import { contentOperations as readContentOperations } from './content-stream.js';
import { LayerCleanupError, isOptionalLayer } from './layer-state.js';
import { pdfTextAdvance } from './layer-text.js';

const name = PDFName.of;
const pathBuild = new Set(['m', 'l', 'c', 'v', 'y', 'h', 're']);
const pathEnd = new Set(['S', 's', 'f', 'F', 'f*', 'B', 'B*', 'b', 'b*', 'n']);
const strokePath = new Set(['S', 's', 'B', 'B*', 'b', 'b*']);
const fillPath = new Set(['f', 'F', 'f*', 'B', 'B*', 'b', 'b*']);
const textPaint = new Set(['Tj', 'TJ', "'", '"']);
const strokeColor = new Set(['CS', 'SC', 'SCN', 'G', 'RG', 'K']);
const fillColor = new Set(['cs', 'sc', 'scn', 'g', 'rg', 'k']);
const stateOperators = new Set(['cm', 'w', 'J', 'j', 'M', 'd', 'ri', 'i', 'BX', 'EX', 'Tz', 'TL', 'Ts', 'd0', 'd1']);
const alternateTextKeys = ['ActualText', 'Alt', 'E'].map(name);

export function contentOperations(content, comments) {
  return readContentOperations(content, comments, LayerCleanupError);
}

function simpleName(token) {
  return token?.value.startsWith('/') ? name(token.value.slice(1)) : null;
}

function numeric(token) {
  const value = Number(token?.value);
  return token?.value && Number.isFinite(value) ? value : undefined;
}

function formatted(value) {
  return value.toFixed(9).replace(/\.?0+$/u, '');
}

export function layerContentEdits(content, { resolve, use, visible, form, initial, tagged }) {
  const edits = [];
  const comments = [];
  const graphics = [];
  const marks = [];
  const path = [];
  let state = { font: null, size: null, charSpace: 0, wordSpace: 0, renderMode: 0,
    strokePattern: false, fillPattern: false, softMask: false, ...initial };
  let textObject = false;
  let unresolvedText = false;
  let clipping = false;

  for (const op of contentOperations(content, comments)) {
    const { value, operands, start, end } = op;
    const drop = (replacement = '') => edits.push([start, end, replacement]);
    const parent = marks.at(-1);
    const hidden = parent?.hidden ?? false;
    const propertyKey = simpleName(operands[1]);
    const property = propertyKey && ['BDC', 'DP'].includes(value) ? resolve('Properties', propertyKey) : null;
    if (value === 'BDC' || value === 'BMC' || value === 'DP' || value === 'MP') {
      const optionalTag = simpleName(operands[0]) === name('OC');
      const optional = optionalTag && isOptionalLayer(property);
      if (optionalTag && !optional && propertyKey && !property) {
        throw new LayerCleanupError('An optional-content property was not found in its resource dictionary.');
      }
      if (isOptionalLayer(property) && !optional || optionalTag &&
        operands[1]?.value === '<<' && operands.some(({ value }) => value === '/OCG' || value === '/OCMD')) {
        throw new LayerCleanupError('The file uses a nonstandard optional-content marker.');
      }
      const insideHidden = hidden || optional && !visible(property);
      const inline = operands[1]?.value === '<<';
      const actualText = alternateTextKeys.some((key) => property?.has?.(key) ||
        inline && operands.some((token) => simpleName(token) === key));
      const structure = tagged && (property?.has?.(name('MCID')) || inline && operands.some(({ value }) => value === '/MCID'));
      const shared = parent?.shared || structure || actualText;
      if (insideHidden && (parent?.shared || structure)) throw new LayerCleanupError('Hidden drawing commands are linked to accessibility text or structure tags.');
      if (propertyKey && property) use('Properties', propertyKey, optional || insideHidden);
      const eraseMark = optional || insideHidden;
      if (eraseMark) drop();
      if (value === 'BDC' || value === 'BMC') marks.push({ hidden: insideHidden, eraseMark, shared: !insideHidden && shared });
      continue;
    }
    if (value === 'EMC') {
      if (!parent) throw new LayerCleanupError('An optional marked-content section is unbalanced.');
      if (marks.pop().eraseMark) drop();
      continue;
    }
    if (value === 'q') {
      graphics.push(state);
      state = { ...state };
    } else if (value === 'Q') {
      if (!graphics.length) throw new LayerCleanupError('A layered graphics state is unbalanced.');
      state = graphics.pop();
    } else if (value === 'BT' || value === 'ET') {
      if (textObject === (value === 'BT')) throw new LayerCleanupError('A layered text object is unbalanced.');
      textObject = value === 'BT';
      unresolvedText = false;
    } else if (value === 'Tm' || value === 'Td' || value === 'TD' || value === 'T*') unresolvedText = false;
    else if (value === 'Tf') { state.font = resolve('Font', simpleName(operands[0])); state.size = numeric(operands[1]); }
    else if (value === 'Tc') state.charSpace = numeric(operands[0]);
    else if (value === 'Tw') state.wordSpace = numeric(operands[0]);
    else if (value === 'Tr') state.renderMode = numeric(operands[0]);
    else if (strokeColor.has(value) || fillColor.has(value)) {
      const pattern = ['SCN', 'scn'].includes(value) && Boolean(simpleName(operands.at(-1)));
      if (hidden && pattern) throw new LayerCleanupError('A hidden section selects a pattern that may be needed by visible content.');
      state[strokeColor.has(value) ? 'strokePattern' : 'fillPattern'] = pattern;
    } else if (value === 'gs') {
      const settings = resolve('ExtGState', simpleName(operands[0]));
      const font = settings instanceof PDFDict && settings.lookup(name('Font'));
      if (font?.lookup) {
        state.font = font.lookup(0);
        const size = font.lookup(1);
        state.size = size instanceof PDFNumber ? size.asNumber() : undefined;
      }
      if (settings?.has?.(name('SMask'))) {
        state.softMask = settings.lookup(name('SMask')) !== name('None');
        if (hidden && state.softMask) throw new LayerCleanupError('A hidden section introduces a transparency mask.');
      }
    } else if (textPaint.has(value)) {
      let movement = '';
      if (value === '"') {
        state.wordSpace = numeric(operands[0]);
        state.charSpace = numeric(operands[1]);
        if (![state.wordSpace, state.charSpace].every(Number.isFinite)) throw new LayerCleanupError('A layered text spacing value is invalid.');
        movement = `${formatted(state.wordSpace)} Tw ${formatted(state.charSpace)} Tc T* `;
      } else if (value === "'") movement = 'T* ';
      if (movement) unresolvedText = false;
      if (hidden) {
        if (!textObject || !Number.isFinite(state.renderMode) || state.renderMode >= 4) {
          throw new LayerCleanupError('Hidden text contributes to a clipping path that cannot be cleared safely.');
        }
        if ([0, 1, 2].includes(state.renderMode) && (state.softMask ||
          state.fillPattern && state.renderMode !== 1 || state.strokePattern && state.renderMode !== 0)) {
          throw new LayerCleanupError('Hidden text uses a pattern or mask that could not be removed safely.');
        }
        const advance = pdfTextAdvance(content, value === '"' ? operands.slice(2) : operands, state);
        unresolvedText ||= advance === undefined;
        drop(movement + (advance === undefined || !advance ? '' : `[${formatted(-advance)}] TJ`));
      } else if (unresolvedText) {
        throw new LayerCleanupError('Visible text depends on hidden glyphs whose placement could not be preserved.');
      }
    } else if (pathBuild.has(value)) path.push([start, end, '']);
    else if (value === 'W' || value === 'W*') clipping = true;
    else if (pathEnd.has(value)) {
      if (hidden) {
        if (clipping) throw new LayerCleanupError('Hidden paths contribute to clipping that cannot be cleared safely.');
        if (value !== 'n' && (state.softMask || state.fillPattern && fillPath.has(value) || state.strokePattern && strokePath.has(value))) {
          throw new LayerCleanupError('A hidden path uses a pattern or mask that could not be removed safely.');
        }
        edits.push(...path);
        drop();
      }
      path.length = 0;
      clipping = false;
    } else if (value === 'Do' || value === 'sh') {
      const kind = value === 'Do' ? 'XObject' : 'Shading';
      const key = simpleName(operands[0]);
      const target = resolve(kind, key);
      const association = target?.dict?.get(name('OC'));
      const hide = hidden || association && !visible(association);
      if (key && target) use(kind, key, Boolean(hide));
      if (hide) {
        if (state.softMask) throw new LayerCleanupError('A hidden object uses a transparency mask.');
        drop();
      } else if (value === 'Do' && target?.dict?.get(name('Subtype')) === name('Form')) form(target, state);
    } else if (value === 'BI') {
      if (hidden) {
        if (state.softMask || state.fillPattern) throw new LayerCleanupError('A hidden inline image uses a pattern or mask.');
        drop();
      }
    } else if (hidden && !stateOperators.has(value)) {
      throw new LayerCleanupError('A hidden section contains an unrecognized drawing command.');
    }
  }
  if (marks.length || graphics.length || textObject || clipping) throw new LayerCleanupError('The PDF has an unbalanced layered content stream.');
  if (!edits.length) return null;
  const ordered = [...edits, ...comments].sort((a, b) => a[0] - b[0]);
  const ranges = [];
  for (const edit of ordered) {
    const previous = ranges.at(-1);
    if (!previous || edit[0] >= previous[1]) ranges.push(edit);
    else if (edit[1] > previous[1]) throw new LayerCleanupError('Overlapping PDF content edits could not be verified.');
  }
  return ranges;
}
