import { readPrintedPage } from '../pdf/text-accents.js';
import { literalSource, plainText, sourceCommands, sourcePoint, texGroup } from './authoring.js';
import { nativeTable } from './nativeTables.js';
import { printedTextBox, printedTextKey, printedTextRuns, printedTextSlices } from './printedText.js';
import { sameTypesetting } from './project.js';
import { pageTextLimit } from '../pdf/layout.js';
import { pdfTopLeftPoint } from '../pdf/viewport.js';
import { pdfLineRegions } from './synctex.js';

const numberCommands = new Set(['\\num', '\\qty', '\\numrange', '\\qtyrange']);
const decimal = /^-?\d{1,14}(?:[.,]\d{1,12})?$/u;
const scientific = /^([+-]?)(\d{0,14})([.,]\d{1,12})?[eEdD]([+-]?\d{1,4})$/u;
const numberPunctuation = /^[+−.,×·⋅∗*-]$/u;
const digitGroupGap = 0.28;

const printedInteger = '(?:' + String.raw`\d{1,3}(?:[ \t]+\d{3}){1,4}|\d{1,14}` + ')';
const printedFraction = '(?:' + String.raw`\d{3}(?:[ \t]+\d{3}){0,2}[ \t]+\d{1,3}|\d{1,12}` + ')';
const printedExponent = new RegExp(
  String.raw`(?<![\d.,])([+−-]?${printedInteger}(?:[.,]${printedFraction})?)[ \t]*([×·⋅∗*])[ \t]*10[ \t]*([+−-]?\d{1,4})(?!\d)`,
  'gu',
);
const completeScientificSpelling = new RegExp('^' + printedExponent.source + '$', 'u');
const exponentProducts = new Map([
  ['\\times', '×'], ['×', '×'], ['\\cdot', '·⋅'], ['·', '·⋅'], ['⋅', '·⋅'],
  ['\\ast', '∗*'], ['∗', '∗*'], ['*', '∗*'],
]);
const checkedNumberOptions = new Map([
  ['round-mode', ['none']], ['evaluate-expression', ['false']], ['drop-exponent', ['false']], ['exponent-to-prefix', ['false']],
  ['parse-numbers', ['true']], ['output-exponent-marker', ['']], ['print-unity-mantissa', ['true']],
  ['exponent-product', [...exponentProducts.keys()]], ['exponent-base', ['10']],
  ['exponent-mode', ['input', 'fixed', 'scientific', 'engineering']], ['fixed-exponent', null],
  ['output-decimal-marker', ['.', ',']], ['print-zero-integer', ['true']], ['zero-decimal-as-symbol', ['false']],
  ['group-separator', ['\\,', '\\thinspace', '', ' ']], ['digit-group-size', ['3']], ['digit-group-first-size', ['3']],
  ['digit-group-other-size', ['3']], ['final-digit-group-min-size', ['1', '2', '3']],
]);

function verifiedNumberOption(key, value) {
  if (key === 'fixed-exponent') return /^[+-]?\d{1,4}$/u.test(value) && Number(value) !== 0;
  return checkedNumberOptions.get(key).includes(value);
}

function authoredNumber(source) {
  if (decimal.test(source)) return { mantissa: source };
  const match = scientific.exec(source);
  if (!match || (!match[2] && !match[3])) return null;
  const [, sign, integer, fraction, exponent] = match;
  return { mantissa: sign + (integer || '0') + (fraction ?? ''), exponent: Number(exponent) };
}

function scientificValue(mantissa, exponent) {
  const unsigned = mantissa.replace(/^[+−-]/u, '').replace(/\s+/gu, '');
  const [whole, decimal = ''] = unsigned.split(/[.,]/u);
  const digits = whole + decimal;
  const first = digits.search(/[1-9]/u);
  if (first === -1) return '0';
  const sign = /^[−-]/u.test(mantissa) ? '-' : '';
  // Preserve the exact decimal value without converting the coefficient to a floating-point number.
  return sign + digits.slice(first).replace(/0+$/u, '') + 'e' + (exponent + whole.length - first - 1);
}

function textSize(item) {
  return Math.hypot(item.transform[0], item.transform[1]);
}

