import { previewPrefix } from '../shared/text-segments.js';
import { useLayoutEffect, useState } from 'react';
import { Button, Segmented, useFocusRequest } from '../shared/ui.jsx';
import { useLanguage } from '../shared/locale.jsx';
import { formulaDraftMarker } from './compose.js';
import { MatrixPasteFields } from './MatrixPasteFields.jsx';
import { matrixColumnLimit, changeNativeMatrix, nativeMatrixCells } from './matrixDraft.js';
import { matrixFences } from './mathPalette.js';
import { MatrixDataFields, MatrixDropIssue, useMatrixData } from './MatrixDataFields.jsx';

function positionAt(matrix, axis, cursor) {
  if (!matrix || !cursor) return 0;
  const row = matrix.rows.findIndex(({ from, to }) => cursor.from >= from && cursor.to <= to);
  if (axis === 'row' || row < 0) return Math.max(0, row);
  return Math.max(0, matrix.rows[row].cells.findIndex(({ from, to }) => cursor.from >= from && cursor.to <= to));
}

function cellAt(matrix, cursor) {
  return { row: positionAt(matrix, 'row', cursor), column: positionAt(matrix, 'column', cursor) };
}

export function MatrixDraftEditor({ value, matrices, initialIndex, cursor, intake, apply, dismiss }) {
  const { t } = useLanguage();
  const [control, requestFocus] = useFocusRequest();
  const [pasteField, focusPaste] = useFocusRequest();
  const [sheetField, focusSheet] = useFocusRequest();
  const [matrixIndex, setMatrixIndex] = useState(initialIndex);
  const [axis, setAxis] = useState(intake ? 'paste' : 'row');
  const [position, setPosition] = useState(() => cellAt(matrices[initialIndex], cursor));
  const data = useMatrixData(intake);
  const { file, worksheet } = data;
  const sheetsReady = Boolean(worksheet.sheets);
  const [fence, setFence] = useState('');
  const [issue, setIssue] = useState(false);

  const matrix = matrices[matrixIndex];
  const byRow = axis === 'row';
  const size = matrix ? byRow ? matrix.rows.length : matrix.columns : 0;
  const index = Math.min(position[byRow ? 'row' : 'column'], size - 1);
  const newColumnAllowed = byRow || size < matrixColumnLimit;
  const sizeLabel = (target) => target.rows.length + ' × ' + target.columns;
  const hasDelimiters = matrix && matrix.environment !== 'smallmatrix';
  const copy = (cell) => value.slice(cell.from, cell.to).trim();

  useLayoutEffect(() => { requestFocus(); }, []);
  useLayoutEffect(() => {
    if (axis !== 'paste' || !matrix) return;
    if (!file) focusPaste();
    else if (sheetsReady) focusSheet();
  }, [axis, matrix, file, sheetsReady, focusPaste, focusSheet]);

  function chooseMatrix(position) {
    setMatrixIndex(position);
    setAxis(axis === 'paste' ? 'paste' : 'row');
    setPosition(cellAt(matrices[position], cursor));
    setFence('');
    setIssue(false);
  }

  function chooseAxis(next) {
    setAxis(next);
    setIssue(false);
  }

  function adjust(operation) {
    const plan = changeNativeMatrix(value, matrix, { axis, index, operation, environment: fence });
    if (!plan || plan.value.length > 18000) {
      setIssue(true);
      return;
    }
    apply(plan);
  }

  const slot = byRow ? t('选中行', 'Selected row') : t('选中列', 'Selected column');

  return <fieldset className={'latex-matrix-options latex-matrix-editor' + (axis === 'paste' ? ' latex-matrix-pasting' : '')}
    onPaste={(event) => { if (data.paste(event)) chooseAxis('paste'); }}
    onDrop={(event) => { if (data.drop(event)) chooseAxis('paste'); }} onDragOver={(event) => { if (event.dataTransfer.types.includes('Files')) event.preventDefault(); }}>
    <legend>{t('调整矩阵', 'Edit matrix')}</legend>
    <MatrixDropIssue data={data} />
    {matrices.length > 1 && <label>{t('选择矩阵', 'Choose matrix')}
      <select ref={control} value={matrixIndex} onChange={(event) => chooseMatrix(Number(event.target.value))}>
        <option value={-1} disabled>{t('选择要调整的矩阵', 'Choose the matrix to edit')}</option>
        {matrices.map((target, position) => {
          const sample = copy(target.rows[0].cells[0]).replace(/\s+/g, ' ');
          const preview = sample ? ' · ' + previewPrefix(sample, 25) + (sample.length > 25 ? '…' : '') : '';
          return <option key={target.from} value={position}>{t('矩阵 ', 'Matrix ')}{position + 1} · {sizeLabel(target)}{preview}</option>;
        })}
      </select>
    </label>}
    {matrix && <>
      <Segmented label={t('矩阵调整方式', 'Matrix adjustment')} value={axis} onChange={chooseAxis}
        items={[{ id: 'row', label: t('行', 'Rows') }, { id: 'column', label: t('列', 'Columns') },
          ...(hasDelimiters ? [{ id: 'delimiters', label: t('括号', 'Delimiters') }] : []),
          { id: 'paste', label: t('粘贴', 'Paste') }]} />
      {axis === 'paste' ? <MatrixPasteFields value={value} matrix={matrix} position={position} setPosition={setPosition}
        rows={data.rows} inputIssue={data.issue} workbookTarget={file ? matrixIndex + 1 : null}
        asLatex={data.asLatex} apply={apply} dismiss={dismiss}>
        <MatrixDataFields data={data} pasteRef={pasteField} sheetRef={sheetField} />
      </MatrixPasteFields>
        : axis === 'delimiters' ? <>
        <label>{t('矩阵括号', 'Matrix delimiters')}
          <select value={fence || matrix.environment} onChange={(event) => { setFence(event.target.value); setIssue(false); }}>
            {matrixFences.map(([name, zh, en]) => <option key={name} value={name}>{t(zh, en)}</option>)}
          </select>
        </label>
        <div className="latex-matrix-actions"><Button variant="primary" disabled={!fence || fence === matrix.environment}
          onClick={() => adjust('change')}>{t('更换括号', 'Change delimiters')}</Button></div>
      </> : <>
        <label>{slot}
          <select ref={matrices.length === 1 ? control : undefined} value={index}
            onChange={(event) => { setPosition({ ...position, [axis]: Number(event.target.value) }); setIssue(false); }}>
            {Array.from({ length: size }, (_, position) => <option key={position} value={position}>
              {byRow ? t('第 {row} 行（共 {total} 行）', 'Row {row} of {total}', { row: position + 1, total: size })
                : t('第 {column} 列（共 {total} 列）', 'Column {column} of {total}', { column: position + 1, total: size })}
            </option>)}
          </select>
        </label>
        <ul className="latex-matrix-cells" aria-label={t('选中内容', 'Selected cells')}>
          {nativeMatrixCells(matrix, axis, index).map((cell) => {
            const source = copy(cell);
            return <li key={cell.from} title={source}><code>{source === formulaDraftMarker ? t('待填', 'Blank')
              : source || t('空', 'Empty')}</code></li>;
          })}
        </ul>
        <div className="latex-matrix-edit-buttons">
          <Button disabled={!newColumnAllowed} onClick={() => adjust('before')}>
            {byRow ? t('上方插入行', 'Insert row above') : t('左侧插入列', 'Insert column left')}</Button>
          <Button disabled={!newColumnAllowed} onClick={() => adjust('after')}>
            {byRow ? t('下方插入行', 'Insert row below') : t('右侧插入列', 'Insert column right')}</Button>
          <Button className="latex-matrix-remove" disabled={size < 2} onClick={() => adjust('remove')}>
            {byRow ? t('删除该行', 'Remove row') : t('删除该列', 'Remove column')}</Button>
        </div>
      </>}
    </>}
    {issue && <p className="error-text" role="status">
      {t('这次矩阵调整超出了公式可编辑的范围。', 'This matrix change exceeds the formula editor’s limits.')}</p>}
    {(axis !== 'paste' || !matrix) && <div className="latex-matrix-actions"><Button onClick={dismiss}>{t('返回公式', 'Back to formula')}</Button></div>}
  </fieldset>;
}
