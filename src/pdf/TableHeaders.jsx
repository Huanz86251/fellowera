import { useId, useMemo, useState } from 'react';
import { ArrowRight, CircleAlert, Rows3 } from 'lucide-react';
import { useLanguage } from '../shared/locale.jsx';
import { Button, number, Segmented, useFocusRequest } from '../shared/ui.jsx';
import { tableHeaderLookup, taggedTableRelations } from './preflight-table-grid.js';

const rowWindow = 12;
const onPage = (cell, page) => cell.page === page || cell.places.some((place) => place.page === page);
const needsReview = (relation, cell) => relation?.missing || relation?.unresolved.length || cell.invalidScope;

export function tableCellAddress(cell, t) {
  const row = number(cell.row + 1), column = number(cell.column + 1);
  return t('第 ' + row + ' 行，第 ' + column + ' 列', 'Row ' + row + ', column ' + column);
}

export function useTableHeaderView(config, edits) {
  const { records = [], view, update } = config ?? {};
  const table = records.find(({ path }) => path === view?.table) ??
    records.find(({ pages }) => pages.includes(view?.page)) ?? records[0];
  const original = Boolean(view?.original);
  const cells = useMemo(() => table?.cells.map((cell) => {
    const draft = !original && edits.cellDrafts.get(cell.path);
    return draft ? { ...cell, ...draft, invalidScope: draft.scope ? false : cell.invalidScope } : cell;
  }) ?? [], [table, original, edits.cellDrafts]);
  const relations = useMemo(() => table ? taggedTableRelations(table, cells) : null, [table, cells]);
  if (!table) return null;
  const page = table.pages.includes(view.page) ? view.page : table.pages[0];
  const selected = cells.find((cell) => cell.path === view.cell) ??
    cells.find((cell) => onPage(cell, page) && needsReview(relations.get(cell.path), cell)) ??
    cells.find((cell) => onPage(cell, page)) ?? cells[0];
  const choose = (cell) => update((state) => ({ ...state, table: table.path, cell: cell.path,
    page: onPage(cell, state.page) ? state.page : cell.page ?? state.page }));
  const choosePage = (page) => update((state) => ({ ...state, table: table.path, page, cell: null }));
  const chooseTable = (path) => update((state) => ({ ...state, table: path, cell: null, page: records.find((entry) => entry.path === path).pages[0] }));
  return { records, table, page, cells, selected, choose, choosePage, chooseTable, original, relations,
    setOriginal: (original) => update((state) => ({ ...state, original })) };
}

function cellDescription(cell, snippets, t) {
  return snippets?.[cell.path] || cell.title || tableCellAddress(cell, t);
}

function describeRole(cell, t) {
  if (cell.role === 'TD') return t('数据格', 'Data cell');
  if (cell.scope === 'Column') return t('列表头', 'Column header');
  if (cell.scope === 'Row') return t('行表头', 'Row header');
  if (cell.scope === 'Both') return t('行列表头', 'Row and column header');
  return t('表头 · 方向待定', 'Header · direction unset');
}

