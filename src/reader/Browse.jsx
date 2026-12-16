import { Fragment, useId, useState } from 'react';
import { ArrowDownUp, ArrowLeft, ArrowRight, ChevronRight, Filter, ScanLine, Search, X } from 'lucide-react';
import { pathLabel } from '../data/json.js';
import { normalizeSearchNumbers, prepareSearch } from '../data/search.js';
import { useLanguage } from '../shared/locale.jsx';
import { Button, Dialog, IconButton, Loader, useFocusRequest } from '../shared/ui.jsx';
import { branchCount, columnNames, isBranch, itemName, recordLabel } from './value.jsx';
import { ReaderFailure } from './ReaderFeedback.jsx';

export const initialQuery = Object.freeze({ term: '', scope: 'all', path: '', op: 'exists', value: '', issue: 'any', caseSensitive: false, rules: [], combine: 'all' });
export const resultSize = 25;

export function rowName(row, t, formatNumber) {
  const title = row?.reading?.title;
  if (!title) return recordLabel(row?.key ?? 0, t, formatNumber);
  return row.reading.titleField === 'id' ? 'id = ' + title : title;
}

export function containsRef(base, candidate) {
  return Boolean(base && candidate && base.row === candidate.row &&
    base.path.every((part, index) => part === candidate.path[index]));
}

function sortValueText(node, t, formatNumber) {
  if (!node) return '—';
  if (isBranch(node)) return branchCount(node, t, formatNumber);
  const text = node.kind === 'string' && node.preview === '' ? '""' : node.preview;
  return node.truncated ? text + '…' : text;
}

function fieldPath(field) {
  const plain = field.path.every((part) => typeof part === 'string' && /^[\p{ID_Start}_$][\p{ID_Continue}$]*$/u.test(part));
  return plain && !field.path[0]?.startsWith('$') ? field.path.join('.') : pathLabel(field.path);
}

function FieldOptions({ fields, id, chats }) {
  const { t } = useLanguage();
  const options = fields.filter(({ path }) => path.length);
  const names = columnNames(options);
  return <datalist id={id}>{options.map((field) =>
    <option key={field.id} value={fieldPath(field)} label={names.get(field.id)} />)}
    {chats && <option value="messages[*].role" label={t('任意一条消息的角色', 'Any message role')} />}
  </datalist>;
}

