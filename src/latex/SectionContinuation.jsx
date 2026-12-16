import { useId } from 'react';
import { FileCode2, LocateFixed, ScanEye, X } from 'lucide-react';
import { Button, IconButton } from '../shared/ui.jsx';
import { useLanguage } from '../shared/locale.jsx';

export function SectionContinuation({ heading, undone, busy, failed, validating, location, current, onWrite, onShow, onPeek, onDismiss }) {
  const { t } = useLanguage();
  const summary = useId();
  const status = busy ? t('正在编译', 'Compiling')
    : failed ? t('编译失败', 'Compile failed')
      : validating ? t('核对 PDF 位置', 'Checking PDF position')
      : location ? t('PDF 第 ' + location.page + ' 页', 'PDF page ' + location.page)
        : current ? t('此 PDF 中的位置未能确认', 'Position unconfirmed in this PDF')
          : t('编译后可定位 PDF', 'Compile to locate in PDF');
  return <aside className="latex-section-continuation" aria-label={undone ? t('撤回章节', 'Section undone') : t('继续写作', 'Continue writing')}>
    <div className="latex-section-continuation-text" id={summary}>
      <strong title={heading.title}>{heading.title}</strong>
      <small><bdi title={heading.path}>{heading.path}:{heading.line}</bdi> <span role="status">{status}</span></small>
    </div>
    <div className="latex-section-continuation-actions">
      {!undone && <Button icon={FileCode2} aria-describedby={summary} onClick={onWrite}>{t('写正文', 'Write body')}</Button>}
      {onPeek && <IconButton icon={ScanEye} aria-describedby={summary} disabled={!location} onClick={onPeek}
        label={t('就地查看标题', 'Peek at heading')} />}
      <Button icon={LocateFixed} aria-describedby={summary} disabled={!location} onClick={onShow}>
        {undone ? t('查看原章节', 'Show original heading') : t('查看新标题', 'Show new heading')}</Button>
    </div>
    <IconButton icon={X} label={t('关闭续写提示', 'Dismiss writing guidance')} onClick={onDismiss} />
  </aside>;
}