function TableCellGrid({ model, snippets }) {
  const { t } = useLanguage();
  const { table, cells, selected, choose, relations } = model;
  const [activeCell, focusCell] = useFocusRequest();
  const start = Math.floor(selected.row / rowWindow) * rowWindow;
  const end = Math.min(table.rowCount, start + rowWindow);
  const rows = Array.from({ length: end - start }, () => []);
  for (const cell of cells) {
    const row = Math.max(cell.row, start);
    if (row < end && cell.row + cell.rowSpan > start) rows[row - start].push(cell);
  }
  const linked = new Set(relations.get(selected.path)?.related);
  const at = (row, column) => cells.find((cell) => cell.row <= row && row < cell.row + cell.rowSpan &&
    cell.column <= column && column < cell.column + cell.colSpan);

  function navigate(event, cell) {
    const positions = {
      ArrowUp: [cell.row - 1, cell.column], ArrowDown: [cell.row + cell.rowSpan, cell.column],
      ArrowLeft: [cell.row, cell.column - 1], ArrowRight: [cell.row, cell.column + cell.colSpan],
      Home: [cell.row, 0], End: [cell.row, table.columns - 1],
    };
    const point = positions[event.key];
    if (!point) return;
    event.preventDefault();
    const next = at(...point);
    if (next && next !== cell) { choose(next); focusCell(); }
  }

  return <>
    <div className="table-header-grid-frame">
      <table className="table-header-grid" role="grid" aria-label={t('表格单元格', 'Table cells')}
        aria-rowcount={table.rowCount} aria-colcount={table.columns}>
        <tbody>{rows.map((row, index) => <tr role="row" aria-rowindex={start + index + 1} key={start + index}>
          {row.sort((a, b) => a.column - b.column).map((cell) => {
            const active = cell.path === selected.path;
            const span = Math.min(cell.row + cell.rowSpan, end) - Math.max(cell.row, start);
            const issue = Boolean(needsReview(relations.get(cell.path), cell));
            const text = snippets?.[cell.path] || cell.title;
            const caption = [tableCellAddress(cell, t), text, describeRole(cell, t),
              issue && t('待复核', 'Needs review')].filter(Boolean).join(' · ');
            return <td key={cell.path} role="gridcell" aria-selected={active} aria-colindex={cell.column + 1}
              rowSpan={span} colSpan={cell.colSpan} data-header={cell.role === 'TH'} data-linked={linked.has(cell.path)}
              data-issue={issue}>
              <button type="button" ref={active ? activeCell : undefined} tabIndex={active ? 0 : -1}
                aria-label={caption} title={text || undefined}
                onClick={() => choose(cell)} onKeyDown={(event) => navigate(event, cell)}>
                <span dir="auto">{cellDescription(cell, snippets, t)}</span>
                {issue && <CircleAlert size={13} aria-hidden="true" />}
              </button>
            </td>;
          })}
        </tr>)}</tbody>
      </table>
    </div>
    {table.rowCount > rowWindow && <div className="table-header-window">
      <span className="muted">{t('第 ' + number(start + 1) + '–' + number(end) + ' 行', 'Rows ' + number(start + 1) + '–' + number(end))}</span>
      <Button disabled={!start} onClick={() => choose(at(start - 1, 0))}>{t('上一组', 'Previous rows')}</Button>
      <Button disabled={end >= table.rowCount} onClick={() => choose(at(end, 0))}>{t('下一组', 'Next rows')}</Button>
    </div>}
  </>;
}

function CellChoices({ cells, page, snippets, checked, toggle, searchLabel, empty }) {
  const { t } = useLanguage();
  const [query, setQuery] = useState('');
  const [limit, setLimit] = useState(32);
  const sought = query.trim().toLocaleLowerCase();
  const filtered = cells.filter((cell) => [cellDescription(cell, snippets, t), tableCellAddress(cell, t), cell.identityLabel]
    .some((text) => text?.toLocaleLowerCase().includes(sought)));
  return <>
    {(cells.length > 8 || query) && <input type="search" value={query} aria-label={searchLabel}
      placeholder={t('按文字或单元格位置搜索', 'Search by text or cell location')}
      onChange={(event) => { setQuery(event.target.value); setLimit(32); }} />}
    <div className="table-header-options">{filtered.slice(0, limit).map((cell) => {
      const address = tableCellAddress(cell, t);
      const elsewhere = cell.page && cell.page !== page;
      const location = elsewhere ? t('第 ' + number(cell.page) + ' 页', 'Page ' + number(cell.page)) + ' · ' + address : address;
      return <label key={cell.path} title={location}>
        <input type="checkbox" aria-description={location} checked={checked.has(cell.path)}
          onChange={(event) => toggle(cell, event.target.checked)} />
        <span dir="auto">{cellDescription(cell, snippets, t)}
          {elsewhere && <small className="table-header-option-page" aria-hidden="true">{location}</small>}
        </span>
      </label>;
    })}</div>
    {filtered.length > limit && <Button onClick={() => setLimit((count) => count + 32)}>{t('显示更多', 'Show more')}</Button>}
    {!filtered.length && <p className="muted">{empty}</p>}
  </>;
}

function LinkMoreCells({ cells, page, snippets, onApply }) {
  const { t } = useLanguage();
  const [selected, setSelected] = useState(() => new Set());
  const targets = cells.filter(({ path }) => selected.has(path));
  return <details>
    <summary>{t('将这些表头关联到其他格', 'Link these headers to more cells')}</summary>
    <CellChoices cells={cells} page={page} snippets={snippets} checked={selected} searchLabel={t('查找要关联的格', 'Find a cell to link')}
      empty={t('没有符合条件的数据格。', 'No available data cells match.')}
      toggle={(cell, checked) => setSelected((prior) => {
        const next = new Set(prior);
        if (checked) next.add(cell.path);
        else next.delete(cell.path);
        return next;
      })} />
    <Button disabled={!targets.length} onClick={() => { onApply(targets); setSelected(new Set()); }}>
      {targets.length ? t('关联 ' + number(targets.length) + ' 个选中的格', 'Link ' + number(targets.length) +
        (targets.length === 1 ? ' selected cell' : ' selected cells')) :
        t('关联选中的格', 'Link selected cells')}
    </Button>
  </details>;
}

