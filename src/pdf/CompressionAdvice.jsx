import React from 'react';
import { Smartphone, TriangleAlert } from 'lucide-react';
import { useLanguage } from '../shared/locale.jsx';
import { sizeLabel } from '../shared/file-size.js';

// A starting point, never an intake limit. A small JPEG can expand into a
// much larger raster, so file size alone cannot predict available memory.
const phoneStartingSize = 10_000_000;

export function CompressionPhoneTip({ bytes = 0, batch = false }) {
  const { t, locale, direction } = useLanguage();
  const size = sizeLabel(phoneStartingSize, locale);
  return <span className="compression-phone-tip">
    <Smartphone size={16} aria-hidden="true" />
    <span>
      {!batch && bytes > 0 && <><bdi dir="ltr">{sizeLabel(bytes, locale)}</bdi>{' · '}</>}
      {t('在手机上，建议先试一份小于 {size} 的 PDF。高分辨率扫描件会占用更多内存。',
        'On a phone, start with one PDF under {size}. High-resolution scans need more memory.',
        { size: direction === 'rtl' ? '\u2066' + size + '\u2069' : size })}
      {bytes >= phoneStartingSize && <>{' '}{t('扫描件较大时，可将 PDF 拆成几份或改用电脑。',
        'For large scans, split the PDF into smaller parts or use a computer.')}</>}
    </span>
  </span>;
}

export function CompressionDetailRisk({ risk, compact, focusRef, children }) {
  const { t, formatNumber } = useLanguage();
  if (!risk) return null;
  const { page, before, after, quality } = risk;
  return <div className={'compression-detail-risk' + (compact ? ' compact' : '')} ref={focusRef}
    tabIndex={focusRef ? -1 : undefined} role={compact ? undefined : 'status'}>
    <TriangleAlert size={16} aria-hidden="true" />
    <div>
      <strong>{t('请检查细节', 'Check fine details')}</strong>
      {page && <>{' · '}{t('第 {page} 页', 'Page {page}', { page: formatNumber(page) })}</>}
      {!compact && <>
        {before > after && <>{' · '}<bdi className="compression-resolution" dir="ltr">{formatNumber(before)} → {formatNumber(after)} px</bdi></>}
        {quality != null && <>{' · '}<bdi dir="ltr">JPEG {formatNumber(quality)}%</bdi></>}
        <p>{t('小字和手写签名可能变得难以辨认。请在下载前放大查看。',
          'Small print and handwritten signatures may be harder to read. Zoom in before downloading.')}</p>
        {children}
      </>}
    </div>
  </div>;
}

export function CompressionRiskTotal({ files }) {
  const { t, formatNumber } = useLanguage();
  if (!files.length) return null;
  return <p className="compression-risk-total" role="status">
    <TriangleAlert size={15} aria-hidden="true" />
    {files.length === 1 ? <span>{t('请检查细节', 'Check fine details')}{' · '}<bdi>{files[0].file.name}</bdi></span> :
      t('下载 ZIP 前，请检查这 {count} 份文件的细节。', 'Check fine details in {count} files before downloading the ZIP.',
        { count: formatNumber(files.length) })}
  </p>;
}
