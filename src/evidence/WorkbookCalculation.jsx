import { useEffect, useId, useRef, useState } from 'react';
import { ArrowDownToLine, Calculator, FileSpreadsheet, RefreshCw } from 'lucide-react';
import { useLanguage } from '../shared/locale.jsx';
import { normalizeDecimal, normalizeDigits } from '../shared/locale-number.js';
import { downloadBlob } from '../shared/io.js';
import { Button, DiagnosticDetails, Loader, Pagination, useFocusRequest } from '../shared/ui.jsx';
import { columnName, numeric, readRange } from '../spreadsheet/cells.js';
import { workbookInputAccept } from '../spreadsheet/format.js';
import { WorkbookFailure } from '../spreadsheet/WorkbookFeedback.jsx';
import { calculate, changedCalculationRows } from './calculation.js';
import { CalculationSteps } from './CalculationSteps.jsx';
import { ChartPreview } from './ChartPreview.jsx';
import { EvidenceChangeForm } from './EvidenceChangeForm.jsx';
import { SavedChartEntry } from './SavedChartEntry.jsx';
import { WorksheetExcerpt, worksheetMeasureLabel } from './WorksheetEvidence.jsx';
import { worksheetRangeContains } from './worksheet-scope.js';
import { defaultEvidenceRange, openEvidenceWorkbook, readEvidenceTable } from './workbooks.js';

const modes = ['decline', 'add', 'subtract', 'multiply', 'divide', 'sum', 'mean', 'min', 'max'];
const inputProblems = {
  'Choose both workbooks.': ['选择两份工作簿。', 'Choose both workbooks.'],
  'Use a worksheet column such as A or AA.': ['请使用 A 或 AA 之类的工作表列名。', 'Use a worksheet column such as A or AA.'],
  'Choose the same number of distinct key columns in each matched source, with at least one matched source.': [
    '请为每个匹配来源选择相同数量的不同匹配列，并至少选择一个匹配来源。',
    'Choose the same number of distinct key columns in each matched source, with at least one matched source.',
  ],
  'Enter one unit name, such as kg or items.': ['请输入一个单位名称，例如 kg 或件。', 'Enter one unit name, such as kg or items.'],
  'Choose a header and up to 120 data rows and 128 columns.': [
    '请选择表头和最多 120 行数据、128 列。', 'Choose a header and up to 120 data rows and 128 columns.',
  ],
};

function CalculationFailure({ problem, open }) {
  const { t } = useLanguage();
  if (open || problem.issue) return <WorkbookFailure error={problem} action="open" />;
  const advice = inputProblems[problem.message];
  const message = advice ? t(...advice) : /^Column [A-Z]+ is outside /u.test(problem.message) ?
    t('有一列超出所选范围。', 'A column is outside its selected range.') :
    t('无法完成计算。', 'The calculation could not be completed.');
  return <><p>{message}</p>
    {problem.message && problem.message !== message &&
      <DiagnosticDetails label={t('技术详情', 'Technical details')} message={problem.message} />}</>;
}

function modeName(mode, t) {
  const names = {
    decline: ['降幅', 'Percentage decline'], add: ['加法', 'Add'], subtract: ['减法', 'Subtract'],
    multiply: ['乘法', 'Multiply'], divide: ['除法', 'Divide'], sum: ['求和', 'Sum'], mean: ['平均值', 'Mean'],
    min: ['最小值', 'Minimum'], max: ['最大值', 'Maximum'],
  };
  return t(...names[mode]);
}

