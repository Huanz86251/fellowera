import { useLanguage } from '../shared/locale.jsx';
import { number } from '../shared/ui.jsx';

export const runningLabelPositions = [
  ['页眉左侧', 'Header left'], ['页眉居中', 'Header center'], ['页眉右侧', 'Header right'],
  ['页脚左侧', 'Footer left'], ['页脚居中', 'Footer center'], ['页脚右侧', 'Footer right'],
];

const blocked = {
  encrypted: ['请打开一份未加密的 PDF 副本。', 'Open an unencrypted copy of the PDF.'],
  signed: ['请在未签名的 PDF 副本上进行此项更改。', 'Use an unsigned PDF copy for this change.'],
  xfa: ['请使用静态 PDF 表单副本。', 'Use a static PDF form copy.'],
  'too-large': ['PDF 超过 128 MiB 本地编辑上限。', 'The PDF exceeds the 128 MiB local editing limit.'],
};

export function runningLabelProblem(t, result, formatNumber = number) {
  if (result.status === 'position-occupied') return t(
    '第 {page} 页的这处位置已有 FellowEra 标记。请选择其他位置或调整边距。',
    'This position on page {page} already has a FellowEra label. Choose another position or adjust the margins.', { page: formatNumber(result.page) });
  return labelFileProblem(t, result);
}

export function labelFileProblem(t, result) {
  return blocked[result.status] ? t(...blocked[result.status]) : '';
}

export function LabelNumberInput({ label, value, min, max, step, set, optional }) {
  return <label className="field">{label}<input type="number" value={value} min={min} max={max} step={step}
    placeholder={optional} onChange={(event) => set(event.target.value === '' ? '' : Number(event.target.value))} /></label>;
}

export function RunningLabelAppearance({ draft, setting }) {
  const { t } = useLanguage();
  return <details className="running-settings-detail">
    <summary>{t('字体、颜色与边距', 'Font, color and margins')}</summary>
    <div className="running-settings-grid">
      <label className="field">{t('字体', 'Font')}<select value={draft.font} onChange={(event) => setting('font', event.target.value)}>
        <option value="sans">{t('无衬线', 'Sans serif')}</option><option value="serif">{t('衬线', 'Serif')}</option>
        <option value="mono">{t('等宽', 'Monospace')}</option></select></label>
      <LabelNumberInput label={t('字号（点）', 'Text size (pt)')} value={draft.size} min={6} max={72} step={0.5} set={(value) => setting('size', value)} />
      <label className="field">{t('文字颜色', 'Text color')}<input type="color" value={draft.color} onChange={(event) => setting('color', event.target.value)} /></label>
      <LabelNumberInput label={t('不透明度（%）', 'Opacity (%)')} value={draft.opacity} min={5} max={100} set={(value) => setting('opacity', value)} />
      <LabelNumberInput label={t('左右边距（毫米）', 'Side margin (mm)')} value={draft.horizontal} min={0} max={100} step={0.5} set={(value) => setting('horizontal', value)} />
      <LabelNumberInput label={t('上下边距（毫米）', 'Edge margin (mm)')} value={draft.vertical} min={0} max={100} step={0.5} set={(value) => setting('vertical', value)} />
    </div>
    <label className="running-check"><input type="checkbox" checked={draft.fit} onChange={(event) => setting('fit', event.target.checked)} />
      {t('缩小文字以适应较小页面', 'Reduce text size to fit smaller pages')}</label>
  </details>;
}