export function FilterDialog({ query, fields, lines, records = lines, chats, onApply, onClose }) {
  const { t, locale, direction } = useLanguage();
  const [draft, setDraft] = useState(query);
  const [conditions, setConditions] = useState(query.rules);
  const [failure, setFailure] = useState(null);
  const errorId = useId();
  const [invalidInput, focusInvalidInput] = useFocusRequest();
  const newRule = () => ({ path: '', op: 'equals', value: '' });
  const rules = conditions.length ? conditions : [newRule()];
  const options = [
    ['equals', t('等于', 'Equals')], ['notEquals', t('不等于', 'Does not equal')], ['contains', t('包含文字', 'Contains text')],
    ['starts', t('以这些文字开头', 'Starts with')], ['ends', t('以这些文字结尾', 'Ends with')],
    ['gt', t('大于', 'Greater than')], ['gte', t('大于或等于', 'At least')], ['lt', t('小于', 'Less than')], ['lte', t('小于或等于', 'At most')],
    ['exists', t('有这个字段', 'Field exists')], ['missing', t('没有这个字段', 'Field is missing')],
  ];
  function changeConditions(next) {
    setConditions(next);
    setFailure(null);
  }
  const update = (index, fields) => changeConditions(rules.map((rule, i) => i === index ? { ...rule, ...fields } : rule));
  const invalid = (field, row) => failure?.field === field && failure.row === row ?
    { ref: invalidInput, 'aria-invalid': true, 'aria-describedby': errorId } : {};
  const warning = failure && <div id={errorId} role="alert" className="error-text structured-error"
    ref={failure.field ? undefined : invalidInput} tabIndex={failure.field ? undefined : -1}>
    <ReaderFailure error={failure.error} fallback={t('筛选无法完成', 'Filter could not be applied')} />
  </div>;

  function submit(event) {
    event.preventDefault();
    const selected = records ? conditions.flatMap((rule, index) => rule.path.trim() ? [{ rule, index }] : []) : [];
    const next = normalizeSearchNumbers({ ...draft, path: records ? '' : draft.path, issue: lines ? draft.issue : 'any',
      rules: selected.map(({ rule }) => rule) }, locale);
    try { prepareSearch(next); }
    catch (error) {
      setFailure({ error, field: error.details?.field, row: selected[error.details?.ruleIndex]?.index });
      focusInvalidInput();
      return;
    }
    onApply(next);
  }

  return <Dialog className="structured-dialog" dir={direction} title={t('筛选内容', 'Filter what you see')} dismiss={onClose} wide={records}>
    <form onSubmit={submit}>
      {records ? <div className="filter-builder">
        <label className="field">{t('多条条件如何组合', 'Combine conditions')}
          <select aria-label={t('多条条件如何组合', 'Combine conditions')} value={draft.combine} onChange={(event) => setDraft({ ...draft, combine: event.target.value })}>
            <option value="all">{t('全部满足', 'Match all')}</option><option value="any">{t('满足任一条', 'Match any')}</option>
          </select>
        </label>
        <FieldOptions fields={fields} id="rule-fields" chats={chats} />
        {rules.map((rule, index) => <Fragment key={index}><div className="filter-rule">
          <label className="field">{t('字段', 'Field')}<input list="rule-fields" dir="ltr" placeholder={t('选择或输入字段', 'Choose or enter a field')}
            {...invalid('path', index)} value={rule.path} onChange={(event) => update(index, { path: event.target.value })} /></label>
          <label className="field">{t('条件', 'Condition')}
            <select aria-label={t('条件', 'Condition')} value={rule.op} onChange={(event) => update(index, { op: event.target.value })}>
              {options.map(([value, label]) => <option key={value} value={value}>{label}</option>)}
            </select>
          </label>
          {!['exists', 'missing'].includes(rule.op) && <label className="field filter-value">{t('值', 'Value')}
            <input dir="auto" {...invalid('value', index)} value={rule.value} maxLength={1600} onChange={(event) => update(index, { value: event.target.value })} /></label>}
          <IconButton icon={X} label={t('删除条件', 'Remove condition')} disabled={!conditions.length}
            onClick={() => changeConditions(rules.filter((_, i) => i !== index))} />
        </div>{failure?.row === index && warning}</Fragment>)}
        <div className="rule-buttons">
          <Button disabled={rules.length >= 5} onClick={() => changeConditions([...rules, newRule()])}>{t('再加一个条件', 'Add condition')}</Button>
          {chats && <Button disabled={conditions.length >= 5} onClick={() =>
            changeConditions([...conditions.filter(({ path }) => path), { path: 'messages[*].role', op: 'equals', value: 'user' }])}>
            {t('按消息角色筛选', 'Filter by message role')}
          </Button>}
        </div>
        {lines && <label className="field">{t('记录状态', 'Record status')}
          <select aria-label={t('记录状态', 'Record status')} value={draft.issue} onChange={(event) => setDraft({ ...draft, issue: event.target.value })}>
            <option value="any">{t('全部记录', 'All records')}</option>
            <option value="valid">{t('只看可读记录', 'Readable records')}</option>
            <option value="issues">{t('只看有问题的记录', 'Records with issues')}</option>
            <option value="invalid">{t('格式有误', 'Invalid format')}</option>
            <option value="blank">{t('空白记录', 'Blank records')}</option>
            <option value="oversize">{t('过大的记录', 'Oversize records')}</option>
          </select>
        </label>}
      </div> : <label className="field">{t('只在某个分支内查找', 'Search within a branch')}
        <input dir="ltr" {...invalid('path')} value={draft.path} placeholder={t('例如 养护.浇水', 'For example, care.watering')}
          onChange={(event) => { setDraft({ ...draft, path: event.target.value }); setFailure(null); }} />
      </label>}
      {failure?.row === undefined && warning}
      <div className="filter-extras">
        <label className="field">{t('搜索范围', 'Look for text in')}
        <select aria-label={t('搜索范围', 'Look for text in')} value={draft.scope} onChange={(event) => setDraft({ ...draft, scope: event.target.value })}>
            <option value="all">{t('名称和内容', 'Names and values')}</option><option value="keys">{t('只搜名称', 'Names only')}</option>
            <option value="values">{t('只搜内容', 'Values only')}</option>
          </select>
        </label>
        <label className="check-label"><input type="checkbox" checked={draft.caseSensitive} onChange={(event) => setDraft({ ...draft, caseSensitive: event.target.checked })} />
          {t('区分大小写', 'Match case')}</label>
      </div>
      <div className="dialog-actions"><Button onClick={onClose}>{t('取消', 'Cancel')}</Button>
        <button type="submit" className="button primary">{t('应用筛选', 'Apply filters')}</button></div>
    </form>
  </Dialog>;
}

