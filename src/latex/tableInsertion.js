import { assetInsertion, literalSource, longtableRowLimit, preparedTableRow, referenceDefinitions, sourceCommands, sourcePoint, sourceScope,
  tableColumnLimit, tableColumns, tableRowSource, tableRules, texEscape, texGroup } from './authoring.js';
import { nativeTable } from './nativeTables.js';
import { applySourcePatches, validateFiles } from './project.js';

export function documentLoadsBooktabs(project) {
  const source = project.files[project.main];
  if (typeof source !== 'string') return false;
  const code = literalSource(source);
  for (const { name, from, to } of sourceCommands(code)) {
    if (name !== 'begin' && name !== 'usepackage' && name !== 'RequirePackage') continue;
    const argument = texGroup(code, texGroup(code, to, '[', ']')?.to ?? to);
    const matches = name === 'begin' ? argument?.text === 'document' : argument?.text.split(',').some(part => part.trim() === 'booktabs');
    if (!matches) continue;
    const scope = sourceScope(code, from);
    if (scope && !scope.environments.length && !scope.braces && !scope.conditional && !scope.explicitGroups) return name !== 'begin';
  }
  return false;
}

export function repeatableTableRows(count, continued = '') {
  return Math.max(0, Math.min(count - 1, longtableRowLimit - count - Number(Boolean(texEscape(continued)))));
}

export function longtableSource(rows, options) {
  const columns = rows[0]?.length;
  if (!columns || columns > tableColumnLimit || rows.length > longtableRowLimit || rows.some((row) => row.length !== columns))
    throw new Error('Choose a rectangular table of up to ' + longtableRowLimit + ' rows and ' + tableColumnLimit + ' columns.');
  const { fit = true } = options;
  return renderLongtable(rows, columns, options, (row) => tableRowSource(row, fit));
}

export function longtableFromCells(rows, columns, options) {
  return renderLongtable(rows, columns, options, preparedTableRow);
}

function renderLongtable(rows, columns, { caption = '', label = '', repeat = 0, continued = '', fit = true, grid = false,
  booktabs = false, alignment, proportions }, renderRow) {
  if (!Number.isInteger(repeat) || repeat < 0 || repeat > repeatableTableRows(rows.length, continued))
    throw new Error('Choose how many initial rows to repeat while leaving at least one body row.');
  const title = texEscape(caption);
  if (label && !title) throw new Error('Add a caption before assigning a table reference key.');
  if (label && !/^[\w:.-]+$/.test(label)) throw new Error('Use a literal table reference key.');
  const continuation = texEscape(continued);
  if (rows.length + repeat + Number(Boolean(continuation)) > longtableRowLimit)
    throw new Error('Use fewer rows to leave room for a continuation notice.');
  const { top, middle, bottom } = tableRules(grid, booktabs);
  const header = [top, ...rows.slice(0, repeat).flatMap((row, index) => [
    renderRow(row), ...(grid || index === repeat - 1 ? [middle] : []),
  ])];
  const body = rows.slice(repeat).flatMap((row, index) => [
    renderRow(row), ...(grid && index < rows.length - repeat - 1 ? [middle] : []),
  ]);
  return ['\\begin{longtable}{' + tableColumns(columns, fit, grid, alignment, proportions) + '}',
    ...(title ? ['  \\caption{' + title + '}' + (label ? '\\label{' + label + '}' : '') + ' \\\\'] : []),
    ...header, '\\endfirsthead',
    ...header, '\\endhead',
    continuation ? middle : bottom, ...(continuation ? ['  \\multicolumn{' + columns + '}{r}{' + continuation + '} \\\\'] : []), '\\endfoot',
    bottom, '\\endlastfoot',
    ...body, '\\end{longtable}'].join('\n');
}

export function fullWidthLongtable(source) {
  return '\\onecolumn\n' + source + '\n\\twocolumn';
}

export function longtableColumnError(problem, path, first, last) {
  return problem?.path === path && problem.line >= first && problem.line <= last &&
    /longtable not in (?:1|one)-column mode/i.test(problem.message);
}

export function longtableInsertion(project, location, rows, options, additions = {}, fullWidth = false, sourceNote = '') {
  const { label, repeat = 0, continued = '' } = options;
  const occupied = label && referenceDefinitions(project.files).find(({ kind, name }) => kind === 'ref' && name === label);
  if (occupied) {
    throw Object.assign(new Error('This reference key already exists.'), { code: 'table-key', location: occupied });
  }
  const source = [sourceNote, longtableSource(rows, options)].filter(Boolean).join('\n');
  const snippet = fullWidth ? fullWidthLongtable(source) : source;
  const change = assetInsertion(project, location, snippet, 'longtable');
  const { path, line, changes } = change;
  const files = applySourcePatches({ ...project.files, ...additions }, changes);
  validateFiles(files);
  const table = nativeTable(files, { path, line: line + Number(fullWidth) + Number(Boolean(sourceNote)) });
  if (!table || table.rows.length !== rows.length + repeat + Number(Boolean(texEscape(continued)))) {
    throw new Error('This table is too large to reopen in the grid. Shorten its cells or choose fewer rows.');
  }
  const start = table.rows[0];
  const focus = { path, ...sourcePoint(files[path], start.cells[0].from) };
  return {
    ...change, focus, additions, snippet, sourceNote, fullWidth, current: project, draft: { ...project, files }, undoPath: path,
    last: table.last, printedLines: [...new Set(table.rows.map(({ from }) => sourcePoint(files[path], from).line))],
  };
}
