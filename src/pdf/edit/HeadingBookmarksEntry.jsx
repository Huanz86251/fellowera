import { createFeatureLoader } from '../../shared/feature-module.js';
import { useLanguage } from '../../shared/locale.jsx';
import { Dialog, StartupNotice, useFeatureView } from '../../shared/ui.jsx';
import { headingBookmarksTitle, printedBookmarksTitle } from '../tool-catalog.js';

const loadHeadings = createFeatureLoader('HeadingBookmarksDialog', ['HeadingBookmarksDialog'], () => import('./HeadingBookmarksDialog.jsx'));

export function HeadingBookmarksEntry(props) {
  const { t } = useLanguage();
  const { View, failed, retry } = useFeatureView(loadHeadings, 'HeadingBookmarksDialog', props.source.signal);
  if (View) return <View {...props} />;
  const title = t(...(props.printed ? printedBookmarksTitle : headingBookmarksTitle));
  return <Dialog title={title} dismiss={props.close}>
    <StartupNotice label={title} loading={!failed}
      message={failed ? t('标题识别工具加载失败，可以重试。', 'The heading tool could not load. You can retry.') :
        t('正在打开标题识别…', 'Opening the heading tool…')}
      retry={failed ? { label: t('重试', 'Retry'), run: retry } : undefined}
      dismiss={{ label: t('关闭', 'Close'), run: props.close }} />
  </Dialog>;
}
