import { useEffect, useMemo, useRef, useState } from 'react';
import { ArrowDown, ArrowDownUp, ArrowUp, ChevronRight, Columns3, List, Plus, Table2 } from 'lucide-react';
import { Button, Dialog, Empty, Loader, Pagination, scrollItemIntoView, useRemote } from '../shared/ui.jsx';
import { StructuredIssue } from '../data/diagnostics.js';
import { pathLabel, readPath } from '../data/json.js';
import { useLanguage } from '../shared/locale.jsx';
import { TypeMark, Value, columnNames, isBranch, itemName, recordLabel, refKey } from './value.jsx';
import { JsonSyntaxNotice, ReaderFailure, recordMessage } from './ReaderFeedback.jsx';
import { StructuredDiagnostic } from './StructuredDiagnostic.jsx';
import { Tree } from './Tree.jsx';
import './reading.css';

export function Table({ client, fields, info, selected, select, onEdit, tableRef, offset, setOffset, size, setSize, filterKey, orderToken, globalSort, onGlobalSort,
  records = false, onAdd, onReadValue, preferences, setPreferences, revealSelection }) {
  const { t, formatNumber } = useLanguage();
  const [columnsOpen, setColumnsOpen] = useState(false);
  const [expandedCell, setExpandedCell] = useState(null);
  const catalog = fields.value;
  const objectFields = catalog?.kind === 'object';
  const branchKey = refKey(tableRef);
  const columns = useMemo(() => {
    if (!catalog) return [];
    if (objectFields) return catalog.defaults;
    const chosen = preferences?.columns ?? [];
    return chosen.length ? chosen : catalog.defaults;
  }, [catalog, objectFields, preferences]);
  const lines = info.mode === 'lines' && tableRef.row === undefined;
  const recordRows = lines || records;
  const global = Boolean(onGlobalSort);
  const localSort = preferences?.sort;
  const order = global ? globalSort : objectFields && localSort?.id !== 'value' ? undefined : localSort;
  const sortPath = useMemo(() => {
    if (!global || !order?.path) return undefined;
    try { return pathLabel(readPath(order.path)); } catch { return undefined; }
  }, [global, order?.path]);
  const table = useRemote(client, 'page', catalog ? JSON.stringify([info.revision, branchKey, offset, size, records, filterKey, orderToken, columns.map((column) => column.id), order]) : null,
    { ref: tableRef, offset, limit: size, columns, records, filtered: Boolean(filterKey), sort: global ? undefined : order, orderToken });
  const count = table.value?.count;
  const pageSort = !onGlobalSort && (lines || count > 15_000);
  const scroller = useRef(null);
  const selectedRow = useRef(null);
  const activeKey = refKey(selected);
  const revealed = useRef(null);
  useEffect(() => { if (scroller.current) scroller.current.scrollTop = 0; }, [offset, branchKey]);
  useEffect(() => {
    if (!selectedRow.current || revealed.current?.key === activeKey && revealed.current?.request === revealSelection) return;
    scrollItemIntoView(scroller.current, selectedRow.current);
    revealed.current = { key: activeKey, request: revealSelection };
  }, [activeKey, table.value, revealSelection]);
  useEffect(() => {
    if (count > 0 && offset >= count) setOffset(Math.floor((count - 1) / size) * size);
  }, [count, offset, size, setOffset]);

  function toggleSort(column) {
    const path = pathLabel(column.path);
    const current = global ? sortPath === path : order?.id === column.id;
    const sort = !current ? { id: column.id, path: column.path, desc: false } : order.desc ? null : { ...order, desc: true };
    if (global) { onGlobalSort(sort ? { path, desc: sort.desc } : null); return; }
    setPreferences({ ...preferences, sort });
    if (!pageSort) setOffset(0);
  }
  const loadError = fields.error ?? table.error;
  const hasOrdinals = recordRows || typeof table.value?.rows[0]?.key === 'number';
  const indexLabel = recordRows ? t('记录', 'Record') : objectFields ? t('字段', 'Field') : t('条目', 'Item');
  const catalogColumns = catalog?.columns ?? [];
  const names = columnNames([...catalogColumns, ...columns.filter(({ id }) => !catalogColumns.some((entry) => entry.id === id))],
    { valueLabel: objectFields ? t('值', 'Value') : t('完整值', 'Value'), indexLabel });
  const hidden = catalog?.columns.filter(({ id, path }) => path.length && !columns.some((column) => column.id === id)).length ?? 0;
  return <>
    <div className="table-toolbar">
      <span><Table2 size={15} /><bdi>{recordRows ? filterKey ? t('筛选结果', 'Matching records') : t('全部记录', 'Records') :
        tableRef.path.length ? itemName(tableRef.path.at(-1), t, formatNumber) : t('选中的分支', 'Selected branch')}</bdi></span>
      <div>
        {order && pageSort && <span className="muted sort-scope">{t('只排当前页', 'Page sort')}</span>}
        {!objectFields && <Button icon={Columns3} disabled={!catalog} onClick={() => setColumnsOpen(true)} aria-label={t('选择显示的列', 'Columns')}
          title={hidden ? t('还有 {count} 列可显示', '{count} more columns available', { count: formatNumber(hidden) }) : undefined}>
          {t('选择显示的列', 'Columns')}{hidden > 0 && <bdi aria-hidden="true">+{formatNumber(hidden)}</bdi>}</Button>}
      </div>
    </div>
    <div className="table-scroll pane-scroll" ref={scroller}>
      {!loadError && (!catalog || table.pending) && <div className="pane-loading"><Loader>{t('正在读取表格…', 'Reading rows…')}</Loader></div>}
      {loadError && <Empty icon={Table2} title={t('无法显示表格', 'Table unavailable')} action={<StructuredDiagnostic message={loadError} />} />}
      {table.value?.count === 0 && <Empty icon={List} title={filterKey ? t('没有符合条件的记录', 'No matching records') : t('没有可显示的内容', 'No records')}
        action={!filterKey && onAdd ? <Button icon={Plus} onClick={onAdd}>{t('新增记录', 'Add record')}</Button> : undefined}>
        {filterKey ? t('调整筛选条件，或查看全部记录。', 'Adjust the search or show all records.') :
          lines ? t('可以先添加一条记录。', 'Add a record to begin.') : t('当前分支是空的。', 'This branch is empty.')}
      </Empty>}
      {table.value?.count > 0 && <table className={'records' + (objectFields ? ' field-table' : '')}><thead><tr>
        {hasOrdinals ? <OrdinalHeader label={indexLabel} /> :
          <th scope="col" className="index-cell">{indexLabel}</th>}
        {columns.map((column) => {
          const sorted = global ? sortPath === pathLabel(column.path) : order?.id === column.id;
          const Icon = sorted ? order.desc ? ArrowDown : ArrowUp : ArrowDownUp;
          const name = names.get(column.id);
          const values = { name: '\u2068' + name + '\u2069' };
          return <th key={column.id} scope="col" aria-sort={sorted ? order.desc ? 'descending' : 'ascending' : 'none'}>
            <button type="button" title={pageSort ? t('按 {name} 排当前页', 'Sort this page by {name}', values) :
              t('按 {name} 排序', 'Sort rows by {name}', values)} onClick={() => toggleSort(column)}>
              <bdi>{name}</bdi><Icon size={13} aria-hidden="true" className={sorted ? 'sorted' : ''} />
            </button>
          </th>;
        })}
      </tr></thead><tbody>
        {table.value.rows.map((row) => {
          const active = selected?.row === row.ref.row && row.ref.path.every((key, index) => key === selected?.path[index]);
          const title = recordRows ? recordLabel(row.key, t, formatNumber) : row.key === null ? '–' : itemName(row.key, t, formatNumber);
          const ordinal = !objectFields && typeof row.key === 'number' ? formatNumber(row.key + 1) : null;
          return <tr key={refKey(row.ref)} ref={active ? selectedRow : undefined} className={active ? 'selected' : ''} onClick={() => select(row.ref)}>
            <th scope="row" className={'index-cell' + (ordinal ? ' ordinal-column' : '')}>
              <button type="button" aria-current={active ? 'true' : undefined} title={title} aria-label={ordinal ? title : undefined} onClick={(event) => {
                event.stopPropagation(); select(row.ref);
              }}>
                <bdi className={ordinal ? 'ordinal-title' : undefined}>{title}</bdi>
                {ordinal && <bdi className="ordinal-number" aria-hidden="true">{ordinal}</bdi>}
              </button>
            </th>
            {row.state === 'valid' ? columns.map((column, index) => {
              const value = row.cells[index];
              const ref = { ...row.ref, path: [...row.ref.path, ...column.path] };
              const key = refKey(ref);
              const name = names.get(column.id);
              const open = expandedCell === key;
              return <td key={column.id} onClick={(event) => {
                event.stopPropagation();
                select(value ? ref : row.ref, false);
              }} onDoubleClick={(event) => {
                if (value && !event.target.closest('a')) onEdit(ref);
              }}>
                {isBranch(value) && value.count > 0 ? <div className="record-cell-detail"
                  onClick={(event) => event.stopPropagation()} onDoubleClick={(event) => event.stopPropagation()}>
                  <button className="record-cell-toggle" type="button" aria-expanded={open} onClick={() => setExpandedCell(open ? null : key)}
                    aria-label={open ? t('收起 {name}', 'Collapse {name}', { name }) : t('展开 {name}', 'Expand {name}', { name })}>
                    <ChevronRight size={14} aria-hidden="true" /><Value node={value} column={column.path.at(-1)} tight />
                  </button>
                  {open && <Tree client={client} revision={info.revision} root={ref} title={name} selected={selected} select={select} onEdit={onEdit} />}
                </div> : <Value node={value} column={column.path.at(-1)} tight={!objectFields} />}
                {objectFields && value?.truncated && onReadValue && <Button className="field-value-source" onClick={(event) => {
                  event.stopPropagation(); onReadValue(ref);
                }}>{t('阅读全文', 'Read full value')}</Button>}
              </td>;
            }) : <td colSpan={columns.length} className="record-issue">
              <TypeMark kind={row.state} /><span className="row-error">{recordMessage(row.issue, t)}</span>
              {row.syntax && <JsonSyntaxNotice details={row.syntax} />}</td>}
          </tr>;
        })}
      </tbody></table>}
    </div>
    {count !== undefined && <Pagination offset={offset} total={count} size={size} onChange={setOffset} countLabel={t('条记录', 'rows')}>
      <label className="rows-per-page"><span>{t('每页显示', 'Per page')}</span>
        <select aria-label={t('每页条数', 'Rows per page')} value={size} onChange={(event) => setSize(Number(event.target.value))}>
          {[25, 50, 100].map((n) => <option key={n} value={n}>{formatNumber(n)}</option>)}
        </select>
      </label>
    </Pagination>}
    {columnsOpen && catalog && !objectFields && <ColumnPicker catalog={catalog} columns={columns} indexLabel={indexLabel} close={() => setColumnsOpen(false)}
      apply={(picked) => { setPreferences({ ...preferences, columns: picked }); setColumnsOpen(false); }} />}
  </>;
}

