import { useId } from 'react';
import { useLanguage } from '../shared/locale.jsx';
import { OcrLanguage } from './OcrLanguage.jsx';

export function PhotoPageOptions({ layout, change, busy, recognize, setRecognize, ocrLanguage, setOcrLanguage, title, children }) {
  const { t } = useLanguage();
  const help = useId();
  const numeric = (key, event) => change(key, event.target.value === '' ? '' : Number(event.target.value));
  return <fieldset className="photo-pdf-settings" disabled={busy}>
    <legend>{title ?? t('PDF 页面', 'PDF pages')}</legend>
    <label className="field">{t('纸张大小', 'Paper size')}<select aria-label={t('纸张大小', 'Paper size')} value={layout.paper} onChange={(event) => change('paper', event.target.value)}>
      {['a3', 'a4', 'a5', 'letter', 'legal'].map((value) => <option key={value} value={value}>{value.toUpperCase()}</option>)}
      <option value="image">{t('按图片大小', 'Match image size')}</option><option value="custom">{t('自定尺寸', 'Custom size')}</option></select></label>
    <label className="field">{t('页面方向', 'Page orientation')}<select aria-label={t('页面方向', 'Page orientation')} value={layout.orientation} onChange={(event) => change('orientation', event.target.value)}>
      <option value="auto">{t('随每张照片', 'Match each photo')}</option><option value="portrait">{t('纵向', 'Portrait')}</option>
      <option value="landscape">{t('横向', 'Landscape')}</option></select></label>
    <label className="field">{t('页边距（毫米）', 'Margin (mm)')}<input type="number" min="0" max="50" step="1" value={layout.margin}
      onChange={(event) => numeric('margin', event)} /></label>
    <label className="field">{t('图片质量', 'Image quality')}<select aria-label={t('图片质量', 'Image quality')} value={layout.quality} onChange={(event) => change('quality', event.target.value)}>
      <option value="lossless">{t('清晰（文件较大）', 'Clear (larger file)')}</option><option value="balanced">{t('较小文件', 'Smaller file')}</option></select></label>
    {layout.paper === 'custom' && ['width', 'height'].map((side) => <label key={side} className="field">
      {side === 'width' ? t('纸张宽度（毫米）', 'Paper width (mm)') : t('纸张高度（毫米）', 'Paper height (mm)')}
      <input type="number" min="50" max="1000" value={layout[side]} onChange={(event) => numeric(side, event)} /></label>)}
    {layout.paper === 'image' && <label className="field">{t('尺寸换算（DPI）', 'Size basis (DPI)')}<select aria-label={t('尺寸换算（DPI）', 'Size basis (DPI)')} value={layout.dpi}
      onChange={(event) => numeric('dpi', event)}>{[72, 96, 150, 300].map((value) => <option key={value} value={value}>{value} dpi</option>)}</select></label>}
    {children}
    <div className="photo-pdf-ocr photo-pdf-name">
      <div>
        <label className="check-label"><input type="checkbox" checked={recognize} aria-describedby={help}
          onChange={(event) => setRecognize(event.target.checked)} />{t('让文字可搜索', 'Make text searchable')}</label>
        <p id={help} className="muted">{t('在本机识别照片中的文字，方便在 PDF 里查找和复制。', 'Recognize lettering on this device so you can find and copy it in the PDF.')}</p>
      </div>
      {recognize && <OcrLanguage value={ocrLanguage} change={setOcrLanguage} disabled={busy} />}
    </div>
  </fieldset>;
}
