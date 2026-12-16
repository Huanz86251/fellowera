import { useId, useLayoutEffect } from 'react';
import { Button, useFocusRequest } from '../shared/ui.jsx';
import { useLanguage } from '../shared/locale.jsx';

function placementMessage(issue, t) {
  switch (issue.kind) {
    case 'fence':
      return issue.blocked ? placementMessage(issue.blocked, t)
        : t('选区跨越了配对括号。请选择要替换的范围。', 'The selection crosses paired delimiters. Choose the range to replace.');
    case 'unmatched':
      return t('此定界命令缺少可确认的配对。请检查公式源码。', 'Check the source for the matching delimiter of this command.');
    case 'command':
      return t('选区切开了这个命令。请重新选择完整表达式。', 'The selection cuts through this command. Select a complete expression.');
    case 'metadata':
      return t('替换范围触及公式编号设置或引用标签。请在公式内容内重选。',
        'The replacement range includes an equation numbering command or reference label. Choose a range in the equation body.');
    case 'alignment':
      return t('替换范围跨越了对齐单元。请在同一单元内重选。',
        'The replacement range crosses alignment cells. Select an expression within one cell.');
    case 'literal':
      return t('选区包含注释或逐字内容。请在公式内容内重新选取。', 'The range includes a comment or verbatim text. Choose a range in the equation body.');
    case 'script':
      return t('当前选区在上标或下标的位置。请在公式内容内重新选取。', 'The selection starts at a subscript or superscript. Choose a range in the equation body.');
    case 'group':
      return t('选区切开了一个公式分组或环境。请选择完整表达式。', 'The range crosses an equation group or environment. Select a complete expression.');
    default:
      return t('请在公式源码中选择要替换的表达式，或把光标放到公式内容内。',
        'Select an expression in LaTeX source or place the caret inside the equation body.');
  }
}

export function MatrixIntakeNotice({ intake }) {
  const { t } = useLanguage();
  if (!intake?.file && !intake?.paste) return null;
  return <span className="latex-matrix-destination" role="status">
    {intake.file ? <>{t('已保留工作簿', 'Workbook kept')} <strong>{intake.file.name}</strong></>
      : t('已保留粘贴的单元格。', 'The pasted cells are ready to use.')}
  </span>;
}

export function MatrixPlacement({ issue, intake, choose, adjust }) {
  const { t } = useLanguage();
  const [notice, focusNotice] = useFocusRequest();
  const id = useId();
  useLayoutEffect(() => { focusNotice(); }, [focusNotice]);
  const labels = {
    inside: t('选择括号内内容', 'Select inside delimiters'),
    whole: t('选择整对括号', 'Select complete pair'),
    expand: t('扩展到完整括号', 'Include complete pairs'),
  };

  const fences = [...(issue.fences ?? []), issue.command ?? issue.blocked?.command].filter(Boolean);

  return <fieldset className="latex-matrix-options latex-matrix-placement">
    <legend>{t('选择矩阵插入位置', 'Choose matrix placement')}</legend>
    <p className="latex-matrix-placement-notice" ref={notice} tabIndex={-1} role="status"
      aria-describedby={fences.length ? id + '-delimiters' : undefined}>
      {placementMessage(issue, t)}
    </p>
    {Boolean(fences.length) && <div className="latex-matrix-fence-list" id={id + '-delimiters'}>
      {fences.map((fence, index) => <code key={index}>{fence}</code>)}
      {Boolean(issue.moreFences) && <span>{t('另有 ' + issue.moreFences + ' 组', '+' + issue.moreFences + ' more')}</span>}
    </div>}
    {issue.options?.map(({ kind, target }) => <div className="latex-matrix-placement-choice" key={kind}>
      <code id={id + kind} tabIndex={target.text.length > 160 ? 0 : undefined}>
        {target.text || t('在括号内插入', 'Insert inside the delimiters')}
      </code>
      <Button aria-describedby={id + kind} onClick={() => choose(target)}>{labels[kind]}</Button>
    </div>)}
    <div className="latex-matrix-actions">
      <MatrixIntakeNotice intake={intake} />
      <Button onClick={adjust}>{t('返回源码重选', 'Adjust selection in source')}</Button>
    </div>
  </fieldset>;
}
