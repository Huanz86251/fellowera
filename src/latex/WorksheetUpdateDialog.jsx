import { FailureMessage } from '../shared/FailureMessage.jsx';
import { useEffect, useId, useMemo, useRef, useState } from 'react';
import { FileSpreadsheet } from 'lucide-react';
import { Button, Dialog, Loader, useFocusRequest } from '../shared/ui.jsx';
import { useLanguage } from '../shared/locale.jsx';
import { columnName, readRange } from '../spreadsheet/cells.js';
import { assetName } from './authoring.js';
import { nativeTableRowLines } from './nativeTables.js';
import { sameTypesetting } from './project.js';
import { PreparedTrialDialog } from './ReferenceFormatReview.jsx';
import { tablePartLabels, TableRowWindow } from './TableGrid.jsx';
import { usePreparedTrial } from './usePreparedTrial.js';
import { createWorksheetLink, reviewWorksheetChanges, worksheetDigest, worksheetReviewHold, worksheetUpdatePlan } from './worksheetTable.js';
import { worksheetDisplayRows } from './worksheetDisplay.js';
import { WorksheetColumnMapping } from './WorksheetColumnMapping.jsx';
import { worksheetColumnAlignment, worksheetSourceColumnLimit } from './worksheetColumns.js';
import { readWorksheetDrop, useWorksheetRange, WorksheetRangeFields, WorksheetReadingStatus, worksheetFileTypes } from './WorksheetRangeFields.jsx';
import { worksheetRemovalConfirmation, worksheetReviewCaption } from './worksheetUpdateCopy.js';

const emptyChoices = new Map();
const errorMessages = {
  structure: '表格行结构已变化。请先复核现有表格，再更新工作簿数据。',
  merged: '链接范围需要独立单元格。请先在表格编辑器中复核合并单元格。',
  width: '请重新打开上次使用的工作表范围，并将各列与稿件表格对应。',
  'column-map': '请匹配剩余列，或选择保留对应的稿件内容。',
  'column-map-key': '请在两份工作簿中都匹配编号列，或换一列作为编号。',
  rows: '请保留链接的表头行和至少一条数据。',
  limit: '选区可能超过表格行数上限。重复表头和续页提示也计入上限。',
  'protected-row': '待删除的行含有 LaTeX 或注释。请先去源码复核这行内容。',
  'row-order-layout': '表格行之间有自定义布局。若要更新单元格，请选择保持稿件顺序，并取消增删行。',
};

function worksheetError(t, failure) {
  const problem = failure.keyIssue;
  if (!problem) return t(errorMessages[failure.code] || failure.message, failure.message);
  const where = {
    previous: t('上次工作簿', 'Previous workbook'), revised: t('新版工作簿', 'Revised workbook'),
    manuscript: t('稿件数据行', 'Manuscript data rows'),
  }[problem.where];
  const details = where + ' · ' + problem.locations.join(', ');
  if (problem.reason === 'duplicate') return t('这些位置的编号重复。', 'These positions use the same identifier.') + ' ' + details + ' · ' + problem.key;
  if (problem.reason === 'blank') return t('该位置需要填写编号。', 'Enter an identifier at this position.') + ' ' + details;
  return t('该位置需要能直接读取的文字编号。', 'Use a literal identifier at this position.') + ' ' + details;
}

