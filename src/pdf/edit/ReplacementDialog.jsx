import { useEffect, useMemo, useState } from 'react';
import { useLanguage } from '../../shared/locale.jsx';
import { Button, Dialog, Loader } from '../../shared/ui.jsx';
import { DeliveryComparison } from '../DeliveryComparison.jsx';
import { replacementPreviewArea } from './replacement.js';
import { ReplacementFailure } from './ReplacementFailure.jsx';
import { originalTextComparisonLabels, replacementOrderNotice, retainedReadingTags } from './replacement-messages.js';
import { prepareReplacementPreview } from './replacement-preview.js';

export function ReplacementDialog({ choice, source, encrypted, pages, loadSource, finish, takeWorker, close, apply,
  prepared, backLabel, discard, showParagraph, addText, surroundings = false, onKeyboardApplied, formEntriesPending, saveTo, saveBefore }) {
  const { t, direction, formatNumber } = useLanguage();
  const paragraph = Boolean(choice.paragraph);
  const [candidate, setCandidate] = useState(prepared ?? null);
  const [error, setError] = useState(null);
  const [ready, setReady] = useState(false);
  const area = useMemo(() => replacementPreviewArea(choice.lines, choice.unit, surroundings), [choice, surroundings]);
  useEffect(() => {
    if (prepared) return;
    const controller = new AbortController();
    const signal = AbortSignal.any([source.signal, controller.signal]);
    prepareReplacementPreview({ choice, source, encrypted, loadSource, finish, takeWorker }, signal).then((result) => {
      if (signal.aborted) return;
      if (result.status === 'ready') setCandidate(result.candidate);
      else setError(result.status);
    }).catch((issue) => { if (!signal.aborted) setError(issue.message); });
    return () => controller.abort();
  }, []);
  const deleting = !choice.replacement.trim();
  const saveLabel = saveTo === 'file' ? t('将 PDF 保存到文件', 'Save PDF to a file') : t('下载 PDF', 'Download PDF');
  const formatting = candidate?.formatting;
  const paragraphMeasure = paragraph && candidate && {
    size: formatNumber(candidate.size), count: formatNumber(candidate.count),
  };
  const title = choice.formatStyle ? t('预览文字格式', 'Preview text formatting') : finish ? t('预览替换建议', 'Preview suggested replacement') :
    deleting ? t('预览删除正文', 'Preview removal of original text') :
    paragraph ? t('预览段落修改', 'Preview paragraph edit') : t('预览原文修改', 'Preview changes to original text');
  const wording = <div className="replacement-text-preview">
    <div><strong>{t('原文', 'Original text')}</strong><p dir="auto">{choice.old}</p></div>
    <div><strong>{t('修改后', 'After editing')}</strong><p dir={deleting ? direction : 'auto'}>{deleting ? t('删除所选文字', 'Remove the selected text') : choice.replacement}</p></div>
  </div>;
  return <Dialog title={title} dir={direction} className={choice.formatStyle ? 'replacement-dialog format-text-dialog' : 'replacement-dialog'} wide dismiss={close}>
    {!paragraph && !choice.formatStyle && wording}
    {formatting && <section className="pdf-format-proof" aria-label={t('文字与字体', 'Text and typeface')}>
      <p dir="auto">{choice.old}</p>
      <dl className="replacement-text-preview">
        {[[t('原字体', 'Original typeface'), formatting.before], [t('预览字体', 'Preview typeface'), formatting.after]].map(([label, style]) =>
          <div key={label}>
            <dt>{label}</dt>
            <dd><bdi>{style.font}</bdi> · <bdi>{formatNumber(style.size)} pt</bdi></dd>
            {style.color && <dd>{t('文字颜色', 'Text color')} <span className="source-color-sample" style={{ backgroundColor: style.color }} /> <bdi dir="ltr">{style.color.toUpperCase()}</bdi></dd>}
          </div>)}
      </dl>
    </section>}
    {!candidate && !error && <Loader>{t('正在本机生成并核对页面…', 'Preparing and checking the page on this device…')}</Loader>}
    <ReplacementFailure error={error} />
    {candidate && <>
      {paragraph && !deleting && <p className="muted" role="status">
        {candidate.count === 1
          ? t('原字号 {size} pt，共 {count} 行', '{count} line at the original {size} pt size', paragraphMeasure)
          : t('原字号 {size} pt，共 {count} 行', '{count} lines at the original {size} pt size', paragraphMeasure)}
      </p>}
      {candidate.typefaces && <div className="replacement-fonts muted" role="status">
        {t('新文字使用本机替代字体。', 'The new text uses a local substitute typeface.')}
        {candidate.typefaces.map(([before, after]) => <div key={before} style={{ overflowWrap: 'anywhere' }}>
          {t('原字体', 'Original typeface')} <bdi>{before}</bdi> · {t('预览字体', 'Preview typeface')} <bdi>{after}</bdi>
        </div>)}
      </div>}
      {paragraph && !deleting && candidate.substituted && <p className="muted" role="status">
        {t('新文字使用本机替代字体。', 'The new text uses a local substitute typeface.')}
      </p>}
      {candidate.reduced && <p className="muted" role="status">{t('已调整新文字的字号，使其放进所选行。',
        'The new text was resized to fit the selected lines.')}
        {candidate.sizes && <bdi dir="ltr"> {candidate.sizes.map(size => formatNumber(Math.round(size * 10) / 10)).join(' → ')} pt</bdi>}
      </p>}
      {candidate.readingOrder === false && <p className="muted" role="status">{t(...replacementOrderNotice)}</p>}
      {candidate.tagged && <p className="muted" role="status">{t(...retainedReadingTags)}</p>}
      {candidate.retainedEvidence > 0 && <p className="muted" role="status">
        {t('已复核关联证据的位置。', 'Linked evidence location verified.')}
      </p>}
      <DeliveryComparison original={candidate.original} copy={candidate.copy} signal={source.signal}
        reader={candidate.original === source.file ? source.pdf : undefined}
        initialPage={choice.index + 1} pages={pages} ready={setReady} labels={originalTextComparisonLabels} region={candidate.region ?? area}
        fullPageNotice={formEntriesPending && t('预览显示已保存的表单值。尚未保存的填写内容会保留在编辑器中。',
          'The preview shows saved form values. Your unsaved entries are kept in the editor.')} />
    </>}
    {paragraph && <details className="paragraph-preview-wording"><summary>{t('查看改动前后的文字', 'Read original and revised wording')}</summary>{wording}</details>}
    <div className="dialog-actions">
      <Button onClick={close}>{backLabel ?? t('返回修改', 'Back to editing')}</Button>
      {error && discard && <Button onClick={discard}>{t('丢弃改动', 'Discard changes')}</Button>}
      {error && showParagraph && error.startsWith('The new text does not fit') &&
        <Button onClick={showParagraph}>{t('整段编辑', 'Whole paragraph')}</Button>}
      {error && addText && <Button onClick={addText}>{t('加文字', 'Add text')}</Button>}
      {saveTo && <Button onClick={saveBefore}>{saveTo === 'file' ? t('保存修改前的 PDF', 'Save without this edit') :
        t('下载修改前的 PDF', 'Download without this edit')}</Button>}
      {candidate && <Button variant="primary" disabled={!ready}
        onClick={(event) => apply(candidate, choice.index, event.detail === 0 ? onKeyboardApplied : undefined)}>
        {formatting ? t('确认文字格式', 'Confirm formatting') : finish ? t('采纳建议', 'Apply suggestion') :
          deleting ? t('确认删除文字', 'Confirm text removal') :
          paragraph ? t('应用段落修改', 'Apply paragraph edit') : t('确认替换', 'Confirm replacement')}
        {saveTo && ' · ' + saveLabel}</Button>}
    </div>
  </Dialog>;
}