function dependentCells(relations, path) {
  const dependents = new Map();
  for (const [source, { assigned }] of relations) {
    for (const target of assigned) {
      if (!dependents.has(target)) dependents.set(target, []);
      dependents.get(target).push(source);
    }
  }
  const visited = new Set([path]);
  for (const cell of visited) {
    for (const dependent of dependents.get(cell) ?? []) visited.add(dependent);
  }
  return visited;
}

function LinkedHeaders({ model, snippets, editable, change, applyLinks, dependents }) {
  const { t } = useLanguage();
  const [linksHeading, focusLinks] = useFocusRequest();
  const { selected, choose, cells, page, relations } = model;
  const { assigned, related, unresolved } = relations.get(selected.path);
  const checked = new Set(assigned);
  const names = new Map(cells.map((cell) => [cell.path, cell]));
  const findHeader = tableHeaderLookup(cells);
  const candidates = cells.filter((cell) => cell.role === 'TH' && cell.path !== selected.path &&
    (cell.identity || cell.canAssignIdentifier) && (!dependents.has(cell.path) || checked.has(cell.path)));
  const available = cells.filter((cell) => cell.path !== selected.path && cell.role === 'TD' && cell.editable && cell.headers === null);

  function toggle(cell, enabled) {
    const headers = (selected.headers ?? []).filter((link) => !unresolved.includes(link) && findHeader(link)?.path !== cell.path);
    if (enabled) headers.push(cell.identity ? { key: cell.identity, label: cell.identityLabel } : { path: cell.path });
    change({ headers });
  }

  return <div className="table-header-links">
    <div>
      <h4 ref={linksHeading} tabIndex={-1}>{t('关联的表头', 'Associated headers')}</h4>
      {related.length ? <div className="table-header-chips">{related.map((path) => <Button key={path} onClick={() => choose(names.get(path))}>
        {cellDescription(names.get(path), snippets, t)}</Button>)}</div> :
        <p className="muted">{t('当前没有可定位的表头。', 'There are no located headers for this cell.')}</p>}
    </div>
    {unresolved.length > 0 && <p className="table-header-warning" role="status">
      {t(number(unresolved.length) + ' 个表头引用找不到对应单元格。', number(unresolved.length) + (unresolved.length === 1 ?
        ' header link has no matching cell.' : ' header links have no matching cells.'))}
    </p>}
    {editable && (candidates.length > 0 || selected.headers !== null) && <details>
      <summary>{t('选择指定表头', 'Assign specific headers')}</summary>
      {selected.headers !== null && !selected.classHeaders && <Button onClick={() => change({ headers: null })}>
        {t('按表头方向关联', 'Use header directions')}</Button>}
      <CellChoices cells={candidates} page={page} snippets={snippets} checked={checked} toggle={toggle}
        searchLabel={t('搜索表头', 'Find a header')} empty={t('没有符合条件的表头。', 'No available headers match.')} />
    </details>}
    {editable && assigned.length > 0 && unresolved.length === 0 && available.length > 0 &&
      <LinkMoreCells cells={available} page={page} snippets={snippets} onApply={(targets) => {
        applyLinks(targets, selected.headers);
        focusLinks();
      }} />}
  </div>;
}

