import { useState } from 'react';
import { Button } from '../shared/ui.jsx';
import { useLanguage } from '../shared/locale.jsx';
import { clearTemporaryCopies } from '../shared/temporary-copies.js';
import labels from './temporary-copy-labels.json' with { type: 'json' };

export function TemporaryCopies({ locale, refresh }) {
  const { t } = useLanguage();
  const [status, setStatus] = useState(null);
  const [label, scope, done, error] = labels[locale] ?? labels.en;
  async function clear() {
    setStatus('clearing');
    try {
      await clearTemporaryCopies(window);
      await refresh.forgetSnapshots();
      setStatus('done');
    } catch { setStatus('failed'); }
  }
  if (status === 'done') return <p role="status">{done}</p>;
  return <div>
    {status === 'failed' && <p role="alert">{error}</p>}
    {status === 'confirm' && <p>{scope}</p>}
    <div className="dialog-actions">
      {status === 'confirm' && <Button onClick={() => setStatus(null)}>{t('取消', 'Cancel')}</Button>}
      <Button onClick={status === 'confirm' ? clear : () => setStatus('confirm')} disabled={status === 'clearing'}>
        {status === 'confirm' ? t('删除', 'Delete') : label}
      </Button>
    </div>
  </div>;
}