function OrdinalHeader({ label }) {
  return <th scope="col" className="index-cell ordinal-column" aria-label={label}>
    <span className="ordinal-title">{label}</span><span className="ordinal-number" aria-hidden="true">#</span>
  </th>;
}

export function TablePreview({ client, target, revision, open }) {
  const { t, formatNumber } = useLanguage();
  const key = revision + ':' + refKey(target);
  const catalog = useRemote(client, 'catalog', key, { ref: target });
  const columns = catalog.value?.defaults.slice(0, 3) ?? [];
  const objectFields = catalog.value?.kind === 'object';
  const names = columnNames(catalog.value?.columns ?? [],
    { valueLabel: objectFields ? t('值', 'Value') : t('完整值', 'Value') });
  const sample = useRemote(client, 'page', columns.length ? key : null, { ref: target, offset: 0, limit: 4, columns });
  return <section className="table-preview" aria-label={t('分支表格预览', 'Branch table preview')}>
    <header><strong>{t('表格预览', 'Table preview')}</strong><Button onClick={open}>{t('打开完整表格', 'Open full table')}</Button></header>
    {!sample.value && !catalog.error && !sample.error && <Loader>{t('正在准备表格…', 'Preparing the table…')}</Loader>}
    {(catalog.error || sample.error) && <div className="error-text structured-error" role="alert">
      <p>{t('无法显示表格', 'Table unavailable')}</p><StructuredDiagnostic message={catalog.error ?? sample.error} /></div>}
    {sample.value && <>
      <div className="table-preview-scroll"><table className={objectFields ? 'field-table' : undefined}><thead><tr>
        {objectFields && <th scope="col">{t('字段', 'Field')}</th>}
        {columns.map((column) => <th scope="col" key={column.id}><bdi>{names.get(column.id)}</bdi></th>)}</tr></thead>
        <tbody>{sample.value.rows.map((row) => <tr key={refKey(row.ref)}>
          {objectFields && <th scope="row"><bdi>{itemName(row.key, t, formatNumber)}</bdi></th>}
          {row.cells.map((item, index) => <td key={columns[index].id}><Value node={item} tight={!objectFields} /></td>)}
        </tr>)}</tbody></table></div>
      {sample.value.count > 4 && <small>{t('显示前 {limit} 条，共 {count} 条', 'First {limit} of {count}',
        { limit: formatNumber(4), count: formatNumber(sample.value.count) })}</small>}
    </>}
  </section>;
}