function issueText(code, t) {
  const labels = {
    'missing-row': ['另一份工作表缺少这个键', 'A worksheet has no row for this key'],
    'duplicate-key': ['同一键有多个候选行', 'Several rows have this key'],
    'missing-key': ['缺少匹配键', 'Missing match key'],
    'missing-value': ['单元格为空', 'Empty input cell'],
    'cell-error': ['工作表单元格出错', 'Worksheet cell error'],
    'formula-cache-review': ['需确认使用公式的保存结果', 'Confirm the stored formula result'],
    'formula-cache-missing': ['公式没有保存结果', 'Formula has no stored result'],
    'zero-denominator': ['分母为零', 'Zero denominator'],
    'unit-conflict': ['单位冲突', 'Conflicting units'],
    'invalid-number': ['需核对数值格式', 'Check the numeric value'],
    'number-limit': ['数值超出计算范围', 'Value exceeds the supported calculation range'],
    'percent-requires-ratio': ['百分比需要无量纲比值', 'Percentage display requires a unitless ratio'],
  };
  return t(...(labels[code] ?? ['待核对', 'Needs review']));
}

function slotFields(info, range = '') {
  let useRange = range || (info && defaultEvidenceRange(info)) || '';
  if (useRange && info?.height > 1) {
    const parsed = readRange(useRange);
    if (parsed.bottom === parsed.top) useRange = defaultEvidenceRange(info);
  }
  const left = useRange ? readRange(useRange).left : 0;
  return { source: null, sheet: info?.index ?? 0, range: useRange,
    keys: columnName(left), first: columnName(left + 1), second: columnName(left + 2),
    unit: '', unitColumn: '', filterColumn: '', equals: '', acceptCached: false,
    allowTextNumbers: info != null && info.format !== 'xlsx' };
}

function planFrom(slots, mode, places, percent) {
  const four = mode === 'decline' || modes.indexOf(mode) >= modes.indexOf('sum');
  const sources = [];
  const inputs = [];
  for (const id of ['A', 'B']) {
    const { keys, first, second, unit, unitColumn, filterColumn, equals, acceptCached, allowTextNumbers } = slots[id];
    sources.push({ id, keys: keys.split(/[,，،]/).map((name) => name.trim()), acceptCached,
      filters: filterColumn ? [{ column: filterColumn, equals }] : [] });
    const columns = four ? [first, second] : [first];
    columns.forEach((column, i) => inputs.push({
      id: id + (i + 1), source: id, column, unit, unitColumn, acceptCached, allowTextNumbers,
    }));
  }
  const steps = mode === 'decline' ? [
    { id: 'baseline', op: 'subtract', args: ['A1', 'A2'] },
    { id: 'comparison', op: 'add', args: ['B1', 'B2'] },
    { id: 'difference', op: 'subtract', args: ['baseline', 'comparison'] },
    { id: 'result', op: 'divide', args: ['difference', 'baseline'] },
  ] : [{ id: 'result', op: mode, args: inputs.map(({ id }) => id) }];
  return { version: 1, sources, inputs, steps, output: 'result',
    display: { kind: mode === 'decline' || percent ? 'percent' : 'number', places } };
}

