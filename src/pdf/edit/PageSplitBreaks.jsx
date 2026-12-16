import { useId, useState } from 'react';
import { Scissors } from 'lucide-react';
import { Pagination } from '../../shared/ui.jsx';
import { pastePageRange } from '../delivery.js';
import { useLanguage } from '../../shared/locale.jsx';
import { PageThumbnail } from './PageThumbnail.jsx';
import { pageKey } from './session.js';

const pageWindow = 6;

export function PageSplitBreaks({ pages, doc, revision, preview, cuts, input, onChange, formId, busy }) {
  const { t, formatNumber } = useLanguage();
  const helpId = useId();
  const [offset, setOffset] = useState(0);
  const selected = new Set(cuts);
  function toggle(page) {
    if (selected.has(page)) selected.delete(page);
    else selected.add(page);
    onChange([...selected].sort((left, right) => left - right).join(', '));
  }
  return <section className="pdf-split-breaks" aria-label={t('拆分切点', 'Cut points')}>
    <label className="field">{t('在哪些页后拆分', 'Cut after pages')}
      <input form={formId} value={input} onPaste={pastePageRange} dir="ltr" onChange={(event) => onChange(event.target.value)} disabled={busy}
        placeholder="1, 3, 7" aria-describedby={helpId} aria-invalid={cuts === null || undefined} />
    </label>
    <p className="muted" id={helpId}>{cuts === null ? t('请输入 1 至 {max} 的页码。',
      'Enter page numbers from 1 to {max}.', { max: formatNumber(pages.length - 1) }) :
      t('点选缩略图或输入页码。每个切点会结束当前文件。', 'Choose thumbnails or enter page numbers to end a file after those pages.')}</p>
    <div className="pdf-split-break-grid">
      {pages.slice(offset, offset + pageWindow).map((page) => {
        const display = page.index + 1;
        const final = display === pages.length;
        const pageNumber = formatNumber(display);
        const label = final ? t('最后一页 · {page}', 'Last page {page}', { page: pageNumber }) :
          t('在第 {page} 页后拆分', 'Cut after page {page}', { page: pageNumber });
        return <button type="button" key={pageKey(page.ref)} aria-label={label} className="pdf-split-break-card"
          aria-pressed={final ? undefined : selected.has(display)} disabled={final || busy || cuts === null} onClick={() => toggle(display)}>
          <PageThumbnail doc={doc} page={page} revision={revision} preview={preview} width={112} />
          <span>{!final && <Scissors aria-hidden="true" size={13} />}{t('第 {page} 页', 'Page {page}', { page: pageNumber })}</span>
        </button>;
      })}
    </div>
    {pages.length > pageWindow && <Pagination offset={offset} total={pages.length} size={pageWindow}
      onChange={setOffset} countLabel={t('页', 'PDF pages')} />}
  </section>;
}