function separatesDigitRuns(page, previous, current) {
  const a = previous.transform && printedTextBox(previous, page.viewport, page.styles?.[previous.fontName]);
  const b = current.transform && printedTextBox(current, page.viewport, page.styles?.[current.fontName]);
  return !a || !b || !samePrintRow(a, b) || b.left < a.left || b.left - a.right > textSize(previous) * digitGroupGap;
}

function scientificSpellings(page) {
  if (page.scientificSpellings) return page.scientificSpellings;
  const spellings = new Map();
  const starts = new Map();
  const boundaries = new Set();
  const result = { spellings, starts, boundaries };
  page.scientificSpellings = result;
  const fragments = [];
  const potential = [];
  let length = 0;
  let previousDigit;
  for (const item of page.items) {
    const text = item.str.normalize('NFKC');
    const visible = text.trim();
    // A narrow gap may be either a digit group or a compact table cell boundary.
    if (previousDigit && /^\d/u.test(visible)) {
      if (separatesDigitRuns(page, previousDigit, item)) {
        fragments.push('\n');
        length++;
      } else {
        potential.push({ item, from: length + text.length - text.trimStart().length, offset: 0, left: previousDigit.str.trim() });
      }
    }
    for (const gap of text.matchAll(/(?<=\d)[ \t]+(?=\d)/gu)) {
      const left = text.slice(0, gap.index);
      potential.push({ item, from: length + gap.index + gap[0].length, offset: printedTextKey(left).length, left: left.trim() });
    }
    const fragment = text + (item.hasEOL ? '\n' : '');
    length += fragment.length;
    if (length > pageTextLimit) return result;
    fragments.push(fragment);
    if (item.hasEOL) previousDigit = undefined;
    else if (visible) previousDigit = /\d$/u.test(visible) ? item : undefined;
  }

  function remember([printed, mantissa, product, exponent]) {
    const value = scientificValue(mantissa, Number(exponent.replace('−', '-')));
    const key = printedTextKey(printed);
    const split = key.length - exponent.length;
    if (!spellings.has(value)) spellings.set(value, new Map());
    spellings.get(value).set(key, { text: key, split, product });
  }

  const text = fragments.join('');
  let split = 0;
  for (const match of text.matchAll(printedExponent)) {
    remember(match);
    const coefficientEnd = match.index + match[1].length;
    while (potential[split]?.from <= match.index) split++;
    while (potential[split]?.from < coefficientEnd) {
      const { item, from, offset, left } = potential[split++];
      const alternative = completeScientificSpelling.exec(text.slice(from, match.index + match[0].length));
      if (!alternative) continue;
      remember(alternative);
      if (!starts.has(item)) starts.set(item, new Map());
      starts.get(item).set(offset, left);
      if (!offset) boundaries.add(item);
    }
  }
  return result;
}

function numberSpellings({ mantissa, exponent, products }, scientific) {
  if (exponent === undefined) return [{ text: mantissa }];
  const observed = scientific.spellings.get(scientificValue(mantissa, exponent));
  const variants = observed ? [...observed.values()].filter(({ product }) => !products || products.includes(product)) : [];
  if (exponent === 0) variants.push({ text: mantissa.replace(/^\+/u, '') });
  return variants;
}

function numberOptions(group) {
  const entries = new Map();
  const source = group?.text ?? '';
  let start = 0;
  for (let cursor = 0; cursor <= source.length; cursor++) {
    const character = source[cursor];
    if (character === '\\') {
      cursor++;
      continue;
    }
    if (character === '{') {
      const value = texGroup(source, cursor);
      if (value) cursor = value.to - 1;
      continue;
    }
    if (character !== ',' && cursor < source.length) continue;
    const entry = source.slice(start, cursor);
    start = cursor + 1;
    const separator = entry.indexOf('=');
    const key = (separator < 0 ? entry : entry.slice(0, separator)).trim();
    if (!checkedNumberOptions.has(key) && key !== 'locale') continue;
    const raw = separator < 0 ? 'true' : entry.slice(separator + 1).trim();
    const value = texGroup(raw, 0);
    entries.delete(key);
    entries.set(key, value?.to === raw.length ? value.text.trim() : raw);
  }
  return entries;
}

function localExponentProducts(options) {
  const keys = [...options.keys()];
  if (keys.indexOf('exponent-product') <= keys.indexOf('locale')) return undefined;
  return exponentProducts.get(options.get('exponent-product'));
}

