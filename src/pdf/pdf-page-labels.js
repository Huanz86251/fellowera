import { labelAt } from '@embedpdf/engine-core';

export const pageLabelStyles = new Map([
  ['decimal', 'D'], ['lowerRoman', 'r'], ['upperRoman', 'R'], ['lowerLetters', 'a'], ['upperLetters', 'A'], [null, ''],
]);
export const standardPageLabels = Object.freeze([{ firstPage: 0, style: 'decimal', prefix: '', firstNumber: 1 }]);
export const pageLabelSectionLimit = 50_000;
const lastDecimal = 999_999_999;

function maxNumber(style) {
  if (style.endsWith('Roman')) return 3999;
  if (style.endsWith('Letters')) return 26 * 256;
  return lastDecimal;
}

export function pageLabelAt(sections, page) {
  let start = 0, end = sections.length - 1;
  while (start < end) {
    const middle = Math.ceil((start + end) / 2);
    if (sections[middle].firstPage < page) start = middle;
    else end = middle - 1;
  }
  return sections[start];
}

export function formatPageLabel(section, page) {
  return labelAt([section], page - 1) ?? '';
}

export function validPageLabelSections(sections, pages) {
  return Array.isArray(sections) && sections.length > 0 && sections.length <= pageLabelSectionLimit && sections[0]?.firstPage === 0 &&
    sections.every((rule, index) => {
      const { firstPage, style, prefix, firstNumber } = rule ?? {};
      return Number.isInteger(firstPage) && firstPage > (sections[index - 1]?.firstPage ?? -1) && firstPage < pages &&
        pageLabelStyles.has(style) && typeof prefix === 'string' && prefix.length <= 4096 &&
        Number.isInteger(firstNumber) && firstNumber >= 1 && (style === null ||
          firstNumber + (sections[index + 1]?.firstPage ?? pages) - firstPage - 1 <= maxNumber(style));
    });
}

function alignSection(rule, firstPage) {
  return { ...rule, firstPage, firstNumber: rule.style === null ? 1 : rule.firstNumber + firstPage - rule.firstPage };
}

export function projectPageLabelSections(sections, mapping) {
  const physical = isPhysicalPageLabels(sections);
  return mapping.map(({ from, to }) => physical ? alignSection(standardPageLabels[0], to) :
    { ...alignSection(pageLabelAt(sections, from), from - 1), firstPage: to });
}

export function compactPageLabelSections(sections) {
  return sections.filter((rule, index) => {
    if (!index) return true;
    const previous = alignSection(sections[index - 1], rule.firstPage);
    return previous.style !== rule.style || previous.prefix !== rule.prefix || previous.firstNumber !== rule.firstNumber;
  });
}

export function insertPageLabelSection(sections, pages, offset, count, prefix) {
  if (!validPageLabelSections(sections, pages) || !Number.isInteger(offset) || offset < 0 || offset > pages ||
      !Number.isInteger(count) || count < 1) throw new Error('The new pages do not have a valid place in the label sequence.');
  const before = sections.filter((section) => section.firstPage < offset);
  const after = sections.filter((section) => section.firstPage >= offset);
  if (offset < pages && after[0]?.firstPage !== offset) {
    after.unshift(alignSection(pageLabelAt(sections, offset + 1), offset));
  }
  return [...before, { firstPage: offset, style: 'decimal', prefix, firstNumber: 1 },
    ...after.map((section) => ({ ...section, firstPage: section.firstPage + count }))];
}

export function editPageLabelRange(sections, pages, range) {
  const { first, last, style, prefix, start } = range;
  if (!Number.isInteger(first) || !Number.isInteger(last) || first < 1 || last < first || last > pages) return { error: 'range' };
  let next;
  if (style === 'physical') next = alignSection(standardPageLabels[0], first - 1);
  else if (style === 'continue') {
    if (first === 1) return { error: 'preceding' };
    next = alignSection(pageLabelAt(sections, first - 1), first - 1);
  } else {
    const native = style === 'prefix' ? null : style;
    if (!pageLabelStyles.has(native) || typeof prefix !== 'string' || prefix.length > 160 ||
        /[\u0000-\u001f\u007f]/u.test(prefix) || style === 'prefix' && !prefix.trim()) return { error: 'prefix' };
    next = { firstPage: first - 1, style: native, prefix: prefix.normalize('NFC'), firstNumber: native === null ? 1 : start };
  }
  const remaining = sections.filter((rule) => rule.firstPage >= last);
  if (last < pages && remaining[0]?.firstPage !== last) remaining.unshift(alignSection(pageLabelAt(sections, last + 1), last));
  const combined = [...sections.filter((rule) => rule.firstPage < first - 1), next, ...remaining];
  if (!validPageLabelSections(combined, pages)) return { error: 'number' };
  return { sections: compactPageLabelSections(combined) };
}

export function isPhysicalPageLabels(sections) {
  return sections.every(({ firstPage, style, prefix, firstNumber }) => style === 'decimal' && prefix === '' && firstNumber === firstPage + 1);
}
