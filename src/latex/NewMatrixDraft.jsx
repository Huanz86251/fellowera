import { useId, useLayoutEffect, useMemo, useState } from 'react';
import { Button, useFocusRequest } from '../shared/ui.jsx';
import { useLanguage } from '../shared/locale.jsx';
import { MatrixDataFields, MatrixDropIssue, useMatrixData } from './MatrixDataFields.jsx';
import { MatrixDataIssue, MatrixDataPreview } from './MatrixPasteFields.jsx';
import { matrixFromData } from './matrixDraft.js';
import { matrixFences } from './mathPalette.js';

export function NewMatrixDraft({ value, target, intake, apply, dismiss }) {
  const { t } = useLanguage();
  const [environment, setEnvironment] = useState('pmatrix');
  const [pasteRef, focusPaste] = useFocusRequest();
  const [sheetRef, focusSheet] = useFocusRequest();
  const [openRef, focusOpen] = useFocusRequest();
  const descriptionId = useId();
  const data = useMatrixData(intake);
  const { file, draft, worksheet, rows, asLatex } = data;
  const hasDraft = Boolean(draft);
  const sheetsReady = Boolean(worksheet.sheets);
  const plan = useMemo(() => rows ? matrixFromData(rows, environment, asLatex) : null, [rows, environment, asLatex]);
  const issue = data.issue ?? plan?.issue ??
    (plan && value.length - (target.to - target.from) + plan.value.length > 18000 ? 'length' : null);
  const ready = plan?.cells && !issue;
  const [, zh, en] = matrixFences.find(([name]) => name === environment);
  const dimensions = ready && plan.nextHeight + ' × ' + plan.nextWidth;

  useLayoutEffect(() => {
    if (!file && hasDraft) focusPaste();
    else focusOpen();
  }, []);
  useLayoutEffect(() => {
    if (sheetsReady) focusSheet();
  }, [file, sheetsReady, focusSheet]);

  function insert() {
    const next = value.slice(0, target.from) + plan.value + value.slice(target.to);
    const end = target.from + plan.value.length;
    apply({ value: next, selection: { from: end, to: end } });
  }

  return <fieldset className="latex-matrix-options latex-matrix-pasting" onPaste={data.paste} onDrop={data.drop}
    onDragOver={(event) => { if (event.dataTransfer.types.includes('Files')) event.preventDefault(); }}>
    <legend>{t('从数据生成矩阵', 'Matrix from data')}</legend>
    <MatrixDropIssue data={data} />
    <MatrixDataFields data={data} pasteRef={pasteRef} sheetRef={sheetRef} openRef={openRef} focusClipboard={focusPaste} />
    <label>{t('矩阵括号', 'Matrix delimiters')}
      <select value={environment} onChange={(event) => setEnvironment(event.target.value)}>
        {matrixFences.map(([name, chinese, english]) => <option key={name} value={name}>{t(chinese, english)}</option>)}
      </select>
    </label>
    {issue && <MatrixDataIssue issue={issue} plan={plan} />}
    {ready && <MatrixDataPreview plan={plan} title={t('新矩阵预览', 'New matrix preview')}
      label={t('矩阵数据范围', 'Matrix data range')} />}
    <div className="latex-matrix-actions">
      {ready && <div className="latex-matrix-destination latex-new-matrix-destination" id={descriptionId}>
        <span>{dimensions} · {t(zh, en)}</span>
        {target.text && <span>{t('替换公式选区', 'Replace formula selection')} <code title={target.text}>{target.text}</code></span>}
      </div>}
      <Button onClick={dismiss}>{t('返回公式', 'Back to formula')}</Button>
      {ready && <Button variant="primary" aria-describedby={descriptionId} onClick={insert}>
        {t('插入矩阵草稿', 'Insert matrix in draft')}
      </Button>}
    </div>
  </fieldset>;
}
