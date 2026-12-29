import { useState } from 'react';
import { DownloadProgress } from '../shared/DownloadProgress.jsx';
import { WaitProgress } from '../shared/ui.jsx';
import { useLanguage } from '../shared/locale.jsx';

export function issueText(code, office, t, formatNumber = String) {
  switch (code) {
    case 'format': return office ? t('请选择支持的文件。', 'Choose a supported file.')
      : t('请选择一份 PDF 文件。', 'Choose one PDF file.');
    case 'range': return t('请输入有效的范围，例如 1, 3-5。', 'Enter a valid range, such as 1, 3-5.');
    case 'large': return t('文件太大，无法在此设备上转换。请尝试较小的文件。', 'This file is too large for local conversion. Try a smaller file.');
    case 'odt-list-start':
    case 'list-start': {
      const odt = code === 'odt-list-start';
      return t('有一个列表的起始编号大于 {limit}。为保留正确的编号，请在 {format} 文档副本中将列表编号转为文本后重试。',
        'A list starts above {limit}. To preserve the numbering, convert the list numbers to text in a copy of your {format} document and try again.', {
          format: odt ? 'ODT' : 'Word', limit: formatNumber(odt ? 32767 : 65535),
        });
    }
    case 'protected': return t('文件受保护。请打开你有权转换且已解除保护的副本。', 'This file is protected. Open an unprotected copy you have permission to convert.');
    case 'isolation': return t('请使用开启跨源隔离的新版浏览器运行 LibreOffice。', 'Use a current browser with cross-origin isolation enabled to run LibreOffice.');
    case 'load': return t('无法加载本地转换器。请检查网络后重试。', 'The local converter could not load. Check your connection and try again.');
    case 'timeout': return t('转换超时。请尝试较小的文件。', 'Conversion took too long. Try a smaller file.');
    default: return t('无法转换。请检查文件是否能正常打开，尝试另存副本后重试。',
      'This document could not be converted. Check that it opens correctly and try saving a new copy.');
  }
}

export function Status({ progress, downloadLabel }) {
  const { t, formatNumber } = useLanguage();
  const [startedAt] = useState(() => performance.now());
  const { phase, done, total } = progress;
  const label = phase === 'download' ? downloadLabel ?? t('正在下载 LibreOffice 和字体…', 'Downloading LibreOffice and fonts…') :
    phase === 'load' ? t('正在加载转换器…', 'Loading converter…') :
    phase === 'start' ? t('正在启动 LibreOffice…', 'Starting LibreOffice…') :
    phase === 'render' ? t('第 {done} 页，共 {total} 页', 'Page {done} of {total}', {
      done: formatNumber(Math.min(done + 1, total)), total: formatNumber(total),
    }) : t('正在转换…', 'Converting…');
  return <div className="pdf-converter-status">
    {phase === 'download' ? <DownloadProgress label={label} progress={progress} startedAt={startedAt} /> : <>
      <span role="status">{label}</span>
      <WaitProgress label={label} phase={phase} startedAt={startedAt} value={done} max={total} />
    </>}
  </div>;
}
