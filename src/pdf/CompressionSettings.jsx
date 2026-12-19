import { useId } from 'react';
import { useLanguage } from '../shared/locale.jsx';
import { normalizeDigits } from '../shared/locale-number.js';
import './compression.css';

export const compressionComparisonLabels = { section: ['压缩前后对照', 'Compression comparison'], copy: ['压缩副本', 'Compressed'],
  divider: ['原件与压缩副本的分界', 'Original and compressed divider'] };

const presets = [
  { id: 'high', label: ['清晰', 'High quality'], quality: 91, edge: 2800, recodeScans: false },
  { id: 'balanced', label: ['均衡', 'Balanced'], quality: 78, edge: 1800, recodeScans: false },
  { id: 'small', label: ['更小', 'Smaller'], quality: 65, edge: 1300, recodeScans: true },
  { id: 'keep', label: ['图像无损', 'Preserve images'], quality: 0, edge: 0, recodeScans: false },
];

export const balancedCompression = presets[1];

export function clearerCompression(settings, risk) {
  const high = presets[0];
  // Do not lower a custom quality or shrink an image further on retry.
  // If High already reduced this scan, keep its native dimensions instead.
  const edge = compressionEdge(settings);
  const retryEdge = Math.max(high.edge, edge);
  return { ...high, quality: Math.max(high.quality, settings.quality, Math.min(96, (risk.quality ?? 0) + 4)),
    edge: !edge || (risk.after < risk.before && risk.after >= retryEdge) ? 0 : retryEdge };
}

export function compressionEdge({ edge }) {
  const text = edge === 0 ? '' : normalizeDigits(String(edge ?? '')).trim();
  if (!text) return 0;
  const value = /^\d+$/u.test(text) ? Number(text) : NaN;
  return value >= 600 && value <= 8000 ? value : NaN;
}

export function compressionProgressMessage(progress, { t, formatNumber }) {
  if (progress.phase === 'images') {
    return t('已检查 {count} / {total} 张图像', 'Checked {count} of {total} images', {
      count: formatNumber(progress.done), total: formatNumber(progress.total),
    });
  }
  return progress.phase === 'write' ? t('正在写入压缩副本…', 'Writing the smaller copy…') :
    t('正在读取 PDF…', 'Reading the PDF…');
}

export function compressionSaving(original, copy, locale) {
  return new Intl.NumberFormat(locale, { style: 'percent', maximumFractionDigits: 1 }).format(1 - copy / original);
}

export function CompressionSettings({ settings, change, busy }) {
  const { t, formatNumber } = useLanguage();
  const invalidEdge = Number.isNaN(compressionEdge(settings));
  const edgeHelp = useId();
  return <>
    <fieldset className="compress-presets" disabled={busy}>
      <legend>{t('图像质量', 'Image quality')}</legend>
      {presets.map((option) => <label key={option.id} className={settings.id === option.id ? 'chosen' : ''}>
        <input type="radio" name="compression-quality" checked={settings.id === option.id} onChange={() => change(option)} />
        <span>{t(...option.label)}</span>
      </label>)}
    </fieldset>
    {settings.quality > 0 ? <details className="compress-settings">
      <summary>{t('调整图像设置', 'Image settings')}</summary>
      <div className="compress-settings-fields">
        <label className="field"><span className="compress-quality-label">
          {t('JPEG 质量', 'JPEG quality')} <bdi dir="ltr">{formatNumber(settings.quality)}%</bdi>
        </span>
          <input type="range" min="40" max="96" value={settings.quality} dir="ltr" aria-label={t('JPEG 质量', 'JPEG quality')}
            disabled={busy} onChange={(event) => change({ ...settings, quality: Number(event.target.value) })} /></label>
        <label className="field">{t('图像最长边像素上限', 'Maximum image edge in pixels')}
          <input type="text" inputMode="numeric" dir="ltr" value={settings.edge || ''} disabled={busy}
            aria-label={t('图像最长边像素上限', 'Maximum image edge in pixels')}
            aria-invalid={invalidEdge} aria-describedby={invalidEdge ? edgeHelp : undefined}
            placeholder={t('留空保持尺寸', 'Blank keeps size')}
            onChange={(event) => change({ ...settings, edge: event.target.value })} />
          {invalidEdge && <small id={edgeHelp}>{t('请输入 {min} 至 {max} 之间的整数，或留空。',
            'Enter a whole number from {min} to {max}, or leave it blank.', { min: formatNumber(600), max: formatNumber(8000) })}</small>}
        </label>
        <label className="check-label compress-recode"><input type="checkbox" checked={settings.recodeScans} disabled={busy}
          onChange={(event) => change({ ...settings, recodeScans: event.target.checked })} />
          {t('允许把无损彩色扫描图转为 JPEG', 'Allow JPEG for lossless color scans')}</label>
      </div>
    </details> : <p className="muted">{t('只整理 PDF 文件结构，图像像素保持原样。', 'Compact the PDF structure while keeping images intact.')}</p>}
  </>;
}