function SourceFields({ id, slot, current, mode, disabled, stage, update, useCurrent }) {
  const { t } = useLanguage();
  const source = slot.source ?? current;
  const book = source?.info;
  const bookId = { book: id };
  const sheetField = useId();
  const fileField = useRef(null);
  const name = t('工作簿 {book}', 'Workbook {book}', bookId);
  const two = mode === 'decline' || modes.indexOf(mode) >= modes.indexOf('sum');
  const textField = (key, label, placeholder, maxLength = 48, direction = 'ltr') => <label>{label}
    <input value={slot[key]} dir={direction} onChange={(event) => update(key, event.target.value)}
      maxLength={maxLength} placeholder={placeholder} />
  </label>;
  const chooseFile = book ? t('更换工作簿 {book}', 'Choose another Workbook {book}', bookId) :
    t('选择工作簿 {book}', 'Choose Workbook {book}', bookId);
  return <fieldset disabled={disabled} className="evidence-source-fields">
    <legend>{name}</legend>
    {book && <p className="evidence-file-name"><FileSpreadsheet size={16} aria-hidden="true" /><strong dir="auto">{book.name}</strong></p>}
    <Button onClick={() => fileField.current?.click()}>{chooseFile}</Button>
    <input ref={fileField} className="sr-only" type="file" tabIndex={-1} aria-hidden="true" aria-label={chooseFile}
      accept={workbookInputAccept} onChange={(event) => {
        const file = event.target.files[0];
        event.target.value = '';
        if (file) stage(file);
      }} />
    {slot.source && useCurrent && <Button onClick={useCurrent}>{t('使用当前工作表', 'Use current worksheet')}</Button>}
    {book && <div className="evidence-fields">
      <div className="evidence-calculation-field">
        <label htmlFor={sheetField}>{t('工作表', 'Worksheet')}</label>
        <select id={sheetField} value={slot.source ? slot.sheet : book.index} disabled={!slot.source}
          onChange={(event) => update('sheet', Number(event.target.value))}>
          {book.sheets.map(({ name: sheetName }, i) => <option key={i} value={i}>{sheetName}</option>)}
        </select>
      </div>
      {textField('range', t('范围（首行是列名）', 'Range including headers'), 'A1:D12', 31)}
      {textField('keys', t('匹配列', 'Match columns'), 'A', 20)}
      {textField('first', t('数值列 {column}', 'Value column {column}', { column: id + '1' }), 'B', 3)}
      {two && textField('second', t('数值列 {column}', 'Value column {column}', { column: id + '2' }), 'C', 3)}
      {textField('unit', t('单位', 'Unit'), t('例如 件', 'e.g. items'), 40, 'auto')}
    </div>}
    {book && <details className="evidence-source-options">
      <summary>{t('数据筛选和读取选项', 'Filters and cell options')}</summary>
      <div className="evidence-fields">
        {textField('unitColumn', t('单位所在列（可选）', 'Unit column (optional)'), 'D', 3)}
        {textField('filterColumn', t('筛选列（可选）', 'Filter column (optional)'), 'E', 3)}
        {slot.filterColumn && textField('equals', t('等于', 'Equals'), '', 1000, 'auto')}
      </div>
      <label className="evidence-check"><input type="checkbox" checked={slot.acceptCached} onChange={(event) => update('acceptCached', event.target.checked)} />
        {t('使用工作簿保存的公式结果', 'Use the workbook’s stored formula results')}</label>
      <label className="evidence-check"><input type="checkbox" checked={slot.allowTextNumbers} onChange={(event) => update('allowTextNumbers', event.target.checked)} />
        {t('把纯数字文本作为数值', 'Use plain numeric text as numbers')}</label>
    </details>}
  </fieldset>;
}

function ResultValue({ row }) {
  const { t } = useLanguage();
  if (!row) return '—';
  return row.result ? <bdi>{[row.result.display, row.result.unit].filter(Boolean).join(' ')}</bdi> : t('待核对', 'Needs review');
}

export function CalculationDetails({ row, sheets, open }) {
  const { t } = useLanguage();
  const [source, setSource] = useState(null);
  const [excerptHeading, focusExcerpt] = useFocusRequest();
  function peek(location) {
    const book = sheets.find((item) => item.documentId === location.documentId && item.revision === location.revision &&
      item.sheet.index === location.sheet.index && worksheetRangeContains(item.range, location.range));
    if (book) { setSource({ snapshot: book, location }); focusExcerpt(); }
  }
  return <div className="evidence-calculation-details">
    <ul className="evidence-input-list" aria-label={t('计算输入', 'Calculation inputs')}>
      {row.inputs.map(({ id, location, text, raw, unit, unitCell, formula, measure }) => <li key={id}>
        <Button onClick={() => peek(location)} aria-expanded={source?.location === location}>
          <span>{id} · {location.sheet.name}!{location.range}</span><strong>{text || '—'} {unit}</strong>
        </Button>
        {measure && <small>{worksheetMeasureLabel(measure, t)}</small>}
        {raw && raw !== text && <small>{t('底层值', 'Stored value')} {raw}</small>}
        {formula !== null && <small>{t('公式结果', 'Formula result')} {formula ? '=' + formula : ''}</small>}
        {unitCell && <button className="evidence-text-button" type="button" onClick={() => peek(unitCell.location)}>
          {t('单位单元格', 'Unit cell')} {unitCell.location.range} · {unitCell.text || '—'}</button>}
      </li>)}
    </ul>
    {source && <WorksheetExcerpt {...source} open={open} headingRef={excerptHeading} />}
    <CalculationSteps steps={row.steps} />
    {row.issues.map(({ code, location, source: id, step }, i) => <p key={code + i} className="evidence-issue">
      {issueText(code, t)} {location?.range ?? id ?? step}
      {code === 'duplicate-key' && row.matches.find((match) => match.source === id)?.locations.map(({ keys }) => (
        <Button key={keys[0].location.range} onClick={() => peek(keys[0].location)}>{keys[0].location.range}</Button>
      ))}
    </p>)}
  </div>;
}

