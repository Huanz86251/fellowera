import { useState } from 'react';
import { createFeatureLoader } from '../shared/feature-module.js';
import { useLanguage } from '../shared/locale.jsx';
import { Dialog, StartupNotice, useFeatureView } from '../shared/ui.jsx';
import { pdfContentsTitle } from './tool-catalog.js';

const loadContents = createFeatureLoader('PdfContentsDialog', ['PdfContentsDialog'], () => import('./PdfContentsDialog.jsx'));

export function PdfContentsEntry(props) {
  const { t, direction } = useLanguage();
  const [attempt, setAttempt] = useState(0);
  const { View, failed, retry } = useFeatureView(loadContents, 'PdfContentsDialog', props.source.signal);
  if (View) return <View key={attempt} {...props} retrySource={() => setAttempt((value) => value + 1)} />;
  const title = t(...pdfContentsTitle);
  return <Dialog dir={direction} title={title} dismiss={props.close}>
    <StartupNotice label={title} loading={!failed}
      message={failed ? t('目录页工具加载失败，可以重试。', 'The contents tool could not load. You can retry.') :
        t('正在打开目录页工具…', 'Opening the contents tool…')}
      retry={failed ? { label: t('重试', 'Retry'), run: retry } : undefined}
      dismiss={{ label: t('关闭', 'Close'), run: props.close }} />
  </Dialog>;
}