function inheritedNumberOptions(project, map) {
  const options = new Set();
  const paths = new Set([project.main, ...(map.inputs ?? map.lines.keys())]);
  for (const path of paths) {
    const source = project.files[path];
    if (typeof source !== 'string' || !/\\(?:sisetup|PassOptionsToPackage)\b/u.test(source)) continue;
    const code = literalSource(source);
    for (const { name, to } of sourceCommands(code)) {
      if (name !== 'sisetup' && name !== 'PassOptionsToPackage') continue;
      const group = texGroup(code, to);
      if (name === 'PassOptionsToPackage' &&
          (!group || !texGroup(code, group.to)?.text.split(',').some((pkg) => pkg.trim() === 'siunitx'))) continue;
      for (const [key, value] of numberOptions(group)) {
        if (checkedNumberOptions.has(key) && !verifiedNumberOption(key, value)) options.add(key);
      }
    }
  }
  return options;
}

function altersNumber(local, inherited) {
  for (const key of checkedNumberOptions.keys()) {
    if (local.has(key) ? !verifiedNumberOption(key, local.get(key)) : inherited.has(key)) return true;
  }
  return false;
}

function nearbyWords(source, before) {
  const text = plainText(source)?.trim();
  if (!text) return null;
  const words = text.split(/\s+/u);
  const edge = (before ? words.slice(-5) : words.slice(0, 5)).join(' ');
  const letters = Array.from(edge);
  const phrase = (before ? letters.slice(-36) : letters.slice(0, 36)).join('');
  return (phrase.match(/\p{L}/gu)?.length ?? 0) >= 4 ? phrase : null;
}

function previousTableNumber(files, path, line, offset) {
  const table = nativeTable(files, { path, line, from: offset });
  if (!table) return undefined;
  const [row, column] = table.selection;
  const cell = table.rows[row].cells.find((cell) => cell.column + cell.span === column && !cell.covered);
  return cell?.mode === 'text' && /^\d{1,14}$/u.test(cell.value) ? cell.value : undefined;
}

function repairLine(plan, anchor) {
  const source = plan.draft.files[anchor.path];
  if (typeof source !== 'string') return null;
  const { patch } = plan;
  const offset = anchor.offset + (anchor.path === plan.path && anchor.offset >= patch.to
    ? patch.insert.length - (patch.to - patch.from) : 0);
  if (source.slice(offset, offset + anchor.command.length) !== anchor.command) return null;
  const code = literalSource(source);
  if (code.slice(offset, offset + anchor.command.length) !== anchor.command) return null;
  let end = offset + anchor.command.length;
  const option = texGroup(code, end, '[', ']');
  if (option) end = option.to;
  const args = [];
  for (let index = 0; index < 4; ++index) {
    const group = texGroup(code, end);
    if (!group || group.to - offset > 4096) break;
    args.push(group.text.trim());
    end = group.to;
  }
  const { line } = sourcePoint(source, offset);
  const last = sourcePoint(source, end).line;
  if (last - line > 12) return null;
  const before = nearbyWords(code.slice(code.lastIndexOf('\n', offset - 1) + 1, offset), true);
  const nextBreak = code.indexOf('\n', end);
  const after = nearbyWords(code.slice(end, nextBreak === -1 ? code.length : nextBreak), false);
  const arity = anchor.command.endsWith('range') ? 2 : 1;
  const options = numberOptions(option);
  const products = localExponentProducts(options);
  const terms = numberCommands.has(anchor.command) ? args.slice(0, arity).map(authoredNumber) : [];
  const precedingCell = terms.some((term) => term && term.exponent !== undefined)
    ? previousTableNumber(plan.draft.files, anchor.path, line, offset) : undefined;
  const numbers = terms.length === arity && terms.every(Boolean) ? terms.map((term) => ({ ...term, products, precedingCell })) : [];
  return { path: anchor.path, line, lines: Array.from({ length: last - line + 1 }, (_, index) => line + index),
    numbers, options, context: [...new Set([anchor.command === '\\multirow' && nearbyWords(args[2] ?? '', false), before, after].filter(Boolean))] };
}

function bounds(boxes) {
  return { left: Math.min(...boxes.map(({ left }) => left)), top: Math.min(...boxes.map(({ top }) => top)),
    right: Math.max(...boxes.map(({ right }) => right)), bottom: Math.max(...boxes.map(({ bottom }) => bottom)) };
}