export function OrderDialog({ fields, order, onApply, onClose }) {
  const { t, direction } = useLanguage();
  const [path, setPath] = useState(order?.path ?? '');
  const [desc, setDesc] = useState(Boolean(order?.desc));
  return <Dialog className="structured-dialog" dir={direction} title={t('记录怎么排', 'Choose a record order')} dismiss={onClose}
    description={t('排序会影响整个当前结果。', 'Sorting applies to all current results.')}>
    <form className="order-form" onSubmit={(event) => {
      event.preventDefault();
      const input = path.trimStart();
      const field = input.startsWith('/') ? input : input.trimEnd();
      onApply(field ? { path: field, desc } : null);
    }}>
      <FieldOptions fields={fields} id="sort-fields" />
      <label className="field">{t('按哪个字段', 'Sort by field')}
        <input list="sort-fields" dir="ltr" placeholder={t('留空就是文件原顺序', 'Leave empty for original order')}
          value={path} onChange={(event) => setPath(event.target.value)} />
      </label>
      <label className="field">{t('方向', 'Direction')}
        <select aria-label={t('方向', 'Direction')} value={String(desc)} disabled={!path.trim()} onChange={(event) => setDesc(event.target.value === 'true')}>
          <option value="false">{t('从小到大 · A 到 Z', 'Small to large · A to Z')}</option>
          <option value="true">{t('从大到小 · Z 到 A', 'Large to small · Z to A')}</option>
        </select>
      </label>
      <div className="dialog-actions"><Button onClick={onClose}>{t('取消', 'Cancel')}</Button>
        <button type="submit" className="button primary">{t('应用顺序', 'Apply order')}</button></div>
    </form>
  </Dialog>;
}

