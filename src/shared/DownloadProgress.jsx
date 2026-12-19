import { useEffect, useState } from 'react';
import { useLanguage } from './locale.jsx';
import { WaitProgress } from './ui.jsx';
import { useActivityName } from './use-activity-name.js';
import './download-progress.css';

function transferSize(bytes, locale) {
  const mb = bytes >= 1_000_000 || bytes === 0;
  const amount = new Intl.NumberFormat(locale, { maximumFractionDigits: mb ? 1 : 0 }).format(bytes / (mb ? 1_000_000 : 1000));
  return amount + (mb ? ' MB' : ' KB');
}

export function DownloadDetails({ progress }) {
  const { t, locale } = useLanguage();
  const { file, done, total, cached, count, completed } = progress;
  const [idleAt, setIdleAt] = useState(null);
  useEffect(() => {
    if (completed === count || done === total) return;
    const timer = setTimeout(() => setIdleAt(done), 8000);
    return () => clearTimeout(timer);
  }, [done, total, completed, count]);
  const name = '\u2066' + file + '\u2069';
  const detail = useActivityName(!file ? '' : cached ?
    t('正在从缓存加载 {name}…', 'Loading {name} from cache…', { name }) :
    t('正在下载 {name}…', 'Downloading {name}…', { name }));
  return <span className="download-details">
    <span className="download-file">{detail}</span>
    <bdi dir="ltr" className="download-bytes">{transferSize(done, locale)}{total > 0 && ' / ' + transferSize(total, locale)}</bdi>
    {idleAt === done && completed !== count && <span className="download-idle" role="status">
      {t('正在等待更多数据…', 'Waiting for more data…')}
    </span>}
  </span>;
}

export function DownloadProgress({ progress, startedAt, label }) {
  const [start] = useState(() => performance.now());
  const { done, total } = progress;
  return <span className="download-progress">
    {label && <span className="download-label" role="status">{label}</span>}
    <DownloadDetails progress={progress} />
    <WaitProgress startedAt={startedAt ?? start} phase="download" label={typeof label === 'string' ? label : undefined} value={done} max={total} />
  </span>;
}