export function TableHeaderPanel({ model, edits, editable, snippets, located }) {
  const { t } = useLanguage();
  const label = useId();
  const { records, table, cells, selected, choose, relations, original, setOriginal } = model;
  const canChange = editable && !original && !edits.busy;
  const originalCell = table.cells.find((cell) => cell.path === selected.path);
  const canEditCell = canChange && selected.editable;
  const dependents = dependentCells(relations, selected.path);
  const incoming = dependents.size > 1;
  const issues = cells.filter((cell) => needsReview(relations.get(cell.path), cell));
  const current = issues.findIndex(({ path }) => path === selected.path);
  const nextIssue = issues[(current + 1) % issues.length];
  const drafted = edits.cellDrafts.has(selected.path);
  const option = selected.role === 'TD' ? 'data' : selected.scope ?? '';
  function edit(updates) {
    if (!updates.length) return;
    choose(selected);
    edits.editTable(table, updates);
  }
  const update = (patch) => edit([{ cell: originalCell, patch }]);
  const applyLinks = (targets, headers) => {
    const paths = new Set(targets.map(({ path }) => path));
    edit(table.cells.filter(({ path }) => paths.has(path)).map((cell) => ({ cell, patch: { headers } })));
  };

  function markBoundary(direction) {
    const updates = [];
    for (const [index, cell] of cells.entries()) {
      if (!cell.editable || cell.role === 'TD' && !cell.standardRole || cell.scope === direction || cell.scope === 'Both') continue;
      const columnHeader = direction === 'Column';
      if (columnHeader ? cell.row !== 0 : cell.column !== 0 ||
        !cells.some((other) => other.row >= cell.row && other.row < cell.row + cell.rowSpan && other.column >= cell.colSpan && other.role === 'TD')) continue;
      updates.push({ cell: table.cells[index], patch: { role: 'TH', scope: cell.scope ? 'Both' : direction } });
    }
    edit(updates);
  }

  return <section className="table-header-panel" aria-label={t('表头设置', 'Table header settings')}>
    <div className="table-header-selection">
      <label htmlFor={label}>{t('选择表格', 'Choose a table')}</label>
      <select id={label} value={table.path} onChange={(event) => model.chooseTable(event.target.value)}>
        {records.map((item) => <option key={item.path} value={item.path}>
          {t('表格 ' + number(item.number), 'Table ' + number(item.number))}{item.title ? ' · ' + item.title : ''}
          {' · ' + t(number(item.rowCount) + ' 行 × ' + number(item.columns) + ' 列', number(item.rowCount) + ' × ' + number(item.columns) + ' cells')}
        </option>)}
      </select>
    </div>
    <Segmented label={t('对照表头设置', 'Compare table headers')} value={original ? 'original' : 'edited'}
      onChange={(value) => setOriginal(value === 'original')} items={[
        { id: 'edited', label: t('调整后', 'Edited') }, { id: 'original', label: t('原设置', 'Original') },
      ]} />
    <div className="table-header-shortcuts">
      {canChange && <>
        <Button icon={Rows3} onClick={() => markBoundary('Column')}>{t('首行作列表头', 'Use first row as column headers')}</Button>
        <Button onClick={() => markBoundary('Row')}>{t('首列作行表头', 'Use first column as row headers')}</Button>
      </>}
      {nextIssue && <Button icon={ArrowRight} onClick={() => choose(nextIssue)}>
        {t('下一个待复核项', 'Next issue')} · {number(issues.length)}
      </Button>}
    </div>
    <TableCellGrid model={model} snippets={snippets} />
    <section className="table-header-cell">
      <div className="table-header-cell-title">
        <strong>{tableCellAddress(selected, t)}</strong>
        {located && <span className="muted">{t('已在原页标出', 'Located on the source page')}</span>}
      </div>
      <label className="table-header-role">{t('单元格用途', 'Cell role')}
        <select value={option} disabled={!canEditCell} onChange={(event) => update(event.target.value === 'data' ?
          { role: 'TD', scope: null } : { role: 'TH', scope: event.target.value || null })}>
          <option value="" disabled={selected.classScope || selected.role === 'TD' && !selected.standardRole}>
            {t('表头（指定关联）', 'Header · specific links')}</option>
          <option value="data" disabled={selected.role === 'TH' && (!selected.standardRole || incoming || selected.classScope)}>
            {t('数据格', 'Data cell')}</option>
          <option value="Column" disabled={selected.role === 'TD' && !selected.standardRole}>{t('列表头', 'Column header')}</option>
          <option value="Row" disabled={selected.role === 'TD' && !selected.standardRole}>{t('行表头', 'Row header')}</option>
          <option value="Both" disabled={selected.role === 'TD' && !selected.standardRole}>{t('行列表头', 'Row and column header')}</option>
        </select>
      </label>
      {drafted && canEditCell && <Button disabled={originalCell.role === 'TD' && incoming} onClick={() => update(originalCell)}>
        {t('恢复本格原设置', 'Restore this cell')}</Button>}
      <LinkedHeaders key={selected.path} model={model} snippets={snippets} editable={canEditCell} change={update}
        applyLinks={applyLinks} dependents={dependents} />
    </section>
  </section>;
}
