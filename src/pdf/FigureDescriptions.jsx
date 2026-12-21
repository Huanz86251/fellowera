import { useId } from 'react';
import { useLanguage } from '../shared/locale.jsx';
import { Button, number } from '../shared/ui.jsx';

export function FigureDescriptionPanel({ figures, selected, choose, editable, edits, textLimit, located }) {
  const { t } = useLanguage();
  const inputId = useId();
  const descriptionId = useId();
  const draft = selected && edits.getDraft(selected);
  const writable = selected && editable && selected.editable;
  function state(figure) {
    if (edits.getDraft(figure)) return t('已编辑', 'Edited');
    if (figure.actualText) return t('使用替换文字', 'Uses replacement text');
    return figure.missing ? t('缺少说明', 'Needs a description') : t('已有说明', 'Has a description');
  }
  return <section className="preflight-order-pane figure-description-pane" aria-label={t('插图说明', 'Figure descriptions')}>
    <h3>{t('插图说明', 'Figure descriptions')}</h3>
    <label>{t('本页插图', 'Figure on this page')}
      <select value={selected?.id ?? ''} onChange={(event) => choose(event.target.value)}>
        {figures.map((figure, index) => <option key={figure.id} value={figure.id}>
          {t('插图 {figure}', 'Figure {figure}', { figure: number(index + 1) })} · {state(figure)}
        </option>)}
      </select>
    </label>
    {selected && !located && <p className="muted">{t('请在整页预览中核对这幅图的位置。', 'Use the full page preview to identify this figure.')}</p>}
    {writable ? <>
      <label htmlFor={inputId}>{t('供读屏器使用的说明', 'Figure description')}</label>
      <textarea id={inputId} rows={5} dir="auto" maxLength={textLimit} value={draft?.description ?? selected.description}
        disabled={Boolean(edits.busy)} aria-describedby={descriptionId}
        aria-invalid={Boolean(draft && !draft.description.trim())}
        onChange={(event) => edits.edit(selected, event.target.value)} />
      <p id={descriptionId}>{draft && !draft.description.trim()
        ? t('请输入说明，或恢复原文。', 'Enter a description or restore the original.')
        : t('说明插图展示的内容和读者应了解的信息。', 'Describe what the figure shows and what readers should learn from it.')}</p>
      {draft && <Button disabled={Boolean(edits.busy)} onClick={() => edits.edit(selected, selected.description)}>
        {t('恢复原文', 'Restore original')}
      </Button>}
    </> : <>
      {selected?.description && <p className="figure-description-original" dir="auto">{selected.description}</p>}
      <p>{selected?.actualText ? t('此标签使用替换文字供读屏器阅读。', 'This figure uses replacement text for assistive technology.') :
        t('此插图可查看。写入需要能明确定位且可编辑的图表标签。', 'This figure is available for review. Writing requires an editable tag with a verified location.')}</p>
    </>}
  </section>;
}
