import { useEffect, useState, useSyncExternalStore } from 'react';
import { createPortal } from 'react-dom';
import { activeAsset, watchAssetActivity } from './asset-activity.js';
import { useLanguage } from './locale.jsx';
import { DownloadProgress } from './DownloadProgress.jsx';

export function AssetActivity() {
  const active = useSyncExternalStore(watchAssetActivity, activeAsset, () => null);
  return active ? <AssetNotice {...active} /> : null;
}

function AssetNotice({ progress, startedAt }) {
  const { t } = useLanguage();
  const [target, setTarget] = useState(null);
  useEffect(() => {
    // Let fast cache hits finish without flashing a notice. A native dialog
    // renders above the document, so keep the notice in its own layer.
    const timer = setTimeout(() => setTarget(document.activeElement?.closest('dialog[open]') ??
      document.querySelector('dialog[open]') ?? document.body), 600);
    return () => clearTimeout(timer);
  }, []);
  const label = progress.dictionary ? t('词典', 'Dictionary') + ' · ' + progress.dictionary :
    t('正在加载本地字体…', 'Loading local fonts…');
  return target && createPortal(<aside className="asset-activity">
    <DownloadProgress progress={progress} startedAt={startedAt} label={label} />
  </aside>, target);
}