function WorksheetChanges({ review, choices, onChoice, removeRows, onRemoveRows, path, reviewedRows }) {
  const { locale, t } = useLanguage();
  const contextId = useId();
  const [current, setCurrent] = useState({ review, page: 0 });
  const pageSize = 8;
  const entries = useMemo(() => [
    ...review.edits.filter(({ conflict }) => conflict),
    ...review.removals.map((row) => ({ ...row, type: 'remove', id: 'remove-' + row.index })),
    ...review.appended.map((row, index) => ({ ...row, type: 'add', id: row.id ?? 'add-' + index })),
    ...(review.moves ?? []).map((row, index) => ({ ...row, type: 'move', id: 'move-' + index })),
    ...review.edits.filter(({ conflict }) => !conflict),
  ], [review]);
  const page = current.review === review ? current.page : 0;
  return <section className="latex-worksheet-changes" aria-label={t('工作簿差异', 'Worksheet changes')}>
    <p className="latex-worksheet-summary" role="status">{worksheetReviewCaption(locale, review)}</p>
    {!entries.length && <p className="latex-help">{t('所选范围没有新数据。可以保留这份新版工作簿。', 'The selected cells have no new data. You can still keep this workbook version.')}</p>}
    {entries.length > 0 && <>
      <p className="latex-help">{review.keyed
        ? t('按编号核对。稿件手改和待删除行默认保留。', 'Changes follow identifiers. Keep source edits and removed worksheet rows by default.')
        : t('按单元格位置核对。手改冲突默认保留稿件内容。', 'Changes follow worksheet cell positions. Source edits are kept by default.')}</p>
      <TableRowWindow label={t('可见变化', 'Visible changes')} count={entries.length} pageSize={pageSize} page={page}
        choose={(next) => setCurrent({ review, page: next })} />
      <ul className="latex-worksheet-change-list">
        {entries.slice(page * pageSize, (page + 1) * pageSize).map((item) => {
          if (item.type === 'remove') {
            const anchoredLine = reviewedRows.get(item.index);
            const description = anchoredLine && contextId + item.id + '-review';
            const location = path + ':' + anchoredLine;
            return <li key={item.id} className="latex-worksheet-change">
              <strong>{review.keyed ? item.key + t(' · 新版工作簿已移除', ' · removed from workbook')
                : t('删除行 ', 'Remove row ') + item.worksheetRow}{item.edited && t(' · 稿件中改过', ' · edited in manuscript')}</strong>
              <p>{item.before.join(' · ')}</p>
              {description && <p id={description} className="latex-help">{t('这一行有审阅注释（{location}），请保留。', 'Keep this row. It has a source review at {location}.', { location })}</p>}
              {review.keyed && <label className="latex-checkbox">
                <input type="checkbox" aria-label={t('从稿件删除 ', 'Remove from manuscript ') + item.key} aria-describedby={description}
                  disabled={Boolean(anchoredLine) && !choices.get(item.id)}
                  checked={choices.get(item.id) ?? false} onChange={(event) => onChoice(item.id, event.target.checked)} />
                {t('从稿件删除', 'Remove from manuscript')}
              </label>}
            </li>;
          }
          if (item.type === 'add') return <li key={item.id} className="latex-worksheet-change">
            <strong>{item.conflict ? item.key + t(' · 稿件中已删除', ' · deleted in manuscript')
              : t('新增行 ', 'Add row ') + (review.area.top + item.position + 1)}</strong>
            <p>{item.values.join(' · ')}</p>
            {review.keyed && <label className="latex-checkbox">
              <input type="checkbox" aria-label={(item.conflict ? t('恢复 ', 'Restore ') : t('加入 ', 'Add ')) + item.key}
                checked={choices.get(item.id) ?? !item.conflict} onChange={(event) => onChoice(item.id, event.target.checked)} />
              {item.conflict ? t('恢复这行', 'Restore this row') : t('加入稿件', 'Add to manuscript')}
            </label>}
          </li>;
          if (item.type === 'move') return <li key={item.id} className="latex-worksheet-change">
            <strong>{item.key + t(' · 调整顺序', ' · reorder')}</strong>
            <p>{t('稿件数据第 {manuscript} 行 · 工作表第 {worksheet} 行',
              'Manuscript data row {manuscript} · Worksheet row {worksheet}',
              { manuscript: item.manuscriptRow, worksheet: item.worksheetRow })}</p>
          </li>;
          const label = item.address + (item.part ? ' · ' + t(...tablePartLabels[item.part]) : '');
          const context = [item.rowName, item.columnTitle].filter(Boolean).join(' · ');
          const describedBy = context ? contextId + item.id : undefined;
          return <li key={item.id} className="latex-worksheet-change">
            <strong>{label}{item.conflict && t(' · 稿件有改动', ' · source edit')}</strong>
            {context && <p id={describedBy} className="latex-worksheet-change-context">{context}</p>}
            <dl>
              {item.conflict && <div><dt>{t('上次工作簿', 'Previous workbook')}</dt><dd>{item.before || '∅'}</dd></div>}
              <div><dt>{t('稿件', 'Manuscript')}</dt><dd>{item.current || '∅'}</dd></div>
              <div><dt>{t('新版工作簿', 'Revised workbook')}</dt><dd>{item.incoming || '∅'}</dd></div>
            </dl>
            {item.values && <p className="latex-help">{t('首列内容有变化，请整行核对。', 'The first column changed. Review the entire row together.')}</p>}
            {item.protected ? <span>{t('保留 LaTeX 源码和注释', 'Keep LaTeX source and comments')}</span>
              : <label className="latex-checkbox"><input type="checkbox" aria-label={(item.values ? t('使用工作簿整行 ', 'Use worksheet row for ') : t('使用工作簿值 ', 'Use worksheet value for ')) + label}
                aria-describedby={describedBy} checked={choices.get(item.id) ?? !item.conflict}
                onChange={(event) => onChoice(item.id, event.target.checked)} />
              {item.values ? t('使用工作簿整行', 'Use worksheet row') : t('使用工作簿值', 'Use worksheet value')}</label>}
          </li>;
        })}
      </ul>
    </>}
    {!review.keyed && review.removals.length > 0 && <label className="latex-checkbox latex-worksheet-remove">
      <input type="checkbox" checked={removeRows} onChange={(event) => onRemoveRows(event.target.checked)} />
      {worksheetRemovalConfirmation(locale, review.removals.length)}
    </label>}
  </section>;
}

