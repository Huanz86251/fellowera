import { useId, useMemo } from 'react';
import { Button } from '../shared/ui.jsx';
import { useLanguage } from '../shared/locale.jsx';
import { formulaDraftMarker } from './compose.js';
import { matrixColumnLimit, pasteNativeMatrix } from './matrixDraft.js';

function BeforeAfter({ cell }) {
  const { t } = useLanguage();
  const previous = cell.before === formulaDraftMarker || cell.before === '{}' ? '' : cell.before;
  return <td data-overwrite={Boolean(previous && cell.changed)}>
    {previous && cell.changed && <del aria-label={t('原内容', 'Previous value')}>{previous}</del>}
    <span>{cell.incoming.trim() ? cell.incoming : t('空', 'Empty')}</span>
  </td>;
}

const rowTitle = (t, row) => t('第 {row} 行', 'Row {row}', { row: row + 1 });
const columnTitle = (t, column) => t('第 {column} 列', 'Column {column}', { column: column + 1 });

export function MatrixDataIssue({ issue, plan }) {
  const { t } = useLanguage();
  const text = issue === 'cell' ? t('{row}、{column}需要填写单个 LaTeX 表达式。',
    '{row}, {column} needs one LaTeX cell expression.',
    { row: rowTitle(t, plan.row), column: columnTitle(t, plan.column) })
    : issue === 'limit' ? t('选区超出矩阵大小上限。请选择更小的范围。', 'The range exceeds the matrix size limit. Choose a smaller range.')
      : issue === 'length' ? t('公式长度超出可编辑范围。请选择更小的选区。', 'The formula would become too long. Choose a smaller range.')
        : issue === 'shape' ? t('当前单元格结构无法套入选区。请检查选区和目标矩阵。', 'The range does not fit this matrix structure. Check the input and target.')
          : t('请检查选区大小或 CSV 引号。最多可粘贴 36 行、10 列。', 'Check the range size or CSV quotes. A paste can contain up to 36 rows and 10 columns.');
  return <p className="error-text" role="status">{text}</p>;
}

export function MatrixDataPreview({ plan, title, label }) {
  const { t } = useLanguage();
  return <div className="latex-matrix-paste-preview" tabIndex={0} aria-label={label}>
    <table aria-label={title}>
      <thead><tr><td aria-hidden="true" />
        {plan.cells[0].map((_, c) => <th scope="col" key={c}>{columnTitle(t, plan.columnStart + c)}</th>)}
      </tr></thead>
      <tbody>
        {plan.cells.map((row, r) => <tr key={r}><th scope="row">{rowTitle(t, plan.rowStart + r)}</th>
          {row.map((cell, c) => <BeforeAfter key={c} cell={cell} />)}
        </tr>)}
      </tbody>
    </table>
  </div>;
}

export function MatrixPasteFields({ value, matrix, position, setPosition, rows, inputIssue, workbookTarget,
  asLatex, apply, dismiss, children }) {
  const { t } = useLanguage();
  const destinationId = useId();
  const plan = useMemo(() => rows ? pasteNativeMatrix(value, matrix, position.row, position.column, rows, asLatex) : null,
    [value, matrix, position, rows, asLatex]);
  const issue = inputIssue ?? plan?.issue;
  const dimensions = plan?.cells && plan.nextHeight + ' × ' + plan.nextWidth;
  const grows = plan?.cells && (plan.nextHeight > matrix.rows.length || plan.nextWidth > matrix.columns);
  const destination = workbookTarget && plan?.cells &&
    [t('矩阵 {workbooktarget}', 'Matrix {workbooktarget}', { workbooktarget: workbookTarget }), rowTitle(t, plan.rowStart), columnTitle(t, plan.columnStart)].join(' · ');
  function positionOptions(size, canAppend, label) {
    return Array.from({ length: size + Number(canAppend) }, (_, index) =>
      <option value={index} key={index}>{label(index)}{index === size ? t('（追加）', ' (append)') : ''}</option>);
  }
  function pick(axis, event) {
    setPosition({ ...position, [axis]: Number(event.target.value) });
  }

  return <>
    <div className="latex-form-row">
      <label>{t('起始行', 'Start row')}
        <select value={position.row} onChange={(event) => pick('row', event)}>
          {positionOptions(matrix.rows.length, true, (index) => rowTitle(t, index))}
        </select>
      </label>
      <label>{t('起始列', 'Start column')}
        <select value={position.column} onChange={(event) => pick('column', event)}>
          {positionOptions(matrix.columns, matrix.columns < matrixColumnLimit, (index) => columnTitle(t, index))}
        </select>
      </label>
    </div>
    {children}
    {issue && <MatrixDataIssue issue={issue} plan={plan} />}
    {plan?.cells && <>
      <p className="latex-help latex-matrix-paste-summary" role="status">
        {t('替换 {overwritten} 个已有值', 'Replace {overwritten} existing values', { overwritten: plan.overwritten })}
        {grows && ' · ' + t('矩阵扩至 {dimensions}', 'Grow matrix to {dimensions}', { dimensions })}
        {!plan.changed && ' · ' + t('选区内容相同', 'Same contents')}
      </p>
      <MatrixDataPreview plan={plan} title={t('矩阵粘贴预览', 'Matrix paste preview')}
        label={t('矩阵写入范围', 'Matrix destination range')} />
    </>}
    <div className="latex-matrix-actions">
      {destination && <p className="latex-help latex-matrix-destination" id={destinationId}>{destination}</p>}
      <Button onClick={dismiss}>{t('返回公式', 'Back to formula')}</Button>
      {plan?.cells && <Button variant="primary" disabled={!plan.changed} aria-describedby={destination ? destinationId : undefined}
        onClick={() => apply(plan)}>
        {t('写入矩阵草稿', 'Paste into matrix draft')}
      </Button>}
    </div>
  </>;
}