function samePrintRow(a, b) {
  return Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top) >
    Math.min(a.bottom - a.top, b.bottom - b.top) / 2;
}

function numberPunctuationOnRow(box, item, before, after) {
  const width = box.right - box.left;
  if (box.top !== box.bottom || width <= 0 || !numberPunctuation.test(printedTextKey(item.str))) return false;
  // A visible mathematical sign can have no vertical metrics in the PDF text content.
  return [before, after].some((neighbor) => neighbor && neighbor.bottom > neighbor.top &&
    neighbor.top <= box.top && box.top <= neighbor.bottom &&
    neighbor.left - width <= box.right && box.left <= neighbor.right + width);
}

function printedRow(parts, boxes, number) {
  const row = boxes.find((box) => box && box.top < box.bottom);
  return row && boxes.every((box, index) => box && (samePrintRow(row, box) ||
    number && numberPunctuationOnRow(box, parts[index], boxes[index - 1], boxes[index + 1])));
}

function attachedExponent(page, parts, boxes, boundary) {
  let first = 0;
  while (boundary > 0 && first < parts.length) boundary -= printedTextKey(parts[first++].str).length;
  if (boundary !== 0 || first === 0 || first === parts.length) return undefined;
  const exponent = parts.slice(first);
  if (!printedRow(parts.slice(0, first), boxes.slice(0, first), true) ||
      !printedRow(exponent, boxes.slice(first), true)) return undefined;
  const origin = (item) => pdfTopLeftPoint(page.viewport, item.transform[4], item.transform[5]).y;
  const base = parts[first - 1];
  const baseSize = textSize(base);
  const raisedY = origin(exponent[0]);
  const rise = origin(base) - raisedY;
  // The same flattened text can be baseline arithmetic or span two unrelated lines.
  if (rise < baseSize * 0.18 || rise > baseSize ||
      exponent.some((item) => textSize(item) >= baseSize || Math.abs(origin(item) - raisedY) > baseSize * 0.12)) return undefined;
  const adjacent = boxes.every((box, index) => {
    if (!index) return true;
    const previous = boxes[index - 1];
    const withinCoefficient = index < first && /\d$/u.test(printedTextKey(parts[index - 1].str)) &&
      /^\d/u.test(printedTextKey(parts[index].str));
    // Digit groups can share one PDF item or use thin gaps between boxes.
    const gap = withinCoefficient ? baseSize * digitGroupGap : baseSize;
    return box.left >= previous.left && Math.abs(box.left - previous.right) <= gap;
  });
  return adjacent ? exponent : undefined;
}

function phraseBoxes(page, phrase, number) {
  const { items, styles, viewport } = page;
  const scientific = number && phrase.exponent !== undefined ? scientificSpellings(page) : undefined;
  const variants = number ? numberSpellings(phrase, scientific) : [{ text: phrase }];
  const zeroPowerText = number && phrase.exponent === 0 ? items.map(({ str }) => printedTextKey(str)).join('') : '';
  const locations = new Map();
  for (const { text, split } of variants) {
    const matches = printedTextRuns(items, printedTextKey(text), { number, numberBoundaries: scientific?.boundaries, withOffsets: true });
    if (!matches) return [];
    for (const { parts, from, to, start, end } of matches) {
      if (!split && /^[×·⋅∗*]10/u.test(zeroPowerText.slice(to, to + 3))) continue;
      const boxes = parts.map((item) => item.transform && printedTextBox(item, viewport, styles?.[item.fontName]));
      const exponent = split ? attachedExponent(page, parts, boxes, start.offset + split) : undefined;
      if (split ? !exponent : !printedRow(parts, boxes, number)) continue;
      const box = bounds(boxes);
      if (box.left < 0 || box.top < 0 || box.right > viewport.width || box.bottom > viewport.height) continue;
      const key = [from, to, box.left, box.top, box.right, box.bottom].join(':');
      const previous = scientific?.starts.get(start.item)?.get(start.offset);
      const tentative = previous !== undefined && previous !== phrase.precedingCell;
      locations.set(key, { ...box, from, to, start, end, exponent: exponent ?? [], tentative });
    }
  }
  return [...locations.values()];
}