function ManuscriptChart({ chart, receipt, manuscript, signal }) {
  const { t } = useLanguage();
  const [withTable, setWithTable] = useState(true);
  if (!manuscript.current()) return <p className="evidence-issue" role="status">{t(
    '文件版本已改变。请重新定位选区以再次核对。',
    'The file version changed. Locate the selection again to review it.',
  )}</p>;
  return <details className="evidence-change">
    <summary>{t('把图表用于成稿', 'Use chart in manuscript')}</summary>
    <p className="muted">{t('图表和计算出处会随同项目稿件保存。', 'The vector chart and its calculation sources become project files.')}</p>
    <label className="evidence-check"><input type="checkbox" checked={withTable}
      onChange={(event) => setWithTable(event.target.checked)} />{t('同时插入结果表', 'Include the results table')}</label>
    <EvidenceChangeForm key={manuscript.selectionId} text={manuscript.quote} signal={signal} limit={2500} allowSame
      label={t('拟修改的出稿文字', 'Proposed printed text')} action={t('预览成稿修改', 'Preview manuscript changes')}
      prepare={(replacement, restore) => manuscript.prepare({ chart, receipt, replacement, withTable, restore })} />
  </details>;
}

function CalculationResults({ calculation, candidate, adopt, keep, open, upstreamChanged, resultHeading, focusResults, manuscript, signal }) {
  const { t } = useLanguage();
  const { receipt, sheets } = calculation;
  const [issuesOnly, setIssuesOnly] = useState(false);
  const [selected, setSelected] = useState(calculation.row ?? null);
  const [offset, setOffset] = useState(0);
  const [pointReturn, setPointReturn] = useState(null);
  const rows = issuesOnly ? receipt.rows.filter(({ issues }) => issues.length) : receipt.rows;
  const row = receipt.rows.find(({ id }) => id === selected) ?? rows.find(({ result }) => result) ?? rows[0];
  const pageOffset = Math.min(offset, Math.max(0, Math.floor((rows.length - 1) / 8) * 8));
  const difference = candidate && changedCalculationRows(receipt, candidate.receipt);
  function choose(id, returnToPoint) {
    setSelected(id);
    setPointReturn(returnToPoint ? { restore: returnToPoint } : null);
    if (returnToPoint) {
      setIssuesOnly(false);
      const position = receipt.rows.findIndex((item) => item.id === id);
      setOffset(Math.floor(Math.max(0, position) / 8) * 8);
      focusResults();
    }
  }
  return <section className="evidence-calculated" aria-label={t('复算结果', 'Calculation results')}>
    <h3 tabIndex="-1" ref={resultHeading}>{t('复算结果', 'Calculation results')}</h3>
    {pointReturn && <Button className="evidence-chart-return" onClick={pointReturn.restore}>
      {t('返回图点', 'Back to chart point')}
    </Button>}
    {upstreamChanged && <p role="status" className="evidence-issue">{t('材料版本已变化。复算可查看受影响的单元格和图点。', 'A source version changed. Recalculate to review affected cells and chart points.')}</p>}
    {candidate && <div className="evidence-update">
      <h4>{t('查看重算前后', 'Review recalculated values')}</h4>
      {difference.length ? <ul>{difference.map(({ id, key, before, after }) => <li key={id}>
        <strong><bdi>{key.join(' · ')}</bdi></strong>{' '}
        <bdi dir="ltr" className="evidence-calculation-delta"><ResultValue row={before} /> → <ResultValue row={after} /></bdi>
        {[before, after].map((item, i) => item && <small key={i} className="evidence-calculation-locations">
          <strong>{i ? t('现在', 'Now') : t('之前', 'Before')}</strong>
          {item.inputs.map(({ id, location }) => <bdi key={id} dir="ltr"><bdi>{location.sheet.name}</bdi>!{location.range}</bdi>)}
        </small>)}
      </li>)}</ul> : <p>{t('原位置和值一致。可以采用新的材料版本。', 'The locations and values match. You can adopt the current source versions.')}</p>}
      <div className="evidence-actions">
        <Button onClick={keep}>{t('保留当前结果', 'Keep current results')}</Button>
        <Button variant="primary" onClick={adopt}>{t('采用重算结果', 'Use recalculated results')}</Button>
      </div>
    </div>}
    {receipt.issues.map(({ code, location }, i) => <p className="evidence-issue" key={i}>{location.sheet.name}!{location.range} · {issueText(code, t)}</p>)}
    <label className="evidence-check"><input type="checkbox" checked={issuesOnly} onChange={(event) => {
      setIssuesOnly(event.target.checked); setSelected(null); setOffset(0); setPointReturn(null);
    }} />{t('只看待核对项', 'Only show issues')}</label>
    {rows.length === 0 && <p className="muted">{issuesOnly ? t('没有待核对的匹配行。', 'No matched rows need review.') :
      t('所选范围里没有匹配键。', 'No match keys in these ranges.')}</p>}
    <div className="evidence-result-list">{rows.slice(pageOffset, pageOffset + 8).map((item) => (
      <Button key={item.id} aria-pressed={row?.id === item.id} onClick={() => choose(item.id)}>
        <bdi>{item.key.join(' · ')}</bdi> <strong><ResultValue row={item} /></strong>
      </Button>
    ))}</div>
    {rows.length > 8 && <Pagination offset={pageOffset} total={rows.length} size={8} onChange={setOffset} countLabel={t('个匹配', 'matches')} />}
    {row && <CalculationDetails key={row.id + ':' + calculation.id} row={row} sheets={sheets} open={open} />}
    <p className="evidence-precision">{t('使用未舍入的中间结果。显示值按所选位数四舍五入。', 'The steps retain exact values. Display rounding uses the selected decimal places.')}</p>
    <div className="evidence-actions"><Button icon={ArrowDownToLine} onClick={() => downloadBlob(new Blob(
      [JSON.stringify(receipt, null, 2)], { type: 'application/json' }), 'calculation-evidence.json')}>
      {t('下载计算与出处', 'Download calculation and sources')}</Button></div>
    <ChartPreview receipt={receipt} selected={row?.id} pick={choose} assetBase={manuscript?.assetBase} signal={signal}
      initialSettings={calculation.chartSettings}
      publish={manuscript && !upstreamChanged && !candidate ? (chart) =>
        <ManuscriptChart chart={chart} receipt={receipt} manuscript={manuscript} signal={signal} /> : undefined} />
  </section>;
}

