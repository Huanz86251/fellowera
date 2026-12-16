import { useEffect, useState } from 'react';
import { useLanguage } from './locale.jsx';
import { StartupNotice } from './ui.jsx';
import { siteRecoveryHref, watchSiteRecovery } from './site-recovery.js';

export function SiteRecoveryNotice({ floating = true }) {
  const [visible, setVisible] = useState(false);
  const { t, locale } = useLanguage();
  useEffect(() => watchSiteRecovery(() => setVisible(true)), []);
  if (!visible) return null;
  return <StartupNotice floating={floating} label={t('站点恢复', 'Site recovery')}
    message={t('有些站点资源无法加载。', 'Some site resources could not load.')}
    dismiss={{ label: t('关闭', 'Dismiss'), run: () => setVisible(false) }}>
    <a className="button primary" href={siteRecoveryHref(locale)} target="_blank" rel="noopener noreferrer nofollow">
      {t('打开站点恢复', 'Open site recovery')}
    </a>
  </StartupNotice>;
}
