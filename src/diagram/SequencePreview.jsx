import { useState } from 'react';
import { useLanguage } from '../shared/locale.jsx';
import { Button } from '../shared/ui.jsx';

export function SequencePreview({ summary, image }) {
  const { t } = useLanguage();
  const [enlarged, setEnlarged] = useState(false);
  return <>
    <div className="diagram-workflow-summary">
      {summary}
      {image && <Button className="diagram-preview-zoom" aria-pressed={enlarged} onClick={() => setEnlarged(!enlarged)}>
        {t('放大预览', 'Enlarge preview')}</Button>}
    </div>
    {image && <div className={'diagram-sequence-image' + (enlarged ? ' diagram-sequence-zoomed' : '')}
      tabIndex={enlarged ? 0 : undefined} role={enlarged ? 'region' : undefined}
      aria-label={enlarged ? t('可滚动查看的时序图', 'Scrollable sequence drawing') : undefined}>{image}</div>}
  </>;
}
