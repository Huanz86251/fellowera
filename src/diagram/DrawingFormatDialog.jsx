import { Copy, PaintRoller } from 'lucide-react';
import { useState } from 'react';
import { useLanguage } from '../shared/locale.jsx';
import { Button, Dialog, Segmented } from '../shared/ui.jsx';

export function DrawingFormatDialog({ source, clipboard, close, copy, apply, paint, count }) {
  const { t } = useLanguage();
  const [scope, chooseScope] = useState(clipboard?.scope ?? 'full');
  const full = scope === 'full';
  const canCopy = Boolean(source && (full || source.text));
  const canPaint = Boolean(clipboard && (full ? clipboard.scope === 'full' : clipboard.style.text));
  const changes = canPaint ? count(scope) : 0;
  return <Dialog title={t('格式刷', 'Format painter')} dismiss={close} className="diagram-format-dialog"
    description={clipboard ? (clipboard.scope === 'text' ? t('已复制文字样式。', 'Text style copied.') : t('已复制样式。', 'Style copied.')) :
      t('从选中的对象复制样式，再应用到一个或多个对象。', 'Copy the style of a selected item, then apply it to one or more items.')}>
    <Segmented label={t('样式范围', 'Style scope')} value={scope} onChange={chooseScope} items={[
      { id: 'full', label: t('完整样式', 'Full style') },
      { id: 'text', label: t('仅文字样式', 'Text style only') },
    ]} />
    <div className="dialog-actions diagram-format-actions">
      {canCopy && <Button icon={Copy} className={clipboard ? '' : 'primary'} onClick={() => copy(scope)}>
        {t('复制所选样式', 'Copy selected style')}</Button>}
      {clipboard && <>
        <Button className={changes ? 'primary' : ''} onClick={() => apply(scope)} disabled={!changes}>
          {t('应用到所选', 'Apply to selection')}{changes > 0 && ' (' + changes + ')'}</Button>
        <Button icon={PaintRoller} onClick={() => paint(scope)} disabled={!canPaint}>{t('连续刷格式', 'Paint several items')}</Button>
      </>}
    </div>
  </Dialog>;
}
