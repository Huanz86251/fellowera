import { useRef, useState } from 'react';
import { SquareFunction } from 'lucide-react';
import { Button, Dialog } from '../shared/ui.jsx';
import { useLanguage } from '../shared/locale.jsx';
import { pdfFontFamilies } from './authoring.js';

export function FormatTextDialog({ target, project, apply, dismiss, formula }) {
  const { t } = useLanguage();
  const [style, setStyle] = useState({ ...target.style });
  const family = useRef(null);
  const sizeField = useRef(null);
  const available = pdfFontFamilies(target.text, project.files[project.main], project.files);
  const labels = { serif: t('衬线', 'Serif'), sans: t('无衬线', 'Sans serif'), mono: t('等宽', 'Monospace') };
  // Choosing the sole configured CJK main font just repeats Inherit.
  const switchable = available.length === 1 && available[0] === 'serif' ? [] : available;
  const choices = Object.keys(labels).filter((key) => switchable.includes(key) || target.style.family === key);
  const update = (key, value) => setStyle((before) => ({ ...before, [key]: value }));
  const unchanged = Object.keys(style).every((key) => style[key] === target.style[key]);
  return <Dialog title={t('设置所选文字格式', 'Format selected text')} wide initialFocus={choices.length ? family : sizeField} dismiss={dismiss} className="latex-writing-dialog">
    <blockquote className="latex-format-selection">{target.text}</blockquote>
    <div className="latex-format-source">
      <code>{target.path}:{target.line}</code>
      {formula && <Button icon={SquareFunction} onClick={formula}>{t('换成行内公式', 'Replace with inline formula')}</Button>}
    </div>
    <form className="latex-dialog-form" onSubmit={(event) => { event.preventDefault(); apply(style); }}>
      <div className="latex-form-row">
        <label>{t('字体', 'Font family')}<select ref={family} disabled={!choices.length} value={style.family} onChange={(event) => update('family', event.target.value)}>
          <option value="">{t('沿用模板', 'Inherit')}</option>
          {choices.map((key) => <option key={key} value={key}>{labels[key]}</option>)}
        </select></label>
        <label>{t('字号（pt）', 'Font size (pt)')}<input ref={sizeField} type="number" min="6" max="48" step="any" inputMode="decimal"
          value={style.size} onChange={(event) => update('size', event.target.value)} placeholder={t('沿用模板', 'Inherit')} /></label>
        <label>{t('字重', 'Weight')}<select value={style.weight} onChange={(event) => update('weight', event.target.value)}>
          <option value="">{t('沿用模板', 'Inherit')}</option><option value="bold">{t('粗体', 'Bold')}</option>
          <option value="normal">{t('常规', 'Regular')}</option>
        </select></label>
        <label>{t('字体样式', 'Shape')}<select value={style.shape} onChange={(event) => update('shape', event.target.value)}>
          <option value="">{t('沿用模板', 'Inherit')}</option><option value="italic">{t('斜体', 'Italic')}</option>
          <option value="upright">{t('正体', 'Upright')}</option>
        </select></label>
      </div>
      {!choices.length && <p className="latex-help">{t('这段文字使用项目已设置的中日韩字体。可以调整字号、粗细和斜体。', 'This text uses the project’s CJK font. You can adjust size, weight, and shape.')}</p>}
      <div className="dialog-actions"><Button type="button" onClick={dismiss}>{t('取消', 'Cancel')}</Button>
        <Button type="submit" variant="primary" disabled={unchanged}>{t('应用并重新编译', 'Apply formatting and recompile')}</Button></div>
    </form>
  </Dialog>;
}
