import { useId, useState } from 'react';
import { ArrowLeft, FileCode2, LocateFixed, X } from 'lucide-react';
import { Button, IconButton } from '../shared/ui.jsx';
import { useLanguage } from '../shared/locale.jsx';

function occurrenceSide(location, matches, t) {
  if (matches.length < 2 || matches.length > 3) return '';
  const order = [...matches].sort((a, b) => a.left - b.left);
  if (order.some((item, index) => index && item.left - order[index - 1].right < 8)) return '';
  const index = order.indexOf(location);
  if (!index) return t(' · 最左位置', ' · Leftmost occurrence');
  return index === order.length - 1
    ? t(' · 最右位置', ' · Rightmost occurrence')
    : t(' · 中间位置', ' · Middle occurrence');
}

export function IndexResult({ entry, waiting, failed, locations, shown, visit, returnToText, showSource, dismiss }) {
  const { t } = useLanguage();
  const summary = useId();
  const [choice, choose] = useState(null);
  const selected = choice?.locations === locations ? choice?.value ?? '' : '';
  const location = locations?.length === 1 ? locations[0] : locations?.[selected];
  const status = failed ? t('编译失败', 'Compile failed')
    : waiting ? t('正在核对索引页', 'Checking the index page')
      : locations?.length > 1 ? t('选择要核对的印刷位置', 'Choose a printed occurrence')
        : location ? t('PDF 第 {page} 页', 'PDF page {page}', { page: location.page })
          : t('无法确认印刷位置，可在源码中查看标记', 'Printed location unconfirmed. The marker is available in source.');
  return <aside className="latex-section-continuation latex-index-result" aria-label={t('索引条目结果', 'Index entry result')}>
    <div id={summary} className="latex-section-continuation-text">
      <strong title={entry.term}>{entry.term}</strong>
      <small><bdi title={entry.name}>{entry.name}</bdi> <span role="status">{status}</span>
        {locations?.length === 1 && location.references && <bdi title={location.references}>
          {t('词条页码 ', 'Listed pages ') + location.references}
        </bdi>}
      </small>
    </div>
    <div className="latex-section-continuation-actions">
      {locations?.length > 1 && <select value={selected} onChange={(event) => choose({ locations, value: event.target.value })}
        aria-label={t('印刷位置', 'Printed location')}>
        <option value="" disabled>{t('选择位置', 'Choose location')}</option>
        {locations.map((item, index) => {
          const { page, references } = item;
          const matches = locations.filter((target) => target.page === page && target.references === references);
          const side = occurrenceSide(item, matches, t);
          return <option key={index} value={index}>
            {t('PDF 第 {page} 页', 'PDF page {page}', { page })}
            {references && t(' · 词条页码 ', ' · Lists ') + references}
            {side || ((!references || matches.length > 1) && t(' · 位置 ', ' · Position ') + (index + 1))}
          </option>;
        })}
      </select>}
      {locations?.length > 0 && <Button icon={LocateFixed} aria-describedby={summary} disabled={!location}
        onClick={() => visit(location)}>{t('查看索引条目', 'View index entry')}</Button>}
      {shown ? <Button icon={ArrowLeft} onClick={returnToText}>{t('返回原文', 'Return to manuscript')}</Button>
        : !waiting && !locations?.length && <Button icon={FileCode2} onClick={showSource}>{t('查看源码标记', 'View source marker')}</Button>}
    </div>
    <IconButton icon={X} label={t('关闭索引结果', 'Dismiss index result')} onClick={dismiss} />
  </aside>;
}