export function BrowseRail({ lines, records = lines, diagram, total, available, rows, target, pins, togglePin, pick, term, setTerm, submit, inputRef,
  scan, sortState, query, filter, sort, clear, cancel, cancelOrder, offset, setOffset, jump, close, order, recordScope, closeRecordScope }) {
  const { t, formatNumber } = useLanguage();
  const hasFilter = Boolean(query && (query.rules.length || query.path || query.issue !== 'any'));
  const active = Boolean(query?.term || hasFilter);
  const outline = diagram && !records && !active;
  const sorting = Boolean(sortState?.running);
  const running = scan?.running || sortState?.running;
  const task = sorting ? sortState : scan;
  const progress = task?.progress;
  const runningLabel = arrangingLabel(sorting, progress?.phase === 'arrange-records', t);
  const counts = lines && query?.issue !== 'any' && scan?.result?.counts;
  const error = scan?.error ?? sortState?.error;
  const count = formatNumber(total);
  const list = <div className="rail-list" aria-label={records ? t('记录列表', 'Record list') : t('分支列表', 'Branch list')}>
    {rows.map((row, index) => {
      const current = (records || row.ref.path.length > 0) && containsRef(row.ref, target);
      const title = records ? rowName(row, t, formatNumber) : row.title;
      const issue = lines && row.state !== 'valid';
      const status = issue ? t('无法读取该行', 'Unreadable line') : undefined;
      const notes = [...(row.reading?.details ?? []), row.reading?.messages ?
        t('消息（{count}）', 'Messages ({count})', { count: formatNumber(row.reading.messages) }) : ''].filter(Boolean);
      const position = records && row.reading?.title && recordLabel(row.key, t, formatNumber);
      const subtitle = [position, status || row.match?.hit || row.note || notes.join(' · ')].filter(Boolean).join(' · ');
      const sortedValue = sortValueText(row.sortValue, t, formatNumber);
      return <div key={records ? row.key : offset + index} className={'rail-row' + (current ? ' current' : '') + (issue ? ' unreadable' : '')}>
        {lines && pins.length > 0 && <label className="pin-check">
          <input type="checkbox" aria-label={t('并排查看 {name}', 'Compare {name}', { name: title })} checked={pins.includes(row.key)}
            disabled={pins.length >= 3 && !pins.includes(row.key)} onChange={() => togglePin(row.key)} />
        </label>}
        <button className="rail-item" type="button" aria-current={current ? 'true' : undefined} onClick={() => pick(row)}>
          <span className="rail-item-text">
            <strong dir="auto" title={title}>{title}</strong>
            {order && row.sortValue !== undefined && <small title={order.path + ' = ' + sortedValue}>
              <bdi dir="ltr">{order.path}</bdi> = <bdi>{sortedValue}</bdi>
            </small>}
            {subtitle && <small dir="auto" title={subtitle}>{subtitle}</small>}
          </span>
          <ChevronRight size={15} />
        </button>
      </div>;
    })}
    {!rows.length && !running && <p className="rail-empty">{active ? t('没有符合条件的内容。', 'Nothing matches these conditions.') :
      t('这里还没有可展开的内容。', 'There are no branches to open here.')}</p>}
  </div>;
  const pagination = available > resultSize && <div className="rail-pagination">
    <IconButton icon={ArrowLeft} label={t('上一页记录', 'Previous records')} disabled={offset <= 0} onClick={() => setOffset(Math.max(0, offset - resultSize))} />
    <bdi dir="ltr">{formatNumber(offset + 1)}–{formatNumber(Math.min(available, offset + resultSize))} / {formatNumber(available)}</bdi>
    <IconButton icon={ArrowRight} label={t('下一页记录', 'Next records')} disabled={offset + resultSize >= available} onClick={() => setOffset(offset + resultSize)} />
  </div>;
  return <>
    <div className="rail-heading">
      <h2>{active ? t('查看结果', 'Results') : records ? t('记录', 'Records') : outline ?
        t('文件导航', 'File navigation') : t('主要分支', 'Main branches')}</h2>
      <bdi className="rail-count">{count}</bdi>
      <IconButton className="rail-close" icon={X} label={t('关闭导航', 'Close navigation')} onClick={close} />
    </div>
    {recordScope && <div className="rail-summary">
      <bdi dir="ltr"><code>{pathLabel(recordScope.path)}</code></bdi>
      <button type="button" onClick={closeRecordScope}>{t('整个文件', 'Entire file')}</button>
    </div>}
    <form className="reader-search" onSubmit={(event) => { event.preventDefault(); submit(); }}>
      <Search size={17} />
      <input ref={inputRef} dir="auto" value={term} maxLength={1600} onChange={(event) => setTerm(event.target.value)}
        placeholder={records ? t('搜索记录…', 'Find records…') : t('搜索名称或内容…', 'Find names or values…')}
        aria-label={records ? t('搜索记录', 'Find records') : t('搜索文件', 'Find in file')} />
      {term && <IconButton icon={X} label={t('清除搜索', 'Clear search')} onClick={clear} />}
      <button className="submit-find" type="submit" aria-label={t('开始搜索', 'Search')}><ArrowRight size={17} /></button>
    </form>
    <div className="rail-tools">
      <Button icon={Filter} onClick={filter} className={hasFilter ? 'active-tool' : ''}>{t('筛选', 'Filter')}</Button>
      {records && <Button icon={ArrowDownUp} onClick={sort} className={order ? 'active-tool' : ''}>{t('排序', 'Sort')}</Button>}
      <IconButton icon={ScanLine} label={lines ? t('跳到指定记录', 'Jump to a record') : t('查找指定分支', 'Jump to a field')} onClick={jump} />
    </div>
    {order && <div className="rail-note">{t('排序字段', 'Sorted by')} <strong><bdi dir="ltr">{order.path}</bdi></strong> {order.desc ? '↓' : '↑'}</div>}
    {pins.length > 0 && <div className="rail-note compare-note">{t('勾选要并排查看的记录（最多 3 条）', 'Choose up to three records to compare')}</div>}
    {active && <div className="rail-summary"><span>{running ? runningLabel : !scan?.error &&
      (records ? t('匹配记录（{count}）', 'Matching records ({count})', { count }) : t('匹配项（{count}）', 'Matches ({count})', { count }))}</span>
      <button type="button" onClick={clear}>{t('重置', 'Reset')}</button></div>}
    {available < total && <p className="rail-note">{t('共 {total} 个匹配项，显示前 {count} 个。', 'Showing the first {count} of {total} matches.',
      { count: formatNumber(available), total: count })}</p>}
    {counts && <div className="rail-note rail-format" aria-label={t('文件检查结果', 'File format summary')}>
      <span>{t('可读取（{count}）', 'Readable ({count})', { count: formatNumber(counts.valid) })}</span>
      <span>{t('格式有误（{count}）', 'Invalid ({count})', { count: formatNumber(counts.invalid) })}</span>
      {counts.blank > 0 && <span>{t('空白（{count}）', 'Blank ({count})', { count: formatNumber(counts.blank) })}</span>}
      {counts.oversize > 0 && <span>{t('过长（{count}）', 'Oversize ({count})', { count: formatNumber(counts.oversize) })}</span>}
    </div>}
    {running && <div className="rail-progress">
      <Loader value={progress?.scanned ?? 0} max={progress?.total} progressLabel={t('处理进度', 'Progress')}
        phase={progress?.phase ?? (sorting ? 'order' : 'scan')} startedAt={task?.startedAt}
        estimatedMs={progress?.estimatedMs}>{runningLabel}</Loader>
      <IconButton icon={X} label={t('停止', 'Stop')} onClick={sorting ? cancelOrder : cancel} />
    </div>}
    {error && <div className="rail-error" role="alert"><ReaderFailure error={error} fallback={scan?.error ?
      t('筛选无法完成', 'Filter could not be applied') : t('无法排序记录', 'Records could not be sorted')} /></div>}
    {outline ? <details className="rail-list"><summary className="rail-note">{t('主要分支', 'Main branches')}</summary>{list}{pagination}</details> :
      <>{list}{pagination}</>}
  </>;
}

function arrangingLabel(sorting, arranging, t) {
  if (!sorting) return t('正在查找…', 'Finding matches…');
  return arranging ? t('正在整理记录顺序…', 'Arranging records…') : t('正在排序…', 'Sorting…');
}

export function outlineRows(data, t, formatNumber) {
  return (data?.children ?? []).map((child) => ({
    ref: { ...data.ref, path: [...data.ref.path, child.key] },
    title: itemName(child.key, t, formatNumber),
    note: isBranch(child) ? branchCount(child, t, formatNumber) : child.preview,
  }));
}