export function WorkbookCalculation({ workbook, initialRange, signal, open, manuscript, shared, clearShared }) {
  const { t, locale } = useLanguage();
  const [slots, setSlots] = useState(() => ({ A: slotFields(workbook?.info, initialRange), B: slotFields() }));
  const [mode, setMode] = useState('decline');
  const [places, setPlaces] = useState('1');
  const [percent, setPercent] = useState(false);
  const [calculation, setCalculation] = useState(null);
  const [restored, setRestored] = useState(null);
  const [candidate, setCandidate] = useState(null);
  const [working, setWorking] = useState('');
  const [error, setError] = useState(null);
  const modeField = useId();
  const precisionText = normalizeDecimal(places, locale);
  const precision = Number(precisionText);
  const validPrecision = numeric.test(precisionText) && Number.isInteger(precision) && precision >= 0 && precision <= 12;
  const [resultHeading, focusResults] = useFocusRequest();
  const [savedChartLaunch, focusSavedChart] = useFocusRequest();
  const active = useRef(null);
  const runNumber = useRef(0);
  const held = useRef(new Set());
  useEffect(() => () => {
    active.current?.abort();
    for (const workbook of held.current) workbook.close();
    held.current.clear();
  }, []);
  useEffect(() => { if (shared) focusResults(); }, [shared, focusResults]);

  function run(label, task) {
    if (active.current) return;
    const job = new AbortController();
    active.current = job;
    const running = AbortSignal.any([signal, job.signal]);
    setWorking(label); setError(null);
    (async () => {
      try { await task(running); }
      catch (problem) { if (!running.aborted) setError({ problem, open: label === 'open' }); }
      finally {
        if (active.current === job) { active.current = null; if (!signal.aborted) setWorking(''); }
      }
    })();
  }

  function release(source) {
    if (source && held.current.delete(source)) source.close();
  }

  function stage(id, file) {
    run('open', async (running) => {
      const opened = await openEvidenceWorkbook(file, running);
      running.throwIfAborted();
      held.current.add(opened);
      release(slots[id].source);
      setSlots((current) => {
        const prior = current[id];
        const priorName = prior.source?.info.sheets[prior.sheet].name;
        const sheet = opened.info.sheets.findIndex(({ name }) => name === priorName);
        const settings = sheet === -1 ? slotFields(opened.info) : { ...prior, sheet };
        return { ...current, [id]: { ...settings, source: opened } };
      });
    });
  }

  function useCurrent() {
    release(slots.A.source);
    setSlots((current) => ({ ...current, A: slotFields(workbook.info, initialRange) }));
  }

  function submit(event) {
    event.preventDefault();
    if (!validPrecision) return;
    run('calculate', async (running) => {
      const plan = planFrom(slots, mode, precision, percent);
      const sheets = await Promise.all(['A', 'B'].map((id) => {
        const slot = slots[id];
        const source = slot.source ?? (id === 'A' ? workbook : null);
        if (!source) throw new Error('Choose both workbooks.');
        return readEvidenceTable({ ...source, id }, normalizeDigits(slot.range), running, { sheet: slot.source ? slot.sheet : source.info.index });
      }));
      running.throwIfAborted();
      const prepared = { id: ++runNumber.current, receipt: calculate(plan, sheets), sheets };
      if (calculation) setCandidate(prepared);
      else setCalculation(prepared);
      focusResults();
    });
  }

  const a = slots.A.source ?? workbook;
  const upstreamChanged = calculation && calculation.sheets.some((snapshot, i) => {
    const slot = i === 0 ? slots.A : slots.B;
    const source = slot.source ?? a;
    const sheet = slot.source ? slot.sheet : source?.info.index;
    return source?.documentId !== snapshot.documentId || source?.info.dataRevision !== snapshot.view.dataRevision ||
      normalizeDigits(slot.range) !== snapshot.range || sheet !== snapshot.sheet.index;
  });
  const reviewed = shared ?? restored;
  if (reviewed) {
    const versionChanged = reviewed.sheets.some((sheet) => sheet.documentId === workbook?.documentId &&
      sheet.view.dataRevision !== workbook.info.dataRevision);
    return <>
      <Button onClick={shared ? clearShared : () => { setRestored(null); focusSavedChart(); }}>
        {t('比较其他工作簿', 'Compare other workbooks')}</Button>
      <CalculationResults key={(shared ? 'connected-' : 'saved-') + reviewed.id} calculation={reviewed} upstreamChanged={versionChanged}
        open={open} resultHeading={resultHeading} focusResults={focusResults} manuscript={manuscript} signal={signal} />
    </>;
  }
  return <>
    <div className="evidence-actions"><SavedChartEntry signal={signal} disabled={Boolean(working)}
      launch={savedChartLaunch} returnFocus={focusSavedChart} onReady={(result) => {
      setRestored({ ...result, id: ++runNumber.current });
      focusResults();
    }} /></div>
    <form className="evidence-calculation-form" onSubmit={submit}>
      <div className="evidence-fields">
        <div className="evidence-calculation-field">
          <label htmlFor={modeField}>{t('计算方式', 'Calculation')}</label>
          <select id={modeField} value={mode} onChange={(event) => setMode(event.target.value)} disabled={Boolean(working)}>
            {modes.map((value) => <option key={value} value={value}>{modeName(value, t)}</option>)}
          </select>
        </div>
        <label>{t('小数位数', 'Decimal places')}
          <input type="text" inputMode="numeric" dir="ltr" required value={places} aria-invalid={!validPrecision}
            disabled={Boolean(working)} onChange={(event) => setPlaces(event.target.value)} />
        </label>
        {mode !== 'decline' && <label className="evidence-check"><input type="checkbox" checked={percent}
          onChange={(event) => setPercent(event.target.checked)} disabled={Boolean(working)} />{t('以百分比显示', 'Show as a percentage')}</label>}
      </div>
      {mode === 'decline' && <div className="evidence-formula">
        <span>{t('基准', 'Baseline')} <code dir="ltr">A1 − A2</code></span>
        <span>{t('对照', 'Comparison')} <code dir="ltr">B1 + B2</code></span>
        <span>{t('降幅', 'Decline')} <code dir="ltr">(<bdi>{t('基准', 'baseline')}</bdi> − <bdi>{t('对照', 'comparison')}</bdi>) ÷ <bdi>{t('基准', 'baseline')}</bdi></code></span>
      </div>}
      {['A', 'B'].map((id) => <SourceFields key={id} id={id} slot={slots[id]} current={id === 'A' ? workbook : null}
        mode={mode} disabled={Boolean(working)} stage={(file) => stage(id, file)} useCurrent={id === 'A' && workbook ? useCurrent : null}
        update={(key, value) => setSlots((previous) => ({ ...previous, [id]: { ...previous[id], [key]: value } }))} />)}
      {working && <Loader>{working === 'open' ? t('正在打开工作簿…', 'Opening workbook…') :
        t('正在读取范围并复算…', 'Reading ranges and calculating…')}</Loader>}
      {!validPrecision && <p role="status" className="error-text">{t('请输入 0 到 12 的整数。', 'Enter a whole number from 0 to 12.')}</p>}
      {error && <div role="alert" className="error-text"><CalculationFailure {...error} /></div>}
      <div className="evidence-actions">
        <Button type="submit" icon={calculation ? RefreshCw : Calculator} variant="primary" disabled={!a || !slots.B.source || !validPrecision || Boolean(working)}>
          {calculation ? t('重新计算', 'Recalculate') : t('执行计算', 'Calculate')}
        </Button>
        {working && <Button onClick={() => active.current?.abort()}>{t('停止', 'Stop')}</Button>}
      </div>
    </form>
    {calculation && <CalculationResults calculation={calculation} candidate={candidate} upstreamChanged={upstreamChanged}
      open={open} resultHeading={resultHeading} focusResults={focusResults} manuscript={manuscript} signal={signal}
      keep={() => setCandidate(null)} adopt={() => { setCalculation(candidate); setCandidate(null); focusResults(); }} />}
  </>;
}
