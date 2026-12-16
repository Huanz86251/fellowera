import { createFeatureLoader } from '../../shared/feature-module.js';
import { useLanguage } from '../../shared/locale.jsx';
import { Dialog, StartupNotice, useFeatureView } from '../../shared/ui.jsx';
import { blankPagesTitle, duplicatePagesTitle } from '../tool-catalog.js';

const reviews = {
  blank: { name: 'BlankPagesDialog', title: blankPagesTitle,
    load: createFeatureLoader('BlankPagesDialog', ['BlankPagesDialog'], () => import('./BlankPagesDialog.jsx')) },
  duplicates: { name: 'DuplicatePagesDialog', title: duplicatePagesTitle,
    load: createFeatureLoader('DuplicatePagesDialog', ['DuplicatePagesDialog'], () => import('./DuplicatePagesDialog.jsx')) },
};

export function PageReviewEntry({ kind, ...props }) {
  const { t, direction } = useLanguage();
  const review = reviews[kind];
  const { View, failed, retry } = useFeatureView(review.load, review.name, props.source.signal);
  if (View) return <View {...props} />;
  const title = t(...review.title);
  return <Dialog title={title} dismiss={props.close} dir={direction}>
    <StartupNotice label={title} loading={!failed}
      message={failed ? t('页面复核工具加载失败。', 'Page review could not load.') : t('正在打开页面复核…', 'Opening page review…')}
      retry={failed ? { label: t('重试', 'Retry'), run: retry } : undefined}
      dismiss={{ label: t('返回页面总览', 'Back to page overview'), run: props.close }} />
  </Dialog>;
}
