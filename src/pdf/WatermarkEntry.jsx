import { useState } from 'react';
import { createFeatureLoader } from '../shared/feature-module.js';
import { useLanguage } from '../shared/locale.jsx';
import { Button, Dialog, Loader, useFeatureView } from '../shared/ui.jsx';
import { watermarkTitle } from './tool-catalog.js';
import './watermark.css';

const loadWatermark = createFeatureLoader('WatermarkDialog', ['WatermarkDialog'], () => import('./WatermarkDialog.jsx'));

export function WatermarkEntry(props) {
  const { t, direction } = useLanguage();
  const [actions, setActions] = useState(null);
  const { View, failed, retry } = useFeatureView(loadWatermark, 'WatermarkDialog', props.source.signal);
  return <Dialog wide dir={direction} className="watermark-dialog" title={t(...watermarkTitle)} dismiss={props.close}>
    <p className="delivery-filename" dir="auto">{props.filename}</p>
    {View ? <View {...props} actions={actions} /> : failed ?
      <p role="alert" className="error-text">{t('水印工具加载失败。', 'The watermark tool could not load.')}</p> :
      <Loader>{t('正在打开水印工具…', 'Opening the watermark tool…')}</Loader>}
    <div className="dialog-actions watermark-actions">
      <Button onClick={props.close}>{t('关闭', 'Close')}</Button>
      {!View && failed && <Button variant="primary" onClick={retry}>{t('重试', 'Retry')}</Button>}
      <div className="watermark-action-slot" ref={setActions} />
    </div>
  </Dialog>;
}
