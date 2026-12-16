import { useState } from 'react';
import { Maximize } from 'lucide-react';
import { useLanguage } from '../../shared/locale.jsx';
import { Button } from '../../shared/ui.jsx';

export function PhotoPreview({ url, original = false, pending = false, labels }) {
  const { t } = useLanguage();
  const [zoom, setZoom] = useState(false);
  return <figure aria-busy={pending}>
    <div className={'photo-preview-window' + (zoom ? ' zoomed' : '')}>
      {url && <img draggable={false} src={url} alt={labels?.alt ?? (original ? t('原图预览', 'Original image preview') : t('调整后的预览', 'Adjusted image preview'))} />}
    </div>
    <figcaption><span>{labels?.caption ?? (original ? t('原图', 'Original image') : t('调整预览', 'Adjusted preview'))}</span>
      <Button icon={Maximize} disabled={!url} aria-pressed={zoom} onClick={() => setZoom(!zoom)}>
        {labels ? zoom ? labels.fit : labels.zoom : original ? zoom ? t('适合原图', 'Fit original image') : t('放大原图', 'Zoom original image') :
          zoom ? t('适合调整结果', 'Fit adjusted preview') : t('放大调整结果', 'Zoom adjusted preview')}</Button>
    </figcaption>
  </figure>;
}
