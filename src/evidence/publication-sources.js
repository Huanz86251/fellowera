import { address } from '../spreadsheet/cells.js';
import { validOriginalWorkbookFormula, workbookFormulaCell } from './evidence-archive.js';

export function publicationPdfSource({ target, fileName }) {
  const { page, revision, quote, bounds, rectangles, ref } = target;
  return { kind: 'pdf', name: fileName, page, revision, quote,
    ...(bounds && rectangles?.length && { position: { bounds, rectangles, ...(ref && { ref }) } }) };
}

export async function withPublicationCrop(source, captureCrop, signal) {
  let crop;
  if (source?.kind === 'pdf' && source.position && captureCrop) {
    crop = await captureCrop(signal).catch(() => null);
  }
  signal.throwIfAborted();
  return crop ? { ...source, crop } : source;
}

function publicationWorkbookCell(cell, location, reference) {
  const value = (cell?.text ?? '').slice(0, 230);
  const scoped = typeof cell?.formula === 'string' && workbookFormulaCell(location, reference) === reference;
  if (!scoped) return { cell: reference, value };
  return { cell: reference, value, ...(validOriginalWorkbookFormula(cell.formula) && { originalFormula: cell.formula }),
    ...(typeof cell.raw === 'string' && cell.issue === false && { usedFormulaCache: true }) };
}

export function publicationSource(entry, excerpt, t) {
  const { target, rows, left, dimensions, capture } = entry;
  if (excerpt?.target.quote) return publicationPdfSource(excerpt);
  if (target?.kind === 'workbook' && rows?.length && !dimensions) {
    return { kind: 'workbook', name: target.name, revision: target.revision, sheet: target.sheet.name,
      range: target.range, sourceRows: rows.length, sourceColumns: rows[0].cells.length,
      rows: rows.slice(0, 2).map(({ row, cells }) => cells.slice(0, 12).map((cell, index) =>
        publicationWorkbookCell(cell, target, address(row, left + index)))) };
  }
  if (capture?.excerpt) return { kind: 'web', name: capture.title, url: capture.url, quote: capture.excerpt.slice(0, 4000),
    accessedAt: capture.accessedAt, variant: capture.variant };
  if (entry.row?.result) {
    const { key, inputs, steps, result } = entry.row;
    return { kind: 'calculation', name: t('计算结果', 'Calculation'), key, result,
      inputs: inputs.map(({ id, location, text, raw, exact, unit, formula, measure }) => {
        const cell = !measure && validOriginalWorkbookFormula(formula) && workbookFormulaCell(location);
        return { id, ...(location && { location: cell ? { ...location, range: cell } : location }),
          value: (text ?? raw ?? '').slice(0, 230), exact, unit, ...(!measure && typeof formula === 'string' && { usedFormulaCache: true }),
          ...(cell && { originalFormula: formula }), ...(measure && { measure }) };
      }),
      steps: steps.map(({ id, op, args, exact, unit }) => ({ id, op, args, exact, unit })) };
  }
  return null;
}

function formulaDetails({ originalFormula, usedFormulaCache }, cell, t) {
  return [
    originalFormula && [cell, t('原始 Excel 公式', 'Original Excel formula'), originalFormula].join(' · '),
    usedFormulaCache && [cell, t('使用公式缓存', 'Used a formula cache')].join(' · '),
  ].filter(Boolean);
}

export function describePublicationSource(source, t) {
  if (!source) return { label: t('证据待核对', 'Evidence needs review'),
    lines: [t('未附有定位的出处。', 'No located source is attached.')] };
  if (source.kind === 'pdf') {
    const label = source.name + ' · ' + t('第 {page} 页', 'page {page}', { page: source.page });
    return { label, lines: [source.selectedBy === 'reviewer' ?
      t('审阅者选取的原文', 'Passage selected by the reviewer') : t('原文', 'Source passage'), source.quote, label, source.revision] };
  }
  if (source.kind === 'workbook') {
    const label = source.name + ' · ' + source.sheet + '!' + source.range;
    return { label, lines: [label, source.revision,
      ...source.rows.map((row) => row.map(({ cell, value }) => cell + ' = ' + value).join(' | ')),
      ...source.rows.flatMap((row) => row.flatMap((entry) => formulaDetails(entry, entry.cell, t))),
      ...(source.sourceRows > 2 || source.sourceColumns > 12 ? [t('附有表格片段', 'Worksheet excerpt included')] : [])] };
  }
  if (source.kind === 'web') return { label: source.name, lines: [source.quote, source.url, source.accessedAt, source.variant].filter(Boolean) };
  const { display, exact: resultExact } = source.result;
  return { label: source.name + ' · ' + display,
    lines: [...source.inputs.flatMap((input) => {
      const { id, location, value, exact, unit } = input;
      const exactValue = value && exact && value !== exact ? t('精确值', 'Exact value') + ' ' + exact : '';
      return [
        [id, location && location.name + ' · ' + (location.sheet.name ?? location.sheet) + '!' + location.range,
          value || exact, unit, exactValue].filter(Boolean).join(' · '),
        ...(location?.revision ? [location.revision] : []),
        ...formulaDetails(input, location?.range ?? id, t),
      ];
    }),
    ...source.steps.map(({ id, op, args, exact }) => id + ' = ' + op + '(' + args.join(', ') + ') → ' + exact),
    display,
    ...(resultExact && resultExact !== display ? [t('精确结果', 'Exact result') + ' ' + resultExact] : [])] };
}