export function WorksheetUpdateDialog({ table, rows, origin, original, project, bindings, reviewLines, initialFile, compile, busy, apply, back }) {
  const { locale, t } = useLanguage();
  const { link } = origin;
  const [file, setFile] = useState(initialFile ?? null);
  const [previousFile, setPreviousFile] = useState(null);
  const [checked, setChecked] = useState(null);
  const [mappedColumns, setMappedColumns] = useState(null);
  const [decisions, setDecisions] = useState(null);
  const [column, setColumn] = useState(link.keyColumn ?? null);
  const [order, setOrder] = useState(link.rowOrder ?? 'worksheet');
  const [error, setError] = useState('');
  const [preparing, setPreparing] = useState(false);
  const replacement = useRef(null), baselinePicker = useRef(null);
  const [chooseButton, focusChoose] = useFocusRequest();
  const attachment = original.files[link.path];
  const stored = useMemo(() => attachment === undefined ? null : new File([attachment], link.path.split('/').at(-1)),
    [attachment, link.path]);
  const showDecimals = link.decimalPlaces !== undefined;
  const previous = useWorksheetRange(previousFile ?? stored, table.rowLimit, { ...link, whole: false }, worksheetSourceColumnLimit, showDecimals);
  const worksheet = useWorksheetRange(file, table.rowLimit, link, worksheetSourceColumnLimit, showDecimals);
  const stale = !sameTypesetting(original, project);
  const staleNotice = t('项目已变化。请重新打开表格后再更新工作簿。', 'The project changed. Reopen the table before updating the workbook.');
  const { attempt, begin, clear } = usePreparedTrial(async (plan, signal) => {
    const trial = await compile(plan.draft, signal);
    const issue = trial?.issues.find(({ severity }) => severity === 'error');
    return issue || !trial?.result ? { problem: issue || {} } : { verified: trial };
  });

  useEffect(() => {
    if (!previous.rows) return;
    let active = true;
    worksheetDigest(previous.rows).then((digest) => {
      if (active) setChecked({ rows: previous.rows, digest });
    }).catch(() => {
      if (active) setChecked({ rows: previous.rows, digest: '' });
    });
    return () => { active = false; };
  }, [previous.rows]);

  const verified = Boolean(checked && checked.rows === previous.rows && checked.digest === link.digest);
  const oldCheck = Boolean(!verified && checked && checked.rows === previous.rows);
  const baselineProblem = !stored && !previousFile || previous.failure || previous.issue || previous.needsSheet || oldCheck;
  const checkingPrevious = t('正在核对原始数据…', 'Checking previous worksheet values…');
  const baseline = useMemo(() => worksheetDisplayRows(previous.rows, previous.decimalCells, link.decimalPlaces),
    [previous.rows, previous.decimalCells, link.decimalPlaces]);
  const incoming = useMemo(() => worksheetDisplayRows(worksheet.rows, worksheet.decimalCells, link.decimalPlaces),
    [worksheet.rows, worksheet.decimalCells, link.decimalPlaces]);
  const columnScope = useMemo(() => ({ baseline, incoming, range: worksheet.range }), [baseline, incoming, worksheet.range]);
  const columnChoices = mappedColumns?.scope === columnScope ? mappedColumns.choices : emptyChoices;
  const alignment = useMemo(() => verified && columnScope.incoming
    ? worksheetColumnAlignment(link, columnScope.baseline, columnScope.incoming, table, columnChoices) : null,
  [verified, columnScope, table, link, columnChoices]);
  const reviewScope = useMemo(() => ({ ...columnScope, column, columns: alignment?.columns }),
    [columnScope, alignment, column]);
  const result = useMemo(() => {
    if (!verified || !reviewScope.incoming || alignment?.unresolved) return null;
    try {
      return { review: reviewWorksheetChanges(table, rows, link, reviewScope.baseline, { range: reviewScope.range, rows: reviewScope.incoming },
        { column, order, columns: reviewScope.columns }) };
    }
    catch (failure) { return { failure }; }
  }, [verified, reviewScope, table, rows, link, order, alignment]);
  const startColumn = alignment && readRange(worksheet.range).left;
  const review = result?.review;
  const choice = decisions?.scope === reviewScope ? decisions : null;
  const choices = choice?.choices ?? emptyChoices;
  const removeRows = choice?.removeRows ?? false;
  const reviewedRows = useMemo(() => {
    const anchors = new Map();
    if (!review?.keyed || !review.removals.length || !reviewLines.length) return anchors;
    const rowsByLine = nativeTableRowLines(table, original.files[table.path], review.keyed.start);
    for (const line of reviewLines) {
      const row = rowsByLine.get(line);
      if (row !== undefined && !anchors.has(row)) anchors.set(row, line);
    }
    return anchors;
  }, [review, reviewLines, table, original.files]);
  const blocked = review?.keyed && review.removals.find(({ id, index }) => choices.get(id) && reviewedRows.has(index));
  const removalRequired = !review?.keyed && review?.removals.length && !removeRows;
  const staging = useMemo(() => ({ review, choices, removeRows, file, stale, blocked }), [review, choices, removeRows, file, stale, blocked]);
  const currentStaging = useRef(staging);
  currentStaging.current = staging;

  function chooseChange(id, value) {
    setDecisions({ scope: reviewScope, removeRows, choices: new Map(choices).set(id, value) });
  }

  function selectFile(next) {
    setFile(next);
    setError('');
  }

  function drop(event) {
    const picked = readWorksheetDrop(event);
    if (picked?.file) selectFile(picked.file);
    else if (picked) setError(t('请一次拖入一个工作簿。', 'Drop one workbook at a time.'));
  }

  async function preview(event) {
    event.preventDefault();
    if (!review || stale || busy || blocked || removalRequired) return;
    setError('');
    setPreparing(true);
    try {
      const { path } = assetName(file.name, original, 'data');
      const additions = { [path]: new Uint8Array(await file.arrayBuffer()) };
      const next = await createWorksheetLink(path, worksheet, link.repeat, link.headerRows,
        { column, order, columns: reviewScope.columns, decimalPlaces: link.decimalPlaces });
      if (currentStaging.current !== staging) return;
      const plan = worksheetUpdatePlan(original, table, origin, review, { choices, removeRows }, next, additions, bindings);
      void begin({ ...plan, review });
    } catch (failure) { setError(worksheetError(t, failure)); }
    finally { setPreparing(false); }
  }

  if (attempt) {
    const { plan } = attempt;
    const { sheet, range } = plan.worksheetBinding.link;
    const move = plan.sourceLineMoves;
    const conflict = !stale && move && worksheetReviewHold(t, move, reviewLines.find((line) => move.lines.get(line) === null));
    return <PreparedTrialDialog attempt={attempt} stale={stale || Boolean(conflict)} busy={busy} locateText={plan.focusText || ''} downloadName="worksheet-update-trial.pdf"
      title={t('表格数据更新预览', 'Worksheet update preview')} backLabel={t('返回核对数据', 'Back to worksheet changes')}
      applyLabel={t('应用工作簿更新', 'Apply worksheet update')} staleNotice={conflict || staleNotice}
      failureMessage={t('试编译未完成。请重试或返回核对工作簿。', 'The trial did not compile. Retry or review the workbook.')}
      back={() => { clear(); focusChoose(); }} retry={() => begin(plan)} apply={apply}>
      <div className="latex-native-trial-context latex-multipage-context">
        <FileSpreadsheet size={18} aria-hidden="true" />
        <div className="latex-native-trial-cell">
          <strong>{sheet} · {range}</strong>
          {plan.focusAddress && <span>{plan.focusAddress}{plan.focusCell?.rowLabel && ' · ' + plan.focusCell.rowLabel}</span>}
          <span>{worksheetReviewCaption(locale, plan.review)}</span>
        </div>
        <code title={table.path + ':' + plan.focus.line}><span>{table.path}</span>:{plan.focus.line}</code>
      </div>
    </PreparedTrialDialog>;
  }

  const choosePrevious = <Button onClick={() => baselinePicker.current?.click()}>{t('选择上次工作簿', 'Choose previous workbook')}</Button>;
  return <Dialog wide title={t('更新表格数据', 'Refresh linked table')} initialFocus={chooseButton} dismiss={back}
    className="latex-writing-dialog latex-content-dialog latex-worksheet-update">
    <form className="latex-dialog-form latex-content-form" onSubmit={preview}
      onDragOver={(event) => { if (event.dataTransfer.types.includes('Files')) event.preventDefault(); }} onDrop={drop}>
      <div className="latex-content-fields">
        <div className="latex-worksheet-origin"><FileSpreadsheet size={19} aria-hidden="true" />
          <div><strong>{t('上次工作簿', 'Previous workbook')}</strong><span>{link.path}</span><code>{link.sheet} · {link.range}</code></div>
        </div>
        <WorksheetReadingStatus state={previous} label={checkingPrevious}>{choosePrevious}</WorksheetReadingStatus>
        {!previous.pending && previous.rows && !verified && !oldCheck && <Loader>{checkingPrevious}</Loader>}
        {baselineProblem && <div className="latex-worksheet-baseline">
          <p className="error-text" role="status">{!stored && !previousFile
            ? t('项目中缺少上次工作簿，请选择原文件。', 'The previous workbook is missing. Choose the original file.')
            : t('上次数据未能核对。请选择包含相同工作表和范围的原工作簿。', 'Previous values could not be verified. Choose the original workbook with the saved sheet and range.')}</p>
          {previous.failure && <Button onClick={previous.retry}>{t('重试原工作簿', 'Retry previous workbook')}</Button>}
          {choosePrevious}
        </div>}
        <input hidden type="file" ref={baselinePicker} accept={worksheetFileTypes} aria-label={t('上次工作簿文件', 'Previous workbook file')}
          onChange={(event) => { if (event.target.files[0]) setPreviousFile(event.target.files[0]); event.target.value = ''; }} />
        <div className="latex-worksheet-select">
          <Button ref={chooseButton} icon={FileSpreadsheet} onClick={() => replacement.current?.click()}>
            {file ? t('更换新版工作簿', 'Change revised workbook') : t('选择新版工作簿', 'Choose revised workbook')}</Button>
          {file && <span title={file.name}>{file.name}</span>}
        </div>
        <input hidden type="file" ref={replacement} accept={worksheetFileTypes} aria-label={t('新版工作簿文件', 'Revised workbook file')}
          onChange={(event) => { if (event.target.files[0]) selectFile(event.target.files[0]); event.target.value = ''; }} />
        {file && <WorksheetRangeFields state={worksheet} />}
        {file && worksheet.fullRange && worksheet.fullRange !== worksheet.range && <div className="latex-grid-tools">
          <Button onClick={() => worksheet.enter(worksheet.fullRange)}>{t('使用整张工作表', 'Use entire worksheet')}</Button>
        </div>}
        {alignment && <WorksheetColumnMapping alignment={alignment} start={startColumn} choices={columnChoices} onChange={(next) => {
          setMappedColumns({ scope: columnScope, choices: next });
          setError('');
        }} />}
        {alignment && <div className="latex-worksheet-matching">
          <label>{t('匹配行', 'Match rows')}<select value={column ?? ''} onChange={(event) => {
            setColumn(event.target.value === '' ? null : Number(event.target.value));
            setError('');
          }}>
            <option value="">{t('按单元格位置', 'By worksheet position')}</option>
            {alignment.destinations.map((heading, index) => {
              const mapped = alignment.columns[index];
              const location = mapped == null ? String(index + 1) : columnName(startColumn + mapped);
              return <option key={index} value={index} disabled={mapped == null || alignment.sources[index] === null}>
                {t('按编号列 ', 'By identifier column ') + location + (heading?.title ? ' · ' + heading.title : '')}
              </option>;
            })}
          </select></label>
          {column !== null && <label>{t('更新后的行顺序', 'Row order')}<select value={order} onChange={(event) => { setOrder(event.target.value); setError(''); }}>
            <option value="worksheet">{t('跟随新版工作簿', 'Follow revised workbook')}</option>
            <option value="manuscript">{t('保持稿件顺序', 'Keep manuscript order')}</option>
          </select></label>}
        </div>}
        {alignment && column !== null && <p className="latex-help">{order === 'worksheet'
          ? t('新版工作簿里没有的行，如果保留，会放在表格末尾。', 'Rows kept from the manuscript and absent from the workbook appear at the end.')
          : t('保留现有行的相对顺序，新增和恢复的行放在末尾。', 'Existing rows keep their order. Added and restored rows appear at the end.')}</p>}
        {result?.failure && <p className="error-text latex-worksheet-key-error" role="status">{worksheetError(t, result.failure)}</p>}
        {review && <WorksheetChanges review={review} choices={choices} removeRows={removeRows} path={table.path} reviewedRows={reviewedRows}
          onChoice={chooseChange}
          onRemoveRows={(checked) => setDecisions({ scope: reviewScope, removeRows: checked, choices })} />}
        {stale && <p className="latex-help" role="status">{staleNotice}</p>}
        {error && <p className="error-text" role="alert"><FailureMessage failure={error} /></p>}
      </div>
      <div>
        {blocked && <div className="latex-worksheet-blocked">
          <p className="error-text" role="alert">{t('编号 {key} 有审阅注释。', 'Identifier {key} has a source review.', { key: blocked.key })}</p>
          <Button onClick={() => chooseChange(blocked.id, false)}>{t('保留 {key}', 'Keep {key}', { key: blocked.key })}</Button>
        </div>}
        <div className="dialog-actions">
          <Button onClick={back}>{t('返回表格', 'Back to table')}</Button>
          <Button type="submit" variant="primary" disabled={!review || stale || busy || preparing || Boolean(blocked || removalRequired)}>
            {t('预览 PDF', 'Preview PDF')}</Button>
        </div>
      </div>
    </form>
  </Dialog>;
}