function ColumnPicker({ catalog, columns, indexLabel, close, apply }) {
  const { t, direction, formatNumber } = useLanguage();
  const [selected, setSelected] = useState(() => new Set(columns.map(({ id }) => id)));
  const [query, setQuery] = useState('');
  const [extra, setExtra] = useState(() => columns.filter(({ id }) => !catalog.columns.some((column) => column.id === id)));
  const [custom, setCustom] = useState('');
  const [error, setError] = useState(null);
  const findRef = useRef(null);
  const choices = [...catalog.columns, ...extra];
  const names = columnNames(choices, { valueLabel: t('完整值', 'Value'), indexLabel });
  const match = query.trim().toLowerCase();
  function addCustom(event) {
    event.preventDefault();
    try {
      const path = readPath(custom);
      if (!path.length) throw new StructuredIssue('column-path');
      const id = JSON.stringify(path);
      if (!choices.some((column) => column.id === id)) setExtra([...extra, { id, path, label: pathLabel(path) }]);
      setSelected(new Set([...selected, id]));
      setCustom('');
      setError(null);
    } catch (failure) { setError(failure); }
  }
  return <Dialog className="structured-dialog" dir={direction} title={t('选择显示的列', 'Choose columns')} dismiss={close} initialFocus={findRef}
    description={t('字段来自 {count} 条样本记录。最多选择 {limit} 列，可以手动填写路径。',
      'Fields come from sampled records ({count}). Choose up to {limit} columns, including custom paths.',
      { count: formatNumber(catalog.sampled), limit: formatNumber(16) })}>
    <input ref={findRef} dir="auto" aria-label={t('查找列', 'Find a column')} placeholder={t('查找列…', 'Find a column…')}
      value={query} onChange={(event) => setQuery(event.target.value)} />
    <div className="column-list">
      {choices.filter(({ id, label }) => names.get(id).toLowerCase().includes(match) || label.toLowerCase().includes(match)).map((column) =>
        <label key={column.id}><input type="checkbox" checked={selected.has(column.id)} disabled={!selected.has(column.id) && selected.size >= 16}
          onChange={(event) => {
            const next = new Set(selected);
            if (event.target.checked) next.add(column.id); else next.delete(column.id);
            setSelected(next);
          }} /><code><bdi>{names.get(column.id)}</bdi></code><span>{column.id === 'value' ? t('完整记录', 'Full row') : column.count === undefined ? t('自定义', 'Custom') :
            t('样本包含该字段（{count}）', 'Found in samples ({count})', { count: formatNumber(column.count) })}</span></label>)}
    </div>
    <form className="custom-column" onSubmit={addCustom}>
      <input dir="ltr" aria-label={t('自定义列路径', 'Custom column path')} placeholder={t('例如 预算.总额', 'For example, budget.total')}
        value={custom} onChange={(event) => { setCustom(event.target.value); setError(null); }} />
      <button type="submit" className="button" disabled={selected.size >= 16 || !custom.trim()}>{t('添加列', 'Add column')}</button>
    </form>
    {error && <div className="error-text structured-error" role="alert"><ReaderFailure error={error}
      fallback={t('请输入字段路径，或勾选完整值。', 'Enter a field path or select the Value column.')} /></div>}
    <div className="dialog-actions"><Button className="ghost" onClick={() => setSelected(new Set(catalog.defaults.map(({ id }) => id)))}>{t('恢复默认', 'Reset')}</Button>
      <Button variant="primary" disabled={!selected.size} onClick={() => apply([...selected].map((id) => choices.find((column) => column.id === id)))}>{t('应用显示列', 'Apply columns')}</Button></div>
  </Dialog>;
}