function scopedBoxes(sheets, terms, number) {
  return sheets.flatMap(({ page, marks, text }) => {
    const first = phraseBoxes(text, terms[0], number);
    const second = terms[1] ? phraseBoxes(text, terms[1], number) : [];
    const words = first.length && second.length ? text.items.map((item) => printedTextKey(item.str)).join('') : '';
    const nearby = terms.length === 1 ? first : first.flatMap((left) =>
      second.filter((right) => right.from >= left.to && right.from - left.to <= 80 &&
          samePrintRow(left, right) && right.left >= left.left && right.left - left.right <= 80 &&
          !/\p{N}/u.test(words.slice(left.to, right.from)))
        .map((right) => ({ ...bounds([left, right]), from: left.from, to: right.to, start: left.start, end: right.end,
          exponent: [...left.exponent, ...right.exponent], tentative: left.tentative || right.tentative })));
    const distinct = new Map();
    for (const box of nearby) {
      const { start, end, from, to, left, top, right, bottom, exponent, tentative } = box;
      if (!marks.some((mark) => samePrintRow(mark, box) && mark.left < right && mark.right > left)) continue;
      distinct.set([from, to, left, top, right, bottom].join(':'), { page, marks: [{ left, top, right, bottom }], start, end, exponent, tentative });
    }
    return [...distinct.values()];
  });
}

function passageWording(items, slices, exponent) {
  const raised = new Set(exponent);
  const segments = [];
  for (const { index, text, from, to } of slices ?? []) {
    const superscript = raised.has(items[index]);
    const fragment = text.slice(from, to);
    const last = segments.at(-1);
    if (last?.superscript === superscript) last.text += fragment;
    else segments.push({ text: fragment, superscript });
  }
  for (const segment of segments) segment.text = segment.text.replace(/\s+/gu, ' ');
  if (segments.length) {
    segments[0].text = segments[0].text.trimStart();
    segments.at(-1).text = segments.at(-1).text.trimEnd();
  }
  return { wording: segments.map(({ text }) => text).join(''), segments: exponent.length ? segments : undefined };
}

export async function locatePackageTrialPassages(plan, result, { pdf, total }, signal) {
  if (!sameTypesetting(plan.draft, result.project)) return [];
  const read = new Map();
  async function pageText(page) {
    if (!read.has(page)) {
      const source = await pdf.page(page);
      const text = await readPrintedPage(source);
      read.set(page, { ...text, items: text.items.filter((item) => typeof item.str === 'string'), viewport: source.getViewport({ scale: 1 }) });
    }
    signal.throwIfAborted();
    return read.get(page);
  }
  const findings = [];
  let inherited;
  for (const anchor of plan.anchors) {
    const finding = { status: 'unverified' };
    findings.push(finding);
    const location = repairLine(plan, anchor);
    if (!location || !location.numbers.length && !location.context.length) continue;
    const { path, line, lines, numbers, context } = location;
    const needsExponent = numbers.some(({ exponent }) => exponent !== undefined);
    if (needsExponent) {
      inherited ??= inheritedNumberOptions(plan.draft, result.map);
      if (altersNumber(location.options, inherited)) continue;
    }
    const regions = pdfLineRegions(result.map, path, lines);
    if (!regions.length || regions.length > 12 || regions.some(({ page }) => page < 1 || page > total)) continue;
    const sheets = [];
    for (const region of regions) sheets.push({ ...region, text: await pageText(region.page) });
    const value = numbers.length ? scopedBoxes(sheets, numbers, true) : [];
    if (value.length > 1) {
      finding.status = 'ambiguous';
      continue;
    }
    const contextMatches = value.length || needsExponent ? [] : context.map((phrase) => scopedBoxes(sheets, [phrase], false));
    const match = value[0] ?? contextMatches.find((matches) => matches.length === 1)?.[0];
    if (!match || match.tentative) {
      if (contextMatches.some((matches) => matches.length > 1)) finding.status = 'ambiguous';
      continue;
    }
    const { page, marks, start, end, exponent } = match;
    const items = read.get(page).items;
    const slices = printedTextSlices(items, start, end);
    const printed = passageWording(items, slices, exponent);
    if (exponent.length && !printed.wording) continue;
    finding.status = 'located';
    finding.position = { path, line, package: anchor.package, pages: [{ page, marks, slices, ...printed }],
      revealViewport: true, alignWideStart: true, focusViewport: true };
  }
  return findings;
}
