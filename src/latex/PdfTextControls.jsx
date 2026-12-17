import { Bold, Italic } from 'lucide-react';
import { useLanguage } from '../shared/locale.jsx';
import { IconButton } from '../shared/ui.jsx';
import { toggleInlineStyle } from './authoring.js';

const sizes = [8, 9, 10, 11, 12, 14, 16, 18, 20, 24, 28, 32, 36, 48];

export function PdfTextControls({ style, change }) {
  const { t } = useLanguage();
  const { size = '' } = style;
  const sizeLabel = t('字号（pt）', 'Font size (pt)');
  const specialSize = size && !sizes.includes(Number(size));
  return <>
    <IconButton icon={Bold} label={t('粗体', 'Bold')} aria-pressed={style.weight === 'bold'}
      onClick={() => change(toggleInlineStyle(style, 'weight'))} />
    <IconButton icon={Italic} label={t('斜体', 'Italic')} aria-pressed={style.shape === 'italic'}
      onClick={() => change(toggleInlineStyle(style, 'shape'))} />
    <select aria-label={sizeLabel} title={sizeLabel} value={size}
      onChange={event => change({ ...style, size: event.target.value })}>
      <option value="" label="Aa">{t('沿用模板', 'Inherit')}</option>
      {specialSize && <option value={size}>{size} pt</option>}
      {sizes.map(value => <option key={value} value={value}>{value} pt</option>)}
    </select>
  </>;
}
